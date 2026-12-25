@testable import BugseePlugin
import Bugsee
import Bugsee.SPI
import UIKit
import WebKit
import XCTest

/// A channel with every method (4- and 5-argument log).
final class FakeChannel: NSObject, BGSWrapperChannel {
    struct Log { let tag: String?; let message: String?; let level: UInt; let source: Int; let timestamp: Int64? }
    private let lock = NSLock()
    private(set) var logs: [Log] = []
    private(set) var networkEvents: [(BugseeNetworkEvent, Bool)] = []
    private(set) var breadcrumbs: [(BGSBreadcrumb, Bool)] = []
    var nowMs: Int64 = 1_700_000_000_000
    var id = UUID()

    @objc func log(tag: String?, message: String?, level: BugseeLogLevel, source: BGSLogEventSource) {
        lock.lock(); logs.append(Log(tag: tag, message: message, level: level.rawValue, source: source.rawValue, timestamp: nil)); lock.unlock()
    }
    @objc func log(tag: String?, message: String?, level: BugseeLogLevel, source: BGSLogEventSource, timestamp: Int64) {
        lock.lock(); logs.append(Log(tag: tag, message: message, level: level.rawValue, source: source.rawValue, timestamp: timestamp)); lock.unlock()
    }
    @objc func currentTimeMillis() -> Int64 { nowMs }
    @objc func addNetworkEvent(_ event: BugseeNetworkEvent?, requiresFiltering: Bool) {
        lock.lock(); if let e = event { networkEvents.append((e, requiresFiltering)) }; lock.unlock()
    }
    @objc func addBreadcrumb(_ breadcrumb: BGSBreadcrumb?, requiresFiltering: Bool) {
        lock.lock(); if let b = breadcrumb { breadcrumbs.append((b, requiresFiltering)) }; lock.unlock()
    }
}

/// An older SDK's channel: no 5-argument log, no currentTimeMillis.
final class OldChannel: NSObject, BGSWrapperChannel {
    private(set) var logs: [(String?, String?)] = []
    @objc func log(tag: String?, message: String?, level: BugseeLogLevel, source: BGSLogEventSource) {
        logs.append((tag, message))
    }
}

/// Mimics +setWrapper: a different wrapper gets a fresh channel delivered synchronously.
final class FakeRegistrar: WrapperRegistrar {
    private let lock = NSLock()
    private(set) var wrappers: [BugseeWrapper?] = []
    private(set) var channels: [FakeChannel] = []
    func setWrapper(_ wrapper: BugseeWrapper?) {
        lock.lock()
        let same = wrapper != nil && wrappers.last.flatMap({ $0 }) === wrapper
        lock.unlock()
        if same { return }
        lock.lock(); wrappers.append(wrapper); lock.unlock()
        guard let w = wrapper else { return }
        let ch = FakeChannel()
        lock.lock(); channels.append(ch); lock.unlock()
        w.onWrapperChannelAvailable?(ch)
    }
    var lastWrapper: BugseeWrapper? { lock.lock(); defer { lock.unlock() }; return wrappers.last ?? nil }
    var lastChannel: FakeChannel? { lock.lock(); defer { lock.unlock() }; return channels.last }
}

final class FakeDriver: SDKDriver {
    private let lock = NSLock()
    private(set) var launches: [(token: String, options: [String: Any], onMain: Bool)] = []
    /// Every launch, stop and blackout call in the order the SDK saw it.
    private(set) var order: [String] = []
    private(set) var stops = 0
    var completeStop = true
    private(set) var pendingStop: (() -> Void)?
    var accept = true
    func launch(token: String, options: [String: Any]) -> Bool {
        lock.lock(); launches.append((token, options, Thread.isMainThread)); order.append("launch"); lock.unlock()
        return accept
    }
    func stop(completion: @escaping () -> Void) {
        lock.lock(); stops += 1; order.append("stop"); lock.unlock()
        XCTAssertTrue(Thread.isMainThread)
        if completeStop { completion() } else { lock.lock(); pendingStop = completion; lock.unlock() }
    }

