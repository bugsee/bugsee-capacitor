@testable import BugseePlugin
import XCTest

/// Performance spans (A40): validation, the handle table and its limit, stale handles, release. No SDK is launched.
final class SpanTests: XCTestCase {
    private var rig: Rig!
    private var ops: SpanOps { rig.core.spans }
    private var log: SpanCallLog { rig.driver.spans }

    override func setUp() {
        super.setUp()
        rig = Rig()
    }

    private func run(_ body: (@escaping (BridgeResult) -> Void) -> Void) -> BridgeResult {
        let exp = expectation(description: "answer")
        var out: [BridgeResult] = []
        body { r in out.append(r); exp.fulfill() }
        wait(for: [exp], timeout: 10)
        XCTAssertEqual(out.count, 1, "answers exactly once")
        return out[0]
    }

    private func start(_ name: Any? = "n", _ operation: Any? = "o", _ attributes: Any? = nil) -> BridgeResult {
        run { ops.startTransaction(name: name, operation: operation, attributesJson: attributes, completion: $0) }
    }

    private func child(_ handle: Any?, _ operation: Any? = "c", _ description: Any? = nil) -> BridgeResult {
        run { ops.startChild(handle: handle, operation: operation, description: description, completion: $0) }
    }

    private func update(_ handle: Any?, _ json: Any?) -> BridgeResult {
        run { ops.update(handle: handle, json: json, completion: $0) }
    }

    private func finish(_ handle: Any?, _ status: Any? = nil) -> BridgeResult {
        run { ops.finish(handle: handle, status: status, completion: $0) }
    }

    private func handle(_ result: BridgeResult) -> String {
        guard case .success(let d) = result, let h = d["handle"] as? String else { XCTFail("no handle"); return "" }
        return h
    }

    private func begin() -> String { handle(start()) }

    /// Runs the main queue until the work queued before this call has run.
    private func drainMain() {
        let exp = expectation(description: "main")
        DispatchQueue.main.async { exp.fulfill() }
        wait(for: [exp], timeout: 10)
    }

    private var tooLong: String { String(repeating: "x", count: SpanOps.textMaxUnits + 1) }

    // MARK: startTransaction

    func testStartTransactionAnswersTheHandleAndTheSdkIdsAndRunsOnMain() {
        guard case .success(let d) = start("checkout", "ui.action") else { return XCTFail("start") }
        XCTAssertEqual(d["handle"] as? String, "sp-1")
        XCTAssertEqual(d["spanId"] as? String, "s1")
        XCTAssertEqual(d["traceId"] as? String, "trace-s1")
        XCTAssertEqual(d["sampled"] as? Bool, true)
        XCTAssertEqual(d.count, 4)
        XCTAssertEqual(log.args, ["checkout|ui.action"])
        XCTAssertEqual(log.onMain, [true])
        XCTAssertNil(log.attributes[0], "no attributes given: the two-argument SDK call")
    }

    func testStartTransactionPassesTheAttributesWithTheirTypes() {
        XCTAssertSuccess(start("n", "o", "{\"a\":\"x\",\"b\":2,\"c\":1.5,\"d\":true}"))
        let attrs = log.attributes[0]!
        XCTAssertEqual(attrs["a"] as? String, "x")
        XCTAssertEqual(attrs["b"] as? Int64, 2)
        XCTAssertEqual(attrs["c"] as? Double, 1.5)
        XCTAssertEqual(attrs["d"] as? Bool, true)
        XCTAssertSuccess(start("n", "o", "{}"))
        XCTAssertEqual(log.attributes[1]?.count, 0, "an empty object is attributes, not none")
        XCTAssertSuccess(start("n", "o", NSNull()))
        XCTAssertNil(log.attributes[2])
    }

