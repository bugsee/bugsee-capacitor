@testable import BugseePlugin
import MachO
import XCTest

/// Which thread each SDK call is made on (the table in `docs/bridge-semantics.md`, "iOS: which thread each SDK call runs on").
///
/// The bridge operations that reach the SDK through the plugin's seam are driven from a background queue standing in for Capacitor's `bridge` queue. The probe driver records
/// the thread of each SDK call it receives. A call the table puts on main must arrive on main; every other call must arrive on the
/// queue the plugin call came in on (the plugin adds no hop of its own), except the drop of a report's attachments, which the plugin's
/// scheduler runs on a background queue of its own. The wrapper-channel calls do not go through the seam and are not
/// seen here.
final class ThreadingTests: XCTestCase {
    /// SDK calls the plugin hops to the main thread before making them.
    static let mainCalls: Set<String> = [
        "launch", "stop", "deleteCollectedData",
        "startBlackout", "endBlackout", "isBlackout",
        "captureViewHierarchy",
        "setReportColor", "reportColor",
        "upload", "showReportDialog", "notify",
        "createReport", "uploadReport",
        "startTransaction", "span.read", "span.startChild", "span.setName", "span.setDescription", "span.setAttribute", "span.setStatus", "span.finish",
    ]
    /// SDK calls the plugin makes on the thread the bridge call arrived on, with no hop.
    static let directCalls: Set<String> = [
        "setUserIdentifier", "getUserIdentifier", "clearUserIdentifier",
        "setAttribute", "getAttribute", "clearAttribute", "clearAllAttributes", "getAllAttributes",
        "getLaunchOptions", "getHostLaunchOptions",
        "event", "trace",
        "logException", "logUnhandledException", "testCrash",
        "report.setSummary", "report.setDescription", "report.setSeverity", "report.setLabels", "report.setVideoIncluded",
        "report.read", "report.setAttribute", "report.clearAttribute", "report.clearAllAttributes", "report.addAttachment",
    ]
    /// SDK calls made on a utility queue, under the plugin's own report lock: dropping the attachments of a report that is not sent.
    static let workerCalls: Set<String> = ["report.clearAllAttachments"]

    private let bridgeQueue = DispatchQueue(label: "test.threading.bridge")

    private func makeCore(_ driver: SDKDriver) -> BridgeCore {
        let registrar = FakeRegistrar()
        let state = BridgeState(registrar: registrar, rectangleSource: FakeGeometry(),
                                dataRequests: DataRequestBroker(deadline: 1, queue: DispatchQueue(label: "test.threading.emit"), placement: { Rig.placed }))
        return BridgeCore(state: state, driver: driver, breadcrumbs: FakeBreadcrumbFactory(), stopDeadline: 10, endpointSource: { nil })
    }

    /// Runs `body` on the stand-in bridge queue and waits for `completions` answers from the hopped calls inside it.
    private func onBridgeQueue(completions: Int, _ body: @escaping (@escaping () -> Void) -> Void) {
        let exp = expectation(description: "answers")
        exp.expectedFulfillmentCount = max(completions, 1)
        bridgeQueue.async {
            XCTAssertFalse(Thread.isMainThread)
            body { exp.fulfill() }
            if completions == 0 { exp.fulfill() }
        }
        wait(for: [exp], timeout: 20)
    }

    private func drainBridgeQueueAndMain() {
        bridgeQueue.sync {}
        let exp = expectation(description: "main")
        DispatchQueue.main.async { exp.fulfill() }
        wait(for: [exp], timeout: 10)
    }