    private(set) var deletes: [(intermediate: Bool, bundles: Bool, onMain: Bool)] = []
    var deleteResult = true
    var completeDelete = true
    let data = DataCallLog()
    func setUserIdentifier(_ identifier: String?) { data.setUserIdentifier(identifier) }
    func getUserIdentifier() -> String? { data.getUserIdentifier() }
    func clearUserIdentifier() { data.clearUserIdentifier() }
    func setAttribute(_ name: String, value: Any) -> Bool { data.setAttribute(name, value) }
    func getAttribute(_ name: String) -> Any? { data.getAttribute(name) }
    func clearAttribute(_ name: String) -> Bool { data.clearAttribute(name) }
    func clearAllAttributes() -> Bool { data.clearAllAttributes() }
    func getAllAttributes() -> [String: Any]? { data.getAllAttributes() }
    var launchOptions: [String: Any] = [:]
    var hostLaunchOptions: [String: Any] = [:]
    private(set) var optionReads: [String] = []
    /// The thread of each option read (A42: they are not hopped to main).
    private(set) var optionReadsOnMain: [Bool] = []
    func getLaunchOptions() -> [String: Any] { optionReads.append("getLaunchOptions"); optionReadsOnMain.append(Thread.isMainThread); return launchOptions }
    func getHostLaunchOptions() -> [String: Any] { optionReads.append("getHostLaunchOptions"); optionReadsOnMain.append(Thread.isMainThread); return hostLaunchOptions }
    func event(_ name: String, params: [String: Any]?) { data.event(name, params) }
    func trace(_ name: String, value: Any) { data.trace(name, value) }
    /// Blackout (A34): the state the fake SDK holds, and every call with the thread it ran on.
    private(set) var blackout = false
    private(set) var blackoutCalls: [(call: String, onMain: Bool)] = []
    func startBlackout() { lock.lock(); blackoutCalls.append(("start", Thread.isMainThread)); order.append("start"); blackout = true; lock.unlock() }
    func endBlackout() { lock.lock(); blackoutCalls.append(("end", Thread.isMainThread)); order.append("end"); blackout = false; lock.unlock() }
    func isBlackout() -> Bool { lock.lock(); defer { lock.unlock() }; blackoutCalls.append(("is", Thread.isMainThread)); return blackout }
    /// View hierarchy (A41): the thread of every call.
    private var viewHierarchyStore: [Bool] = []
    /// Whether each call ran on main, read under the lock the writers hold.
    var viewHierarchyCalls: [Bool] { lock.lock(); defer { lock.unlock() }; return viewHierarchyStore }
    func captureViewHierarchy() { lock.lock(); viewHierarchyStore.append(Thread.isMainThread); order.append("vh"); lock.unlock() }
    /// Report colors (A49): what the fake theme holds, and every call with the thread it ran on.
    private(set) var reportColors: [ReportColorName: ReportColor] = [:]
    private(set) var reportColorCalls: [(call: String, name: ReportColorName, onMain: Bool)] = []
    func setReportColor(_ name: ReportColorName, _ color: ReportColor) {
        lock.lock(); reportColorCalls.append(("set", name, Thread.isMainThread)); reportColors[name] = color; lock.unlock()
    }
    func reportColor(_ name: ReportColorName) -> ReportColor? {
        lock.lock(); defer { lock.unlock() }
        reportColorCalls.append(("get", name, Thread.isMainThread))
        return reportColors[name]
    }
    func holdReportColor(_ name: ReportColorName, _ color: ReportColor) { lock.lock(); reportColors[name] = color; lock.unlock() }
    let errors = ErrorCallLog()
    func logException(name: String, reason: String, options: [String: Any]?) { errors.log(name, reason, options) }
    func logUnhandledException(name: String, reason: String) { errors.unhandled(name, reason) }
    func testCrash() { errors.crash() }
    let reports = ReportCallLog()
    func upload(summary: String, description: String, severity: Int?, labels: [String]?, videoIncluded: Bool) {
        reports.upload(summary, description, severity, labels, videoIncluded)
    }
    func showReportDialog(summary: String?, description: String?, severity: Int?, labels: [String]?) {
        reports.dialog(summary, description, severity, labels)
    }
    func notify(title: String, body: String?, severity: Int?, fields: [String: String]?, urgent: Bool) {
        reports.notify(title, body, severity, fields, urgent)
    }
    // Created reports (A37).
    let created = CreatedReportCallLog()
    func createReport(completion: @escaping (ReportModel?) -> Void) { created.create(completion) }
    func uploadReport(_ report: ReportModel, completion: @escaping () -> Void) { created.upload(report, completion) }
    // Performance spans (A40).
    let spans = SpanCallLog()
    func startTransaction(name: String, operation: String, attributes: [String: Any]?) -> SpanModel? {
        spans.startTransaction(name, operation, attributes)
    }
    /// How many times the SDK calls the completion (a misbehaving SDK may call it twice).
    var deleteCallbacks = 1
    func deleteCollectedData(includingIntermediate: Bool, includingBundles: Bool, completion: @escaping (Bool) -> Void) {
        lock.lock(); deletes.append((includingIntermediate, includingBundles, Thread.isMainThread)); lock.unlock()
        if completeDelete { for _ in 0..<deleteCallbacks { completion(deleteResult) } }
    }
}

