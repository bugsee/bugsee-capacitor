@testable import BugseePlugin
import Bugsee
import Bugsee.SPI
import XCTest

/// The report handler (A52) on the iOS side: the SDK's callbacks complete exactly once and never block, a handler that cannot be run to its end
/// leaves the report stripped of video and attachments, nothing is touched when no handler is set. No SDK is launched.
final class ReportHandlerTests: XCTestCase {
    /// A report handed to a handler.
    final class HandlerFake: HandlerReport {
        var identity = NSObject()
        let reportId: String
        let kind: String
        var summary: String?
        var reportDescription: String?
        var severity = 0
        var labels: [String] = []
        var attributes: [String: Any] = [:]
        var attachments: [(name: String, data: Data)] = []
        var videoIncluded = true
        var stripCalls = 0
        var attachmentNames: [String] { attachments.map { $0.name } }
        init(_ id: String, kind: String = "bug") { reportId = id; self.kind = kind }
        func isSame(as other: ReportModel) -> Bool { (other as? HandlerFake).map { $0 === self } ?? false }
        func setSummary(_ value: String?) { summary = value }
        func setDescription(_ value: String?) { reportDescription = value }
        func setSeverity(_ value: Int) { severity = value }
        func setLabels(_ value: [String]) { labels = value }
        func setVideoIncluded(_ value: Bool) { videoIncluded = value }
        func setAttribute(_ name: String, value: Any) { attributes[name] = value }
        func clearAttribute(_ name: String) { attributes[name] = nil }
        func clearAllAttributes() { attributes = [:] }
        func addAttachment(name: String, data: Data) -> Bool { attachments.append((name, data)); return true }
        func clearAllAttachments() { attachments = [] }
        func strip() -> Bool { stripCalls += 1; videoIncluded = false; attachments = []; return true }
        var stripped: Bool { stripCalls > 0 && !videoIncluded && attachments.isEmpty }
    }

    private final class Sent {
        var events: [(handle: String, phase: String, reportId: String, type: String, deadlineMs: Int)] = []
        var listening = true
    }

    private var page = 1
    private var now: TimeInterval = 0
    private let manual = ManualScheduler()
    private let sent = Sent()
    private var marker = MemoryMarker()
    private var state: ReportHandlerState!
    private var pipeline: ReportHandlerPipeline!

    final class MemoryMarker: ReportHandlerMarker {
        var saved = 0
        func load() -> Int { saved }
        func save(_ phases: Int) { saved = phases }
    }

    override func setUp() {
        super.setUp()
        state = ReportHandlerState(marker: marker)
        pipeline = ReportHandlerPipeline(state: state, page: { [unowned self] in self.page }, scheduler: manual.scheduler)
        pipeline.clock = { [unowned self] in self.now }
        pipeline.setEmitter { [unowned self] handle, phase, id, type, deadline in
            guard self.sent.listening else { return false }
            self.sent.events.append((handle, phase, id, type, deadline))
            return true
        }
    }

    private func ask(_ report: HandlerFake, after: Bool = false, terminating: Bool = false, awaited: Bool = true, _ done: @escaping () -> Void) {
        pipeline.dispatch(after: after, report: report, isTerminating: terminating, awaited: awaited, completion: done)
    }

    // MARK: pass-through

    func testWithNoHandlerNothingIsRunTouchedOrEmitted() {
        var done = 0
        for after in [false, true] {
            for terminating in [false, true] {
                let report = HandlerFake("r")
                ask(report, after: after, terminating: terminating, awaited: !terminating) { done += 1 }
                XCTAssertEqual(report.stripCalls, 0)
            }
        }
        XCTAssertEqual(done, 4)
        XCTAssertTrue(sent.events.isEmpty)
        XCTAssertFalse(manual.has(ReportHandlerPipeline.liveDeadline))
    }

    func testAPhaseWithNoHandlerPassesThroughWhileTheOtherIsAsked() {
        pipeline.setPhases(before: true, after: false)
        var done = 0
        let a = HandlerFake("a")
        ask(a, after: true, terminating: true, awaited: false) { done += 1 }
        XCTAssertEqual(done, 1)
        XCTAssertEqual(a.stripCalls, 0)
        ask(HandlerFake("b")) { done += 1 }
        XCTAssertEqual(done, 1)   // waiting for JS
        XCTAssertEqual(sent.events.count, 1)
    }