    func testEverySdkCallArrivesOnTheThreadTheTableSays() {
        let probe = ThreadProbeDriver(bridgeQueue: bridgeQueue)
        let core = makeCore(probe)
        let opts = json([WrapperConstants.crashSignalsOption: 63])
        let document = json(["name": "E", "message": "m", "frames": [[String: Any]](), "signature": "0123abcd"])
        let error = json(["document": document])

        // Launch hops, so the answer comes on main; the other hopped calls answer from inside their hop too.
        onBridgeQueue(completions: 14) { done in
            core.launch(token: "t", optionsJson: opts) { _ in done() }
            core.startBlackout { _ in done() }
            core.isBlackout { _ in done() }
            core.endBlackout { _ in done() }
            core.captureViewHierarchy { _ in done() }
            core.setAppearance(json: json(["textColor": "#010203ff"])) { _ in done() }
            core.getAppearance { _ in done() }
            core.upload(summary: "s", description: "d", severity: nil, labelsJson: nil, videoIncluded: true) { _ in done() }
            core.upload(summary: "s", description: "d", severity: nil, labelsJson: nil, videoIncluded: false) { _ in done() }
            core.showReportDialog(summary: nil, description: nil, severity: nil, labelsJson: nil) { _ in done() }
            core.notify(title: "t", body: nil, severity: nil, fieldsJson: nil, urgent: false) { _ in done() }
            core.deleteCollectedData(includingIntermediate: true, includingBundles: true) { _ in done() }
            core.startTransaction(done)
            core.stop { _ in done() }
        }
        drainBridgeQueueAndMain()

        // Direct calls: made on the bridge queue, in the same turn.
        onBridgeQueue(completions: 0) { _ in
            _ = core.setUserIdentifier(identifier: "u")
            _ = core.getUserIdentifier()
            _ = core.clearUserIdentifier()
            _ = core.setAttribute(name: "a", json: "1")
            _ = core.getAttribute(name: "a")
            _ = core.getAllAttributes()
            _ = core.clearAttribute(name: "a")
            _ = core.clearAllAttributes()
            _ = core.getLaunchOptions()
            _ = core.getHostLaunchOptions()
            _ = core.event(name: "e", paramsJson: NSNull())
            _ = core.trace(name: "t", json: "1")
            _ = core.logException(json: error)
            _ = core.logUnhandledException(json: error)
            _ = core.testNativeCrash()
        }

        // Created reports: create and upload hop; reading, editing and attachments run in place on the held report.
        var handle = ""
        onBridgeQueue(completions: 1) { done in
            core.reports.create(timeToLiveMs: NSNumber(value: 60_000)) { r in
                if case .success(let d) = r { handle = d["handle"] as? String ?? "" }
                done()
            }
        }
        XCTAssertFalse(handle.isEmpty)
        onBridgeQueue(completions: 0) { _ in
            _ = core.reports.read(handle: handle)
            _ = core.reports.update(handle: handle, json: json(["summary": "s", "description": "d", "severity": 2, "labels": ["l"], "videoIncluded": false,
                                                                 "clearAttributes": true, "attributeName": "k", "attributeJson": "1", "removeAttribute": "k2"]))
            _ = core.reports.addAttachment(handle: handle, name: "a.txt", data: Data("x".utf8).base64EncodedString(), path: nil)
        }
        onBridgeQueue(completions: 1) { done in core.reports.upload(handle: handle) { _ in done() } }
        var again = ""
        onBridgeQueue(completions: 1) { done in
            core.reports.create(timeToLiveMs: NSNumber(value: 60_000)) { r in
                if case .success(let d) = r { again = d["handle"] as? String ?? "" }
                done()
            }
        }
        onBridgeQueue(completions: 0) { _ in _ = core.reports.discard(handle: again) }
        drainBridgeQueueAndMain()

        // Spans: every operation on a held span runs on main.
        var spanHandle = ""
        onBridgeQueue(completions: 1) { done in
            core.spans.startTransaction(name: "n", operation: "o", attributesJson: NSNull()) { r in
                if case .success(let d) = r { spanHandle = d["handle"] as? String ?? "" }
                done()
            }
        }
        XCTAssertFalse(spanHandle.isEmpty)
        onBridgeQueue(completions: 3) { done in
            core.spans.startChild(handle: spanHandle, operation: "c", description: "d") { _ in done() }
            core.spans.update(handle: spanHandle, json: json(["name": "n2", "description": "d2", "attributeName": "k", "attributeJson": "\"v\"", "status": 1])) { _ in done() }
            core.spans.finish(handle: spanHandle, status: NSNull()) { _ in done() }
        }
        drainBridgeQueueAndMain()

        // The discard drops the attachments on a utility queue.
        let deadline = Date().addingTimeInterval(10)
        while !probe.calls.contains(where: { $0.name == "report.clearAllAttachments" }) && Date() < deadline { Thread.sleep(forTimeInterval: 0.01) }

        let seen = probe.calls
        let main = Set(seen.filter { $0.onMain }.map { $0.name })
        let direct = Set(seen.filter { !$0.onMain && $0.onBridgeQueue }.map { $0.name })
        let worker = Set(seen.filter { !$0.onMain && !$0.onBridgeQueue }.map { $0.name })
        XCTAssertEqual(main, Self.mainCalls, "calls made on main")
        XCTAssertEqual(direct, Self.directCalls, "calls made on the queue the bridge call came in on")
        XCTAssertEqual(worker, Self.workerCalls, "calls made on a utility queue")
    }

