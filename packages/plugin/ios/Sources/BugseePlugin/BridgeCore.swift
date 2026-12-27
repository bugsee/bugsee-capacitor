// Every bridge operation, free of Capacitor types so it can be unit-tested with fakes.
//
// Wire schemas (bridge contract A2, A3, A4, A8, A21): channelNetworkEvent is parsed by
// NetworkWire; channelBreadcrumb is { category, message, type, level, timestamp?, data? };
// channelLog level/source are the SDKs' raw values (level 1..5); publishSecureRectangles is
// { surface, page, dpr, viewportScale, rects, display? } and rejects any other field.
import Foundation
import Bugsee
import Bugsee.SPI

/// Everything shared by the adapter and the bridge calls. One per process in production; tests
/// build their own with fakes.
/// The page generation (A21): starts at 1, +1 on every page start (commit of the new document) and
/// renderer loss.
final class PageGeneration {
    private let lock = NSLock()
    private var value = 1
    var current: Int { lock.lock(); defer { lock.unlock() }; return value }
    func bump() -> Int { lock.lock(); defer { lock.unlock() }; value += 1; return value }
}

final class BridgeState {
    private let emitLock = NSLock()
    private var pageEmitter: ((Int) -> Void)?
    let page: PageGeneration
    let channel = ChannelHolder()
    let dataRequests: DataRequestBroker
    let lifecycle = LifecycleForwarder()
    let rectangles: SecureRectangleStore
    private(set) var registry: WrapperRegistry!
    /// The one created report (A37) this process may hold; it lives here so a re-created plugin cannot start a second.
    let createdReports = CreatedReports()
    /// The open spans (A40) this process holds; here for the same reason.
    let spanHandles = SpanHandles()
    /// The app's JS report handler (A52); here so a re-created plugin cannot lose a delivery in flight.
    let reportHandlers: ReportHandlerPipeline
    /// Run after every page start (A37: the page that held a handle is gone).
    private var onPageStarted: (() -> Void)?

    func setPageEmitter(_ e: ((Int) -> Void)?) { emitLock.lock(); pageEmitter = e; emitLock.unlock() }
    func setPageStartHook(_ hook: (() -> Void)?) { emitLock.lock(); onPageStarted = hook; emitLock.unlock() }

    /// A26: tell the CURRENT page its token (through the same listener-gated emitter as a page
    /// start), without bumping anything.
    func notifyCurrentPage() {
        emitLock.lock(); let e = pageEmitter; emitLock.unlock()
        e?(page.current)
    }

    /// Page start / renderer loss (A21, A22): bump, drop the old page's lanes, tell JS.
    func pageStarted() {
        let n = rectangles.pageStarted()
        reportHandlers.pageStarted()   // A52: the old page's JS can no longer answer
        emitLock.lock(); let e = pageEmitter; let hook = onPageStarted; emitLock.unlock()
        hook?()
        e?(n)
    }

    init(registrar: WrapperRegistrar, rectangleSource: SurfaceGeometrySource?, dataRequests: DataRequestBroker,
         reportHandlerMarker: ReportHandlerMarker = NoReportHandlerMarker(),
         reportHandlerScheduler: @escaping CreatedReports.Scheduler = CreatedReports.realScheduler,
         nativeFacts: [String: String] = [:]) {
        self.dataRequests = dataRequests
        let generation = PageGeneration()
        self.page = generation
        dataRequests.setPageSource { generation.current }
        self.reportHandlers = ReportHandlerPipeline(state: ReportHandlerState(marker: reportHandlerMarker), page: { generation.current },
                                                    scheduler: reportHandlerScheduler)
        self.rectangles = SecureRectangleStore(source: rectangleSource, generation: generation)
        self.registry = WrapperRegistry(registrar: registrar, nativeFacts: nativeFacts)
        let store = self.rectangles
        self.lifecycle.onRunning = { running in store.setSDKStopped(!running) }
    }
}

final class BridgeCore {
    let state: BridgeState
    private let driver: SDKDriver
    private let breadcrumbs: BreadcrumbFactory
    private let stopDeadline: TimeInterval
    /// The development endpoint of a debug build (A44).
    private let endpointSource: DebugEndpoint.Source
    /// The build token fingerprint recorded in the app (A48).
    private let fingerprintSource: BuildTokenFingerprint.Source
    /// Created reports (A37).
    let reports: CreatedReportOps
    /// Performance spans (A40).
    let spans: SpanOps