    func testStartTransactionValidatesEverythingBeforeTheSdkIsCalled() {
        let bad: [(Any?, Any?, Any?)] = [
            (nil, "o", nil), ("", "o", nil), (5, "o", nil), (tooLong, "o", nil),
            ("n", nil, nil), ("n", "", nil), ("n", 5, nil), ("n", tooLong, nil),
            ("n", "o", 5), ("n", "o", "not json"), ("n", "o", "[1]"), ("n", "o", "{\"a\":{}}"), ("n", "o", "{\"a\":[1]}"),
            ("n", "o", "{\"a\":null}"), ("n", "o", "{\"\":1}"), ("n", "o", "{\"a\":\"\(tooLong)\"}"), ("n", "o", "{} x"),
        ]
        for (n, o, a) in bad { XCTAssertFailure(start(n, o, a), "bugsee.startTransaction.invalid") }
        XCTAssertTrue(log.args.isEmpty)
        XCTAssertEqual(rig.state.spanHandles.count, 0)
        let limit = String(repeating: "x", count: SpanOps.textMaxUnits)
        XCTAssertSuccess(start(limit, limit))
    }

    func testStartTransactionIsUnavailableWhenTheSdkGivesNoSpan() {
        log.gives = false
        XCTAssertFailure(start(), "bugsee.startTransaction.unavailable")
        XCTAssertEqual(rig.state.spanHandles.count, 0)
        log.gives = true
        XCTAssertEqual(begin(), "sp-1", "the refused start used no handle")
    }

    func testAStartQueuedBeforeAPageStartDoesNotAddItsSpanAfterIt() {
        // The call is validated off main and its hop to main is queued; the page then reloads before the hop runs.
        let started = DispatchSemaphore(value: 0)
        let exp = expectation(description: "answer")
        var out: [BridgeResult] = []
        DispatchQueue.global().async {
            self.ops.startTransaction(name: "n", operation: "o", attributesJson: nil) { r in out.append(r); exp.fulfill() }
            started.signal()
        }
        started.wait() // main is held here, so the hop cannot have run
        XCTAssertTrue(log.args.isEmpty)
        rig.state.pageStarted()
        wait(for: [exp], timeout: 10)
        XCTAssertFailure(out[0], "bugsee.startTransaction.failed")
        XCTAssertTrue(log.args.isEmpty, "the SDK was not asked")
        XCTAssertEqual(rig.state.spanHandles.count, 0)
        XCTAssertSuccess(start()) // a start made after the page start works
    }

    func testAStartQueuedBeforeAStopIsReleasedWhenTheStopAnswers() {
        // Both calls come from the bridge queue: the start's hop to main is queued before the stop's, so it runs first.
        let queued = DispatchSemaphore(value: 0)
        let started = expectation(description: "start")
        let stopped = expectation(description: "stop")
        var out: [BridgeResult] = []
        DispatchQueue.global().async {
            self.ops.startTransaction(name: "n", operation: "o", attributesJson: nil) { r in out.append(r); started.fulfill() }
            self.rig.core.stop { _ in stopped.fulfill() }
            queued.signal()
        }
        queued.wait()
        wait(for: [started, stopped], timeout: 10)
        XCTAssertSuccess(out[0]) // the stop beginning does not turn a start that was already made into a failure
        drainMain()
        XCTAssertEqual(rig.state.spanHandles.count, 0, "released when the stop answered")
        XCTAssertTrue(log.started[0].isFinished)
        XCTAssertEqual(log.started[0].status, 3)
    }

    // MARK: children

    func testAChildIsStartedUnderItsParentWithOrWithoutADescription() {
        let parent = begin()
        guard case .success(let d) = child(parent, "db") else { return XCTFail("child") }
        XCTAssertEqual(d["handle"] as? String, "sp-2")
        XCTAssertEqual(d["spanId"] as? String, "s1.0")
        XCTAssertEqual(d["traceId"] as? String, "trace-s1")
        XCTAssertNil(d["sampled"], "only a transaction reports sampled")
        XCTAssertSuccess(child(parent, "db", NSNull()))
        XCTAssertSuccess(child(parent, "db", ""))
        XCTAssertSuccess(child(parent, "db", "select 1"))
        XCTAssertEqual(log.started[0].calls, ["startChild:db|nil", "startChild:db|nil", "startChild:db|", "startChild:db|select 1"])
        XCTAssertEqual(log.started[0].threads, [true, true, true, true])
    }

