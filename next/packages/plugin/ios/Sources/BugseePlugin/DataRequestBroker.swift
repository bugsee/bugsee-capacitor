// requestData: answer promptly and never block the caller. So this broker:
//   * never blocks the caller and never waits on main or on JS;
//   * answers an unknown type nil on the spot, without involving JS;
//   * emits `dataRequest` {id,type,emittedAt,placement...} (A41) from its own queue (off main) and starts its own 450 ms
//     deadline at request time; on expiry it answers nil itself and forgets the id. `emittedAt` is the wall clock at request time
//     (JS measures its own deadline from it); the placement says where the web view sits. With no placement (the web view was
//     not sampled, or not usably) the SDK is answered nil at once and nothing is emitted;
//   * binds a request to the page generation (A21) it was placed under: a reply that arrives after the generation moved (a page start
//     or renderer loss; a replaced web view's first page start, when the commit hook is installed in time) is answered nil, because the placement was sampled from the earlier
//     page or view and the tree would land in the wrong place. The bump comes from the document-start script's own message handler,
//     which WebKit does not order against the reply's handler, so a reply from the new document can in principle slip through;
//   * answers every request exactly once (the id is claimed by whoever removes it first);
//   * a reply for an unknown or expired id is discarded.
import Foundation
import Bugsee.SPI

/// Where the web view's viewport sits, in the SDK's unit (iOS: points in the screen's interface coordinate space), as of the latest
/// main-thread sample (A9, A23). JS places boxes with it: `points = css * devicePixelRatio * unit + origin`, rounded outward to
/// `decimals` digits, and trusts it only while `devicePixelRatio / density` is within `tolerance` of 1.
struct DataRequestPlacement: Equatable {
    var originX: Double
    var originY: Double
    /// SDK units per device pixel: 1 / the screen scale.
    var unit: Double
    /// Device pixels per point: the screen scale.
    var density: Double
    var tolerance: Double
    var decimals: Int

    static let decimalsOnIOS = 2

    /// nil when the sample is not usable (the secure rectangles' test: finite, a positive scale and a non-empty screen).
    init?(geometry g: SurfaceGeometry?) {
        guard let g = g, SecureRectangleStore.isUsable(g) else { return nil }
        originX = Double(g.origin.x)
        originY = Double(g.origin.y)
        unit = 1 / g.screenScale
        density = g.screenScale
        tolerance = SecureRectangleStore.densityTolerance
        decimals = Self.decimalsOnIOS
    }

    /// The placement of the `main` surface, from a fresh sample: the source re-samples on the main thread only, so a request from any
    /// other thread is NOT placed (nil, fail closed): the last snapshot may be from before a rotation or a window resize, and a tree
    /// placed from it would be wrong with nothing to say so. nil too when the web view is not usably placed.
    static func current(from source: SurfaceGeometrySource, onMain: () -> Bool = { Thread.isMainThread }) -> DataRequestPlacement? {
        guard onMain() else { return nil }
        source.refresh()
        return DataRequestPlacement(geometry: source.geometry(forSurface: SecureRectangleStore.mainSurface))
    }

    init(originX: Double, originY: Double, unit: Double, density: Double, tolerance: Double, decimals: Int) {
        self.originX = originX; self.originY = originY; self.unit = unit
        self.density = density; self.tolerance = tolerance; self.decimals = decimals
    }
}

/// What goes to JS for one request.
struct DataRequestEvent {
    let id: String
    let type: String
    /// Wall clock, milliseconds since 1970, when the SDK asked.
    let emittedAt: Double
    let placement: DataRequestPlacement

    /// The event's fields, flat numbers and strings (the bridge contract, A41).
    var fields: [String: Any] {
        ["id": id, "type": type, "emittedAt": emittedAt,
         "originX": placement.originX, "originY": placement.originY, "unit": placement.unit,
         "density": placement.density, "tolerance": placement.tolerance, "decimals": placement.decimals]
    }
}

final class DataRequestBroker {
    static let viewHierarchyType = "vh"
    /// The most requests waiting for JS at once; one more is answered nil at once (the same cap as Android).
    static let maxPending = 32

    /// The production broker: placed by the web view sampler, which it holds weakly.
    static func placed(by source: SurfaceGeometrySource, queue: DispatchQueue = DispatchQueue(label: "com.bugsee.capacitor.datarequest", qos: .userInitiated)) -> DataRequestBroker {
        DataRequestBroker(queue: queue, placement: { [weak source] in source.flatMap { DataRequestPlacement.current(from: $0) } })
    }