    init(state: BridgeState, driver: SDKDriver, breadcrumbs: BreadcrumbFactory,
         stopDeadline: TimeInterval = WrapperConstants.stopSafetyDeadline,
         scheduler: @escaping CreatedReports.Scheduler = CreatedReports.realScheduler,
         endpointSource: @escaping DebugEndpoint.Source = { try DebugEndpoint.fromMainBundle() },
         fingerprintSource: @escaping BuildTokenFingerprint.Source = BuildTokenFingerprint.fromMainBundle) {
        self.endpointSource = endpointSource
        self.fingerprintSource = fingerprintSource
        self.state = state
        self.driver = driver
        self.breadcrumbs = breadcrumbs
        self.stopDeadline = stopDeadline
        let reports = CreatedReportOps(registry: state.createdReports, driver: driver, scheduler: scheduler, handlers: state.reportHandlers)
        self.reports = reports
        let spans = SpanOps(table: state.spanHandles, driver: driver)
        self.spans = spans
        // A37: a page reload drops the report the old page held. A40: it cancels the open spans.
        state.setPageStartHook { reports.release(); spans.release() }
    }

    // MARK: threading

    /// Inline when already on main; otherwise an ASYNCHRONOUS hop. Never dispatch_sync onto main
    /// from the bridge queue: a synchronous hop can deadlock if the main thread ever waits on that queue.
    static func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    // MARK: identity

    func setWrapperInfo(json: String?) -> BridgeResult {
        let op = "setWrapperInfo"
        guard let dict = try? JSONPayload.object(json) else { return .failure(.invalid(op)) }
        func fact(_ key: String) -> String {
            if let s = JSONPayload.string(dict, key), !s.isEmpty { return s }
            return WrapperConstants.unknownFact
        }
        var context: [String: String] = [:]
        if let raw = JSONPayload.value(dict, "context") {
            guard let obj = raw as? [String: Any] else { return .failure(.invalid(op)) }
            // Non-string values are dropped, not stringified.
            for (k, v) in obj { if let s = v as? String { context[k] = s } }
        }
        // type and version are NATIVE constants; any JS value is ignored (A12).
        state.registry.replace(identity: WrapperIdentity(type: WrapperConstants.wrapperType, version: WrapperConstants.wrapperVersion,
                                                         build: fact("build"), context: context), state: state)
        return .success([:])
    }

    // MARK: status (A1)

    func getStatus() -> BridgeResult {
        let snapshot = state.lifecycle.currentStatusAndRun
        return .success(["status": snapshot.status, "page": NSNumber(value: state.page.current), "run": NSNumber(value: snapshot.run)])
    }

    // MARK: SDK lifecycle

    /// Validates, then hops to main; `completion` runs inside the hop.
    /// A launch may complete after `launch` returns; lifecycle events, not the promise, say
    /// whether the SDK is running.
    func launch(token: String?, optionsJson: String?, completion: @escaping (BridgeResult) -> Void) {
        let op = "launch"
        guard let token = token, !token.isEmpty, let dict = try? JSONPayload.object(optionsJson) else {
            completion(.failure(.invalid(op))); return
        }
        // The crash-signals mask is optional: left out (or null), nothing is sent for it and the SDK applies its own default. One that is given must be
        // an integral number inside the 32-bit range, as on Android (a fraction, a number outside the range, a Boolean or a text rejects the launch).
        var crashSignals: Int32?
        if JSONPayload.value(dict, WrapperConstants.crashSignalsOption) != nil {
            guard let d = JSONPayload.number(dict, WrapperConstants.crashSignalsOption), let mask = Int32(exactly: d) else {
                completion(.failure(.invalid(op))); return
            }
            crashSignals = mask
        }
        var options: [String: Any] = [:]
        for (key, value) in dict {
            // Internal SDK keys (any key containing `$$`) must never come from customer input:
            // anything outside the generated allow-list of public options rejects the whole launch (same as Android).
            guard key.hasPrefix(WrapperConstants.optionPrefix), !key.contains("$$"), GeneratedOptions.keys.contains(key) else { completion(.failure(.invalid(op))); return }
            if value is NSNull { continue }
            options[key] = value
        }
        if let mask = crashSignals { options[WrapperConstants.crashSignalsOption] = NSNumber(value: mask) }
        // A44: a debug build of the host app may carry a development endpoint; a bad one refuses the launch (invalid), and so does one that cannot be read (unavailable).
        do {
            if let endpoint = try endpointSource() { options[DebugEndpoint.optionKey] = endpoint }
        } catch is DebugEndpoint.Invalid {
            completion(.failure(.invalid(op))); return
        } catch {
            // Fail closed: whether an override is configured is unknown (an unreadable Info.plist), so nothing may go to the default backend.
            completion(.failure(.unavailable(op))); return
        }
        state.reportHandlers.jsLaunch()   // A52: a handler the page did not set before this launch is not wanted
        let identity = state.registry.currentIdentity ?? .initial
        // Identify the wrapper in the launch options.
        options[WrapperConstants.launchWrapperInfoKey] = [
            "type": WrapperConstants.wrapperType,
            "version": identity.version,
            "build": identity.build,
        ]
        let driver = self.driver
        Self.onMain {
            // A synchronous refusal by the SDK is a failure; a deferred or later outcome cannot be.
            completion(driver.launch(token: token, options: options) ? .success([:]) : .failure(.failed(op)))
        }
    }

