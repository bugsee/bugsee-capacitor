// Secure rectangles (bridge contract A5, A8-A10, A15, A21-A23).
//
// State lives HERE, outside the wrapper object, in the process-wide runtime, so it
// survives plugin re-creation, stop/launch and identity refinement.
//
// * Only the surface named exactly "main" (the Capacitor web view) has a native origin. Every
//   other surface id is an UNKNOWN origin and is served fail-closed (A5).
// * Coordinates are SCREEN points (the SPI's convention), via the screen's fixedCoordinateSpace
//   (A23), clamped to the screen bounds; the
//   fail-closed rectangle is the full screen. iOS serves display 0 only: `display` is ignored.
// * The sampler re-samples on the main thread when the SDK pulls (`refresh()`), because a
//   window drag (Stage Manager) moves the view with no layout; off main the last snapshot is used.
// * points = css x (dpr / screenScale); dpr missing/<=0, |dpr/screenScale - 1| > 5% or
//   viewportScale != 1 => fail closed (A8, A19).
// * Page token (A21): a publish for any page but the current generation is STALE: nothing is
//   stored and the surface is left (or made) unknown. A page start (commit of the new document)
//   or renderer loss bumps the generation, marks `main` unknown and drops every non-main lane and
//   the overflow set (A22).
// * Lane cap (A19): past the cap a new non-main surface is an overflow SURFACE, tracked by name
//   (a release of an unrelated surface never clears it): the screen is served fail-closed while
//   any exists. The main surface is never affected by the cap.
// * Convert BEFORE rounding outward (floor l/t, ceil r/b), clamp. The version is derived
//   from the served content: it moves on any change of rectangles, origin or scale, never on a
//   no-op write; it starts at 1, never 0.
// * A lane WITHOUT rectangles contributes nothing, except one marked unknown.
import Foundation
import UIKit
import WebKit

struct CSSRect: Equatable {
    let l: Double, t: Double, r: Double, b: Double
}

/// A main-thread sample of where the web view's viewport sits, in SCREEN points.
struct SurfaceGeometry: Equatable {
    var origin: CGPoint
    /// Screen scale (pixels per point).
    var screenScale: Double
    /// The screen's bounds size in points (interface orientation).
    var screenSize: CGSize
}

protocol SurfaceGeometrySource: AnyObject {
    /// The store has (true) or has no (false) reason to track the web view: any lane, and the SDK
    /// not stopped. Any thread; must be cheap and non-blocking (called under the store's lock).
    func setActive(_ active: Bool)
    /// Re-samples when called on the main thread; a no-op elsewhere.
    func refresh()
    /// The LATEST SAMPLE; never reads UIKit. nil = unknown (fail closed).
    func geometry(forSurface surface: String) -> SurfaceGeometry?
    /// Best known screen size in points, for the fail-closed rectangle.
    func fallbackDisplaySize(forDisplay display: Int) -> CGSize
}

enum PublishOutcome: Equatable {
    case accepted
    /// A24: the page token is not the current generation; nothing stored.
    case stale
}

final class SecureRectangleStore {
    static let mainSurface = "main"
    static let maxLanes = 32
    static let maxOverflowNames = 256
    static let densityTolerance = 0.05
    private static let lastResortSize = CGSize(width: 10_000, height: 10_000)

    private struct Lane {
        var rects: [CSSRect]
        var dpr: Double?
        var viewportScale: Double?
        /// Set by a page start or a stale publish; cleared by the next accepted publish.
        var unknownUntilPublish: Bool
    }

    private struct IntRect: Hashable {
        let l: Int32, t: Int32, r: Int32, b: Int32
    }

    private struct Served {
        var rects: [IntRect]
        /// The sampled origin and the dpr/screen scale the rectangles were derived with (empty when none was used).
        var basis: [Double] = []
        var version: Int32
    }

    private let lock = NSLock()
    private var lanes: [String: Lane] = [:]
    private var overflow: Set<String> = []
    /// Set when a surface was accepted at the cap without its name being stored: the overflow set alone cannot tell it is gone.
    private var saturated = false
    private var served: [Int: Served] = [:]
    private weak var source: SurfaceGeometrySource?
    private var lastActive = false
    /// True between a lifecycle `Stopped` and the next `Launching`/`Launched` (lanes survive a stop).
    private var sdkStopped = false
    /// The page generation. Checked and bumped ONLY under `lock`, so a commit cannot slip between
    /// a publish's page check and its write (A24).
    let generation: PageGeneration