    // MARK: the live path

    func testTheLivePathAsksJsAndCompletesOnceWhenJsAnswers() {
        pipeline.setPhases(before: true, after: true)
        let report = HandlerFake("r1", kind: "crash")
        var done = 0
        ask(report, after: true) { done += 1 }
        XCTAssertEqual(done, 0)
        XCTAssertEqual(sent.events.count, 1)
        XCTAssertEqual(sent.events[0].handle, "rh-1")
        XCTAssertEqual(sent.events[0].phase, "after")
        XCTAssertEqual(sent.events[0].reportId, "r1")
        XCTAssertEqual(sent.events[0].type, "crash")
        XCTAssertEqual(sent.events[0].deadlineMs, 20_000)
        pipeline.complete(handle: "rh-1", failed: false)
        XCTAssertEqual(done, 1)
        XCTAssertEqual(report.stripCalls, 0)
        XCTAssertEqual(manual.cancels, 1)
        pipeline.complete(handle: "rh-1", failed: false)
        pipeline.complete(handle: "rh-1", failed: true)
        XCTAssertEqual(done, 1)
        XCTAssertEqual(report.stripCalls, 0)
        XCTAssertEqual(pipeline.pendingCount, 0)
    }

    func testAFailedHandlerStripsAndTheAfterPhaseStripsAgainWithoutAsking() {
        pipeline.setPhases(before: true, after: true)
        let report = HandlerFake("r1")
        var done = 0
        ask(report) { done += 1 }
        pipeline.complete(handle: "rh-1", failed: true)
        XCTAssertEqual(done, 1)
        XCTAssertTrue(report.stripped)
        ask(report, after: true) { done += 1 }
        XCTAssertEqual(done, 2)
        XCTAssertEqual(sent.events.count, 1)
        XCTAssertEqual(report.stripCalls, 2)
    }

    func testAReportThatFailedInItsBeforePhaseIsStrippedAgainInAnAfterPhaseThatHasNoHandler() {
        pipeline.setPhases(before: true, after: false)
        let report = HandlerFake("r1")
        var done = 0
        ask(report) { done += 1 }
        pipeline.complete(handle: "rh-1", failed: true)
        ask(report, after: true) { done += 1 }
        XCTAssertEqual(done, 2)
        XCTAssertEqual(sent.events.count, 1)
        XCTAssertEqual(report.stripCalls, 2)
        let other = HandlerFake("r2")
        ask(other, after: true) { done += 1 }   // a report that did not fail is left alone
        XCTAssertEqual(other.stripCalls, 0)
    }

    func testTheMemoryOfFailedReportsIsBounded() {
        pipeline.setPhases(before: true, after: true)
        for i in 0...ReportHandlerPipeline.failedMemory {
            ask(HandlerFake("r\(i)")) {}
            pipeline.complete(handle: "rh-\(i + 1)", failed: true)
        }
        let asked = sent.events.count
        ask(HandlerFake("r0"), after: true) {}
        XCTAssertEqual(sent.events.count, asked + 1)   // the oldest was forgotten
        ask(HandlerFake("r\(ReportHandlerPipeline.failedMemory)"), after: true) {}
        XCTAssertEqual(sent.events.count, asked + 1)   // the newest is remembered
    }

    func testTheDeadlineStripsAndCompletesOnceAndALateAnswerIsIgnored() {
        pipeline.setPhases(before: true, after: false)
        let report = HandlerFake("r1")
        var done = 0
        ask(report) { done += 1 }
        XCTAssertTrue(manual.has(20))
        manual.fire(20)
        XCTAssertEqual(done, 1)
        XCTAssertTrue(report.stripped)
        pipeline.complete(handle: "rh-1", failed: false)
        XCTAssertEqual(done, 1)
        XCTAssertNil(pipeline.apply("rh-1") { _ in 1 })   // no edit lands after the completion
        XCTAssertFalse(pipeline.isLive("rh-1"))
    }

