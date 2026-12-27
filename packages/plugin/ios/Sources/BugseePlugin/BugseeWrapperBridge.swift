// The Capacitor plugin: `BugseeWrapperBridge` (bridge contract). Thin: it unpacks arguments,
// calls BridgeCore, and resolves or rejects with a CODE ONLY.
//
// cap sync scans every .swift file under ios/ for the first of the two-token marker (an at-sign
// objc attribute with a parenthesised class name) to build packageClassList: this is the only
// file allowed to contain that marker.
import Foundation
import Capacitor
import WebKit

@objc(BugseeWrapperBridge)
public class BugseeWrapperBridge: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BugseeWrapperBridge"
    public let jsName = "BugseeWrapperBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setWrapperInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "launch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "channelLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "channelNetworkEvent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "channelBreadcrumb", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "channelNow", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dataReply", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "publishSecureRectangles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "releaseSecureSurface", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wrapperReady", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteCollectedDataOnDevice", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setUserIdentifier", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getUserIdentifier", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearUserIdentifier", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAttribute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAttribute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAllAttributes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getLaunchOptions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getHostLaunchOptions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getBuildTokenFingerprint", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearAttribute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearAllAttributes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "event", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "trace", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startBlackout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endBlackout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isBlackout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logException", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logUnhandledException", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "testNativeCrash", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "upload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "showReportDialog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notify", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createReport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readReport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateReport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "addAttachment", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "uploadReport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discardReport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startTransaction", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startChildSpan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateSpan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishSpan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setReportHandler", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "completeReportHandler", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "captureViewHierarchy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAppearance", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAppearance", returnType: CAPPluginReturnPromise),
    ]

    private var core: BridgeCore { BridgeRuntime.shared.core }

    /// Names this instance as the owner of the created report (A37) it asks for; the report is released when the instance is deallocated.
    private let reportOwner = ReportOwner()
    var reportOwnerToken: Int { reportOwner.token }

    deinit {
        // The runtime is process-wide and outlives the instance; touch it only if this instance ever asked for a report.
        if reportOwner.used { BridgeRuntime.shared.core.reports.releaseOwned(by: reportOwner.token) }
        // A40: the spans this instance started are cancelled with it, as Android does on destroy; another instance's are left.
        if reportOwner.spansUsed { BridgeRuntime.shared.core.spans.releaseOwned(by: reportOwner.token) }
    }

    /// Our own record of which events have JS listeners. Capacitor's listener storage is an
    /// unlocked NSMutableDictionary touched on its bridge queue, so nothing here reads it
    /// (hasListeners) or writes it (notifyListeners) from another thread.
    private let listeners = ListenerRegistry()
    private let fallbackQueue = DispatchQueue(label: "com.bugsee.capacitor.emit")

    /// The queue Capacitor runs plugin calls (and so addListener) on.
    private var emitQueue: DispatchQueue { (bridge as? CapacitorBridge)?.dispatchQueue ?? fallbackQueue }

    private func emit(_ event: String, _ data: [String: Any]) {
        emitQueue.async { [weak self] in self?.notifyListeners(event, data: data) }
    }

    /// Earliest hook Capacitor gives a plugin: register the wrapper BEFORE any launch.
    override public func load() {
        let runtime = BridgeRuntime.shared
        let reg = listeners
        runtime.attach(webView: { [weak self] in self?.bridge?.webView },
                       lifecycle: { [weak self] name, data, run in
                           // false = nobody is listening (yet): the forwarder buffers (A11)
                           guard let self = self, reg.has("lifecycle") else { return false }
                           self.emit("lifecycle", ["name": name, "data": data ?? NSNull(), "run": run])
                           return true
                       },
                       dataRequest: { [weak self] event in self?.emit("dataRequest", event.fields) },
                       hasDataRequestListener: { reg.has("dataRequest") },
                       pageChanged: { [weak self] page in
                           guard let self = self, reg.has("pageChanged") else { return }
                           self.emit("pageChanged", ["page": page])
                       })
        runtime.state.reportHandlers.setEmitter { [weak self] handle, phase, reportId, type, deadlineMs in
            // false = nobody is listening: the SDK's callback is completed with the report stripped
            guard let self = self, reg.has("reportHandler") else { return false }
            self.emit("reportHandler", ["handle": handle, "phase": phase, "reportId": reportId, "type": type, "deadlineMs": deadlineMs])
            return true
        }
        runtime.registerEarly()
    }

    /// The first `lifecycle` listener drains the native buffer, in order (A11).
    @objc override public func addListener(_ call: CAPPluginCall) {
        super.addListener(call)
        guard let name = call.getString("eventName") else { return }
        listeners.add(name, id: call.callbackId)
        if name == "lifecycle" { BridgeRuntime.shared.state.lifecycle.listenerAttached() }
    }

    @objc override public func removeListener(_ call: CAPPluginCall) {
        super.removeListener(call)
        if let name = call.getString("eventName"), let id = call.getString("callbackId") { listeners.remove(name, id: id) }
    }

    @objc override public func removeAllListeners(_ call: CAPPluginCall) {
        super.removeAllListeners(call)
        listeners.removeAll()
    }

    /// Static and not weak: a promise must settle even if the plugin instance goes away.
    private static func finish(_ call: CAPPluginCall, _ result: BridgeResult) {
        switch result {
        case .success(let data): call.resolve(data)
        case .failure(let failure): call.reject(failure.code, failure.code)
        }
    }

    private func finish(_ call: CAPPluginCall, _ result: BridgeResult) { Self.finish(call, result) }

    @objc func setWrapperInfo(_ call: CAPPluginCall) {
        finish(call, core.setWrapperInfo(json: call.getString("json")))
    }

    @objc func launch(_ call: CAPPluginCall) {
        core.launch(token: call.getString("token"), optionsJson: call.getString("optionsJson")) { r in Self.finish(call, r) }
    }

    @objc func stop(_ call: CAPPluginCall) {
        core.stop { r in Self.finish(call, r) }
    }

    @objc func deleteCollectedDataOnDevice(_ call: CAPPluginCall) {
        core.deleteCollectedData(includingIntermediate: call.getValue("includingIntermediate"),
                                 includingBundles: call.getValue("includingBundles")) { r in Self.finish(call, r) }
    }

    @objc func setUserIdentifier(_ call: CAPPluginCall) {
        finish(call, core.setUserIdentifier(identifier: call.getValue("identifier")))
    }

    @objc func getUserIdentifier(_ call: CAPPluginCall) {
        finish(call, core.getUserIdentifier())
    }

    @objc func clearUserIdentifier(_ call: CAPPluginCall) {
        finish(call, core.clearUserIdentifier())
    }

    @objc func setAttribute(_ call: CAPPluginCall) {
        finish(call, core.setAttribute(name: call.getValue("name"), json: call.getValue("json")))
    }

    @objc func getAttribute(_ call: CAPPluginCall) {
        finish(call, core.getAttribute(name: call.getValue("name")))
    }

    @objc func getAllAttributes(_ call: CAPPluginCall) {
        finish(call, core.getAllAttributes())
    }

    @objc func getLaunchOptions(_ call: CAPPluginCall) {
        finish(call, core.getLaunchOptions())
    }

    @objc func getHostLaunchOptions(_ call: CAPPluginCall) {
        finish(call, core.getHostLaunchOptions())
    }

    @objc func getBuildTokenFingerprint(_ call: CAPPluginCall) {
        finish(call, core.getBuildTokenFingerprint())
    }

    @objc func clearAttribute(_ call: CAPPluginCall) {
        finish(call, core.clearAttribute(name: call.getValue("name")))
    }

    @objc func clearAllAttributes(_ call: CAPPluginCall) {
        finish(call, core.clearAllAttributes())
    }

    @objc func event(_ call: CAPPluginCall) {
        finish(call, core.event(name: call.getValue("name"), paramsJson: call.getValue("paramsJson")))
    }

    @objc func trace(_ call: CAPPluginCall) {
        finish(call, core.trace(name: call.getValue("name"), json: call.getValue("json")))
    }

    @objc func startBlackout(_ call: CAPPluginCall) {
        core.startBlackout { r in Self.finish(call, r) }
    }

    @objc func endBlackout(_ call: CAPPluginCall) {
        core.endBlackout { r in Self.finish(call, r) }
    }

    @objc func isBlackout(_ call: CAPPluginCall) {
        core.isBlackout { r in Self.finish(call, r) }
    }

    @objc func captureViewHierarchy(_ call: CAPPluginCall) {
        core.captureViewHierarchy { r in Self.finish(call, r) }
    }

    @objc func setAppearance(_ call: CAPPluginCall) {
        core.setAppearance(json: call.getValue("json")) { r in Self.finish(call, r) }
    }

    @objc func getAppearance(_ call: CAPPluginCall) {
        core.getAppearance { r in Self.finish(call, r) }
    }

    @objc func logException(_ call: CAPPluginCall) {
        finish(call, core.logException(json: call.getValue("json")))
    }

    @objc func logUnhandledException(_ call: CAPPluginCall) {
        finish(call, core.logUnhandledException(json: call.getValue("json")))
    }

    @objc func testNativeCrash(_ call: CAPPluginCall) {
        finish(call, core.testNativeCrash())
    }

    @objc func upload(_ call: CAPPluginCall) {
        core.upload(summary: call.getValue("summary"), description: call.getValue("description"), severity: call.getValue("severity"),
                    labelsJson: call.getValue("labelsJson"), videoIncluded: call.getValue("videoIncluded")) { r in Self.finish(call, r) }
    }

    @objc func showReportDialog(_ call: CAPPluginCall) {
        core.showReportDialog(summary: call.getValue("summary"), description: call.getValue("description"), severity: call.getValue("severity"),
                              labelsJson: call.getValue("labelsJson")) { r in Self.finish(call, r) }
    }

    @objc func notify(_ call: CAPPluginCall) {
        core.notify(title: call.getValue("title"), body: call.getValue("body"), severity: call.getValue("severity"),
                    fieldsJson: call.getValue("fieldsJson"), urgent: call.getValue("urgent")) { r in Self.finish(call, r) }
    }

    @objc func createReport(_ call: CAPPluginCall) {
        core.reports.create(owner: reportOwner.claim(), timeToLiveMs: call.getValue("timeToLiveMs")) { r in Self.finish(call, r) }
    }

    @objc func setReportHandler(_ call: CAPPluginCall) {
        finish(call, core.setReportHandler(before: call.getValue("before"), after: call.getValue("after")))
    }

    @objc func completeReportHandler(_ call: CAPPluginCall) {
        finish(call, core.completeReportHandler(handle: call.getValue("handle"), failed: call.getValue("failed")))
    }

    @objc func readReport(_ call: CAPPluginCall) {
        finish(call, core.reports.read(handle: call.getValue("handle")))
    }

    @objc func updateReport(_ call: CAPPluginCall) {
        finish(call, core.reports.update(handle: call.getValue("handle"), json: call.getValue("json")))
    }

    @objc func addAttachment(_ call: CAPPluginCall) {
        finish(call, core.reports.addAttachment(handle: call.getValue("handle"), name: call.getValue("name"), data: call.getValue("data"),
                                                path: call.getValue("path")))
    }

    @objc func uploadReport(_ call: CAPPluginCall) {
        core.reports.upload(handle: call.getValue("handle")) { r in Self.finish(call, r) }
    }

    @objc func discardReport(_ call: CAPPluginCall) {
        finish(call, core.reports.discard(handle: call.getValue("handle")))
    }

    @objc func startTransaction(_ call: CAPPluginCall) {
        core.spans.startTransaction(name: call.getValue("name"), operation: call.getValue("operation"),
                                    attributesJson: call.getValue("attributesJson"),
                                    owner: reportOwner.claimSpans()) { r in Self.finish(call, r) }
    }

    @objc func startChildSpan(_ call: CAPPluginCall) {
        core.spans.startChild(handle: call.getValue("handle"), operation: call.getValue("operation"),
                              description: call.getValue("description")) { r in Self.finish(call, r) }
    }

    @objc func updateSpan(_ call: CAPPluginCall) {
        core.spans.update(handle: call.getValue("handle"), json: call.getValue("json")) { r in Self.finish(call, r) }
    }

    @objc func finishSpan(_ call: CAPPluginCall) {
        core.spans.finish(handle: call.getValue("handle"), status: call.getValue("status")) { r in Self.finish(call, r) }
    }

    @objc func channelLog(_ call: CAPPluginCall) {
        finish(call, core.channelLog(tag: call.getString("tag"), message: call.getString("message"),
                                     level: Self.int(call, "level"), source: Self.int(call, "source"),
                                     timestamp: Self.int(call, "timestamp")))
    }

    @objc func channelNetworkEvent(_ call: CAPPluginCall) {
        finish(call, core.channelNetworkEvent(json: call.getString("json")))
    }

    @objc func channelBreadcrumb(_ call: CAPPluginCall) {
        // a `requiresFiltering` field is tolerated and ignored (A3)
        finish(call, core.channelBreadcrumb(json: call.getString("json")))
    }

    @objc func channelNow(_ call: CAPPluginCall) {
        finish(call, core.channelNow())
    }

    @objc func dataReply(_ call: CAPPluginCall) {
        finish(call, core.dataReply(id: call.getString("id"), hasPayload: call.getBool("hasPayload"), payload: call.getString("payload")))
    }

    @objc func publishSecureRectangles(_ call: CAPPluginCall) {
        finish(call, core.publishSecureRectangles(json: call.getString("json")))
    }

    @objc func releaseSecureSurface(_ call: CAPPluginCall) {
        finish(call, core.releaseSecureSurface(surface: call.getString("surface"), page: call.options["page"]))
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        finish(call, core.getStatus())
    }

    /// iOS has no startup hold: nothing to release.
    @objc func wrapperReady(_ call: CAPPluginCall) {
        call.resolve()
    }

    /// An integral JSON number (the bridge may deliver it as Int or Double); nil when absent.
    private static func int(_ call: CAPPluginCall, _ key: String) -> Int64? {
        guard let raw = call.options[key], !(raw is NSNull), !JSONPayload.isBool(raw), let n = raw as? NSNumber else { return nil }
        let d = n.doubleValue
        guard d.isFinite, d == d.rounded(), abs(d) < 9.0e18 else { return nil }
        return Int64(d)
    }
}