final class FakeGeometry: SurfaceGeometrySource {
    var geometries: [String: SurfaceGeometry] = [:]
    var fallback = CGSize(width: 390, height: 844)
    var refreshes = 0
    private(set) var activity: [Bool] = []
    func setActive(_ active: Bool) { activity.append(active) }
    func refresh() { refreshes += 1 }
    func geometry(forSurface surface: String) -> SurfaceGeometry? { geometries[surface] }
    func fallbackDisplaySize(forDisplay display: Int) -> CGSize { fallback }
}

final class FakeBreadcrumbFactory: BreadcrumbFactory {
    private(set) var made: [(timestamp: Double?, category: String, level: Int, message: String, type: String, data: [String: Any]?)] = []
    func make(timestamp: Double?, category: String, level: Int, message: String, type: String, data: [String: Any]?) -> BGSBreadcrumb? {
        made.append((timestamp, category, level, message, type, data))
        return RealBreadcrumbFactory().make(timestamp: timestamp, category: category, level: level, message: message, type: type, data: data)
    }
}

final class FakeCallback: NSObject, BGSDataRequestResultCallback {
    private let lock = NSLock()
    private(set) var results: [String?] = []
    /// Monotonic time of the FIRST delivery, taken inside the callback (not when a waiting thread resumes).
    private var firstAnswerUptime: UInt64?
    let answered = DispatchSemaphore(value: 0)
    @objc func onResult(_ data: String?) {
        let now = DispatchTime.now().uptimeNanoseconds
        lock.lock(); results.append(data); if firstAnswerUptime == nil { firstAnswerUptime = now }; lock.unlock()
        answered.signal()
    }
    var count: Int { lock.lock(); defer { lock.unlock() }; return results.count }
    func deliveredAtUptime() -> UInt64? { lock.lock(); defer { lock.unlock() }; return firstAnswerUptime }
}

/// A fully faked runtime.
struct Rig {
    let registrar = FakeRegistrar()
    let geometry = FakeGeometry()
    let driver = FakeDriver()
    let crumbs = FakeBreadcrumbFactory()
    let state: BridgeState
    let core: BridgeCore

    /// The queue events are emitted on (a test can drain it to prove nothing more is coming).
    let emitQueue = DispatchQueue(label: "test.rig.emit")