    private struct Pending {
        let callback: BGSDataRequestResultCallback
        let deadline: DispatchWorkItem
        /// The page generation the request was placed under.
        let page: Int
    }

    /// Emits to JS. The 450 ms deadline has its OWN queue so a slow emit can never delay it.
    private let queue: DispatchQueue
    private let deadlineQueue = DispatchQueue(label: "com.bugsee.capacitor.datarequest.deadline", qos: .userInitiated)
    private let deadline: TimeInterval
    private let knownTypes: Set<String>
    private let lock = NSLock()
    private var pending: [String: Pending] = [:]
    /// Set by the plugin; nil means JS cannot be reached (answer nil at once).
    private var emitter: ((DataRequestEvent) -> Void)?
    /// A JS `dataRequest` listener exists (A11); without one the SDK is answered nil at once.
    private var hasListener: (() -> Bool)?
    /// Where the web view sits now; nil = unknown (answer nil at once). Any thread; must not block.
    private let placement: () -> DataRequestPlacement?
    private let clock: () -> Double
    /// The current page generation (any thread; must not block for long). Set by the owning state; until then every request is bound to 0.
    private var page: () -> Int = { 0 }

    init(deadline: TimeInterval = WrapperConstants.dataRequestDeadline,
         knownTypes: Set<String> = [DataRequestBroker.viewHierarchyType],
         queue: DispatchQueue = DispatchQueue(label: "com.bugsee.capacitor.datarequest", qos: .userInitiated),
         placement: @escaping () -> DataRequestPlacement?,
         clock: @escaping () -> Double = { Date().timeIntervalSince1970 * 1000 }) {
        self.deadline = deadline
        self.knownTypes = knownTypes
        self.queue = queue
        self.placement = placement
        self.clock = clock
    }

    func setPageSource(_ page: @escaping () -> Int) {
        lock.lock()
        self.page = page
        lock.unlock()
    }

    private var currentPage: Int {
        lock.lock()
        let read = page
        lock.unlock()
        return read()
    }

    func setEmitter(_ emitter: ((DataRequestEvent) -> Void)?, hasListener: (() -> Bool)? = nil) {
        lock.lock()
        self.emitter = emitter
        self.hasListener = hasListener
        lock.unlock()
    }

    var pendingCount: Int {
        lock.lock(); defer { lock.unlock() }
        return pending.count
    }

    /// Never throws, never blocks.
    func request(type: String, callback: BGSDataRequestResultCallback) {
        guard knownTypes.contains(type) else {
            callback.onResult(nil)
            return
        }
        lock.lock()
        let emit = emitter
        let listening = hasListener
        lock.unlock()
        guard let emit = emit, listening?() ?? true, pendingCount < Self.maxPending else {
            callback.onResult(nil)
            return
        }

        let emittedAt = clock()
        // Read BEFORE the placement is sampled: a page change in between is then seen at reply time (conservative).
        let placedUnder = currentPage
        guard let place = placement() else {
            callback.onResult(nil)
            return
        }
        let id = UUID().uuidString
        let item = DispatchWorkItem { [weak self] in self?.complete(id: id, payload: nil) }
        lock.lock()
        if pending.count >= Self.maxPending {
            // Checked and inserted under one lock, so concurrent requests cannot overshoot the cap.
            lock.unlock()
            callback.onResult(nil)
            return
        }
        pending[id] = Pending(callback: callback, deadline: item, page: placedUnder)
        lock.unlock()
        deadlineQueue.asyncAfter(deadline: .now() + deadline, execute: item)
        let event = DataRequestEvent(id: id, type: type, emittedAt: emittedAt, placement: place)
        queue.async { emit(event) }
    }

    /// JS answered. false = unknown/expired id (discarded).
    @discardableResult
    func reply(id: String, payload: String?) -> Bool {
        complete(id: id, payload: payload, checkingPage: true)
    }

    @discardableResult
    private func complete(id: String, payload: String?, checkingPage: Bool = false) -> Bool {
        // Read BEFORE the id is claimed (as on Android): a read that waits must not leave the deadline unable to answer.
        let now = checkingPage ? currentPage : 0
        lock.lock()
        let entry = pending.removeValue(forKey: id)
        lock.unlock()
        guard let entry = entry else { return false }
        entry.deadline.cancel()
        // A page change since the request was placed: the boxes would land where the earlier page or view was.
        entry.callback.onResult(checkingPage && now != entry.page ? nil : payload)
        return true
    }
}