    func testADeliveryThatFollowsAnotherStraightAwayHasWhatIsLeftOfTheWindow() {
        pipeline.setPhases(before: true, after: true)
        ask(HandlerFake("a")) {}   // t = 0: the whole window
        XCTAssertEqual(sent.events[0].deadlineMs, 20_000)
        now = 5
        pipeline.complete(handle: "rh-1", failed: false)
        now = 5.1   // the SDK's next callback was waiting in the line behind the first
        ask(HandlerFake("b")) {}
        XCTAssertEqual(sent.events[1].deadlineMs, 14_900)
        XCTAssertTrue(manual.has(14.9))
        now = 5.2
        pipeline.complete(handle: "rh-2", failed: false)
        now = 5.3
        ask(HandlerFake("c")) {}
        XCTAssertEqual(sent.events[2].deadlineMs, 14_700)   // still the same run of the line
        now = 5.4
        pipeline.complete(handle: "rh-3", failed: false)
        now = 5.4 + ReportHandlerPipeline.chainGap   // a quiet moment: the line was empty, so this one starts a fresh window
        ask(HandlerFake("d")) {}
        XCTAssertEqual(sent.events[3].deadlineMs, 20_000)
    }

    func testALongBurstOfBackToBackDeliveriesStartsANewRunInsteadOfRunningOutOfWindow() {
        pipeline.setPhases(before: true, after: false)
        var done = 0
        var lowest = Int.max
        // 60 reports one after another, each entered 500 ms after the last one ended, each answered in 500 ms: one unbroken line for 60 s
        for i in 0..<60 {
            now = TimeInterval(i)
            let before = sent.events.count
            ask(HandlerFake("b\(i)")) { done += 1 }
            XCTAssertEqual(sent.events.count, before + 1, "report \(i) was asked")
            lowest = min(lowest, sent.events[before].deadlineMs)
            now += 0.5
            pipeline.complete(handle: "rh-\(i + 1)", failed: false)
        }
        XCTAssertEqual(done, 60)
        XCTAssertGreaterThanOrEqual(lowest, 10_000)
    }

    func testARunThatIsStillInFlightIsNotCutShort() {
        pipeline.setPhases(before: true, after: false)
        ask(HandlerFake("a")) {}   // t = 0
        now = 11
        ask(HandlerFake("b")) {}   // the first is still out: this one waited behind it
        XCTAssertEqual(sent.events[1].deadlineMs, 9_000)
    }

    func testASlowAnsweredDeliveryStillCostsTheNextOneItsWaitInTheLine() {
        pipeline.setPhases(before: true, after: false)
        ask(HandlerFake("a")) {}   // t = 0
        now = 15
        pipeline.complete(handle: "rh-1", failed: false)   // answered in time, but the next report has been queued behind it since the start
        now = 15.1
        ask(HandlerFake("b")) {}
        XCTAssertEqual(sent.events[1].deadlineMs, 4_900)
    }

    func testAFailedDeliveryKeepsTheRunGoingForTheNextOne() {
        pipeline.setPhases(before: true, after: false)
        ask(HandlerFake("a")) {}
        now = 12
        pipeline.complete(handle: "rh-1", failed: true)
        now = 12.1
        ask(HandlerFake("b")) {}
        XCTAssertEqual(sent.events[1].deadlineMs, 7_900)
    }

    func testTheMarkerIsWrittenOutsideTheStateLockAndTheLaterWriteWins() {
        final class Probe: ReportHandlerMarker {
            var state: ReportHandlerState?
            var phasesReadableDuringSave: [Bool] = []
            var saved: [Int] = []
            func load() -> Int { 0 }
            func save(_ phases: Int) {
                // The SDK's callback reads `phases` under the state's lock: it must not be held while the preferences are written.
                let done = DispatchSemaphore(value: 0)
                DispatchQueue.global().async { _ = self.state?.phases; done.signal() }
                phasesReadableDuringSave.append(done.wait(timeout: .now() + 5) == .success)
                saved.append(phases)
            }
        }
        let probe = Probe()
        let fresh = ReportHandlerState(marker: probe)
        probe.state = fresh
        fresh.set(ReportHandlerState.before, page: 1)
        fresh.set(3, page: 1)
        XCTAssertEqual(probe.phasesReadableDuringSave, [true, true])
        XCTAssertEqual(probe.saved, [ReportHandlerState.before, 3])
        fresh.clearUnless(page: 2, setsAtLaunch: fresh.setCount)
        XCTAssertEqual(probe.phasesReadableDuringSave, [true, true, true])
        XCTAssertEqual(probe.saved.last, 0)
    }