    init(deadline: TimeInterval = WrapperConstants.dataRequestDeadline, stopDeadline: TimeInterval = 10,
         scheduler: @escaping CreatedReports.Scheduler = CreatedReports.realScheduler,
         endpointSource: @escaping DebugEndpoint.Source = { nil },
         fingerprintSource: @escaping BuildTokenFingerprint.Source = { "" },
         reportHandlerMarker: ReportHandlerMarker = NoReportHandlerMarker(),
         reportHandlerScheduler: @escaping CreatedReports.Scheduler = CreatedReports.realScheduler) {
        state = BridgeState(registrar: registrar, rectangleSource: geometry, dataRequests: DataRequestBroker(deadline: deadline, queue: emitQueue, placement: { Rig.placed }),
                            reportHandlerMarker: reportHandlerMarker, reportHandlerScheduler: reportHandlerScheduler)
        core = BridgeCore(state: state, driver: driver, breadcrumbs: crumbs, stopDeadline: stopDeadline, scheduler: scheduler,
                          endpointSource: endpointSource, fingerprintSource: fingerprintSource)
        state.registry.registerEarly(state: state)
    }

    var channel: FakeChannel { registrar.lastChannel! }

    /// Where the fake web view sits, for every request a Rig's broker gets.
    static let placed = DataRequestPlacement(originX: 0, originY: 59, unit: 1.0 / 3.0, density: 3, tolerance: 0.05, decimals: 2)

}

func json(_ object: Any) -> String {
    String(data: try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), encoding: .utf8)!
}

func XCTAssertFailure(_ result: BridgeResult, _ code: String, file: StaticString = #filePath, line: UInt = #line) {
    switch result {
    case .success: XCTFail("expected \(code)", file: file, line: line)
    case .failure(let f): XCTAssertEqual(f.code, code, file: file, line: line)
    }
}

func XCTAssertSuccess(_ result: BridgeResult, file: StaticString = #filePath, line: UInt = #line) {
    if case .failure(let f) = result { XCTFail("unexpected failure \(f.code)", file: file, line: line) }
}

extension BridgeCore {
    var getStatusValue: String {
        if case .success(let d) = getStatus() { return d["status"] as? String ?? "?" }
        return "?"
    }
}

/// A registrar whose channel announcement arrives LATER than setWrapper returns.
final class AsyncRegistrar: WrapperRegistrar {
    let queue = DispatchQueue(label: "async-announce")
    var delay: TimeInterval = 0.3
    private var minted: [FakeChannel] = []
    private let lock = NSLock()
    private var last: BugseeWrapper?
    /// Channels handed out so far, oldest first (read under the lock: setWrapper may run on any thread).
    var channels: [FakeChannel] { lock.lock(); defer { lock.unlock() }; return minted }
    func setWrapper(_ wrapper: BugseeWrapper?) {
        guard let w = wrapper else { return }
        lock.lock(); if last === w { lock.unlock(); return }; last = w; lock.unlock()
        let ch = FakeChannel()
        lock.lock(); minted.append(ch); lock.unlock()
        queue.asyncAfter(deadline: .now() + delay) { w.onWrapperChannelAvailable?(ch) }
    }
}

/// Records the data calls (A29) the fake driver receives.
final class DataCallLog {
    private let lock = NSLock()
    private(set) var userIdentifier: String?
    private(set) var userIdentifierSets: [String] = []
    private(set) var userIdentifierGets = 0
    private(set) var userIdentifierClears = 0
    private(set) var attributeSets: [(name: String, value: Any)] = []
    private(set) var attributeGets: [String] = []
    private(set) var attributeClears: [String] = []
    private(set) var clearAlls = 0
    private(set) var getAlls = 0
    private(set) var events: [(name: String, params: [String: Any]?)] = []
    private(set) var traces: [(name: String, value: Any)] = []
    var setAttributeResult = true
    /// Models the SDK dropping a write for size while still answering YES; `removeKeyOnDrop` also removes the key, as the SDK does on a total-size overflow.
    var dropAttributeWrites = false
    var removeKeyOnDrop = false
    var clearAttributeResult = true
    var clearAllResult = true
    var storedAttributes: [String: Any] = [:]
    var allAttributes: [String: Any]?