    func testTheTablesDoNotOverlap() {
        let all = [Self.mainCalls, Self.directCalls, Self.workerCalls]
        XCTAssertEqual(all.reduce(0) { $0 + $1.count }, Set(all.flatMap { $0 }).count)
    }
}

/// The Main Thread Checker over the plugin's direct calls into the real SDK, made from a background queue. The SDK is never launched
/// here, so this shows what the plugin's code and the SDK's entry points do before a launch, not a launched run.
///
/// The checker is not loaded into a host-less test process by default. Run the harness with
/// `TEST_RUNNER_DYLD_INSERT_LIBRARIES="$(xcode-select -p)/usr/lib/libMainThreadChecker.dylib" TEST_RUNNER_MTC_CRASH_ON_REPORT=1
/// TEST_RUNNER_BUGSEE_REQUIRE_MTC=1`: a UIKit call made off main then ends the test process, and without the checker the third variable
/// (BUGSEE_REQUIRE_MTC) makes these tests fail instead of skip.
final class MainThreadCheckerTests: XCTestCase {
    private static var checkerLoaded: Bool {
        (0..<_dyld_image_count()).contains { index in
            _dyld_get_image_name(index).map { String(cString: $0).contains("MainThreadChecker") } ?? false
        }
    }

    /// Fails when the run requires the checker and it is not loaded; skips (so a bare local run does not look like a clean checker run) when
    /// it is not required.
    private func requireChecker() throws {
        if ProcessInfo.processInfo.environment["BUGSEE_REQUIRE_MTC"] == "1" {
            XCTAssertTrue(Self.checkerLoaded, "BUGSEE_REQUIRE_MTC=1 but libMainThreadChecker is not loaded in this process")
            XCTAssertEqual(ProcessInfo.processInfo.environment["MTC_CRASH_ON_REPORT"], "1")
        } else if !Self.checkerLoaded || ProcessInfo.processInfo.environment["MTC_CRASH_ON_REPORT"] != "1" {
            throw XCTSkip("Main Thread Checker not loaded, or not set to crash on a report; see the class comment")
        }
    }

    func testTheCheckerIsLoadedWhenTheRunAsksForIt() throws {
        try requireChecker()
    }