    func testAChildValidatesBeforeLookingTheHandleUpAndStaleIsNotInvalid() {
        let parent = begin()
        let bad: [(Any?, Any?, Any?)] = [(nil, "o", nil), ("", "o", nil), (5, "o", nil), (parent, "", nil), (parent, nil, nil), (parent, 5, nil),
                                         (parent, "o", 5), (parent, "o", tooLong), ("sp-99", "", nil)]
        for (h, o, d) in bad { XCTAssertFailure(child(h, o, d), "bugsee.startChildSpan.invalid") }
        XCTAssertFailure(child("sp-99"), "bugsee.startChildSpan.stale")
        XCTAssertTrue(log.started[0].calls.isEmpty)
    }

    func testASpanThatIsFinishedAtBirthIsNoSpan() {
        log.bornFinished = true
        XCTAssertFailure(start(), "bugsee.startTransaction.unavailable")
        XCTAssertEqual(rig.state.spanHandles.count, 0)
        log.bornFinished = false
        let parent = begin()
        log.started.last!.childrenBornFinished = true
        XCTAssertFailure(child(parent), "bugsee.startChildSpan.unavailable")
        XCTAssertEqual(rig.state.spanHandles.count, 1)
        XCTAssertEqual(begin(), "sp-2", "the refused spans used no handle")
    }

    func testAChildTheSdkDoesNotGiveIsUnavailable() {
        let parent = begin()
        log.started[0].noChild = true
        XCTAssertFailure(child(parent), "bugsee.startChildSpan.unavailable")
        XCTAssertEqual(rig.state.spanHandles.count, 1)
    }

    // MARK: update

    func testAnUpdateAppliesNameDescriptionAttributeAndStatusInThatOrder() {
        let h = begin()
        XCTAssertSuccess(update(h, "{\"status\":3,\"attributeName\":\"k\",\"attributeJson\":\"7\",\"description\":\"d\",\"name\":\"n2\"}"))
        XCTAssertEqual(log.started[0].calls, ["setName:n2", "setDescription:d", "setAttribute:k=7:Int64", "setStatus:3"])
        XCTAssertEqual(log.started[0].threads, [true, true, true, true])
    }

    func testASetterTheSdkLacksIsUnavailableAndTheRestIsStillApplied() {
        let h = begin()
        log.started[0].lacksDescriptionSetter = true
        XCTAssertFailure(update(h, "{\"name\":\"n2\",\"description\":\"d\",\"attributeName\":\"k\",\"attributeJson\":\"7\",\"status\":3}"), "bugsee.updateSpan.unavailable")
        XCTAssertEqual(log.started[0].calls, ["setName:n2", "setDescription:d", "setAttribute:k=7:Int64", "setStatus:3"])
        XCTAssertEqual(rig.state.spanHandles.count, 1, "the span is still held and usable")
        log.started[0].lacksDescriptionSetter = false
        log.started[0].lacksStatusSetter = true
        XCTAssertFailure(update(h, "{\"status\":2}"), "bugsee.updateSpan.unavailable")
        log.started[0].lacksStatusSetter = false
        XCTAssertSuccess(update(h, "{\"status\":2,\"description\":\"d\"}"))
    }

    func testAnUpdateCanClearTheDescriptionAndSendsEachAttributeType() {
        let h = begin()
        XCTAssertSuccess(update(h, "{\"description\":null}"))
        XCTAssertSuccess(update(h, "{\"attributeName\":\"a\",\"attributeJson\":\"\\\"x\\\"\"}"))
        XCTAssertSuccess(update(h, "{\"attributeName\":\"a\",\"attributeJson\":\"true\"}"))
        XCTAssertSuccess(update(h, "{\"attributeName\":\"a\",\"attributeJson\":\"1.5\"}"))
        XCTAssertEqual(log.started[0].calls, ["setDescription:nil", "setAttribute:a=x:String", "setAttribute:a=true:Bool", "setAttribute:a=1.5:Double"])
    }

    func testEveryStatusIntegerReachesTheSdkAsIs() {
        let h = begin()
        for status in 0...5 {
            XCTAssertSuccess(update(h, "{\"status\":\(status)}"))
            XCTAssertEqual(log.started[0].status, status)
        }
    }