    func setUserIdentifier(_ v: String?) { lock.lock(); userIdentifier = v; if let v = v { userIdentifierSets.append(v) }; lock.unlock() }
    func getUserIdentifier() -> String? { lock.lock(); defer { lock.unlock() }; userIdentifierGets += 1; return userIdentifier }
    func clearUserIdentifier() { lock.lock(); userIdentifierClears += 1; userIdentifier = nil; lock.unlock() }
    func setAttribute(_ n: String, _ v: Any) -> Bool {
        lock.lock(); defer { lock.unlock() }
        attributeSets.append((n, v))
        guard setAttributeResult else { return false }
        if !dropAttributeWrites { storedAttributes[n] = v } else if removeKeyOnDrop { storedAttributes[n] = nil }
        return true
    }
    func getAttribute(_ n: String) -> Any? { lock.lock(); defer { lock.unlock() }; attributeGets.append(n); return storedAttributes[n] }
    func clearAttribute(_ n: String) -> Bool { lock.lock(); defer { lock.unlock() }; attributeClears.append(n); return clearAttributeResult }
    func clearAllAttributes() -> Bool { lock.lock(); defer { lock.unlock() }; clearAlls += 1; return clearAllResult }
    func getAllAttributes() -> [String: Any]? { lock.lock(); defer { lock.unlock() }; getAlls += 1; return allAttributes }
    func event(_ n: String, _ p: [String: Any]?) { lock.lock(); events.append((n, p)); lock.unlock() }
    func trace(_ n: String, _ v: Any) { lock.lock(); traces.append((n, v)); lock.unlock() }
}

/// Records the error calls (A30) the fake driver receives.
final class ErrorCallLog {
    private let lock = NSLock()
    private(set) var handled: [(name: String, reason: String, options: [String: Any]?)] = []
    private(set) var unhandledCalls: [(name: String, reason: String)] = []
    private(set) var crashes = 0
    func log(_ n: String, _ r: String, _ o: [String: Any]?) { lock.lock(); handled.append((n, r, o)); lock.unlock() }
    func unhandled(_ n: String, _ r: String) { lock.lock(); unhandledCalls.append((n, r)); lock.unlock() }
    func crash() { lock.lock(); crashes += 1; lock.unlock() }
}

/// The wire kind of a value handed to the SDK: string, bool, int (an integer that fits in Int64: the width is not told apart), double or float (a 32-bit float is its own kind, so a test that
/// expects "double" fails when the code hands the SDK a Float).
func kind(_ v: Any) -> String {
    if v is String { return "string" }
    guard let n = v as? NSNumber else { return "other" }
    if JSONPayload.isBool(n) { return "bool" }
    switch String(cString: n.objCType) {
    case "q", "i", "l", "s", "c": return "int"
    case "d": return "double"
    case "f": return "float"
    default: return "other" // unsigned encodings such as "Q" (a UInt64 above Int64.max): not kinds the code hands over
    }
}