/// Process-wide singleton: registration, the channel, rectangles and pending data requests must
/// survive Capacitor re-creating the plugin instance.
final class BridgeRuntime {
    static let shared = BridgeRuntime()

    private let webViewBox = WeakWebViewBox()
    let state: BridgeState
    let core: BridgeCore
    private let sampler: WebViewSampler

    /// The production state. A41: the web view is placed from a fresh main-thread sample of `source` (a request from another thread is
    /// answered nil). A separate function so a test can build it over a fake source.
    static func makeState(registrar: WrapperRegistrar, source: SurfaceGeometrySource) -> BridgeState {
        BridgeState(registrar: registrar, rectangleSource: source, dataRequests: DataRequestBroker.placed(by: source),
                    reportHandlerMarker: DefaultsReportHandlerMarker(), nativeFacts: CapacitorNativeVersion.fromCapacitorBundle(Bundle(for: CAPPlugin.self)))
    }

    private init() {
        let box = webViewBox
        var stateRef: BridgeState?
        let sampler = WebViewSampler(webView: { box.resolve() }, onPageStart: { stateRef?.pageStarted() })
        let st = Self.makeState(registrar: RealRegistrar(), source: sampler)
        stateRef = st
        state = st
        self.sampler = sampler
        core = BridgeCore(state: st, driver: RealDriver(), breadcrumbs: RealBreadcrumbFactory())
    }