    func testADeliveryWhoseWindowIsUsedUpByTheOnesBeforeItIsStrippedNotAsked() {
        pipeline.setPhases(before: true, after: true)
        var done = 0
        ask(HandlerFake("a")) { done += 1 }
        now = 20
        manual.fire(20)   // JS never answered: stripped at the deadline
        XCTAssertEqual(done, 1)
        let b = HandlerFake("b")
        ask(b) { done += 1 }   // queued behind a: the SDK's own bound for b is about to end
        XCTAssertEqual(done, 2)
        XCTAssertEqual(sent.events.count, 1)
        XCTAssertTrue(b.stripped)
        ask(b, after: true) { done += 1 }   // and its after phase is not asked either
        XCTAssertEqual(done, 3)
        XCTAssertEqual(sent.events.count, 1)
    }

    func testAReportStrippedWithoutAskingIsNotOfferedToJsInItsAfterPhase() {
        pipeline.setPhases(before: true, after: true)
        var done = 0
        let a = HandlerFake("r1")
        page = 2   // a reload: the new page has not set the handler yet
        ask(a) { done += 1 }
        pipeline.setPhases(before: true, after: true)   // the new page sets it
        ask(a, after: true) { done += 1 }
        XCTAssertEqual(done, 2)
        XCTAssertTrue(sent.events.isEmpty)
        XCTAssertEqual(a.stripCalls, 2)
        for (id, terminating, awaited) in [("t", true, true), ("m", false, false)] {
            let other = HandlerFake(id)
            ask(other, terminating: terminating, awaited: awaited) { done += 1 }
            ask(other, after: true) { done += 1 }
            XCTAssertEqual(other.stripCalls, 2)
        }
        XCTAssertTrue(sent.events.isEmpty)
    }

    // MARK: JS is not asked

    func testATerminatingCallbackAndACallbackTheSdkDoesNotWaitOnAreStrippedWithoutAsking() {
        pipeline.setPhases(before: true, after: true)
        var done = 0
        let a = HandlerFake("a")
        ask(a, terminating: true) { done += 1 }
        let b = HandlerFake("b")
        ask(b, awaited: false) { done += 1 }   // a report recovered on the next launch
        XCTAssertEqual(done, 2)
        XCTAssertTrue(a.stripped)
        XCTAssertTrue(b.stripped)
        XCTAssertTrue(sent.events.isEmpty)
    }

    func testAHandlerSetByAPageThatIsGoneIsNotAskedForAnything() {
        pipeline.setPhases(before: true, after: true)
        page = 2
        let report = HandlerFake("r1")
        var done = 0
        ask(report) { done += 1 }
        XCTAssertEqual(done, 1)
        XCTAssertTrue(report.stripped)
        XCTAssertTrue(sent.events.isEmpty)
        pipeline.setPhases(before: true, after: true)
        ask(HandlerFake("r2")) { done += 1 }
        XCTAssertEqual(sent.events.count, 1)
    }

    func testAMarkerFromTheRunBeforeStripsUntilJsSetsTheHandler() {
        marker.saved = ReportHandlerState.before
        let fresh = ReportHandlerState(marker: marker)
        let early = ReportHandlerPipeline(state: fresh, page: { 1 }, scheduler: manual.scheduler)
        let report = HandlerFake("r1", kind: "crash")
        var done = 0
        early.dispatch(after: false, report: report, isTerminating: false, awaited: true) { done += 1 }
        XCTAssertEqual(done, 1)
        XCTAssertTrue(report.stripped)   // a handler existed, JS is not up: nothing redacted may leak
        let other = HandlerFake("r2")
        early.dispatch(after: true, report: other, isTerminating: false, awaited: true) { done += 1 }   // no after handler in the run before
        XCTAssertEqual(done, 2)
        XCTAssertEqual(other.stripCalls, 0)
        early.setPhases(before: false, after: true)
        XCTAssertEqual(marker.saved, ReportHandlerState.after)
    }

    func testTheGraceAfterAJsLaunchClearsAHandlerThePageDidNotSetAndKeepsOneItDid() {
        marker.saved = 3
        let fresh = ReportHandlerState(marker: marker)
        XCTAssertEqual(fresh.phases, 3)
        fresh.clearUnless(page: 1, setsAtLaunch: fresh.setCount)
        XCTAssertEqual(fresh.phases, 0)
        XCTAssertEqual(marker.saved, 0)
        fresh.set(ReportHandlerState.before, page: 1)
        fresh.clearUnless(page: 1, setsAtLaunch: 0)   // the page set a handler in the grace: kept
        XCTAssertEqual(fresh.phases, ReportHandlerState.before)
        fresh.clearUnless(page: 2, setsAtLaunch: fresh.setCount)   // a launch of a page that has not set it
        XCTAssertEqual(fresh.phases, 0)
        XCTAssertFalse(fresh.registeredOn(page: 2))
    }

