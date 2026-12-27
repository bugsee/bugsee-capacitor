// The object registered with +[Bugsee setWrapper:] (the SDK's wrapper SPI, `import Bugsee.SPI`).
//
// It is deliberately THIN and holds no state of its own except its identity: reference identity
// matters to the SDK (a new instance gets a new channel and retires the old one), and
// rectangles, the channel and the data-request table must survive replacing it, so they live in
// the shared BridgeState the adapter points at.
import Foundation
import Bugsee
import Bugsee.SPI

struct WrapperIdentity: Equatable {
    var type: String
    var version: String
    var build: String
    var context: [String: String]

    /// This identity with `facts` laid over its context: native-known facts win over what JS sent.
    func withFacts(_ facts: [String: String]) -> WrapperIdentity {
        guard !facts.isEmpty else { return self }
        var copy = self
        copy.context.merge(facts) { _, native in native }
        return copy
    }

    static let initial = WrapperIdentity(type: WrapperConstants.wrapperType,
                                         version: WrapperConstants.wrapperVersion,
                                         build: WrapperConstants.unknownFact,
                                         context: [:])
}

/// The newest channel, readable from any thread. Forwarders read it HERE, never from an adapter
/// instance, so replacing the adapter cannot leave them on a superseded (inert) channel.
final class ChannelHolder {
    private let lock = NSLock()
    private var channel: BGSWrapperChannel?

    func set(_ channel: BGSWrapperChannel) {
        lock.lock()
        self.channel = channel
        lock.unlock()
    }

    var current: BGSWrapperChannel? {
        lock.lock(); defer { lock.unlock() }
        return channel
    }
}

final class BugseeWrapperAdapter: NSObject, BugseeWrapper {
    let identity: WrapperIdentity
    private let state: BridgeState

    init(identity: WrapperIdentity, state: BridgeState) {
        self.identity = identity
        self.state = state
        super.init()
    }

    // MARK: identity

    var wrapperVersion: String { identity.version }
    var wrapperBuild: String? { identity.build }
    var wrapperType: String { identity.type }
    var context: [String: String]? { identity.context }

    // MARK: data requests: never blocks

    func requestData(withType dataType: String, callback: BGSDataRequestResultCallback) {
        state.dataRequests.request(type: dataType, callback: callback)
    }

    // MARK: channel: store first thing and return

    func onWrapperChannelAvailable(_ channel: BGSWrapperChannel) {
        state.channel.set(channel)
    }

    // MARK: lifecycle: worker thread, must not block

    func onLifecycleEvent(_ eventType: String, data: Any?) {
        state.lifecycle.dispatch(eventType: eventType, data: data)
    }

    // MARK: secure rectangles: main, once per frame, must be cheap

    func secureRectangles(forDisplay display: Int) -> Data? {
        state.rectangles.buffer(forDisplay: display)
    }

    // MARK: report handlers

    // A52: the app's JS handler, when there is one; otherwise the report passes through untouched.
    func onBeforeReportCreated(_ report: BGSReportContract, isTerminating: Bool, completion: @escaping BGSCallback) {
        state.reportHandlers.dispatch(after: false, report: ContractReport(report), isTerminating: isTerminating,
                                      awaited: Bugsee.reportHandlerCompletionAwaited, completion: completion)
    }

    func onAfterReportCreated(_ report: BGSReportContract, isTerminating: Bool, completion: @escaping BGSCallback) {
        state.reportHandlers.dispatch(after: true, report: ContractReport(report), isTerminating: isTerminating,
                                      awaited: Bugsee.reportHandlerCompletionAwaited, completion: completion)
    }
}

/// Lifecycle events to JS (A1, A11): prefix stripped ONCE, unknown names forwarded unchanged,
/// delivered from a serial queue of our own so the SDK worker never waits on the bridge.
/// Until the FIRST JS listener exists events are BUFFERED (newest 32 kept); the buffer drains in
/// order when the first listener attaches, on the same serial queue, so a live event never
/// overtakes a buffered one. The last Launching/Launched/Stopping/Stopped transition is kept for
/// `getStatus`.
final class LifecycleForwarder {
    static let bufferCap = 32
    private static let statusNames: [String: String] = [
        "Launching": "launching", "Launched": "launched", "Stopping": "stopping", "Stopped": "stopped",
    ]

    private let queue: DispatchQueue
    private let lock = NSLock()
    private var status = "unknown"
    // A54: how many `Launching` events this process has seen. Each event carries the value at the moment it was dispatched (a `Launching`
    // counts itself), so the wrapper can tell an event queued before a stop from the next run's.
    private var run = 0
    // Everything below is touched on `queue` only, except `emitter` (lock).
    private var emitter: ((String, String?, Int) -> Bool)?
    private var buffer: [(String, String?, Int)] = []
    private var everAttached = false
    /// Set by the runtime: true on Launching/Launched, false on Stopped.
    var onRunning: ((Bool) -> Void)?

    /// `emitter` returns false when no JS listener received the event (it is then buffered).
    init(queue: DispatchQueue = DispatchQueue(label: "com.bugsee.capacitor.lifecycle", qos: .utility)) {
        self.queue = queue
    }