    func testAnInvalidPatchAppliesNothing() {
        let h = begin()
        let bad: [Any?] = [nil, 5, "", "[]", "not json", "{} x", "{\"unknown\":1}", "{\"name\":\"\"}", "{\"name\":5}", "{\"name\":\"\(tooLong)\"}",
                           "{\"description\":5}", "{\"description\":\"\(tooLong)\"}", "{\"attributeName\":\"a\"}", "{\"attributeJson\":\"1\"}",
                           "{\"attributeName\":\"\",\"attributeJson\":\"1\"}", "{\"attributeName\":5,\"attributeJson\":\"1\"}",
                           "{\"attributeName\":\"a\",\"attributeJson\":\"{}\"}", "{\"attributeName\":\"a\",\"attributeJson\":\"null\"}",
                           "{\"attributeName\":\"a\",\"attributeJson\":1}", "{\"status\":6}", "{\"status\":-1}", "{\"status\":1.5}",
                           "{\"status\":\"1\"}", "{\"status\":true}", "{\"status\":null}", "{\"name\":\"ok\",\"status\":9}"]
        for b in bad { XCTAssertFailure(update(h, b), "bugsee.updateSpan.invalid") }
        for badHandle in [nil, "", 5] as [Any?] { XCTAssertFailure(update(badHandle, "{}"), "bugsee.updateSpan.invalid") }
        XCTAssertTrue(log.started[0].calls.isEmpty)
        XCTAssertSuccess(update(h, "{}"))
    }

    func testAnUpdateOfAGoneSpanIsStale() {
        XCTAssertFailure(update("sp-1", "{}"), "bugsee.updateSpan.stale")
    }

    // MARK: finish

    func testFinishWithoutAStatusIsTheNoArgumentFinishAndReleasesTheHandle() {
        let h = begin()
        XCTAssertSuccess(finish(h))
        XCTAssertEqual(log.started[0].calls, ["finish:nil"])
        XCTAssertEqual(rig.state.spanHandles.count, 0)
        XCTAssertFailure(finish(h), "bugsee.finishSpan.stale")
        XCTAssertFailure(update(h, "{}"), "bugsee.updateSpan.stale")
        XCTAssertFailure(child(h), "bugsee.startChildSpan.stale")
    }

    func testFinishWithAStatusPassesItOn() {
        let h = begin()
        XCTAssertSuccess(finish(h, 4))
        XCTAssertEqual(log.started[0].calls, ["finish:4"])
        XCTAssertSuccess(finish(begin(), 0.0))
        XCTAssertEqual(log.started[1].calls, ["finish:0"])
        XCTAssertSuccess(finish(begin(), NSNull()))
        XCTAssertEqual(log.started[2].calls, ["finish:nil"])
    }

    func testFinishValidatesTheStatusAndTheHandle() {
        let h = begin()
        for bad in [6, -1, 1.5, "1", true] as [Any] { XCTAssertFailure(finish(h, bad), "bugsee.finishSpan.invalid") }
        for badHandle in [nil, "", 5] as [Any?] { XCTAssertFailure(finish(badHandle), "bugsee.finishSpan.invalid") }
        XCTAssertTrue(log.started[0].calls.isEmpty)
        XCTAssertEqual(rig.state.spanHandles.count, 1)
    }

    func testFinishingAParentReleasesTheChildrenTheSdkCancelled() {
        let parent = begin()
        let c = handle(child(parent))
        let g = handle(child(c))
        let other = begin()
        XCTAssertSuccess(finish(parent))
        XCTAssertEqual(rig.state.spanHandles.count, 1, "only the unrelated transaction is left")
        XCTAssertFailure(update(c, "{}"), "bugsee.updateSpan.stale")
        XCTAssertFailure(update(g, "{}"), "bugsee.updateSpan.stale")
        XCTAssertSuccess(update(other, "{}"))
    }

    func testASpanTheSdkFinishedItselfIsStaleAndDropped() {
        let h = begin()
        log.started[0].isFinished = true
        XCTAssertFailure(update(h, "{\"name\":\"x\"}"), "bugsee.updateSpan.stale")
        XCTAssertEqual(rig.state.spanHandles.count, 0)
        XCTAssertTrue(log.started[0].calls.isEmpty)
        let h2 = begin()
        log.started[1].isFinished = true
        XCTAssertFailure(finish(h2), "bugsee.finishSpan.stale")
        XCTAssertEqual(rig.state.spanHandles.count, 0)
    }

    // MARK: the limit