    func testAJsLaunchKeepsTheHandlerOfTheRunBeforeUntilTheGraceEnds() {
        marker.saved = ReportHandlerState.before
        let late = ReportHandlerPipeline(state: ReportHandlerState(marker: marker), page: { 1 }, scheduler: manual.scheduler)
        late.jsLaunch()
        XCTAssertTrue(manual.has(ReportHandlerPipeline.launchGrace))
        let recovered = HandlerFake("r1", kind: "crash")
        var done = 0
        late.dispatch(after: false, report: recovered, isTerminating: false, awaited: true) { done += 1 }   // launch, then setReportHandler: this one comes in between
        XCTAssertEqual(done, 1)
        XCTAssertTrue(recovered.stripped)
        late.setPhases(before: true, after: false)   // the page sets its handler within the grace
        manual.fire(ReportHandlerPipeline.launchGrace)
        XCTAssertEqual(late.state.phases, ReportHandlerState.before)
        XCTAssertEqual(marker.saved, ReportHandlerState.before)

        let other = MemoryMarker()
        other.saved = ReportHandlerState.before
        let removed = ReportHandlerPipeline(state: ReportHandlerState(marker: other), page: { 1 }, scheduler: manual.scheduler)
        removed.jsLaunch()   // the app no longer sets a handler
        manual.fire(ReportHandlerPipeline.launchGrace)
        XCTAssertEqual(removed.state.phases, 0)
        XCTAssertEqual(other.saved, 0)
    }

    func testAPageReloadedIntoDuringTheGraceKeepsTheHandlerItSet() {
        marker.saved = ReportHandlerState.before
        let reloaded = ReportHandlerPipeline(state: ReportHandlerState(marker: marker), page: { [unowned self] in self.page }, scheduler: manual.scheduler)
        reloaded.jsLaunch()   // page 1 launches without having set a handler yet
        page = 2   // a reload (a login redirect, say) inside the grace
        reloaded.setPhases(before: true, after: true)
        reloaded.jsLaunch()   // page 2 launches too
        manual.fire(ReportHandlerPipeline.launchGrace)   // both graces end: page 2 has set a handler since, so it stays
        XCTAssertEqual(reloaded.state.phases, 3)
        XCTAssertEqual(marker.saved, 3)
    }

    func testTheAfterPhaseOfTheReportThatJustEndedStartsAWindowOfItsOwn() {
        pipeline.setPhases(before: true, after: true)
        ask(HandlerFake("a")) {}
        now = 15
        pipeline.complete(handle: "rh-1", failed: false)
        now = 15.1
        ask(HandlerFake("a"), after: true) {}   // it was not in the line while its before phase ran
        XCTAssertEqual(sent.events[1].deadlineMs, 20_000)
        pipeline.complete(handle: "rh-2", failed: false)
        now = 15.2
        ask(HandlerFake("b"), after: true) {}   // another report's after phase joins the run that began at 15.1
        XCTAssertEqual(sent.events[2].deadlineMs, 19_900)
    }

    func testNoListenerStripsAndCompletesOnce() {
        pipeline.setPhases(before: true, after: true)
        sent.listening = false
        let report = HandlerFake("r1")
        var done = 0
        ask(report) { done += 1 }
        XCTAssertEqual(done, 1)
        XCTAssertTrue(report.stripped)
        XCTAssertEqual(pipeline.pendingCount, 0)
        manual.fire(20)   // its deadline fires later: nothing runs twice
        XCTAssertEqual(done, 1)
    }

    func testNoEmitterAtAllStripsToo() {
        pipeline.setPhases(before: true, after: true)
        pipeline.setEmitter(nil)
        let report = HandlerFake("r1")
        var done = 0
        ask(report) { done += 1 }
        XCTAssertEqual(done, 1)
        XCTAssertTrue(report.stripped)
    }