    init(source: SurfaceGeometrySource?, generation: PageGeneration = PageGeneration()) {
        self.source = source
        self.generation = generation
    }

    var currentPage: Int { generation.current }

    /// TEST SEAM: runs after a publish's page check and before its write (inside the lock when the
    /// step is atomic). Nil in production.
    var betweenCheckAndWriteForTesting: (() -> Void)?

    func setSource(_ source: SurfaceGeometrySource?) {
        lock.lock(); self.source = source; lock.unlock()
    }

    /// Tracking is needed only while a lane (or overflow mark) exists and the SDK is not stopped.
    /// Tells the source on a CHANGE only. Called with the lock held.
    private func updateActivityLocked() {
        let active = (!lanes.isEmpty || !overflow.isEmpty || saturated) && !sdkStopped
        guard active != lastActive else { return }
        lastActive = active
        source?.setActive(active)
    }

    /// Lifecycle `Stopped` / `Launching` / `Launched`: no tracking while the SDK is stopped.
    func setSDKStopped(_ stopped: Bool) {
        lock.lock(); defer { lock.unlock() }
        sdkStopped = stopped
        updateActivityLocked()
    }

    /// Atomic: the page check and the write happen under one lock. A stale publish stores nothing,
    /// never creates a lane (junk surface names must not exhaust the cap), and marks ONLY `main`
    /// unknown (A24).
    @discardableResult
    func publish(surface: String, page: Int64, rects: [CSSRect], dpr: Double?, viewportScale: Double?) -> PublishOutcome {
        lock.lock(); defer { lock.unlock() }
        guard page == Int64(generation.current) else {
            markMainUnknownLocked()
            return .stale
        }
        betweenCheckAndWriteForTesting?()
        place(surface, Lane(rects: rects, dpr: dpr, viewportScale: viewportScale, unknownUntilPublish: false))
        return .accepted
    }

    /// Leaves `main` unknown (creating the lane, which the cap never refuses, if it has none).
    func markMainUnknown() {
        lock.lock(); defer { lock.unlock() }
        markMainUnknownLocked()
    }

    private func markMainUnknownLocked() {
        if var lane = lanes[Self.mainSurface] {
            lane.unknownUntilPublish = true
            lanes[Self.mainSurface] = lane
        } else {
            lanes[Self.mainSurface] = Lane(rects: [], dpr: nil, viewportScale: nil, unknownUntilPublish: true)
        }
        updateActivityLocked()
    }

    /// Removes the lane (and its overflow mark). A release carries no page token, so for `main` (which hosts the app) a late release
    /// from a previous page must not leave the current page uncovered: main becomes unknown until its next accepted publish.
    func release(surface: String, page: Int64? = nil) {
        lock.lock(); defer { lock.unlock() }
        // A non-main release issued under an older page is ignored (checked under the same lock that bumps the generation): the old
        // page's lanes are already gone, and the same name may now belong to the current page.
        if surface != Self.mainSurface, let page = page, page != Int64(generation.current) { return }
        if surface == Self.mainSurface {
            markMainUnknownLocked()
            updateActivityLocked()
            return
        }
        lanes[surface] = nil
        overflow.remove(surface)
        updateActivityLocked()
    }

    /// Page start (commit of the new document, bfcache restore) or renderer loss: bump the
    /// generation and drop the old page's lanes, in one step. Returns the new generation.
    @discardableResult
    func pageStarted() -> Int {
        lock.lock(); defer { lock.unlock() }
        let n = generation.bump()
        overflow.removeAll()
        saturated = false
        var keep: [String: Lane] = [:]
        if var main = lanes[Self.mainSurface] {
            main.unknownUntilPublish = true
            keep[Self.mainSurface] = main
        }
        lanes = keep
        updateActivityLocked()
        return n
    }

    private func place(_ surface: String, _ lane: Lane) {
        if surface != Self.mainSurface && lanes[surface] == nil && lanes.count >= Self.maxLanes {
            if overflow.count < Self.maxOverflowNames { overflow.insert(surface) } else if !overflow.contains(surface) { saturated = true }
            updateActivityLocked()
            return
        }
        overflow.remove(surface)
        lanes[surface] = lane
        updateActivityLocked()
    }