    func testTheTableIsBoundedAndTheOldestSpanIsCancelledForTheNext() {
        for _ in 0..<SpanHandles.maxLive { _ = begin() }
        XCTAssertEqual(rig.state.spanHandles.count, SpanHandles.maxLive)
        XCTAssertFalse(log.started[0].isFinished)
        XCTAssertEqual(rig.state.spanHandles.evictions, 0)
        XCTAssertEqual(begin(), "sp-\(SpanHandles.maxLive + 1)")
        XCTAssertEqual(rig.state.spanHandles.evictions, 1, "the eviction is counted")
        XCTAssertEqual(rig.state.spanHandles.count, SpanHandles.maxLive)
        XCTAssertTrue(log.started[0].isFinished, "the oldest was cancelled")
        XCTAssertEqual(log.started[0].status, 3)
        XCTAssertFalse(log.started[1].isFinished)
        XCTAssertFailure(update("sp-1", "{}"), "bugsee.updateSpan.stale")
        XCTAssertSuccess(update("sp-2", "{}"))
    }

    func testAChildTooCountsAgainstTheLimit() {
        let parent = begin()
        for _ in 0..<(SpanHandles.maxLive - 1) { XCTAssertSuccess(child(parent)) }
        XCTAssertEqual(rig.state.spanHandles.count, SpanHandles.maxLive)
        // The next child evicts its own parent, which cancels every child (the new one too): nothing is left and no dead handle is given.
        XCTAssertFailure(child(parent), "bugsee.startChildSpan.stale")
        XCTAssertEqual(rig.state.spanHandles.count, 0)
        XCTAssertFailure(update(parent, "{}"), "bugsee.updateSpan.stale")
    }

    func testEvictingAParentAlsoDropsTheChildrenTheSdkCancelledWithIt() {
        let t1 = begin()
        for _ in 0..<64 { XCTAssertSuccess(child(t1)) }
        var others: [String] = []
        for _ in 0..<63 { others.append(begin()) }
        XCTAssertEqual(rig.state.spanHandles.count, SpanHandles.maxLive)
        let t2 = begin() // evicts t1: its 64 children were cancelled with it and do not keep their places
        XCTAssertEqual(rig.state.spanHandles.count, 64)
        XCTAssertFailure(update(t1, "{}"), "bugsee.updateSpan.stale")
        for h in others { XCTAssertSuccess(update(h, "{}")) }
        XCTAssertSuccess(update(t2, "{}"))
        for _ in 0..<64 { _ = begin() } // fills the table back to the limit without cancelling any of the 64 open ones
        XCTAssertEqual(rig.state.spanHandles.count, SpanHandles.maxLive)
        XCTAssertFalse(log.started[1].isFinished)
    }

    // MARK: release

    func testAPageStartCancelsTheOpenSpans() {
        let a = begin()
        let b = begin()
        XCTAssertSuccess(finish(b))
        rig.state.pageStarted()
        drainMain()
        XCTAssertEqual(rig.state.spanHandles.count, 0)
        XCTAssertEqual(log.started[0].status, 3)
        XCTAssertEqual(log.started[1].calls, ["finish:nil"], "a finished span is not finished again")
        XCTAssertFailure(update(a, "{}"), "bugsee.updateSpan.stale")
        rig.state.pageStarted() // nothing left: nothing happens
        drainMain()
    }

    // MARK: owner release (the plugin instance is deallocated)

    private func beginOwned(_ owner: Int) -> String {
        handle(run { ops.startTransaction(name: "n", operation: "o", attributesJson: nil, owner: owner, completion: $0) })
    }

    func testReleasingAnOwnerCancelsItsSpansAndChildrenAndLeavesOthers() {
        let mine = beginOwned(901)
        let kid = handle(child(mine))
        let theirs = beginOwned(902)
        let none = begin()
        ops.releaseOwned(by: 901)
        drainMain()
        XCTAssertEqual(log.started[0].status, 3, "the owner's transaction is cancelled")
        XCTAssertEqual(log.started[0].children[0].status, 3, "so is its child")
        XCTAssertFailure(update(mine, "{}"), "bugsee.updateSpan.stale")
        XCTAssertFailure(update(kid, "{}"), "bugsee.updateSpan.stale")
        XCTAssertFailure(child(mine), "bugsee.startChildSpan.stale")
        XCTAssertSuccess(update(theirs, "{}"))
        XCTAssertSuccess(update(none, "{}"))
        XCTAssertEqual(rig.state.spanHandles.count, 2)
        XCTAssertFalse(log.started[1].isFinished)
        XCTAssertFalse(log.started[2].isFinished)
        ops.releaseOwned(by: 901) // repeated: harmless
        ops.releaseOwned(by: 0) // no owner: nothing is swept
        XCTAssertEqual(rig.state.spanHandles.count, 2)
        drainMain()
    }