/// Records the report calls (A31) and the thread each ran on.
final class ReportCallLog {
    struct Upload { let summary: String; let description: String; let severity: Int?; let labels: [String]?; let video: Bool; let onMain: Bool }
    struct Dialog { let summary: String?; let description: String?; let severity: Int?; let labels: [String]?; let onMain: Bool }
    struct Notify { let title: String; let body: String?; let severity: Int?; let fields: [String: String]?; let urgent: Bool; let onMain: Bool }
    private let lock = NSLock()
    private(set) var notifies: [Notify] = []
    func notify(_ t: String, _ b: String?, _ sev: Int?, _ f: [String: String]?, _ u: Bool) {
        lock.lock(); notifies.append(Notify(title: t, body: b, severity: sev, fields: f, urgent: u, onMain: Thread.isMainThread)); lock.unlock()
    }
    private(set) var uploads: [Upload] = []
    private(set) var dialogs: [Dialog] = []
    func upload(_ s: String, _ d: String, _ sev: Int?, _ l: [String]?, _ v: Bool) {
        lock.lock(); uploads.append(Upload(summary: s, description: d, severity: sev, labels: l, video: v, onMain: Thread.isMainThread)); lock.unlock()
    }
    func dialog(_ s: String?, _ d: String?, _ sev: Int?, _ l: [String]?) {
        lock.lock(); dialogs.append(Dialog(summary: s, description: d, severity: sev, labels: l, onMain: Thread.isMainThread)); lock.unlock()
    }
}

/// A created report the plugin can drive without the SDK.
final class FakeReport: ReportModel {
    /// Two fakes with the same identity stand for one SDK report.
    var identity = NSObject()
    func isSame(as other: ReportModel) -> Bool { (other as? FakeReport).map { $0.identity === identity } ?? false }
    var summary: String?
    var reportDescription: String?
    var severity = 0
    var labels: [String] = []
    var attributes: [String: Any] = [:]
    var attachments: [(name: String, data: Data)] = []
    var videoIncluded = true
    private(set) var attachmentClears = 0
    var refuseAttachment = false
    var attachmentNames: [String] { attachments.map { $0.name } }
    func setSummary(_ value: String?) { summary = value }
    func setDescription(_ value: String?) { reportDescription = value }
    func setSeverity(_ value: Int) { severity = value }
    func setLabels(_ value: [String]) { labels = value }
    func setVideoIncluded(_ value: Bool) { videoIncluded = value }
    func setAttribute(_ name: String, value: Any) { attributes[name] = value }
    func clearAttribute(_ name: String) { attributes[name] = nil }
    func clearAllAttributes() { attributes = [:] }
    /// Runs inside addAttachment, before it answers (tests hold the call there).
    var onAddAttachment: (() -> Void)?
    func addAttachment(name: String, data: Data) -> Bool {
        onAddAttachment?()
        if refuseAttachment { return false }
        attachments.append((name, data))
        return true
    }
    func clearAllAttachments() { attachmentClears += 1 }
}

/// What the fake SDK does when asked for or handed a created report (A37).
final class CreatedReportCallLog {
    private let lock = NSLock()
    var answerCreate = true
    var nextReport: FakeReport?
    var autoUpload = true
    private(set) var createCalls: [Bool] = []          // onMain of each createReport call
    private(set) var pendingCreates: [(ReportModel?) -> Void] = []
    private(set) var made: [FakeReport] = []
    private(set) var uploaded: [(report: ReportModel, onMain: Bool)] = []
    private(set) var pendingUploads: [() -> Void] = []

    func newReport() -> FakeReport {
        let r = nextReport ?? FakeReport()
        nextReport = nil
        lock.lock(); made.append(r); lock.unlock()
        return r
    }
    func create(_ completion: @escaping (ReportModel?) -> Void) {
        lock.lock(); createCalls.append(Thread.isMainThread); let answer = answerCreate; lock.unlock()
        if answer { completion(newReport()) } else { lock.lock(); pendingCreates.append(completion); lock.unlock() }
    }
    func upload(_ report: ReportModel, _ completion: @escaping () -> Void) {
        lock.lock(); uploaded.append((report, Thread.isMainThread)); let auto = autoUpload; lock.unlock()
        if auto { completion() } else { lock.lock(); pendingUploads.append(completion); lock.unlock() }
    }
}

/// Tasks run only when a test fires them.
final class ManualScheduler {
    private let lock = NSLock()
    private var nextId = 1
    private var tasks: [(id: Int, delay: TimeInterval, task: () -> Void)] = []
    private(set) var cancels = 0