    func attach(webView: @escaping () -> WKWebView?, lifecycle: @escaping (String, String?, Int) -> Bool,
                dataRequest: @escaping (DataRequestEvent) -> Void, hasDataRequestListener: @escaping () -> Bool,
                pageChanged: @escaping (Int) -> Void) {
        webViewBox.set(webView)
        state.lifecycle.setEmitter(lifecycle)
        state.dataRequests.setEmitter(dataRequest, hasListener: hasDataRequestListener)
        state.setPageEmitter(pageChanged)
        sampler.bind()   // the page-start hook only; the per-turn observer is lazy (setActive)
    }

    func registerEarly() {
        state.registry.registerEarly(state: state)
    }
}

/// Stale ids across a reload (decision: NOT purged at page commit). Capacitor keeps the old
/// page's callback objects, and so does this registry, until the page removes them (it never
/// does after a reload). The visible effect is that a `dataRequest` right after a reload can wait
/// its 450 ms deadline for a dead listener instead of being answered nil at once: bounded, and
/// fail-safe (the SDK gets nil either way). On iOS a purge at commit WOULD usually be ordered
/// correctly (the document-start message is posted before any call from the new document), but
/// WebKit documents no ordering between two script message handlers, A21 says no listener purge,
/// and a wrongly purged NEW listener would silently lose lifecycle/pageChanged events, which is
/// a worse failure than a 450 ms wait.
///
/// Which events have a JS listener, thread-safe. Tracked by CALLBACK ID: a duplicate or unknown
/// removeListener must not decrement someone else's listener.
final class ListenerRegistry {
    private let lock = NSLock()
    private var ids: [String: Set<String>] = [:]
    func add(_ name: String, id: String) { lock.lock(); ids[name, default: []].insert(id); lock.unlock() }
    func remove(_ name: String, id: String) {
        lock.lock(); defer { lock.unlock() }
        guard var set = ids[name], set.remove(id) != nil else { return }
        ids[name] = set.isEmpty ? nil : set
    }
    func removeAll() { lock.lock(); ids.removeAll(); lock.unlock() }
    func has(_ name: String) -> Bool { lock.lock(); defer { lock.unlock() }; return ids[name] != nil }
}