    var laneCount: Int { lock.lock(); defer { lock.unlock() }; return lanes.count }
    var overflowCount: Int { lock.lock(); defer { lock.unlock() }; return overflow.count }
    func hasLane(_ surface: String) -> Bool { lock.lock(); defer { lock.unlock() }; return lanes[surface] != nil }

    /// `[version, count, l, t, r, b, ...]`, little-endian int32. Never nil. iOS serves display 0.
    func buffer(forDisplay display: Int) -> Data {
        lock.lock(); let src = source; let needsGeometry = !lanes.isEmpty || !overflow.isEmpty || saturated; lock.unlock()
        // Pull-time refresh (UIKit, on main when the SDK pulls), outside the lock. Nothing to
        // serve means nothing to sample: an app with no lane does no UIKit work here.
        if needsGeometry { src?.refresh() }

        lock.lock()
        defer { lock.unlock() }

        var out: [IntRect] = []
        var seen = Set<IntRect>()
        var basis: [Double] = []
        func add(_ r: IntRect) { if seen.insert(r).inserted { out.append(r) } }

        if display == 0 {
            if saturated || !overflow.isEmpty { add(fullScreen()) }
            for surface in lanes.keys.sorted() {
                guard let lane = lanes[surface] else { continue }
                if lane.rects.isEmpty && !lane.unknownUntilPublish { continue }

                let geo: SurfaceGeometry? = surface == Self.mainSurface ? src?.geometry(forSurface: surface) : nil
                guard !lane.unknownUntilPublish, let g = geo, Self.isUsable(g),
                      let dpr = lane.dpr, dpr.isFinite, dpr > 0,
                      abs(dpr / g.screenScale - 1) <= Self.densityTolerance,
                      let vs = lane.viewportScale, vs == 1 else {
                    add(fullScreen())
                    continue
                }
                let scale = dpr / g.screenScale
                basis = [Double(g.origin.x), Double(g.origin.y), scale]
                let maxW = Self.clampInt(ceil(Double(g.screenSize.width)))
                let maxH = Self.clampInt(ceil(Double(g.screenSize.height)))
                for css in lane.rects {
                    // Convert to points FIRST, round outward after.
                    let l = Self.clampInt(floor(Double(g.origin.x) + css.l * scale))
                    let t = Self.clampInt(floor(Double(g.origin.y) + css.t * scale))
                    let r = Self.clampInt(ceil(Double(g.origin.x) + css.r * scale))
                    let b = Self.clampInt(ceil(Double(g.origin.y) + css.b * scale))
                    let cl = max(l, 0), ct = max(t, 0)
                    let cr = min(r, maxW), cb = min(b, maxH)
                    if cr <= cl || cb <= ct { continue }
                    add(IntRect(l: cl, t: ct, r: cr, b: cb))
                }
            }
            if out.count > WrapperConstants.maxRectanglesPerPublish { out = [fullScreen()] }
        }

        var entry = served[display] ?? Served(rects: [], version: 0)
        if entry.version == 0 || entry.rects != out || entry.basis != basis {
            entry.version = entry.version == Int32.max ? 1 : entry.version + 1
            entry.rects = out
            entry.basis = basis
            served[display] = entry
        }

        var ints: [Int32] = [entry.version, Int32(out.count)]
        ints.reserveCapacity(2 + out.count * 4)
        for r in out { ints.append(contentsOf: [r.l, r.t, r.r, r.b]) }
        var data = Data(capacity: ints.count * 4)
        for v in ints {
            var le = v.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }
        return data
    }

    // MARK: helpers

    private func fullScreen() -> IntRect {
        // The size was sampled with the origin (WebViewSampler); no UIScreen.main read at pull time.
        var size = source?.fallbackDisplaySize(forDisplay: 0) ?? .zero
        if !(size.width > 0 && size.height > 0) { size = Self.lastResortSize }
        return IntRect(l: 0, t: 0, r: Self.clampInt(ceil(Double(size.width))), b: Self.clampInt(ceil(Double(size.height))))
    }