    func stop(completion finish: @escaping (BridgeResult) -> Void) {
        // A37: a created report does not outlive the SDK run it came from, whether or not the stop succeeds. A report created while the
        // stop is still running (JS sends calls until the stop answers) is released when it answers.
        // A40: open spans are cancelled the same way, with the same stop numbering.
        let reports = self.reports
        let spans = self.spans
        let stopSeq = reports.beginStop()
        let spanStop = spans.beginStop()
        let completion: (BridgeResult) -> Void = { result in
            reports.releaseAfterStop(stopSeq)
            spans.releaseAfterStop(spanStop)
            finish(result)
        }
        let driver = self.driver
        let stopDeadline = self.stopDeadline
        // The deadline runs from the CALL, not from the main-thread hop: a stop whose completion
        // never arrives, or whose hop waits on a busy main thread, must not hang the caller's promise.
        let once = Once()
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + stopDeadline) {
            if once.claim() { completion(.failure(.failed("stop"))) }
        }
        let released = Once()
        Self.onMain {
            driver.stop {
                // also for a stop that finishes after its deadline answered: the SDK run is over (once: a repeated completion releases nothing)
                if released.claim() { reports.releaseAfterStop(stopSeq); spans.releaseAfterStop(spanStop) }
                if once.claim() { completion(.success([:])) }
            }
        }
    }

    /// Both flags must be real booleans. `true` from the SDK is success; anything else (SDK still running, a bundle in use) is failed.
    /// The completion arrives on main; a completion that never arrives fails after the same safety deadline as `stop`.
    func deleteCollectedData(includingIntermediate: Any?, includingBundles: Any?, completion: @escaping (BridgeResult) -> Void) {
        let op = "deleteCollectedData"
        guard let a = includingIntermediate, JSONPayload.isBool(a), let intermediate = (a as? NSNumber)?.boolValue,
              let b = includingBundles, JSONPayload.isBool(b), let bundles = (b as? NSNumber)?.boolValue else {
            completion(.failure(.invalid(op))); return
        }
        let driver = self.driver
        let deadline = self.stopDeadline
        Self.onMain {
            let once = Once()
            driver.deleteCollectedData(includingIntermediate: intermediate, includingBundles: bundles) { deleted in
                if once.claim() { completion(deleted ? .success([:]) : .failure(.failed(op))) }
            }
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + deadline) {
                if once.claim() { completion(.failure(.failed(op))) }
            }
        }
    }

    // MARK: data calls (A29): direct SDK calls, answered once by returning

    func setUserIdentifier(identifier: Any?) -> BridgeResult {
        guard let id = identifier as? String, !id.isEmpty else { return .failure(.invalid("setUserIdentifier")) }
        driver.setUserIdentifier(id)
        return .success([:])
    }

    func getUserIdentifier() -> BridgeResult {
        .success(["identifier": driver.getUserIdentifier() ?? NSNull()])
    }

    func clearUserIdentifier() -> BridgeResult {
        driver.clearUserIdentifier()
        return .success([:])
    }

    private static func name(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty else { return nil }
        return s
    }

    func setAttribute(name: Any?, json: Any?) -> BridgeResult {
        let op = "setAttribute"
        guard let n = Self.name(name), let value = JSONPayload.scalar(text: json) else { return .failure(.invalid(op)) }
        let previous = driver.getAttribute(n)
        guard driver.setAttribute(n, value: value) else { return .failure(.failed(op)) }
        // The SDK answers YES even when it drops a value for size, and on a total-size overflow it also removes the
        // key it was overwriting: read the value back, and put the previous one back when this write was not kept.
        let stored = driver.getAttribute(n)
        if Self.kept(value, stored) { return .success([:]) }
        if let previous = previous, !Self.kept(previous, stored) { _ = driver.setAttribute(n, value: previous) }
        return .failure(.failed(op))
    }

    /// Whether `stored` (as the SDK reads it back) is the scalar that was written: a string, a boolean, an integer or a
    /// double, each of its own kind (a boolean is never an integer).
    static func kept(_ sent: Any, _ stored: Any?) -> Bool {
        guard let stored = stored, let normalized = JSONPayload.scalar(value: stored) else { return false }
        switch (sent, normalized) {
        case let (a as String, b as String): return a.utf8.elementsEqual(b.utf8)   // exact characters, not canonical equivalence
        case let (a as Bool, b as Bool): return a == b
        case let (a as Int64, b as Int64): return a == b
        case let (a as Double, b as Double): return a == b
        default: return false
        }
    }

    func getAttribute(name: Any?) -> BridgeResult {
        guard let n = Self.name(name) else { return .failure(.invalid("getAttribute")) }
        return .success(["json": JSONPayload.scalarText(of: driver.getAttribute(n)) ?? NSNull()])
    }

    /// Scalar attributes only; a non-scalar SDK value is left out.
    func getAllAttributes() -> BridgeResult {
        var members: [String] = []
        for (key, value) in (driver.getAllAttributes() ?? [:]).sorted(by: { $0.key < $1.key }) {
            guard let k = JSONPayload.text(of: key), let v = JSONPayload.scalarText(of: value) else { continue }
            members.append("\(k):\(v)")
        }
        return .success(["json": "{" + members.joined(separator: ",") + "}"])
    }

    // MARK: launch options (A42)

    /// The options in effect as one JSON object text (internal keys left out, see `ReportedOptions`).
    func getLaunchOptions() -> BridgeResult { optionsResult(driver.getLaunchOptions()) }

    /// Only the options the app passed, as one JSON object text.
    func getHostLaunchOptions() -> BridgeResult { optionsResult(driver.getHostLaunchOptions()) }

    // MARK: build token fingerprint (A48)

    /// What the build recorded in the app: 16 hex characters, or the empty string. No record is not a failure.
    func getBuildTokenFingerprint() -> BridgeResult {
        .success(["fingerprint": BuildTokenFingerprint.parse(fingerprintSource())])
    }

    private func optionsResult(_ options: [String: Any]) -> BridgeResult {
        .success(["json": ReportedOptions.objectText(options)])
    }

    func clearAttribute(name: Any?) -> BridgeResult {
        let op = "clearAttribute"
        guard let n = Self.name(name) else { return .failure(.invalid(op)) }
        return driver.clearAttribute(n) ? .success([:]) : .failure(.failed(op))
    }

    func clearAllAttributes() -> BridgeResult {
        driver.clearAllAttributes() ? .success([:]) : .failure(.failed("clearAllAttributes"))
    }

    /// `paramsJson` must be present: JSON null (no parameters) or the text of a flat object of scalars.
    func event(name: Any?, paramsJson: Any?) -> BridgeResult {
        let op = "event"
        guard let n = Self.name(name), let raw = paramsJson else { return .failure(.invalid(op)) }
        var params: [String: Any]?
        if !(raw is NSNull) {
            guard let text = raw as? String, let parsed = JSONPayload.scalarObject(text: text) else { return .failure(.invalid(op)) }
            params = parsed
        }
        driver.event(n, params: params)
        return .success([:])
    }

    func trace(name: Any?, json: Any?) -> BridgeResult {
        guard let n = Self.name(name), let value = JSONPayload.scalar(text: json) else { return .failure(.invalid("trace")) }
        driver.trace(n, value: value)
        return .success([:])
    }

    // MARK: blackout (A34)

    /// The SDK's blackout calls cannot fail, so these always resolve. Each runs on main, in call order with `launch` and `stop`
    /// (a `startBlackout` made before `launch` must reach the SDK before the launch does). `completion` runs inside the hop.
    /// The SDK itself ends a blackout when a launched SDK stops; the wrapper adds nothing to `stop`.
    func startBlackout(completion: @escaping (BridgeResult) -> Void) {
        let driver = self.driver
        Self.onMain { driver.startBlackout(); completion(.success([:])) }
    }

    func endBlackout(completion: @escaping (BridgeResult) -> Void) {
        let driver = self.driver
        Self.onMain { driver.endBlackout(); completion(.success([:])) }
    }

    func isBlackout(completion: @escaping (BridgeResult) -> Void) {
        let driver = self.driver
        Self.onMain { completion(.success(["blackout": driver.isBlackout()])) }
    }

    // MARK: view hierarchy (A41)

    /// The SDK's public `captureViewHierarchy` has no failure to report, so this
    /// always resolves. It runs on main like the blackout calls, so it is ordered with `launch` and `stop`. `completion` runs inside the hop.
    func captureViewHierarchy(completion: @escaping (BridgeResult) -> Void) {
        let driver = self.driver
        Self.onMain { driver.captureViewHierarchy(); completion(.success([:])) }
    }

    // MARK: report colors (A49)

    /// `json` is an object text of camelCase names to `#rrggbbaa`. All of it is checked first (an unknown name, another color form, a non-string or any
    /// other text is `invalid` and sets nothing). The names with a `BugseeTheme` property are then set on main, the Android-only ones are skipped, and the answer is the skipped
    /// names as an array text. The theme cannot refuse a set, so there is no failure after the check. `completion` runs inside the main hop.
    func setAppearance(json: Any?, completion: @escaping (BridgeResult) -> Void) {
        let op = "setAppearance"
        guard let object = try? JSONPayload.object(json as? String) else { return completion(.failure(.invalid(op))) }
        var colors: [(ReportColorName, ReportColor)] = []
        var skipped: [String] = []
        for name in ReportColorName.allCases {
            guard let raw = object[name.rawValue] else { continue }
            guard let color = ReportColor.parse(raw) else { return completion(.failure(.invalid(op))) }
            if name.isAndroidOnly { skipped.append(name.rawValue) } else { colors.append((name, color)) }
        }
        let known = Set(ReportColorName.allCases.map { $0.rawValue })
        if object.keys.contains(where: { !known.contains($0) }) { return completion(.failure(.invalid(op))) }
        let driver = self.driver
        let skippedText = "[" + skipped.map { "\"\($0)\"" }.joined(separator: ",") + "]"
        if colors.isEmpty { return completion(.success(["json": skippedText])) }
        Self.onMain {
            for (name, color) in colors { driver.setReportColor(name, color) }
            completion(.success(["json": skippedText]))
        }
    }

    /// An object text of the names the theme holds a color for. Read on main; `completion` runs inside the hop.
    func getAppearance(completion: @escaping (BridgeResult) -> Void) {
        let driver = self.driver
        Self.onMain {
            var members: [String] = []
            for name in ReportColorName.allCases where !name.isAndroidOnly {
                if let color = driver.reportColor(name) { members.append("\"\(name.rawValue)\":\"\(color.text)\"") }
            }
            completion(.success(["json": "{" + members.joined(separator: ",") + "}"]))
        }
    }

    // MARK: errors (A30, A43)

    /// The marker the backend will route JavaScript exceptions on. Never change it.
    static let exceptionMarker = "CapacitorWebException"
    /// Frames in the whole document, the cause chain included, and the causes followed below the root.
    static let maxFrames = 64
    static let maxCauseDepth = 4
    /// The longest document text accepted, in UTF-16 units.
    static let maxDocument = 256 * 1024

    private struct ErrorReport {
        let document: String
        let options: [String: Any]?
    }

    /// One node of the document (the root or a cause). `budget` counts the frames still allowed.
    private static func validNode(_ node: [String: Any], depth: Int, budget: inout Int) -> Bool {
        guard let name = JSONPayload.string(node, "name"), !name.isEmpty,
              JSONPayload.string(node, "message") != nil,
              let frames = node["frames"] as? [Any] else { return false }
        budget -= frames.count
        if budget < 0 { return false }
        for entry in frames {
            guard let f = entry as? [String: Any],
                  JSONPayload.string(f, "function") != nil, JSONPayload.string(f, "file") != nil,
                  Self.int32(f, "line") != nil, Self.int32(f, "column") != nil else { return false }
            if f["debug_id"] != nil, JSONPayload.string(f, "debug_id") == nil { return false }
        }
        guard let cause = node["cause"] else { return true }
        guard let next = cause as? [String: Any], depth < maxCauseDepth else { return false }
        return validNode(next, depth: depth + 1, budget: &budget)
    }

    /// Whether the text is the A43 document: a node plus a non-empty `signature` and optional `debug_ids`.
    private static func validDocument(_ text: String) -> Bool {
        guard text.utf16.count <= maxDocument, let doc = try? JSONPayload.object(text) else { return false }
        var budget = maxFrames
        guard validNode(doc, depth: 0, budget: &budget),
              let signature = JSONPayload.string(doc, "signature"), !signature.isEmpty else { return false }
        if let ids = doc["debug_ids"] {
            guard let map = ids as? [String: Any], map.values.allSatisfy({ $0 is String }) else { return false }
        }
        return true
    }

    /// nil = the payload is not the contract object.
    private static func errorReport(_ json: Any?) -> ErrorReport? {
        guard let text = json as? String, let obj = try? JSONPayload.object(text),
              let document = JSONPayload.string(obj, "document"), validDocument(document) else { return nil }
        var options: [String: Any] = [:]
        if let raw = JSONPayload.value(obj, "domain") {
            guard let domain = raw as? String else { return nil }
            if !domain.isEmpty { options["domain"] = domain }
        }
        if let raw = JSONPayload.value(obj, "skipFrames") {
            guard !JSONPayload.isBool(raw), raw is NSNumber, let skip = JSONPayload.number(obj, "skipFrames") else { return nil }
            if skip >= 0, skip == skip.rounded(), skip < 1.0e9 { options["skipFrames"] = NSNumber(value: Int(skip)) }
        }
        return ErrorReport(document: document, options: options.isEmpty ? nil : options)
    }

    /// An integral number inside the 32-bit range (as on Android), else nil. Never converts an unchecked Double.
    private static func int32(_ dict: [String: Any], _ key: String) -> Int32? {
        guard let d = JSONPayload.number(dict, key) else { return nil }
        return Int32(exactly: d)
    }

    func logException(json: Any?) -> BridgeResult {
        guard let report = Self.errorReport(json) else { return .failure(.invalid("logException")) }
        driver.logException(name: Self.exceptionMarker, reason: report.document, options: report.options)
        return .success([:])
    }

    /// The SDK's unhandled variant takes only a name and a reason; domain and skipped frames do not apply.
    func logUnhandledException(json: Any?) -> BridgeResult {
        guard let report = Self.errorReport(json) else { return .failure(.invalid("logUnhandledException")) }
        driver.logUnhandledException(name: Self.exceptionMarker, reason: report.document)
        return .success([:])
    }

    func testNativeCrash() -> BridgeResult {
        driver.testCrash()
        return .success([:])
    }

    // MARK: reports (A31): the SDK's report entry points run on main, and the call answers from inside the hop

    /// The shared fields of both report calls. `severity`: absent/NSNull or an integral number 1...5. `labelsJson`: absent/NSNull or
    /// the JSON text of an array of strings. nil = invalid.
    private static func reportFields(severity: Any?, labelsJson: Any?) -> (severity: Int?, labels: [String]?)? {
        var level: Int?
        if let raw = severity, !(raw is NSNull) {
            guard !JSONPayload.isBool(raw), let n = raw as? NSNumber else { return nil }
            let d = n.doubleValue
            guard d.isFinite, d == d.rounded(), d >= 1, d <= 5 else { return nil }
            level = Int(d)
        }
        var labels: [String]?
        if let raw = labelsJson, !(raw is NSNull) {
            guard let text = raw as? String, let data = text.data(using: .utf8),
                  let parsed = try? JSONSerialization.jsonObject(with: data, options: []) as? [Any] else { return nil }
            var list: [String] = []
            for item in parsed {
                guard let s = item as? String else { return nil }
                list.append(s)
            }
            labels = list
        }
        return (level, labels)
    }

    private static func optionalText(_ value: Any?) -> (ok: Bool, text: String?) {
        guard let v = value, !(v is NSNull) else { return (true, nil) }
        guard let s = v as? String else { return (false, nil) }
        return (true, s)
    }

    /// Files a report with no UI. `summary` and `description` are strings (empty is fine); `videoIncluded` a real boolean.
    func upload(summary: Any?, description: Any?, severity: Any?, labelsJson: Any?, videoIncluded: Any?,
                completion: @escaping (BridgeResult) -> Void) {
        let op = "upload"
        guard let summary = summary as? String, let description = description as? String,
              let flag = videoIncluded, JSONPayload.isBool(flag), let video = (flag as? NSNumber)?.boolValue,
              let fields = Self.reportFields(severity: severity, labelsJson: labelsJson) else {
            completion(.failure(.invalid(op))); return
        }
        let driver = self.driver
        Self.onMain {
            driver.upload(summary: summary, description: description, severity: fields.severity, labels: fields.labels, videoIncluded: video)
            completion(.success([:]))
        }
    }

    /// Opens the report dialog from the main thread; it answers once the SDK was asked, not when the user closes the dialog.
    func showReportDialog(summary: Any?, description: Any?, severity: Any?, labelsJson: Any?,
                          completion: @escaping (BridgeResult) -> Void) {
        let op = "showReportDialog"
        let s = Self.optionalText(summary), d = Self.optionalText(description)
        guard s.ok, d.ok, let fields = Self.reportFields(severity: severity, labelsJson: labelsJson) else {
            completion(.failure(.invalid(op))); return
        }
        let driver = self.driver
        Self.onMain {
            driver.showReportDialog(summary: s.text, description: d.text, severity: fields.severity, labels: fields.labels)
            completion(.success([:]))
        }
    }

    // MARK: notifications (A38)

    /// Relays a notification to the messaging integrations. `title` is a non-empty string, `body` absent/NSNull or a string, `severity`
    /// absent/NSNull or an integral number 1...5, `fieldsJson` absent/NSNull or the JSON text of an object whose values are all strings,
    /// `urgent` a real boolean. Whether a title is blank is the JS layer's check; native refuses only the empty one. Called on main.
    func notify(title: Any?, body: Any?, severity: Any?, fieldsJson: Any?, urgent: Any?,
                completion: @escaping (BridgeResult) -> Void) {
        let op = "notify"
        let text = Self.optionalText(body)
        var fields: [String: String]?
        var fieldsOk = true
        if let raw = fieldsJson, !(raw is NSNull) {
            if let json = raw as? String, let object = try? JSONPayload.object(json) {
                var rows: [String: String] = [:]
                for (key, value) in object {
                    guard let row = value as? String else { fieldsOk = false; break }
                    rows[key] = row
                }
                fields = rows
            } else {
                fieldsOk = false
            }
        }
        guard let title = title as? String, !title.isEmpty, text.ok, fieldsOk,
              let fixed = Self.reportFields(severity: severity, labelsJson: nil),
              let flag = urgent, JSONPayload.isBool(flag), let isUrgent = (flag as? NSNumber)?.boolValue else {
            completion(.failure(.invalid(op))); return
        }
        let driver = self.driver
        Self.onMain {
            driver.notify(title: title, body: text.text, severity: fixed.severity, fields: fields, urgent: isUrgent)
            completion(.success([:]))
        }
    }

    // MARK: channel: never hops; dropped silently by the SDK before launch / after stop

    func channelLog(tag: String?, message: String?, level: Int64?, source: Int64?, timestamp: Int64?) -> BridgeResult {
        let op = "channelLog"
        guard let message = message, let level = level, let sdkLevel = Self.logLevel(level) else {
            return .failure(.invalid(op))
        }
        guard let channel = state.channel.current else { return .success([:]) }
        let src = Self.logSource(source)
        let ts = timestamp ?? wrapperChannelTimestampNow
        if channel.responds(to: #selector(BGSWrapperChannel.log(tag:message:level:source:timestamp:))) {
            channel.log?(tag: tag, message: message, level: sdkLevel, source: src, timestamp: ts)
        } else {
            // Five-argument form missing in an older SDK: fall back to four.
            channel.log?(tag: tag, message: message, level: sdkLevel, source: src)
        }
        return .success([:])
    }

    func channelNow() -> BridgeResult {
        let op = "channelNow"
        guard let channel = state.channel.current,
              channel.responds(to: #selector(BGSWrapperChannel.currentTimeMillis)),
              let ms = channel.currentTimeMillis?() else { return .failure(.unavailable(op)) }
        return .success(["ms": NSNumber(value: ms)])
    }

    func channelNetworkEvent(json: String?) -> BridgeResult {
        let op = "channelNetworkEvent"
        guard let dict = try? JSONPayload.object(json), let parsed = NetworkWire.parse(dict) else {
            return .failure(.invalid(op))
        }
        // A stage or websocket event iOS has no slot for is accepted and not submitted (A2).
        guard let event = parsed else { return .success([:]) }
        guard let channel = state.channel.current else { return .success([:]) }
        // timestamp <= 0 or absent: the SDK stamps now (here: its own clock, read from the channel).
        if event.timestamp <= 0, channel.responds(to: #selector(BGSWrapperChannel.currentTimeMillis)),
           let now = channel.currentTimeMillis?() {
            event.timestamp = Double(now)
        }
        // Always requiresFiltering = true: the embedder's native filter still runs.
        channel.addNetworkEvent?(event, requiresFiltering: true)
        return .success([:])
    }

    /// `requiresFiltering` is NOT a parameter (A3): the field is only tolerated by the plugin so
    /// old callers parse; native always sends true.
    func channelBreadcrumb(json: String?) -> BridgeResult {
        let op = "channelBreadcrumb"
        guard let dict = try? JSONPayload.object(json),
              let category = JSONPayload.string(dict, "category"),
              let message = JSONPayload.string(dict, "message"),
              let type = JSONPayload.string(dict, "type"),
              let levelName = JSONPayload.string(dict, "level"),
              let level = BreadcrumbLevels.sdkLevel(forName: levelName) else { return .failure(.invalid(op)) }
        var data: [String: Any]?
        if let raw = JSONPayload.value(dict, "data") {
            guard let obj = raw as? [String: Any] else { return .failure(.invalid(op)) }
            data = obj.mapValues { $0 }
        }
        var timestamp: Double?
        if JSONPayload.value(dict, "timestamp") != nil {
            guard let t = JSONPayload.number(dict, "timestamp") else { return .failure(.invalid(op)) }
            timestamp = t
        }
        guard let channel = state.channel.current else { return .success([:]) }

        // absent, <= 0 or later than now: build the crumb so the SDK stamps it now (nil
        // timestamp); otherwise the value is on the SDK clock and passes unchanged (epoch ms).
        var stamp: Double? = timestamp
        if let t = stamp {
            var now: Double?
            if channel.responds(to: #selector(BGSWrapperChannel.currentTimeMillis)), let ms = channel.currentTimeMillis?() { now = Double(ms) }
            if t <= 0 || (now != nil && t > now!) { stamp = nil }
        }
        guard let crumb = breadcrumbs.make(timestamp: stamp, category: category, level: level, message: message,
                                           type: type, data: data) else { return .failure(.unavailable(op)) }
        channel.addBreadcrumb?(crumb, requiresFiltering: true)
        return .success([:])
    }

    // MARK: report handler (A52)

    func setReportHandler(before: Any?, after: Any?) -> BridgeResult {
        guard let before = JSONPayload.boolValue(before), let after = JSONPayload.boolValue(after) else { return .failure(.invalid("setReportHandler")) }
        state.reportHandlers.setPhases(before: before, after: after)
        return .success([:])
    }

    /// A handle that is gone resolves; only a malformed call is invalid.
    func completeReportHandler(handle: Any?, failed: Any?) -> BridgeResult {
        guard let id = handle as? String, !id.isEmpty, let failed = JSONPayload.boolValue(failed) else { return .failure(.invalid("completeReportHandler")) }
        state.reportHandlers.complete(handle: id, failed: failed)
        return .success([:])
    }

    // MARK: data requests

    func dataReply(id: String?, hasPayload: Bool?, payload: String?) -> BridgeResult {
        let op = "dataReply"
        guard let id = id, !id.isEmpty, let hasPayload = hasPayload else { return .failure(.invalid(op)) }
        if hasPayload && payload == nil { return .failure(.invalid(op)) }
        // An unknown or expired id is discarded, not an error.
        state.dataRequests.reply(id: id, payload: hasPayload ? payload : nil)
        return .success([:])
    }

    // MARK: secure rectangles

    static let publishFields: Set<String> = ["surface", "page", "display", "dpr", "viewportScale", "rects"]

    func publishSecureRectangles(json: String?) -> BridgeResult {
        let op = "publishSecureRectangles"
        guard let dict = try? JSONPayload.object(json) else { return .failure(.invalid(op)) }
        // For a known-valid surface on the CURRENT page, ANY other defect fails closed: the
        // previous lane must not stay in force for a page that is trying to change it. Only
        // `main` is ever marked (A24): a non-main surface never creates a lane or overflow entry.
        let knownSurface = JSONPayload.string(dict, "surface").map { !$0.isEmpty } ?? false
        let onCurrentPage = JSONPayload.integer(dict, "page") == Int64(state.page.current)
        func invalid() -> BridgeResult {
            if knownSurface && onCurrentPage { state.rectangles.markMainUnknown() }
            return .failure(.invalid(op))
        }
        guard Set(dict.keys).isSubset(of: Self.publishFields),   // `claim` and anything else: unknown
              let surface = JSONPayload.string(dict, "surface"), !surface.isEmpty,
              let page = JSONPayload.integer(dict, "page"),
              let raw = JSONPayload.value(dict, "rects") as? [Any],
              raw.count <= WrapperConstants.maxRectanglesPerPublish else { return invalid() }
        // `display` is ignored on iOS (display 0 only); a present one must still be a number.
        if JSONPayload.value(dict, "display") != nil, JSONPayload.integer(dict, "display") == nil { return invalid() }
        // A missing or bad dpr / viewportScale is NOT a validation failure: the lane is served
        // fail closed until a good publish arrives (A8).
        let dpr = JSONPayload.number(dict, "dpr")
        let viewportScale = JSONPayload.number(dict, "viewportScale")
        var rects: [CSSRect] = []
        rects.reserveCapacity(raw.count)
        for item in raw {
            guard let a = item as? [Any], a.count == 4 else { return invalid() }
            var v: [Double] = []
            for n in a {
                guard !JSONPayload.isBool(n), let num = n as? NSNumber, num.doubleValue.isFinite else { return invalid() }
                v.append(num.doubleValue)
            }
            rects.append(CSSRect(l: v[0], t: v[1], r: v[2], b: v[3]))
        }
        // A21/A24: the page check and the write are ONE atomic step inside the store.
        switch state.rectangles.publish(surface: surface, page: page, rects: rects, dpr: dpr, viewportScale: viewportScale) {
        case .accepted: break
        case .stale:
            // A26: a stale MAIN publish also tells the current page to re-read its token and
            // republish; a stale non-main publish stores nothing and emits nothing (A24).
            if surface == SecureRectangleStore.mainSurface { state.notifyCurrentPage() }
            return .failure(.stale(op))
        }
        return .success([:])
    }

    func releaseSecureSurface(surface: String?, page: Any? = nil) -> BridgeResult {
        guard let surface = surface, !surface.isEmpty else { return .failure(.invalid("releaseSecureSurface")) }
        var token: Int64?
        if let page = page, !(page is NSNull) {
            guard let n = JSONPayload.integer(["page": page], "page") else { return .failure(.invalid("releaseSecureSurface")) }
            token = n
        }
        state.rectangles.release(surface: surface, page: token)
        return .success([:])
    }

    // MARK: mapping

    static func logLevel(_ n: Int64) -> BugseeLogLevel? {
        switch n {
        case 1: return BugseeLogLevelError
        case 2: return BugseeLogLevelWarning
        case 3: return BugseeLogLevelInfo
        case 4: return BugseeLogLevelDebug
        case 5: return BugseeLogLevelVerbose
        default: return nil
        }
    }

    /// Allow-list the SDK honours; everything else (missing, invalid) is Custom.
    static func logSource(_ n: Int64?) -> BGSLogEventSource {
        guard let n = n else { return .custom }
        switch n {
        case 0: return .unknown
        case 1: return .stdOut
        case 2: return .stdErr
        case 5: return .webView
        default: return .custom
        }
    }
}

/// Breadcrumb levels cross as shared lowercase names and map BY NAME onto the SDK's own enum
/// symbols: no hand-written integers. `fatal` has no rung on iOS: stored as error.
enum BreadcrumbLevels {
    static let table: [(name: String, level: Int)] = [
        ("debug", Int(BugseeLogLevelDebug.rawValue)),
        ("info", Int(BugseeLogLevelInfo.rawValue)),
        ("warning", Int(BugseeLogLevelWarning.rawValue)),
        ("error", Int(BugseeLogLevelError.rawValue)),
        ("fatal", Int(BugseeLogLevelError.rawValue)),
    ]

    static func sdkLevel(forName name: String) -> Int? {
        table.first { $0.name == name }?.level
    }
}

/// Claims a single outcome among racing completions.
final class Once {
    private let lock = NSLock()
    private var done = false
    func claim() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}