final class WeakWebViewBox {
    private let lock = NSLock()
    private var provider: (() -> WKWebView?)?
    func set(_ provider: @escaping () -> WKWebView?) {
        lock.lock(); self.provider = provider; lock.unlock()
    }
    func resolve() -> WKWebView? {
        lock.lock(); let p = provider; lock.unlock()
        return p?()
    }
}

/// A plugin instance's identity for the created report (A37) it asks for and the spans (A40) it starts: a number never reused in the process (an object address could be).
final class ReportOwner {
    private static let lock = NSLock()
    private static var last = 0
    let token: Int
    private let flag = NSLock()
    private var asked = false

    init() {
        Self.lock.lock(); defer { Self.lock.unlock() }
        Self.last += 1
        token = Self.last
    }

    /// Whether this instance ever asked for a report.
    var used: Bool { flag.lock(); defer { flag.unlock() }; return asked }

    private var askedSpans = false

    /// Whether this instance ever started a span.
    var spansUsed: Bool { flag.lock(); defer { flag.unlock() }; return askedSpans }

    /// The token, recording that the instance started a span (A40).
    func claimSpans() -> Int { flag.lock(); askedSpans = true; flag.unlock(); return token }

    /// The token, recording that the instance asked for a report.
    func claim() -> Int { flag.lock(); asked = true; flag.unlock(); return token }
}