    private static func isUsable(_ g: SurfaceGeometry) -> Bool {
        g.origin.x.isFinite && g.origin.y.isFinite && g.screenScale.isFinite && g.screenScale > 0
            && g.screenSize.width.isFinite && g.screenSize.height.isFinite
            && g.screenSize.width > 0 && g.screenSize.height > 0
    }

    /// Doubles are clamped before conversion so a hostile or absurd value cannot trap.
    private static func clampInt(_ v: Double) -> Int32 {
        if v.isNaN { return 0 }
        return Int32(max(-1.0e9, min(1.0e9, v)))
    }
}

/// The screen a view is on, and how to express a rect of the view in SCREEN points.
struct ScreenMapping {
    var bounds: CGRect
    var scale: Double
    var convert: (CGRect, UIView) -> CGRect
}
typealias ScreenMapper = (UIView) -> ScreenMapping?

enum ScreenMappers {
    /// Through the screen's fixed (portrait) space, then to the screen's interface space.
    /// Converting straight to screen.coordinateSpace would give coordinates
    /// inside the scene for a scene that shares its screen (Split View, Stage Manager).
    static func mapping(fixed: UICoordinateSpace, interface: UICoordinateSpace, bounds: CGRect, scale: Double) -> ScreenMapping {
        ScreenMapping(bounds: bounds, scale: scale) { rect, v in
            let inFixed = v.convert(rect, to: fixed)
            return fixed.convert(inFixed, to: interface)
        }
    }

    static let real: ScreenMapper = { view in
        guard let screen = view.window?.windowScene?.screen else { return nil }
        return mapping(fixed: screen.fixedCoordinateSpace, interface: screen.coordinateSpace,
                       bounds: screen.bounds, scale: Double(screen.scale))
    }
}

/// Receives the "a new document committed" message. Lives in its own content world, so page
/// script cannot post it.
private final class CommitMessageHandler: NSObject, WKScriptMessageHandler {
    weak var owner: WebViewSampler?
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.documentCommitted()
    }
}

/// Samples the Capacitor web view's geometry ON THE MAIN THREAD into an atomic snapshot.
///
/// Sampling: one sample per main run-loop turn after Core Animation's commit observer
/// (order 2_000_000), plus `refresh()` when the SDK pulls. An animation in flight on the view or an
/// ancestor means no stable origin (Core Animation moves it without waking this run loop): unknown,
/// re-sampled with a bounded backoff (50 ms doubling to 500 ms, 12 tries) and after that only on
/// the next main run-loop turn, so a persistent animation costs no standing timer. Layouts whose
/// origin cannot be derived are unknown too: a non-zero content inset (kept fail-closed and
/// documented: folding adjustedContentInset into the origin cannot be proven without a device),
/// pinch zoom, or a transform that is not a pure translation.
///
/// A25: the bump therefore happens when the OLD document is already gone (document creation, or a
/// bfcache restore, which replaces the displayed document). Navigation start changes nothing. Hole
/// that remains, not closable without a per-document nonce: a document that keeps running after
/// its replacement committed (a bfcache-FROZEN page is suspended by WebKit, not run; `pagehide` /
/// `beforeunload` handlers run BEFORE the commit, not after) could in principle still read the
/// token; WebKit gives such a page no way to execute plugin calls once frozen, so this is
/// theoretical on WKWebView, and unverified on a device.
///
/// PAGE START = COMMIT OF THE NEW DOCUMENT. Capacitor's WKNavigationDelegate is not replaceable,
/// and `isLoading`/`url` KVO fire at PROVISIONAL start while the old page is alive. So the sampler
/// installs a document-start user script (main frame only, own content world) with a message
/// handler on the web view's userContentController: it runs when a new document is created,
/// never for a failed or cancelled provisional navigation or for same-document (pushState)
/// navigations. Renderer loss is seen when Capacitor's own `reload()` commits a new document;
/// a loss with no reload is not seen (no public hook without the delegate).
final class WebViewSampler: SurfaceGeometrySource {
    static let commitHandlerName = "bugseePageCommit"