    func testAChildIsCancelledWithItsParentsOwner() {
        let parent = beginOwned(911)
        let kid = handle(child(parent))
        ops.releaseOwned(by: 911)
        drainMain()
        XCTAssertEqual(log.started[0].children[0].status, 3)
        XCTAssertEqual(rig.state.spanHandles.count, 0, "the child's own entry went with its parent's owner (a stored owner 0 would leave it)")
        XCTAssertFailure(update(kid, "{}"), "bugsee.updateSpan.stale")
    }

    func testAFinishedSpanIsNotCancelledAgainByItsOwnersRelease() {
        let a = beginOwned(921)
        XCTAssertSuccess(finish(a, 0))
        ops.releaseOwned(by: 921)
        drainMain()
        XCTAssertEqual(log.started[0].calls, ["finish:0"])
    }

    func testAStartQueuedForAnOwnerThatWasReleasedIsRefusedWithoutAskingTheSdk() {
        let exp = expectation(description: "answer")
        var out: BridgeResult?
        // The start is queued for main from another thread, and the owner is released before main gets to it (main is held meanwhile).
        DispatchQueue.main.async {
            let queued = DispatchSemaphore(value: 0)
            DispatchQueue.global().async {
                self.ops.startTransaction(name: "n", operation: "o", attributesJson: nil, owner: 931) { r in out = r; exp.fulfill() }
                self.ops.releaseOwned(by: 931)
                queued.signal()
            }
            queued.wait()
        }
        wait(for: [exp], timeout: 10)
        drainMain()
        guard let result = out else { return XCTFail("no answer") }
        XCTAssertFailure(result, "bugsee.startTransaction.failed")
        XCTAssertEqual(log.started.count, 0, "the SDK is not asked for a span nobody can finish")
        XCTAssertEqual(rig.state.spanHandles.count, 0)
    }

    func testAnOwnerReleasedBeforeItsFirstStartAddsNothing() {
        ops.releaseOwned(by: 941)
        XCTAssertFailure(run { ops.startTransaction(name: "n", operation: "o", attributesJson: nil, owner: 941, completion: $0) },
                         "bugsee.startTransaction.failed")
        XCTAssertEqual(log.started.count, 0)
    }

    func testAnOwnerReleasedWhileTheSdkMakesTheSpanGetsItCancelledAndFailed() {
        log.onStart = { [ops] in ops.releaseOwned(by: 971) }
        XCTAssertFailure(run { ops.startTransaction(name: "n", operation: "o", attributesJson: nil, owner: 971, completion: $0) },
                         "bugsee.startTransaction.failed")
        drainMain()
        XCTAssertEqual(log.started.count, 1)
        XCTAssertEqual(log.started[0].status, 3, "the span the SDK made is cancelled")
        XCTAssertEqual(rig.state.spanHandles.count, 0)
    }

    func testAnOwnerReleasedWhileTheSdkMakesAChildGetsItCancelledAndStale() {
        let parent = beginOwned(981)
        log.started[0].onStartChild = { [ops] in ops.releaseOwned(by: 981) }
        XCTAssertFailure(child(parent), "bugsee.startChildSpan.stale")
        drainMain()
        XCTAssertEqual(log.started[0].children.count, 1)
        XCTAssertEqual(log.started[0].children[0].status, 3)
        XCTAssertEqual(rig.state.spanHandles.count, 0)
    }

    func testAddingForAReleasedOwnerHoldsNothing() {
        let table = SpanHandles()
        _ = table.removeOwned(by: 961)
        XCTAssertTrue(table.isReleased(owner: 961))
        XCTAssertFalse(table.isReleased(owner: 0))
        XCTAssertNil(table.add(FakeSpan(id: "x", sampled: nil), owner: 961).handle)
        XCTAssertEqual(table.count, 0)
        XCTAssertNotNil(table.add(FakeSpan(id: "y", sampled: nil), owner: 962).handle)
    }