    func testTheNumberOfDeliveriesInFlightIsBounded() {
        pipeline.setPhases(before: true, after: true)
        var done = 0
        for i in 0..<ReportHandlerPipeline.maxPending { ask(HandlerFake("r\(i)")) { done += 1 } }
        XCTAssertEqual(done, 0)
        let over = HandlerFake("over")
        ask(over) { done += 1 }
        XCTAssertEqual(done, 1)
        XCTAssertTrue(over.stripped)
    }

    func testAPageStartEndsEveryDeliveryInFlightStripped() {
        pipeline.setPhases(before: true, after: true)
        let a = HandlerFake("a"), b = HandlerFake("b")
        var done = 0
        ask(a) { done += 1 }
        ask(b) { done += 1 }
        pipeline.pageStarted()
        XCTAssertEqual(done, 2)
        XCTAssertTrue(a.stripped)
        XCTAssertTrue(b.stripped)
        XCTAssertEqual(pipeline.pendingCount, 0)
        pipeline.pageStarted()
        XCTAssertEqual(done, 2)
    }

    func testAPageThatStartsBetweenTheCheckAndThePublicationEndsTheDeliveryStripped() {
        let fresh = ReportHandlerState(marker: NoReportHandlerMarker())
        fresh.set(ReportHandlerState.before | ReportHandlerState.after, page: 1)
        var reads = 0
        // the first reading of the page is the one the registration is checked against; any later one finds the page started
        let racing = ReportHandlerPipeline(state: fresh, page: { reads += 1; return reads == 1 ? 1 : 2 }, scheduler: manual.scheduler)
        var emitted = 0
        racing.setEmitter { _, _, _, _, _ in emitted += 1; return true }
        let report = HandlerFake("race")
        var done = 0
        racing.dispatch(after: false, report: report, isTerminating: false, awaited: true) { done += 1 }
        XCTAssertEqual(done, 1)
        XCTAssertEqual(emitted, 0)
        XCTAssertTrue(report.stripped)
        XCTAssertEqual(racing.pendingCount, 0)
    }

    func testARealPageStartThroughTheStateEndsTheDeliveries() {
        let rig = Rig(reportHandlerScheduler: manual.scheduler)
        rig.state.reportHandlers.setPhases(before: true, after: true)
        rig.state.reportHandlers.setEmitter { _, _, _, _, _ in true }
        let report = HandlerFake("a")
        var done = 0
        rig.state.reportHandlers.dispatch(after: false, report: report, isTerminating: false, awaited: true) { done += 1 }
        XCTAssertEqual(done, 0)
        rig.state.pageStarted()
        XCTAssertEqual(done, 1)
        XCTAssertTrue(report.stripped)
    }

    // MARK: edits

    func testAnEditAppliesWhileLiveAndNeverAfterTheCompletion() {
        pipeline.setPhases(before: true, after: true)
        let report = HandlerFake("r1")
        ask(report) {}
        XCTAssertTrue(pipeline.isLive("rh-1"))
        XCTAssertEqual(pipeline.apply("rh-1") { $0.setSummary("s"); return 7 }, 7)
        XCTAssertEqual(report.summary, "s")
        pipeline.complete(handle: "rh-1", failed: false)
        XCTAssertNil(pipeline.apply("rh-1") { $0.setSummary("late"); return 7 })
        XCTAssertEqual(report.summary, "s")
        XCTAssertNil(pipeline.apply("rh-99") { _ in 1 })
        XCTAssertFalse(pipeline.isLive("rh-99"))
    }

    func testTheCompletionRunsExactlyOnceWhenJsAndTheDeadlineRace() {
        pipeline.setPhases(before: true, after: true)
        for round in 0..<50 {
            let lock = NSLock()
            var done = 0
            ask(HandlerFake("r\(round)")) { lock.lock(); done += 1; lock.unlock() }
            let handle = sent.events.last!.handle
            let group = DispatchGroup()
            let queue = DispatchQueue(label: "race", attributes: .concurrent)
            queue.async(group: group) { self.pipeline.complete(handle: handle, failed: round % 2 == 0) }
            queue.async(group: group) { self.manual.fire(20) }
            group.wait()
            lock.lock(); XCTAssertEqual(done, 1); lock.unlock()
        }
    }

    // MARK: the bridge operations