    func testTheDirectCallsIntoTheRealSdkFromABackgroundQueueRaiseNothing() throws {
        try requireChecker()
        let driver = RealDriver()
        let done = expectation(description: "background calls")
        DispatchQueue(label: "test.mtc.bridge").async {
            XCTAssertFalse(Thread.isMainThread)
            driver.setUserIdentifier("mtc-probe")
            _ = driver.getUserIdentifier()
            driver.clearUserIdentifier()
            _ = driver.setAttribute("mtc", value: "1")
            _ = driver.getAttribute("mtc")
            _ = driver.getAllAttributes()
            _ = driver.clearAttribute("mtc")
            _ = driver.clearAllAttributes()
            _ = driver.getLaunchOptions()
            _ = driver.getHostLaunchOptions()
            driver.event("mtc", params: ["k": "v"])
            driver.trace("mtc", value: 1)
            driver.logException(name: "E", reason: "r", options: nil)
            driver.logUnhandledException(name: "E", reason: "r")
            _ = RealBreadcrumbFactory().make(timestamp: nil, category: "c", level: 3, message: "m", type: "t", data: nil)
            done.fulfill()
        }
        wait(for: [done], timeout: 30)
    }

    func testTheCallsThePluginHopsAreMadeOnMainAgainstTheRealSdk() throws {
        try requireChecker()
        let driver = RealDriver()
        XCTAssertTrue(Thread.isMainThread)
        addTeardownBlock { driver.endBlackout() }
        driver.startBlackout()
        XCTAssertTrue(driver.isBlackout())
        driver.endBlackout()
        driver.captureViewHierarchy()
    }
}

private extension BridgeCore {
    func startTransaction(_ done: @escaping () -> Void) { spans.startTransaction(name: "n", operation: "o", attributesJson: NSNull()) { _ in done() } }
}

/// Records the thread of every SDK call, answers with benign values.
final class ThreadProbeDriver: SDKDriver {
    struct Call { let name: String; let onMain: Bool; let onBridgeQueue: Bool }
    private let lock = NSLock()
    private var store: [Call] = []
    private let bridgeQueue: DispatchQueue
    private static let bridgeKey = DispatchSpecificKey<Bool>()

    init(bridgeQueue: DispatchQueue) {
        self.bridgeQueue = bridgeQueue
        bridgeQueue.setSpecific(key: Self.bridgeKey, value: true)
    }

    var calls: [Call] { lock.lock(); defer { lock.unlock() }; return store }

    func note(_ name: String) {
        let call = Call(name: name, onMain: Thread.isMainThread, onBridgeQueue: DispatchQueue.getSpecific(key: Self.bridgeKey) == true)
        lock.lock(); store.append(call); lock.unlock()
    }

    func launch(token: String, options: [String: Any]) -> Bool { note("launch"); return true }
    func stop(completion: @escaping () -> Void) { note("stop"); completion() }
    func deleteCollectedData(includingIntermediate: Bool, includingBundles: Bool, completion: @escaping (Bool) -> Void) {
        note("deleteCollectedData"); completion(true)
    }
    func setUserIdentifier(_ identifier: String?) { note("setUserIdentifier") }
    func getUserIdentifier() -> String? { note("getUserIdentifier"); return nil }
    func clearUserIdentifier() { note("clearUserIdentifier") }
    func setAttribute(_ name: String, value: Any) -> Bool { note("setAttribute"); return true }
    func getAttribute(_ name: String) -> Any? { note("getAttribute"); return nil }
    func clearAttribute(_ name: String) -> Bool { note("clearAttribute"); return true }
    func clearAllAttributes() -> Bool { note("clearAllAttributes"); return true }
    func getAllAttributes() -> [String: Any]? { note("getAllAttributes"); return nil }
    func getLaunchOptions() -> [String: Any] { note("getLaunchOptions"); return [:] }
    func getHostLaunchOptions() -> [String: Any] { note("getHostLaunchOptions"); return [:] }
    func event(_ name: String, params: [String: Any]?) { note("event") }
    func trace(_ name: String, value: Any) { note("trace") }
    func startBlackout() { note("startBlackout") }
    func endBlackout() { note("endBlackout") }
    func isBlackout() -> Bool { note("isBlackout"); return false }
    func captureViewHierarchy() { note("captureViewHierarchy") }
    func setReportColor(_ name: ReportColorName, _ color: ReportColor) { note("setReportColor") }
    func reportColor(_ name: ReportColorName) -> ReportColor? { note("reportColor"); return nil }
    func logException(name: String, reason: String, options: [String: Any]?) { note("logException") }
    func logUnhandledException(name: String, reason: String) { note("logUnhandledException") }
    func testCrash() { note("testCrash") }
    func upload(summary: String, description: String, severity: Int?, labels: [String]?, videoIncluded: Bool) { note("upload") }
    func showReportDialog(summary: String?, description: String?, severity: Int?, labels: [String]?) { note("showReportDialog") }
    func notify(title: String, body: String?, severity: Int?, fields: [String: String]?, urgent: Bool) { note("notify") }
    func createReport(completion: @escaping (ReportModel?) -> Void) { note("createReport"); completion(ProbeReport(self)) }
    func uploadReport(_ report: ReportModel, completion: @escaping () -> Void) { note("uploadReport"); completion() }
    func startTransaction(name: String, operation: String, attributes: [String: Any]?) -> SpanModel? {
        note("startTransaction"); return ProbeSpan(self, id: "p1")
    }
}