    private let webView: () -> WKWebView?
    private let mapper: ScreenMapper
    private let onPageStart: () -> Void
    private let lock = NSLock()
    private var snapshot: SurfaceGeometry?
    private var screenSize: CGSize = .zero
    private var hooked: WeakBox?
    /// Controllers that already carry the document-start script (main thread only): rebinding a web
    /// view after another (A, B, A) must not add a second one, or every commit would count twice.
    private let scripted = NSHashTable<WKUserContentController>.weakObjects()
    private var runLoopObserver: CFRunLoopObserver?
    private var desiredActive = false
    /// Run-loop observers currently installed by ALL samplers (leak seam for tests).
    private static let countLock = NSLock()
    private static var liveObservers = 0
    static var liveObserverCount: Int { countLock.lock(); defer { countLock.unlock() }; return liveObservers }
    var observerInstalled: Bool { runLoopObserver != nil }
    private var retryPending = false
    private(set) var retryCount = 0
    private let retryBase: TimeInterval
    private let commitHandler = CommitMessageHandler()

    private final class WeakBox { weak var view: WKWebView?; init(_ v: WKWebView) { view = v } }

    init(webView: @escaping () -> WKWebView?, mapper: @escaping ScreenMapper = ScreenMappers.real,
         retryBase: TimeInterval = 0.05, onPageStart: @escaping () -> Void) {
        self.retryBase = retryBase
        self.webView = webView
        self.mapper = mapper
        self.onPageStart = onPageStart
        commitHandler.owner = self
    }

    deinit { removeObserver() }