    func testTheOperationsValidateAndAnswerCodesOnly() {
        let rig = Rig()
        for bad in [(nil, true), (true, nil), ("true", true), (1, 0)] as [(Any?, Any?)] {
            XCTAssertFailure(rig.core.setReportHandler(before: bad.0, after: bad.1), "bugsee.setReportHandler.invalid")
        }
        XCTAssertEqual(rig.state.reportHandlers.state.phases, 0)
        XCTAssertSuccess(rig.core.setReportHandler(before: true, after: false))
        XCTAssertEqual(rig.state.reportHandlers.state.phases, ReportHandlerState.before)
        XCTAssertSuccess(rig.core.setReportHandler(before: false, after: true))
        XCTAssertEqual(rig.state.reportHandlers.state.phases, ReportHandlerState.after)
        XCTAssertFailure(rig.core.completeReportHandler(handle: nil, failed: false), "bugsee.completeReportHandler.invalid")
        XCTAssertFailure(rig.core.completeReportHandler(handle: "", failed: false), "bugsee.completeReportHandler.invalid")
        XCTAssertFailure(rig.core.completeReportHandler(handle: "rh-1", failed: nil), "bugsee.completeReportHandler.invalid")
        XCTAssertFailure(rig.core.completeReportHandler(handle: "rh-1", failed: "false"), "bugsee.completeReportHandler.invalid")
        XCTAssertSuccess(rig.core.completeReportHandler(handle: "rh-404", failed: true))   // gone is not an error
    }

    func testAJsLaunchKeepsTheKeptHandlerAtOnce() {
        marker.saved = 3
        let rig = Rig(reportHandlerMarker: marker, reportHandlerScheduler: manual.scheduler)
        XCTAssertEqual(rig.state.reportHandlers.state.phases, 3)
        let options = json([WrapperConstants.crashSignalsOption: 3])
        let exp = expectation(description: "launch")
        rig.core.launch(token: "TOK", optionsJson: options) { _ in exp.fulfill() }
        wait(for: [exp], timeout: 10)
        XCTAssertEqual(rig.state.reportHandlers.state.phases, 3)   // the grace has not ended: the page may still set its handler
        XCTAssertTrue(manual.has(ReportHandlerPipeline.launchGrace))
        manual.fire(ReportHandlerPipeline.launchGrace)
        XCTAssertEqual(rig.state.reportHandlers.state.phases, 0)   // it did not
    }

    // MARK: a handler's report through the created-report operations

    func testAHandlerHandleTakesReadUpdateAndAttachAndNothingElse() {
        let rig = Rig(reportHandlerScheduler: manual.scheduler)
        let handlers = rig.state.reportHandlers
        handlers.setPhases(before: true, after: true)
        handlers.setEmitter { _, _, _, _, _ in true }
        let report = HandlerFake("r1")
        report.summary = "sum"
        handlers.dispatch(after: false, report: report, isTerminating: false, awaited: true) {}
        let ops = rig.core.reports
        guard case .success(let read) = ops.read(handle: "rh-1"), let text = read["json"] as? String else { return XCTFail("read") }
        XCTAssertTrue(text.contains("\"summary\":\"sum\""))
        XCTAssertSuccess(ops.update(handle: "rh-1", json: json(["summary": "x", "videoIncluded": false])))
        XCTAssertEqual(report.summary, "x")
        XCTAssertFalse(report.videoIncluded)
        XCTAssertSuccess(ops.addAttachment(handle: "rh-1", name: "n.txt", data: "aGk=", path: nil))
        XCTAssertEqual(report.attachmentNames, ["n.txt"])
        XCTAssertFailure(ops.update(handle: "rh-1", json: json(["bogus": 1])), "bugsee.updateReport.invalid")
        XCTAssertFailure(ops.discard(handle: "rh-1"), "bugsee.discardReport.stale")
        var upload: BridgeResult?
        ops.upload(handle: "rh-1") { upload = $0 }
        XCTAssertFailure(upload!, "bugsee.uploadReport.stale")
        XCTAssertTrue(handlers.isLive("rh-1"))   // neither of those touched it
        handlers.complete(handle: "rh-1", failed: false)
        XCTAssertFailure(ops.read(handle: "rh-1"), "bugsee.readReport.stale")
        XCTAssertFailure(ops.update(handle: "rh-1", json: json(["summary": "late"])), "bugsee.updateReport.stale")
        XCTAssertFailure(ops.addAttachment(handle: "rh-1", name: "n", data: "aGk=", path: nil), "bugsee.addAttachment.stale")
        XCTAssertEqual(report.summary, "x")
    }