    func setEmitter(_ emitter: ((String, String?, Int) -> Bool)?) {
        queue.async { self.emitter = emitter }
    }

    var currentStatus: String {
        lock.lock(); defer { lock.unlock() }
        return status
    }

    /// The status and the run counter (A54) read under one lock, so the pair is consistent.
    var currentStatusAndRun: (status: String, run: Int) {
        lock.lock(); defer { lock.unlock() }
        return (status, run)
    }

    /// The run counter (A54): the number of `Launching` events dispatched so far.
    var currentRun: Int {
        lock.lock(); defer { lock.unlock() }
        return run
    }

    static func shortName(_ eventType: String) -> String {
        eventType.hasPrefix(WrapperConstants.lifecyclePrefix)
            ? String(eventType.dropFirst(WrapperConstants.lifecyclePrefix.count))
            : eventType
    }

    func dispatch(eventType: String, data: Any?) {
        let name = Self.shortName(eventType)
        lock.lock()
        if name == "Launching" { run += 1 }
        let stamp = run
        if let s = Self.statusNames[name] { status = s }
        lock.unlock()
        if Self.statusNames[name] != nil {
            // no sampling while the SDK is stopped; lanes survive the stop
            if name == "Stopped" { onRunning?(false) } else if name == "Launching" || name == "Launched" { onRunning?(true) }
        }
        let text = JSONPayload.text(of: data)
        queue.async { self.deliver(name, text, stamp) }
    }

    /// Tests only: returns once every block queued on the forwarder queue so far has run.
    func flushForTesting() { queue.sync {} }

    /// Tests only: the number of events waiting for a first listener, read on the forwarder queue.
    var bufferedCountForTesting: Int { queue.sync { buffer.count } }

    /// The first JS `lifecycle` listener attached: drain in order.
    func listenerAttached() {
        queue.async { self.everAttached = true; self.drain() }
    }

    /// Delivers in order. When no listener takes an event (none attached yet) it is buffered. There
    /// is NO re-buffering on page start (A22): the new page's gap is covered by `getStatus`.
    private func deliver(_ name: String, _ text: String?, _ run: Int) {
        if !buffer.isEmpty { drain() }
        if buffer.isEmpty, let emit = emitter, emit(name, text, run) { return }
        // After the first listener a missed event is DROPPED, not buffered again (A22): the
        // reloaded page recovers its status from getStatus.
        if everAttached { return }
        buffer.append((name, text, run))
        if buffer.count > Self.bufferCap { buffer.removeFirst(buffer.count - Self.bufferCap) }
    }

    private func drain() {
        guard let emit = emitter else { return }
        while let first = buffer.first {
            if !emit(first.0, first.1, first.2) { return }
            buffer.removeFirst()
        }
    }
}

/// Registers wrappers. One lock serialises the first and every later registration.
final class WrapperRegistry {
    private let lock = NSLock()
    private let registrar: WrapperRegistrar
    private(set) var current: BugseeWrapperAdapter?
    /// Facts only native knows (the Capacitor runtime version), laid over the context of every identity registered. The production wiring
    /// passes them; the default adds nothing.
    private let nativeFacts: [String: String]

    init(registrar: WrapperRegistrar, nativeFacts: [String: String] = [:]) {
        self.registrar = registrar
        self.nativeFacts = nativeFacts
    }

    /// Early registration: only if nothing is registered yet, so a second plugin instance
    /// (bridge reload) never replaces a refined identity and never retires the live channel.
    func registerEarly(state: BridgeState) {
        lock.lock()
        defer { lock.unlock() }
        guard current == nil else { return }
        let adapter = BugseeWrapperAdapter(identity: WrapperIdentity.initial.withFacts(nativeFacts), state: state)
        current = adapter
        registrar.setWrapper(adapter)
    }

    /// setWrapperInfo: builds a NEW wrapper, so the SDK mints a fresh channel, which arrives
    /// through `onWrapperChannelAvailable` and replaces the stored one.
    ///
    /// An UNCHANGED identity changes nothing (JS calls setWrapperInfo on every init/page load):
    /// a new adapter would retire the live channel for no reason.
    ///
    /// The channel swap itself: the forwarders read ChannelHolder, which is replaced ONLY when the
    /// new channel is announced, so the old one stays in use until then. In the shipped SDK that
    /// window does not exist: `+setWrapper:` is documented in the shipped SPI header to hand the new
    /// channel over on the registering thread before it returns, and every forwarder runs on the
    /// bridge queue, the same serial queue as setWrapperInfo, so none can run in between.
    func replace(identity requested: WrapperIdentity, state: BridgeState) {
        lock.lock()
        defer { lock.unlock() }
        let identity = requested.withFacts(nativeFacts)
        if current?.identity == identity { return }
        let adapter = BugseeWrapperAdapter(identity: identity, state: state)
        current = adapter
        registrar.setWrapper(adapter)
    }

    var currentIdentity: WrapperIdentity? {
        lock.lock(); defer { lock.unlock() }
        return current?.identity
    }
}
