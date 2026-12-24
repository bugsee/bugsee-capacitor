@testable import BugseePlugin
import Bugsee
import XCTest

/// Created reports (A37): the handle registry, validation, the bounded file read, deadlines, release.
final class CreatedReportTests: XCTestCase {
    private var tick: Int64 = 0
    private var dir: URL!

    override func setUp() {
        super.setUp()
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("bugsee-created-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: dir)
        super.tearDown()
    }

    private struct Env {
        let rig: Rig
        let manual: ManualScheduler
        var ops: CreatedReportOps { rig.core.reports }
        var log: CreatedReportCallLog { rig.driver.created }
    }

    private func env(stopDeadline: TimeInterval = 10) -> Env {
        let manual = ManualScheduler()
        let rig = Rig(stopDeadline: stopDeadline, scheduler: manual.scheduler)
        rig.state.createdReports.clock = { [unowned self] in self.tick }
        return Env(rig: rig, manual: manual)
    }

    private func create(_ e: Env, _ ttl: Any? = 600000) -> BridgeResult {
        var out: [BridgeResult] = []
        let exp = expectation(description: "create")
        e.ops.create(timeToLiveMs: ttl) { r in out.append(r); exp.fulfill() }
        wait(for: [exp], timeout: 10)
        return out[0]
    }

    private func handle(_ e: Env) -> String {
        guard case .success(let d) = create(e), let h = d["handle"] as? String else { XCTFail("no handle"); return "" }
        return h
    }

    private func upload(_ e: Env, _ h: Any?) -> BridgeResult {
        var out: [BridgeResult] = []
        let exp = expectation(description: "upload")
        e.ops.upload(handle: h) { r in out.append(r); exp.fulfill() }
        wait(for: [exp], timeout: 10)
        return out[0]
    }

    private func file(_ bytes: Int) -> String {
        let url = dir.appendingPathComponent(UUID().uuidString)
        try! Data(repeating: 7, count: bytes).write(to: url)
        return url.path
    }

    private func snapshot(_ e: Env, _ h: String) -> [String: Any] {
        guard case .success(let d) = e.ops.read(handle: h), let text = d["json"] as? String,
              let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { XCTFail("no snapshot"); return [:] }
        return obj
    }

    // MARK: create

    func testCreateReturnsAHandleOnMainAndSchedulesTheTimeToLive() {
        let e = env()
        XCTAssertEqual(handle(e), "cr-1")
        XCTAssertEqual(e.log.createCalls, [true])
        XCTAssertTrue(e.manual.has(600))
        XCTAssertFalse(e.manual.has(CreatedReportOps.createTimeout))
    }

    func testCreateAcceptsBothEndsOfTheRange() {
        let e = env()
        XCTAssertSuccess(create(e, 1000)); _ = e.ops.discard(handle: "cr-1")
        XCTAssertSuccess(create(e, 3_600_000)); _ = e.ops.discard(handle: "cr-2")
        XCTAssertSuccess(create(e, 5000.0))
    }

    func testCreateRejectsABadTimeToLiveInvalid() {
        let e = env()
        for bad in [nil, NSNull(), "600000", true, 999, 3_600_001, 1500.5, Double.nan, Double.infinity, 0, -1] as [Any?] {
            XCTAssertFailure(create(e, bad), "bugsee.createReport.invalid")
        }
        XCTAssertTrue(e.log.createCalls.isEmpty)
    }

    func testOnlyOneReportIsOutstanding() {
        let e = env()
        _ = handle(e)
        XCTAssertFailure(create(e), "bugsee.createReport.unavailable")
        XCTAssertEqual(e.log.createCalls.count, 1)
    }

    func testAReportBeingCreatedCountsAsOutstanding() {
        let e = env()
        e.log.answerCreate = false
        var first: [BridgeResult] = []
        e.ops.create(timeToLiveMs: 600000) { first.append($0) }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertTrue(first.isEmpty)
        XCTAssertFailure(create(e), "bugsee.createReport.unavailable")
        e.log.pendingCreates[0](FakeReport())
        XCTAssertEqual(first.count, 1)
        XCTAssertSuccess(first[0])
    }

    func testCreateTimesOutFailedAndALateReportIsDiscarded() {
        let e = env()
        e.log.answerCreate = false
        var out: [BridgeResult] = []
        e.ops.create(timeToLiveMs: 600000) { out.append($0) }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.manual.fire(CreatedReportOps.createTimeout)
        XCTAssertEqual(out.count, 1)
        XCTAssertFailure(out[0], "bugsee.createReport.failed")
        let late = FakeReport()
        e.log.pendingCreates[0](late)
        XCTAssertEqual(out.count, 1)
        e.manual.fire(0)
        XCTAssertEqual(late.attachmentClears, 1)
        e.log.answerCreate = true
        XCTAssertEqual(handle(e), "cr-1")
    }

    func testCreateFailsWhenTheSdkAnswersNothing() {
        let e = env()
        e.log.answerCreate = false
        var out: [BridgeResult] = []
        e.ops.create(timeToLiveMs: 600000) { out.append($0) }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.log.pendingCreates[0](nil)
        XCTAssertFailure(out[0], "bugsee.createReport.failed")
        e.log.answerCreate = true
        XCTAssertSuccess(create(e))
    }

    func testMoreThanSixReportsInAMinuteAreRefusedUntilTheWindowPasses() {
        let e = env()
        for i in 1...CreatedReports.rateLimit {
            let h = handle(e)
            XCTAssertEqual(h, "cr-\(i)")
            XCTAssertSuccess(e.ops.discard(handle: h))
        }
        XCTAssertFailure(create(e), "bugsee.createReport.unavailable")
        tick += CreatedReports.rateWindowMs - 1
        XCTAssertFailure(create(e), "bugsee.createReport.unavailable")
        tick += 1
        XCTAssertEqual(handle(e), "cr-7")
    }

    // MARK: ttl, release

    func testAReportExpiresAtItsTimeToLive() {
        let e = env()
        let h = handle(e)
        let report = e.log.made[0]
        e.manual.fire(600)
        XCTAssertFailure(e.ops.read(handle: h), "bugsee.readReport.stale")
        XCTAssertFailure(e.ops.update(handle: h, json: "{}"), "bugsee.updateReport.stale")
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "n", data: "aGk=", path: nil), "bugsee.addAttachment.stale")
        XCTAssertFailure(upload(e, h), "bugsee.uploadReport.stale")
        XCTAssertFailure(e.ops.discard(handle: h), "bugsee.discardReport.stale")
        XCTAssertEqual(report.attachmentClears, 1)
        XCTAssertSuccess(create(e))
    }

    func testASuccessfulStopReleasesTheReport() {
        let e = env()
        let h = handle(e)
        let report = e.log.made[0]
        let exp = expectation(description: "stop")
        e.rig.core.stop { _ in exp.fulfill() }
        wait(for: [exp], timeout: 10)
        XCTAssertFailure(e.ops.read(handle: h), "bugsee.readReport.stale")
        e.manual.fire(0)
        XCTAssertEqual(report.attachmentClears, 1)
        XCTAssertSuccess(create(e))
    }

    func testAReportCreatedWhileTheStopIsRunningIsReleasedWhenTheStopAnswers() {
        let e = env()
        e.rig.driver.completeStop = false
        var stopped: [BridgeResult] = []
        e.rig.core.stop { stopped.append($0) }
        let h = handle(e)   // JS keeps sending calls until the stop answers
        XCTAssertSuccess(e.ops.read(handle: h))
        let deadline = Date().addingTimeInterval(5)
        while e.rig.driver.stops == 0 && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.manual.fire(0)
        XCTAssertEqual(e.log.made[0].attachmentClears, 0)
        e.rig.driver.pendingStop?()
        XCTAssertEqual(stopped.count, 1)
        XCTAssertFailure(e.ops.read(handle: h), "bugsee.readReport.stale")
        e.manual.fire(0)
        XCTAssertEqual(e.log.made[0].attachmentClears, 1)
    }

    func testRemoveAttributeAloneRemovesOnlyThatAttribute() {
        let e = env()
        let h = handle(e)
        let r = e.log.made[0]
        r.attributes = ["old": 1, "other": 2]
        XCTAssertSuccess(e.ops.update(handle: h, json: json(["removeAttribute": "old"])))
        XCTAssertNil(r.attributes["old"])
        XCTAssertEqual(r.attributes["other"] as? Int, 2)
    }

    func testTheStartOfAStopReleasesTheHeldReportBeforeTheStopAnswers() {
        let e = env()
        e.rig.driver.completeStop = false
        let h = handle(e)
        e.rig.core.stop { _ in }
        let deadline = Date().addingTimeInterval(5)
        while e.rig.driver.pendingStop == nil && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertNotNil(e.rig.driver.pendingStop, "the stop is running and has not answered")
        XCTAssertFailure(e.ops.read(handle: h), "bugsee.readReport.stale")
    }

    func testAStopWhileCreatingRefusesTheLateReport() {
        let e = env()
        e.rig.driver.completeStop = false
        e.log.answerCreate = false
        var out: [BridgeResult] = []
        e.ops.create(timeToLiveMs: 600000) { out.append($0) }
        var deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.rig.core.stop { _ in }
        deadline = Date().addingTimeInterval(5)
        while e.rig.driver.pendingStop == nil && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertNotNil(e.rig.driver.pendingStop)
        let late = FakeReport()
        e.log.pendingCreates[0](late)
        XCTAssertEqual(out.count, 1)
        XCTAssertFailure(out[0], "bugsee.createReport.failed")
        e.manual.fire(0)
        XCTAssertEqual(late.attachmentClears, 1, "the late report is refused and its attachments cleared")
    }

    func testTheStartOfAStopAnswersAWaitingCreateAtOnce() {
        let e = env()
        e.rig.driver.completeStop = false
        e.log.answerCreate = false
        var out: [BridgeResult] = []
        e.ops.create(timeToLiveMs: 600000) { out.append($0) }
        var deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.rig.core.stop { _ in }
        deadline = Date().addingTimeInterval(5)
        while e.rig.driver.pendingStop == nil && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertNotNil(e.rig.driver.pendingStop)
        XCTAssertEqual(out.count, 1, "answered before the stop answers")
        XCTAssertFailure(out[0], "bugsee.createReport.failed")
    }

    func testAReleaseBeforeTheQueuedCreateReachesMainNeverAsksTheSdk() {
        let e = env()
        var out: [BridgeResult] = []
        // The test runs on main, so the hop main-ward that create queues cannot run until this thread yields.
        DispatchQueue.global().async { e.ops.create(timeToLiveMs: 600000) { r in DispatchQueue.main.async { out.append(r) } } }
        let deadline = Date().addingTimeInterval(10)
        while !e.manual.has(CreatedReportOps.createTimeout) && Date() < deadline { Thread.sleep(forTimeInterval: 0.005) }
        XCTAssertTrue(e.manual.has(CreatedReportOps.createTimeout), "the slot is reserved")
        e.ops.release()
        let windowEnd = Date().addingTimeInterval(0.3)
        while Date() < windowEnd { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertEqual(e.log.made.count, 0, "the SDK was not asked for a report")
        XCTAssertEqual(out.count, 1)
        XCTAssertFailure(out[0], "bugsee.createReport.failed")
    }

    func testAPageStartReleasesTheReport() {
        let e = env()
        let h = handle(e)
        e.rig.state.pageStarted()
        XCTAssertFailure(e.ops.read(handle: h), "bugsee.readReport.stale")
        e.manual.fire(0)
        XCTAssertEqual(e.log.made[0].attachmentClears, 1)
    }

    func testAReleaseWhileCreatingRefusesTheLateReport() {
        let e = env()
        e.log.answerCreate = false
        var out: [BridgeResult] = []
        e.ops.create(timeToLiveMs: 600000) { out.append($0) }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.ops.release()
        let late = FakeReport()
        e.log.pendingCreates[0](late)
        XCTAssertFailure(out[0], "bugsee.createReport.failed")
        e.manual.fire(0)
        XCTAssertEqual(late.attachmentClears, 1)
    }

    func testAReleaseWhileTheSdkNeverAnswersRejectsTheCreateAtOnce() {
        let e = env()
        e.log.answerCreate = false
        var out: [BridgeResult] = []
        e.ops.create(timeToLiveMs: 600000) { out.append($0) }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertTrue(out.isEmpty)
        e.ops.release()
        XCTAssertEqual(out.count, 1)
        XCTAssertFailure(out[0], "bugsee.createReport.failed")
        e.manual.fire(CreatedReportOps.createTimeout)
        XCTAssertEqual(out.count, 1, "answered once")
    }

    func testALateReportFromAnOldReservationNeverTakesTheSlotOfANewOne() {
        let e = env()
        e.log.answerCreate = false
        e.ops.create(timeToLiveMs: 600000) { _ in }
        var deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.manual.fire(CreatedReportOps.createTimeout)
        var second: [BridgeResult] = []
        e.ops.create(timeToLiveMs: 600000) { second.append($0) }
        deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.count < 2 && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        let stale = FakeReport()
        e.log.pendingCreates[0](stale)
        XCTAssertTrue(second.isEmpty, "the new reservation is still waiting")
        e.manual.fire(0)
        XCTAssertEqual(stale.attachmentClears, 1)
        e.log.pendingCreates[1](FakeReport())
        XCTAssertEqual(second.count, 1)
        XCTAssertSuccess(second[0])
        XCTAssertSuccess(e.ops.read(handle: "cr-1"))
    }

    // MARK: owner release (the plugin instance is deallocated)

    private func createAs(_ e: Env, owner: Int) -> String? {
        var out: [BridgeResult] = []
        let exp = expectation(description: "create")
        e.ops.create(owner: owner, timeToLiveMs: 600000) { r in out.append(r); exp.fulfill() }
        wait(for: [exp], timeout: 10)
        if case .success(let d) = out[0] { return d["handle"] as? String }
        return nil
    }

    func testTheOwnersReleaseDropsItsHeldReportAndClearsItsAttachments() {
        let e = env()
        let h = createAs(e, owner: 7)!
        e.ops.releaseOwned(by: 7)
        XCTAssertFailure(e.ops.read(handle: h), "bugsee.readReport.stale")
        e.manual.fire(0)
        XCTAssertEqual(e.log.made[0].attachmentClears, 1)
        // the slot is free again
        XCTAssertNotNil(createAs(e, owner: 8))
    }

    func testAnotherInstancesReleaseLeavesTheReportAlone() {
        let e = env()
        let h = createAs(e, owner: 7)!
        e.ops.releaseOwned(by: 8)
        e.ops.releaseOwned(by: 0)
        XCTAssertSuccess(e.ops.read(handle: h))
        e.manual.fire(0)
        XCTAssertEqual(e.log.made[0].attachmentClears, 0)
    }

    func testTheOwnersReleaseAnswersItsWaitingCreateAtOnceAndRefusesTheLateReport() {
        let e = env()
        e.log.answerCreate = false
        var out: [BridgeResult] = []
        e.ops.create(owner: 7, timeToLiveMs: 600000) { out.append($0) }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.ops.releaseOwned(by: 8)
        XCTAssertTrue(out.isEmpty, "another instance's reservation is left alone")
        e.ops.releaseOwned(by: 7)
        XCTAssertEqual(out.count, 1)
        XCTAssertFailure(out[0], "bugsee.createReport.failed")
        let late = FakeReport()
        e.log.pendingCreates[0](late)
        XCTAssertEqual(out.count, 1, "answered once")
        e.manual.fire(0)
        XCTAssertEqual(late.attachmentClears, 1)
        XCTAssertFailure(e.ops.read(handle: "cr-1"), "bugsee.readReport.stale")
    }

    func testAReleaseAfterAPageStartDropsOnlyTheReportOfTheInstanceThatIsGone() {
        let e = env()
        _ = createAs(e, owner: 7)
        e.rig.state.pageStarted()
        // another instance's report made after the page start is left alone
        let next = createAs(e, owner: 8)!
        e.ops.releaseOwned(by: 7)
        XCTAssertSuccess(e.ops.read(handle: next))
        e.ops.releaseOwned(by: 8)
        e.ops.releaseOwned(by: 8)   // a repeated release is harmless
        XCTAssertFailure(e.ops.read(handle: next), "bugsee.readReport.stale")
        // one instance reloading its page: the report of the new page goes with the instance
        let first = createAs(e, owner: 9)!
        e.rig.state.pageStarted()
        XCTAssertFailure(e.ops.read(handle: first), "bugsee.readReport.stale")
        let second = createAs(e, owner: 9)!
        e.ops.releaseOwned(by: 9)
        XCTAssertFailure(e.ops.read(handle: second), "bugsee.readReport.stale")
    }

    func testADiscardedReportIsNotReleasedAgainByItsOwner() {
        let e = env()
        let h = createAs(e, owner: 7)!
        XCTAssertSuccess(e.ops.discard(handle: h))
        e.ops.releaseOwned(by: 7)
        e.manual.fire(0)
        XCTAssertEqual(e.log.made[0].attachmentClears, 1, "cleared once, by the discard")
    }

    func testHandlesAreNeverReused() {
        let e = env()
        let a = handle(e)
        XCTAssertSuccess(e.ops.discard(handle: a))
        let b = handle(e)
        XCTAssertEqual(a, "cr-1")
        XCTAssertEqual(b, "cr-2")
        XCTAssertFailure(e.ops.read(handle: a), "bugsee.readReport.stale")
    }

    func testTheFilenameHandedToTheSdkIsALastPathComponent() {
        XCTAssertEqual(RealReport.safeFilename("a.txt"), "a.txt")
        XCTAssertEqual(RealReport.safeFilename("../../x.log"), "x.log")
        XCTAssertEqual(RealReport.safeFilename("a\\b/c.txt"), "c.txt")
        XCTAssertEqual(RealReport.safeFilename(".hidden"), "hidden")
        XCTAssertEqual(RealReport.safeFilename(".."), "attachment")
        XCTAssertEqual(RealReport.safeFilename("/"), "attachment")
        XCTAssertEqual(RealReport.safeFilename("logs/\u{0301}x.txt"), "\u{0301}x.txt", "a combining mark after a separator does not hide it")
        XCTAssertEqual(RealReport.safeFilename(".\u{0301}x"), "\u{0301}x", "a combining mark after a dot does not hide it")
    }

    func testTheRealSdkAttachmentFactoryAnswersForEmptyData() {
        // The wrapper accepts an empty attachment (A37), so the SDK's factory must not refuse it.
        XCTAssertNotNil(BugseeAttachment(name: "n", filename: "n", data: Data()))
    }

    func testOpenFailuresSplitTheSameWayAsOnAndroid() {
        for code in [EPERM, ENOENT, ENXIO, EACCES, ENOTDIR, EISDIR, ENAMETOOLONG, ELOOP] {
            guard case .invalid = CreatedReportOps.reasonForErrno(code) else { XCTFail("errno \(code)"); continue }
        }
        for code in [EIO, ENOMEM, EMFILE, Int32(0)] {
            guard case .failed = CreatedReportOps.reasonForErrno(code) else { XCTFail("errno \(code)"); continue }
        }
    }

    func testAFifoInPlaceOfAFileIsInvalidAndDoesNotBlock() {
        let e = env()
        let h = handle(e)
        let fifo = dir.appendingPathComponent("pipe").path
        XCTAssertEqual(mkfifo(fifo, 0o600), 0)
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "n", data: nil, path: fifo), "bugsee.addAttachment.invalid")
    }

    func testMalformedHandlesAreInvalidNotStale() {
        let e = env()
        _ = handle(e)
        for bad in [nil, "", 5, NSNull()] as [Any?] {
            XCTAssertFailure(e.ops.read(handle: bad), "bugsee.readReport.invalid")
            XCTAssertFailure(e.ops.update(handle: bad, json: "{}"), "bugsee.updateReport.invalid")
            XCTAssertFailure(e.ops.addAttachment(handle: bad, name: "n", data: "aGk=", path: nil), "bugsee.addAttachment.invalid")
            XCTAssertFailure(upload(e, bad), "bugsee.uploadReport.invalid")
            XCTAssertFailure(e.ops.discard(handle: bad), "bugsee.discardReport.invalid")
        }
        XCTAssertFailure(e.ops.read(handle: "cr-99"), "bugsee.readReport.stale")
    }

    // MARK: read, update

    func testReadAnswersTheSnapshot() {
        let e = env()
        let h = handle(e)
        let r = e.log.made[0]
        r.summary = "sum"; r.severity = 4; r.labels = ["a", "b"]; r.videoIncluded = false
        r.attributes = ["s": "x", "n": 3, "d": 1.5, "b": true, "o": [1]]
        _ = r.addAttachment(name: "f.txt", data: Data([1]))
        let s = snapshot(e, h)
        XCTAssertEqual(s["summary"] as? String, "sum")
        XCTAssertTrue(s["description"] is NSNull)
        XCTAssertEqual(s["severity"] as? Int, 4)
        XCTAssertEqual(s["labels"] as? [String], ["a", "b"])
        XCTAssertEqual(s["attachmentNames"] as? [String], ["f.txt"])
        XCTAssertEqual(s["videoIncluded"] as? Bool, false)
        let attrs = s["attributes"] as! [String: Any]
        XCTAssertEqual(attrs["s"] as? String, "x")
        XCTAssertEqual(attrs["n"] as? Int, 3)
        XCTAssertEqual(attrs["d"] as? Double, 1.5)
        XCTAssertEqual(attrs["b"] as? Bool, true)
        XCTAssertNil(attrs["o"])
    }

    func testUpdateAppliesEveryField() {
        let e = env()
        let h = handle(e)
        let r = e.log.made[0]
        r.attributes = ["old": 1, "other": 2]
        let patch = json(["summary": "s", "description": NSNull(), "severity": 4, "labels": ["x", "y"], "videoIncluded": false,
                          "clearAttributes": true, "attributeName": "plan", "attributeJson": "\"pro\"", "removeAttribute": "old"])
        XCTAssertSuccess(e.ops.update(handle: h, json: patch))
        XCTAssertEqual(r.summary, "s")
        XCTAssertNil(r.reportDescription)
        XCTAssertEqual(r.severity, 4)
        XCTAssertEqual(r.labels, ["x", "y"])
        XCTAssertFalse(r.videoIncluded)
        XCTAssertEqual(r.attributes["plan"] as? String, "pro")
        XCTAssertNil(r.attributes["other"])
    }

    func testAnEmptyPatchIsAccepted() {
        let e = env()
        XCTAssertSuccess(e.ops.update(handle: handle(e), json: "{}"))
    }

    func testUpdatePassesAttributeNumbersAsIntegerOrDouble() {
        let e = env()
        let h = handle(e)
        let r = e.log.made[0]
        XCTAssertSuccess(e.ops.update(handle: h, json: json(["attributeName": "i", "attributeJson": "7"])))
        XCTAssertSuccess(e.ops.update(handle: h, json: json(["attributeName": "d", "attributeJson": "7.5"])))
        XCTAssertSuccess(e.ops.update(handle: h, json: json(["attributeName": "b", "attributeJson": "true"])))
        let i = r.attributes["i"] as? NSNumber
        let d = r.attributes["d"] as? NSNumber
        XCTAssertEqual(i?.intValue, 7)
        XCTAssertFalse(i.map { CFNumberIsFloatType($0) } ?? true, "an integer reaches the SDK as an integer")
        XCTAssertEqual(d?.doubleValue, 7.5)
        XCTAssertTrue(d.map { CFNumberIsFloatType($0) } ?? false, "a fraction reaches the SDK as a double")
        XCTAssertEqual((r.attributes["b"] as? NSNumber)?.boolValue, true)
    }

    func testEveryPaddingShapeDecodesLikeTheReferenceDecoder() {
        for length in 0...9 {
            let bytes = Data((0..<length).map { UInt8(truncatingIfNeeded: $0 * 37 + 11) })
            XCTAssertEqual(CreatedReportOps.decodeBase64(bytes.base64EncodedString()), bytes, "length \(length)")
        }
    }

    func testUpdateRejectsAnyBadFieldAndChangesNothing() {
        let e = env()
        let h = handle(e)
        let r = e.log.made[0]
        let bad = ["not json", "[]", "null", "{\"unknown\":1}", "{\"summary\":5}", "{\"description\":true}", "{\"severity\":0}", "{\"severity\":6}",
                   "{\"severity\":2.5}", "{\"severity\":\"3\"}", "{\"labels\":\"a\"}", "{\"labels\":[1]}", "{\"videoIncluded\":\"no\"}",
                   "{\"attributeName\":\"a\"}", "{\"attributeJson\":\"1\"}", "{\"attributeName\":\"\",\"attributeJson\":\"1\"}",
                   "{\"attributeName\":\"a\",\"attributeJson\":\"{}\"}", "{\"attributeName\":\"a\",\"attributeJson\":\"null\"}",
                   "{\"removeAttribute\":\"\"}", "{\"removeAttribute\":3}", "{\"clearAttributes\":false}", "{\"summary\":\"ok\",\"severity\":9}"]
        for patch in bad { XCTAssertFailure(e.ops.update(handle: h, json: patch), "bugsee.updateReport.invalid", file: #filePath, line: #line) }
        XCTAssertFailure(e.ops.update(handle: h, json: nil), "bugsee.updateReport.invalid")
        XCTAssertFailure(e.ops.update(handle: h, json: 5), "bugsee.updateReport.invalid")
        XCTAssertNil(r.summary)
        XCTAssertEqual(r.severity, 0)
        XCTAssertTrue(r.labels.isEmpty)
        XCTAssertSuccess(e.ops.update(handle: h, json: "{}"))
    }

    // MARK: attachments

    func testADataAttachmentIsDecodedAndAdded() {
        let e = env()
        let h = handle(e)
        XCTAssertSuccess(e.ops.addAttachment(handle: h, name: "hello.txt", data: Data("hello".utf8).base64EncodedString(), path: nil))
        XCTAssertSuccess(e.ops.addAttachment(handle: h, name: "empty", data: "", path: NSNull()))
        let r = e.log.made[0]
        XCTAssertEqual(r.attachments[0].name, "hello.txt")
        XCTAssertEqual(r.attachments[0].data, Data("hello".utf8))
        XCTAssertEqual(r.attachments[1].data.count, 0)
    }

    func testThreeMegabytesOfDataIsAcceptedAndOneByteMoreIsNot() {
        let e = env()
        let h = handle(e)
        XCTAssertSuccess(e.ops.addAttachment(handle: h, name: "big", data: Data(count: 3 * 1024 * 1024).base64EncodedString(), path: nil))
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "bigger", data: Data(count: 3 * 1024 * 1024 + 1).base64EncodedString(), path: nil),
                         "bugsee.addAttachment.invalid")
        XCTAssertEqual(e.log.made[0].attachments.count, 1)
    }

    func testAttachmentArgumentsAreValidated() {
        let e = env()
        let h = handle(e)
        let ok = "aGk="
        let long = String(repeating: "x", count: 256)
        let cases: [(Any?, Any?, Any?)] = [
            (nil, ok, nil), ("", ok, nil), (5, ok, nil), ("a\nb", ok, nil), ("a\u{7f}", ok, nil), (long, ok, nil),
            ("n", nil, nil), ("n", NSNull(), NSNull()), ("n", ok, "/tmp/x"), ("n", 5, nil), ("n", nil, 5),
            ("n", "abc", nil), ("n", "ab=c", nil), ("n", "====", nil), ("n", "a===", nil), ("n", "aGk", nil), ("n", " aGk=", nil), ("n", "aGk=\n", nil),
            ("n", nil, "relative/path"), ("n", nil, "file:///tmp/x"), ("n", nil, ""), ("n", nil, "/tmp/a\u{0}b"),
        ]
        for c in cases {
            XCTAssertFailure(e.ops.addAttachment(handle: h, name: c.0, data: c.1, path: c.2), "bugsee.addAttachment.invalid")
        }
        XCTAssertTrue(e.log.made[0].attachments.isEmpty)
        XCTAssertSuccess(e.ops.addAttachment(handle: h, name: String(repeating: "x", count: 255), data: ok, path: nil))
    }

    func testASixthAttachmentIsRefused() {
        let e = env()
        let h = handle(e)
        for i in 0..<5 { XCTAssertSuccess(e.ops.addAttachment(handle: h, name: "a\(i)", data: "aGk=", path: nil)) }
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "a5", data: "aGk=", path: nil), "bugsee.addAttachment.invalid")
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "a5", data: nil, path: file(5)), "bugsee.addAttachment.invalid")
        XCTAssertEqual(e.log.made[0].attachments.count, 5)
    }

    func testAnSdkRefusalIsFailed() {
        let e = env()
        let h = handle(e)
        e.log.made[0].refuseAttachment = true
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "n", data: "aGk=", path: nil), "bugsee.addAttachment.failed")
    }

    func testAFileIsReadIntoMemoryAndAttached() {
        let e = env()
        let h = handle(e)
        let path = file(1000)
        XCTAssertSuccess(e.ops.addAttachment(handle: h, name: "log.txt", data: nil, path: path))
        XCTAssertEqual(e.log.made[0].attachments[0].data.count, 1000)
        try? FileManager.default.removeItem(atPath: path)
        XCTAssertEqual(e.log.made[0].attachments[0].data.count, 1000, "later changes to the file change nothing")
    }

    func testAFileSymlinkIsFollowedToARegularFile() {
        let e = env()
        let h = handle(e)
        let target = file(10)
        let link = dir.appendingPathComponent("link").path
        try! FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: target)
        XCTAssertSuccess(e.ops.addAttachment(handle: h, name: "l", data: nil, path: link))
    }

    func testAPathIsOpenedAsGivenNotTidiedUp() {
        let e = env()
        let h = handle(e)
        let path = file(10)
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "a", data: nil, path: path + "/"), "bugsee.addAttachment.invalid")
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "b", data: nil, path: dir.appendingPathComponent("missing/../" + (path as NSString).lastPathComponent).path), "bugsee.addAttachment.invalid")
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "c", data: nil, path: path + "/../" + (path as NSString).lastPathComponent), "bugsee.addAttachment.invalid")
        XCTAssertEqual(e.log.made[0].attachments.count, 0)
    }

    func testThreeMegabytesOfFileIsAcceptedAndOneByteMoreIsInvalid() {
        let e = env()
        let h = handle(e)
        XCTAssertSuccess(e.ops.addAttachment(handle: h, name: "ok", data: nil, path: file(3 * 1024 * 1024)))
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "big", data: nil, path: file(3 * 1024 * 1024 + 1)), "bugsee.addAttachment.invalid")
        XCTAssertEqual(e.log.made[0].attachments.count, 1)
        XCTAssertEqual(e.log.made[0].attachments[0].data.count, 3 * 1024 * 1024)
    }

    func testAHugeFileIsReadOnlyUpToTheBound() {
        let e = env()
        let h = handle(e)
        let url = dir.appendingPathComponent(UUID().uuidString)
        let fd = open(url.path, O_CREAT | O_WRONLY, 0o600)
        XCTAssertGreaterThanOrEqual(fd, 0)
        XCTAssertEqual(ftruncate(fd, 1 << 30), 0)   // 1 GB, sparse
        close(fd)
        func peakKB() -> Int { var u = rusage(); getrusage(RUSAGE_SELF, &u); return Int(u.ru_maxrss) / 1024 }   // bytes on Darwin
        let before = peakKB()
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "huge", data: nil, path: url.path), "bugsee.addAttachment.invalid")
        XCTAssertLessThan(peakKB() - before, 256 * 1024, "an unbounded read of the file would have held it in memory")
        XCTAssertEqual(e.log.made[0].attachments.count, 0)
    }

    func testAnEmptyFileIsAcceptedAndAMissingFileOrDirectoryIsInvalid() {
        let e = env()
        let h = handle(e)
        XCTAssertSuccess(e.ops.addAttachment(handle: h, name: "e", data: nil, path: file(0)))
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "n", data: nil, path: dir.appendingPathComponent("missing").path), "bugsee.addAttachment.invalid")
        XCTAssertFailure(e.ops.addAttachment(handle: h, name: "n", data: nil, path: dir.path), "bugsee.addAttachment.invalid")
        XCTAssertEqual(e.log.made[0].attachments.count, 1)
    }

    // MARK: upload, discard

    func testUploadTakesTheReportOnceAndOnMainAndSpendsTheHandle() {
        let e = env()
        let h = handle(e)
        XCTAssertSuccess(upload(e, h))
        XCTAssertEqual(e.log.uploaded.count, 1)
        XCTAssertTrue(e.log.uploaded[0].onMain)
        XCTAssertTrue(e.log.uploaded[0].report === e.log.made[0])
        XCTAssertFailure(upload(e, h), "bugsee.uploadReport.stale")
        XCTAssertFailure(e.ops.read(handle: h), "bugsee.readReport.stale")
        e.manual.fire(0)
        XCTAssertFalse(e.manual.has(600), "the time to live of the spent report was cancelled")
        XCTAssertEqual(handle(e), "cr-2")
        XCTAssertEqual(e.log.made[0].attachmentClears, 0, "an uploaded report keeps its attachments")
    }

    func testUploadFailsWhenTheSdkDoesNotAnswerInTime() {
        let e = env()
        let h = handle(e)
        e.log.autoUpload = false
        var out: [BridgeResult] = []
        e.ops.upload(handle: h) { out.append($0) }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingUploads.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertTrue(e.manual.has(CreatedReportOps.uploadTimeout))
        e.manual.fire(CreatedReportOps.uploadTimeout)
        XCTAssertEqual(out.count, 1)
        XCTAssertFailure(out[0], "bugsee.uploadReport.failed")
        e.log.pendingUploads[0]()
        XCTAssertEqual(out.count, 1)
    }

    func testAnAnswerInTimeCancelsTheDeadlineAndAnswersOnce() {
        let e = env()
        let h = handle(e)
        e.log.autoUpload = false
        var out: [BridgeResult] = []
        e.ops.upload(handle: h) { out.append($0) }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingUploads.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        e.log.pendingUploads[0]()
        e.log.pendingUploads[0]()
        XCTAssertEqual(out.count, 1)
        XCTAssertSuccess(out[0])
        XCTAssertFalse(e.manual.has(CreatedReportOps.uploadTimeout))
    }

    func testDiscardReleasesOnceAndClearsAttachmentsOffTheCallingThread() {
        let e = env()
        let h = handle(e)
        XCTAssertSuccess(e.ops.discard(handle: h))
        XCTAssertEqual(e.log.made[0].attachmentClears, 0)
        e.manual.fire(0)
        XCTAssertEqual(e.log.made[0].attachmentClears, 1)
        XCTAssertFailure(e.ops.discard(handle: h), "bugsee.discardReport.stale")
        XCTAssertEqual(handle(e), "cr-2")
        XCTAssertTrue(e.log.uploaded.isEmpty)
    }

    // MARK: the operation lock, late stops, descriptors

    private func blockingReport(_ e: Env, _ h: String) -> (release: DispatchSemaphore, entered: DispatchSemaphore) {
        let release = DispatchSemaphore(value: 0)
        let entered = DispatchSemaphore(value: 0)
        e.log.made[0].onAddAttachment = { entered.signal(); _ = release.wait(timeout: .now() + 10) }
        DispatchQueue.global().async { _ = e.ops.addAttachment(handle: h, name: "n", data: "aGk=", path: nil) }
        XCTAssertEqual(entered.wait(timeout: .now() + 10), .success)
        return (release, entered)
    }

    func testAnUploadWaitsForAnAttachmentThatIsBeingAdded() {
        let e = env()
        let h = handle(e)
        let (release, _) = blockingReport(e, h)
        let done = expectation(description: "upload")
        let started = DispatchSemaphore(value: 0)
        e.ops.beforeOperationLock = { started.signal() }
        DispatchQueue.global().async { e.ops.upload(handle: h) { _ in done.fulfill() } }
        XCTAssertEqual(started.wait(timeout: .now() + 10), .success, "the upload has reached the operation lock")
        // The main run loop runs during the window, so a hand-off to the SDK that was queued on main too early would execute and fail below.
        let windowEnd = Date().addingTimeInterval(0.3)
        while Date() < windowEnd { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertTrue(e.log.uploaded.isEmpty, "the SDK has not been handed the report yet")
        release.signal()
        wait(for: [done], timeout: 10)
        XCTAssertEqual(e.log.uploaded.count, 1)
    }

    func testADiscardAfterReleaseWaitsForAnAttachmentThatIsBeingAdded() {
        let e = env()
        let h = handle(e)
        let (release, _) = blockingReport(e, h)
        e.ops.release()
        let done = expectation(description: "discard")
        let started = DispatchSemaphore(value: 0)
        let finished = DispatchSemaphore(value: 0)
        e.ops.beforeOperationLock = { started.signal() }
        DispatchQueue.global().async { e.manual.fire(0); finished.signal(); done.fulfill() }
        XCTAssertEqual(started.wait(timeout: .now() + 10), .success, "the clear has reached the operation lock")
        XCTAssertEqual(finished.wait(timeout: .now() + 0.3), .timedOut, "the clear is still waiting for the attachment")
        XCTAssertEqual(e.log.made[0].attachmentClears, 0)
        release.signal()
        wait(for: [done], timeout: 10)
        XCTAssertEqual(e.log.made[0].attachmentClears, 1)
    }

    func testAStopThatAnswersAfterItsDeadlineStillReleasesAReportCreatedInBetween() {
        let e = env(stopDeadline: 0.1)
        e.rig.driver.completeStop = false
        let failed = expectation(description: "stop deadline")
        var stopped: [BridgeResult] = []
        e.rig.core.stop { stopped.append($0); failed.fulfill() }
        wait(for: [failed], timeout: 10)
        XCTAssertFailure(stopped[0], "bugsee.stop.failed")
        let h = handle(e)
        XCTAssertSuccess(e.ops.read(handle: h))
        e.rig.driver.pendingStop?()
        XCTAssertFailure(e.ops.read(handle: h), "bugsee.readReport.stale")
        XCTAssertEqual(stopped.count, 1)
    }

    func testALateAnswerOfAnEarlierStopNeverReleasesALaterRunsReport() {
        let e = env(stopDeadline: 0.1)
        e.rig.driver.completeStop = false
        let failed = expectation(description: "first stop deadline")
        e.rig.core.stop { _ in failed.fulfill() }
        wait(for: [failed], timeout: 10)
        let first = e.rig.driver.pendingStop
        e.rig.driver.completeStop = true
        let second = expectation(description: "second stop")
        e.rig.core.stop { _ in second.fulfill() }
        wait(for: [second], timeout: 10)
        let h = handle(e)   // a new run
        first?()            // the first stop finally answers
        XCTAssertSuccess(e.ops.read(handle: h))
        e.manual.fire(0)
        XCTAssertEqual(e.log.made[0].attachmentClears, 0)
    }

    func testASecondAnswerWithTheHeldReportDoesNotClearItsAttachments() {
        let e = env()
        e.log.answerCreate = false
        e.ops.create(timeToLiveMs: 600000) { _ in }
        let deadline = Date().addingTimeInterval(5)
        while e.log.pendingCreates.isEmpty && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        let report = FakeReport()
        let again = FakeReport()
        again.identity = report.identity   // the real driver wraps every answer anew
        e.log.pendingCreates[0](report)
        e.log.pendingCreates[0](again)   // the SDK answers twice with the same report
        XCTAssertSuccess(e.ops.addAttachment(handle: "cr-1", name: "n", data: "aGk=", path: nil))
        e.manual.fire(0)
        XCTAssertEqual(report.attachmentClears, 0)
        XCTAssertEqual(again.attachmentClears, 0)
        XCTAssertSuccess(e.ops.read(handle: "cr-1"))
        // and after the upload: the accepted report keeps its attachments
        let up = expectation(description: "upload")
        e.ops.upload(handle: "cr-1") { _ in up.fulfill() }
        wait(for: [up], timeout: 10)
        e.log.pendingCreates[0](again)
        e.manual.fire(0)
        XCTAssertEqual(report.attachmentClears, 0)
        XCTAssertEqual(again.attachmentClears, 0)
    }

    func testARepeatedStopCompletionNeverReleasesTheNextRunsReport() {
        let e = env()
        e.rig.driver.completeStop = false
        let stopped = expectation(description: "stop")
        e.rig.core.stop { _ in stopped.fulfill() }
        let deadline = Date().addingTimeInterval(5)
        while e.rig.driver.pendingStop == nil && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        let completion = e.rig.driver.pendingStop
        completion?()
        wait(for: [stopped], timeout: 10)
        let h = handle(e)   // a new run
        completion?()       // the SDK calls the same completion again
        XCTAssertSuccess(e.ops.read(handle: h))
    }

    func testAFileForAStaleHandleIsStaleAndTheFileIsNotRead() {
        let e = env()
        XCTAssertFailure(e.ops.addAttachment(handle: "cr-9", name: "n", data: nil, path: dir.appendingPathComponent("missing").path),
                         "bugsee.addAttachment.stale")
    }

    func testNoDescriptorIsLeftOpenByRefusedReads() {
        let e = env()
        let h = handle(e)
        let big = file(3 * 1024 * 1024 + 1)
        let fifo = dir.appendingPathComponent("pipe2").path
        XCTAssertEqual(mkfifo(fifo, 0o600), 0)
        func open() -> Int { (try? FileManager.default.contentsOfDirectory(atPath: "/dev/fd").count) ?? -1 }
        _ = e.ops.addAttachment(handle: h, name: "warm", data: nil, path: big)
        let before = open()
        XCTAssertGreaterThan(before, 0, "the descriptor table could be listed")
        for _ in 0..<100 {
            XCTAssertFailure(e.ops.addAttachment(handle: h, name: "n", data: nil, path: big), "bugsee.addAttachment.invalid")
            XCTAssertFailure(e.ops.addAttachment(handle: h, name: "n", data: nil, path: fifo), "bugsee.addAttachment.invalid")
            XCTAssertFailure(e.ops.addAttachment(handle: h, name: "n", data: nil, path: dir.path), "bugsee.addAttachment.invalid")
        }
        // A leak in any one of the three refusal paths adds one descriptor per round (100); the margin absorbs unrelated descriptors the process opens meanwhile.
        XCTAssertLessThan(open(), before + 30, "a refused read leaves no descriptor open")
    }
}