    func testWithoutAPipelineAHandlerHandleIsStale() {
        let ops = CreatedReportOps(registry: CreatedReports(), driver: FakeDriver())
        XCTAssertFailure(ops.read(handle: "rh-1"), "bugsee.readReport.stale")
        XCTAssertFailure(ops.update(handle: "rh-1", json: json(["summary": "x"])), "bugsee.updateReport.stale")
        XCTAssertFailure(ops.addAttachment(handle: "rh-1", name: "n", data: "aGk=", path: nil), "bugsee.addAttachment.stale")
    }

    // MARK: through the wrapper adapter

    func testTheAdapterHandsTheSdksCallbackToThePipeline() {
        let rig = Rig(reportHandlerScheduler: manual.scheduler)
        guard let adapter = rig.registrar.lastWrapper as? BugseeWrapperAdapter else { return XCTFail() }
        let report = unsafeBitCast(NSObject(), to: (any BGSReportContract).self)
        var done = 0
        adapter.onBeforeReportCreated(report, isTerminating: false) { done += 1 }   // no handler: nothing of the report is touched
        adapter.onAfterReportCreated(report, isTerminating: true) { done += 1 }
        XCTAssertEqual(done, 2)
    }

    // MARK: the SDK's report contract

    /// The members of the SDK's report contract that the strip and the adapter touch, answered the way the SDK's report answers them.
    @objc(BGSFakeContract) final class FakeContract: NSObject {
        @objc let reportId = "r1"
        @objc let type = "crash"
        @objc var summary: String?
        @objc var videoIncluded = true
        @objc let attachments = NSMutableArray()
        var clears = 0
        @objc func clearAttachments() { clears += 1; attachments.removeAllObjects() }
    }

    /// The same without the optional video flag, as a conformer that predates it.
    @objc(BGSFakeContractWithoutVideo) final class FakeContractWithoutVideo: NSObject {
        @objc let reportId = "r2"
        @objc let type = "bug"
        @objc let attachments = NSMutableArray()
        @objc func clearAttachments() { attachments.removeAllObjects() }
    }

    func testTheStripOfTheSdksReportTurnsTheVideoOffAndEmptiesTheAttachments() {
        let fake = FakeContract()
        fake.attachments.add(NSObject())
        let report = ContractReport(unsafeBitCast(fake, to: (any BGSReportContract).self))
        XCTAssertEqual(report.reportId, "r1")
        XCTAssertEqual(report.kind, "crash")
        XCTAssertTrue(report.videoIncluded)
        XCTAssertTrue(report.strip())
        XCTAssertFalse(fake.videoIncluded)
        XCTAssertEqual(fake.attachments.count, 0)
        XCTAssertEqual(fake.clears, 1)
        XCTAssertFalse(report.videoIncluded)
    }

    func testAReportWithoutTheVideoFlagIsStrippedOfAttachmentsButSaysItCouldNotDropTheVideo() {
        let fake = FakeContractWithoutVideo()
        fake.attachments.add(NSObject())
        let report = ContractReport(unsafeBitCast(fake, to: (any BGSReportContract).self))
        XCTAssertTrue(report.videoIncluded)   // the SDK reads a report without the member as including it
        XCTAssertFalse(report.strip())
        XCTAssertEqual(fake.attachments.count, 0)
        XCTAssertEqual(report.kind, "bug")
    }

    func testTheAdapterStripsTheSdksReportWhenTheSdkDoesNotWaitForTheCompletion() {
        let rig = Rig(reportHandlerScheduler: manual.scheduler)
        rig.state.reportHandlers.setPhases(before: true, after: true)
        rig.state.reportHandlers.setEmitter { _, _, _, _, _ in true }
        guard let adapter = rig.registrar.lastWrapper as? BugseeWrapperAdapter else { return XCTFail() }
        let fake = FakeContract()
        fake.attachments.add(NSObject())
        var done = 0
        // Not launched, so the SDK's own flag reads "not awaited": the handler must not be asked, and the report is stripped.
        adapter.onBeforeReportCreated(unsafeBitCast(fake, to: (any BGSReportContract).self), isTerminating: false) { done += 1 }
        XCTAssertEqual(done, 1)
        XCTAssertFalse(fake.videoIncluded)
        XCTAssertEqual(fake.attachments.count, 0)
        XCTAssertEqual(rig.state.reportHandlers.pendingCount, 0)
    }
}