/// A created report that records the thread of the calls made on it.
final class ProbeReport: ReportModel {
    private unowned let probe: ThreadProbeDriver
    init(_ probe: ThreadProbeDriver) { self.probe = probe }
    var summary: String? { probe.note("report.read"); return nil }
    var reportDescription: String? { probe.note("report.read"); return nil }
    var severity: Int { probe.note("report.read"); return 0 }
    var labels: [String] { probe.note("report.read"); return [] }
    var attributes: [String: Any] { probe.note("report.read"); return [:] }
    var attachmentNames: [String] { probe.note("report.read"); return [] }
    var videoIncluded: Bool { probe.note("report.read"); return true }
    func isSame(as other: ReportModel) -> Bool { other === self }
    func setSummary(_ value: String?) { probe.note("report.setSummary") }
    func setDescription(_ value: String?) { probe.note("report.setDescription") }
    func setSeverity(_ value: Int) { probe.note("report.setSeverity") }
    func setLabels(_ value: [String]) { probe.note("report.setLabels") }
    func setVideoIncluded(_ value: Bool) { probe.note("report.setVideoIncluded") }
    func setAttribute(_ name: String, value: Any) { probe.note("report.setAttribute") }
    func clearAttribute(_ name: String) { probe.note("report.clearAttribute") }
    func clearAllAttributes() { probe.note("report.clearAllAttributes") }
    func addAttachment(name: String, data: Data) -> Bool { probe.note("report.addAttachment"); return true }
    func clearAllAttachments() { probe.note("report.clearAllAttachments") }
}

final class ProbeSpan: SpanModel {
    private unowned let probe: ThreadProbeDriver
    private let id: String
    var spanId: String { probe.note("span.read"); return id }
    var traceId: String { probe.note("span.read"); return "t-" + id }
    private var finished = false
    var isFinished: Bool { probe.note("span.read"); return finished }
    var sampled: Bool? { probe.note("span.read"); return true }
    init(_ probe: ThreadProbeDriver, id: String) { self.probe = probe; self.id = id }
    func setName(_ value: String) { probe.note("span.setName") }
    func setDescription(_ value: String?) -> Bool { probe.note("span.setDescription"); return true }
    func setAttribute(_ name: String, value: Any) { probe.note("span.setAttribute") }
    func setStatus(_ status: Int) -> Bool { probe.note("span.setStatus"); return true }
    func startChild(operation: String, description: String?) -> SpanModel? { probe.note("span.startChild"); return ProbeSpan(probe, id: id + ".1") }
    func finish(status: Int?) { probe.note("span.finish"); finished = true }
}