    func testAStopCancelsTheOpenSpansAtOnceAndWhenItAnswers() {
        let before = begin()
        rig.driver.completeStop = false
        var answers: [BridgeResult] = []
        rig.core.stop { answers.append($0) }
        drainMain()
        XCTAssertFailure(update(before, "{}"), "bugsee.updateSpan.stale")
        XCTAssertEqual(log.started[0].status, 3)
        let during = begin() // JS sends calls until the stop answers
        rig.driver.pendingStop?()
        drainMain()
        XCTAssertFailure(update(during, "{}"), "bugsee.updateSpan.stale")
        XCTAssertTrue(log.started[1].isFinished)
        XCTAssertEqual(answers.count, 1)
    }

    func testALateStopAnswerDoesNotEndTheNextRunsSpans() {
        rig.driver.completeStop = false
        rig.core.stop { _ in }
        let firstStop = rig.driver.pendingStop
        rig.core.stop { _ in } // a second stop began: what is started now belongs to a newer run
        let secondStop = rig.driver.pendingStop
        drainMain()
        let next = begin()
        firstStop?()
        drainMain()
        XCTAssertSuccess(update(next, "{}"))
        secondStop?()
        drainMain()
        XCTAssertFailure(update(next, "{}"), "bugsee.updateSpan.stale")
    }
}

private final class NoSetters: NSObject {
    @objc var spanDescription: String? { "kept" }
}

private final class WithSetter: NSObject {
    var kept: String?
    @objc var held: String? { kept }
    @objc func setHeld(_ value: String?) { kept = value }
}

/// The real SDK's span objects, never launched: the SDK hands out a span that accepts every call, which shows each selector the plugin
/// reaches (two of them by key-value coding, since Swift hides the setters) exists on the pinned SDK.
final class RealSpanTests: XCTestCase {
    func testAnObjectWithoutTheSetterIsLeftAloneAndCounted() {
        // A read-only key would raise NSUnknownKeyException through key-value coding and end the app: the guard asks for the setter first.
        let object = NoSetters()
        let before = GuardedSetter.skipped
        XCTAssertFalse(GuardedSetter.set("x", forKey: "spanDescription", setter: "setSpanDescription:", on: object))
        XCTAssertFalse(GuardedSetter.set(3, forKey: "status", setter: "setStatus:", on: object))
        XCTAssertEqual(GuardedSetter.skipped, before + 2, "each skipped set is counted")
    }

    func testAnObjectWithTheSetterIsSet() {
        let object = WithSetter()
        XCTAssertTrue(GuardedSetter.set("v", forKey: "held", setter: "setHeld:", on: object))
        XCTAssertEqual(object.kept, "v")
    }

    func testTheRealSdkSpanAcceptsEveryCallTheSeamMakes() {
        let driver = RealDriver()
        let skippedBefore = GuardedSetter.skipped
        defer { XCTAssertEqual(GuardedSetter.skipped, skippedBefore, "the SDK's span answers both setters: none was skipped by the guard") }
        guard let transaction = driver.startTransaction(name: "t", operation: "o", attributes: ["a": 1]) else { return XCTFail("no span") }
        transaction.setName("n")
        transaction.setDescription("d")
        transaction.setDescription(nil)
        transaction.setAttribute("k", value: "v")
        for status in 0...5 { transaction.setStatus(status) }
        XCTAssertNotNil(transaction.sampled, "a transaction says whether it is sampled")
        // The SDK's no-op span reads as finished from the start; the plugin takes such a span for "no span" (it holds nothing and answers `unavailable`).
        XCTAssertTrue(transaction.isFinished)
        _ = transaction.spanId
        _ = transaction.traceId
        let withDescription = transaction.startChild(operation: "c", description: "d")
        let without = transaction.startChild(operation: "c", description: nil)
        XCTAssertNotNil(withDescription)
        XCTAssertNotNil(without)
        XCTAssertNil(without?.sampled, "a child is not a transaction")
        without?.finish(status: 1)
        withDescription?.finish(status: nil)
        transaction.finish(status: 3)
        XCTAssertNotNil(driver.startTransaction(name: "t", operation: "o", attributes: nil))
    }
}