    var scheduler: CreatedReports.Scheduler {
        return { [self] delay, task in
            lock.lock(); let id = nextId; nextId += 1; tasks.append((id, delay, task)); lock.unlock()
            return { [self] in
                lock.lock()
                if let at = tasks.firstIndex(where: { $0.id == id }) { tasks.remove(at: at); cancels += 1 }
                lock.unlock()
            }
        }
    }
    func has(_ delay: TimeInterval) -> Bool { lock.lock(); defer { lock.unlock() }; return tasks.contains { $0.delay == delay } }
    /// Runs (and removes) every pending task scheduled with exactly this delay.
    func fire(_ delay: TimeInterval) {
        lock.lock()
        let due = tasks.filter { $0.delay == delay }
        tasks.removeAll { $0.delay == delay }
        lock.unlock()
        for t in due { t.task() }
    }
}


/// A span the way the SDK behaves: a parent's finish cancels the children still open.
final class FakeSpan: SpanModel {
    let spanId: String
    let traceId: String
    let sampled: Bool?
    private let lock = NSLock()
    private(set) var calls: [String] = []
    private(set) var threads: [Bool] = []
    private(set) var children: [FakeSpan] = []
    private(set) var status = 0
    var isFinished = false
    var noChild = false
    /// Runs inside the SDK's child start.
    var onStartChild: (() -> Void)?
    var childrenBornFinished = false
    /// Setters this SDK build lacks (`setDescription`, `setStatus`): the call is recorded and answers false.
    var lacksDescriptionSetter = false
    var lacksStatusSetter = false

    init(id: String, sampled: Bool?) {
        spanId = id
        traceId = "trace-\(id.split(separator: ".")[0])"
        self.sampled = sampled
    }

    private func record(_ call: String) { lock.lock(); calls.append(call); threads.append(Thread.isMainThread); lock.unlock() }
    func setName(_ value: String) { record("setName:\(value)") }
    func setDescription(_ value: String?) -> Bool { record("setDescription:\(value ?? "nil")"); return !lacksDescriptionSetter }
    func setAttribute(_ name: String, value: Any) { record("setAttribute:\(name)=\(value):\(type(of: value))") }
    func setStatus(_ status: Int) -> Bool { record("setStatus:\(status)"); if lacksStatusSetter { return false }; self.status = status; return true }
    func startChild(operation: String, description: String?) -> SpanModel? {
        record("startChild:\(operation)|\(description ?? "nil")")
        if noChild { return nil }
        onStartChild?()
        let child = FakeSpan(id: "\(spanId).\(children.count)", sampled: nil)
        child.isFinished = childrenBornFinished
        children.append(child)
        return child
    }
    func finish(status: Int?) {
        record("finish:\(status.map(String.init) ?? "nil")")
        end(status)
    }
    private func end(_ given: Int?) {
        isFinished = true
        if let given = given { status = given }
        for child in children where !child.isFinished { child.end(3) }
    }
}

final class SpanCallLog {
    private let lock = NSLock()
    var gives = true
    var bornFinished = false
    /// Runs inside the SDK's start (the window between the SDK making a span and the plugin holding it).
    var onStart: (() -> Void)?
    private(set) var started: [FakeSpan] = []
    private(set) var args: [String] = []
    private(set) var attributes: [[String: Any]?] = []
    private(set) var onMain: [Bool] = []

    func startTransaction(_ name: String, _ operation: String, _ attrs: [String: Any]?) -> SpanModel? {
        lock.lock(); defer { lock.unlock() }
        args.append("\(name)|\(operation)"); attributes.append(attrs); onMain.append(Thread.isMainThread)
        guard gives else { return nil }
        onStart?()
        let span = FakeSpan(id: "s\(started.count + 1)", sampled: true)
        span.isFinished = bornFinished
        started.append(span)
        return span
    }
}