    /// Installs ONLY the document-start hook (page generation must work for an app that never
    /// publishes a rectangle); no run-loop observer, no sampling.
    func bind() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let wv = self.webView() else { return }
            self.installCommitHook(on: wv)
        }
    }

    /// LAZY per-turn sampling: the run-loop observer exists only while the store has a lane (and
    /// the SDK is not stopped). Any thread; applied on main, last desire wins.
    func setActive(_ active: Bool) {
        lock.lock(); desiredActive = active; lock.unlock()
        DispatchQueue.main.async { [weak self] in self?.applyActivity() }
    }

    private func applyActivity() {
        lock.lock(); let want = desiredActive; lock.unlock()
        if want && runLoopObserver == nil {
            let obs = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 2_000_001) { [weak self] _, _ in
                self?.sample()
            }
            runLoopObserver = obs
            CFRunLoopAddObserver(CFRunLoopGetMain(), obs, .commonModes)
            Self.countLock.lock(); Self.liveObservers += 1; Self.countLock.unlock()
            sample()   // before the first pull: no new masking gap
        } else if !want {
            removeObserver()
        }
    }

    private func removeObserver() {
        guard let o = runLoopObserver else { return }
        CFRunLoopRemoveObserver(CFRunLoopGetMain(), o, .commonModes)
        runLoopObserver = nil
        Self.countLock.lock(); Self.liveObservers -= 1; Self.countLock.unlock()
    }

    // MARK: SurfaceGeometrySource: reads the snapshot only

    func refresh() { sample() }

    func geometry(forSurface surface: String) -> SurfaceGeometry? {
        lock.lock(); defer { lock.unlock() }
        return snapshot
    }

    func fallbackDisplaySize(forDisplay display: Int) -> CGSize {
        lock.lock(); let known = screenSize; lock.unlock()
        if known.width > 0 && known.height > 0 { return known }
        // Never sampled: the screen of a scene if one exists (on main; elsewhere the store's last resort).
        return Thread.isMainThread ? Self.sceneScreenSize(for: webView()) : .zero
    }

    // MARK: main-thread sampling

    /// MAIN THREAD ONLY (a call from elsewhere is ignored).
    func sample() {
        guard Thread.isMainThread else { return }
        guard let wv = webView() else { store(nil, screen: Self.sceneScreenSize(for: nil)); return }
        installCommitHook(on: wv)
        if let m = mapper(wv) {
            store(read(wv, m), screen: m.bounds.size)
        } else {
            store(nil, screen: Self.sceneScreenSize(for: wv))
        }
    }

    private func read(_ wv: WKWebView, _ m: ScreenMapping) -> SurfaceGeometry? {
        guard wv.window != nil else { return nil }
        let sv = wv.scrollView
        let inset = sv.adjustedContentInset
        if abs(inset.top) > 0.01 || abs(inset.left) > 0.01 || abs(inset.bottom) > 0.01 || abs(inset.right) > 0.01 { return nil }
        if abs(sv.zoomScale - 1) > 0.001 { return nil }
        if Self.isAnimating(wv) { scheduleRetry(); return nil }
        retryCount = 0

        let probe = CGRect(x: 0, y: 0, width: 100, height: 50)   // not square: a 90 degree turn swaps it
        let r = m.convert(probe, wv)
        // Only a pure translation is modeled. The axes are derived from the measured distances between
        // probe points, per unit of view length: any scale (even 257/256, which moves an edge at x=320 by
        // ~1.25 pt), rotation, shear, 180 degree turn or mirror is unknown. The tolerance is float noise only.
        let rx = m.convert(probe.offsetBy(dx: 100, dy: 0), wv)
        let ry = m.convert(probe.offsetBy(dx: 0, dy: 50), wv)
        func mid(_ q: CGRect) -> CGPoint { CGPoint(x: q.midX, y: q.midY) }
        let o = mid(r)
        let ax = CGVector(dx: (mid(rx).x - o.x) / 100, dy: (mid(rx).y - o.y) / 100)
        let ay = CGVector(dx: (mid(ry).x - o.x) / 50, dy: (mid(ry).y - o.y) / 50)
        let eps = Self.unitAxisTolerance
        if abs(ax.dx - 1) > eps || abs(ax.dy) > eps || abs(ay.dx) > eps || abs(ay.dy - 1) > eps { return nil }
        return SurfaceGeometry(origin: r.origin, screenScale: m.scale > 0 ? m.scale : 1, screenSize: m.bounds.size)
    }

    /// Float-noise tolerance on the probe's unit axes (per point of view length), not a geometry allowance.
    static let unitAxisTolerance: CGFloat = 1e-6

    static func isAnimating(_ view: UIView) -> Bool {
        var v: UIView? = view
        while let cur = v {
            if let keys = cur.layer.animationKeys(), !keys.isEmpty { return true }
            v = cur.superview
        }
        return false
    }

    private func scheduleRetry() {
        guard !retryPending, retryCount < 12 else { return }
        retryPending = true
        let delay = min(retryBase * pow(2.0, Double(retryCount)), retryBase * 10)
        retryCount += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self = self else { return }
            self.retryPending = false
            // Tracking may have stopped while the retry was queued: an inactive sampler does not
            // sample (an SDK pull still refreshes, and reactivation samples again).
            self.lock.lock(); let active = self.desiredActive; self.lock.unlock()
            if active { self.sample() }
        }
    }

    private func store(_ geo: SurfaceGeometry?, screen: CGSize) {
        lock.lock()
        snapshot = geo
        if screen.width > 0 && screen.height > 0 { screenSize = screen }
        lock.unlock()
    }

    /// Screen size with no mapped geometry. Order: the web view's own window scene, then the
    /// foreground-active scene, then any connected scene (UIScreen.main only when there is none).
    /// Edge: with no web view window and only an external-display scene active, that scene's
    /// screen is used; the fail-closed size can then be too small or large for the device screen
    /// until the web view is attached and sampled. Read at sample time, never at pull time.
    static func sceneScreenSize(for view: UIView?) -> CGSize {
        if let s = view?.window?.windowScene { return s.screen.bounds.size }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        if let s = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first { return s.screen.bounds.size }
        return UIScreen.main.bounds.size
    }

    // MARK: commit hook

    private func installCommitHook(on wv: WKWebView) {
        if hooked?.view === wv { return }
        hooked = WeakBox(wv)
        let world = WKContentWorld.world(name: "com.bugsee.capacitor.page")
        let ucc = wv.configuration.userContentController
        ucc.removeScriptMessageHandler(forName: Self.commitHandlerName, contentWorld: world)
        ucc.add(commitHandler, contentWorld: world, name: Self.commitHandlerName)
        // 0 = a new document was created. 1 = the page was RESTORED from the back/forward cache
        // (pageshow with persisted): no new document, but the JS runtime of an old page is back.
        let post = "window.webkit.messageHandlers.\(Self.commitHandlerName).postMessage"
        let source = "\(post)(0); window.addEventListener('pageshow', function (e) { if (e.persisted) { \(post)(1); } });"
        guard !scripted.contains(ucc) else { return }
        scripted.add(ucc)
        ucc.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
    }

    fileprivate func documentCommitted() {
        onPageStart()
        sample()
    }
}
