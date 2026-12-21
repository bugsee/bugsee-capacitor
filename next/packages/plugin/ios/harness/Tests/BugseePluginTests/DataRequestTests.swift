@testable import BugseePlugin
import Bugsee.SPI
import XCTest

final class DataRequestTests: XCTestCase {
    private func wrapper(_ rig: Rig) -> BugseeWrapperAdapter { rig.state.registry.current! }

    func testUnknownTypeIsAnsweredNilOnTheSpotWithoutJS() {
        let rig = Rig()
        var emitted = 0
        rig.state.dataRequests.setEmitter({ _, _ in emitted += 1 }, hasListener: { true })
        let cb = FakeCallback()
        wrapper(rig).requestData(withType: "nope", callback: cb)
        XCTAssertEqual(cb.results.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
        XCTAssertEqual(emitted, 0)
    }

    // A11
    func testNoJsListenerMeansNilAtOnceAndNothingIsEmitted() {
        let rig = Rig()
        var emitted = 0
        rig.state.dataRequests.setEmitter({ _, _ in emitted += 1 }, hasListener: { false })
        let cb = FakeCallback()
        wrapper(rig).requestData(withType: "vh", callback: cb)
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
        XCTAssertEqual(rig.state.dataRequests.pendingCount, 0)
        Thread.sleep(forTimeInterval: 0.05)
        XCTAssertEqual(emitted, 0)
    }

    func testNoEmitterMeansNilAtOnce() {
        let rig = Rig()
        let cb = FakeCallback()
        wrapper(rig).requestData(withType: "vh", callback: cb)
        XCTAssertEqual(cb.count, 1)
    }

    func testVhIsForwardedToJsAndTheReplyReachesTheSdk() throws {
        let rig = Rig()
        let got = expectation(description: "dataRequest")
        var request: (String, String)?
        rig.state.dataRequests.setEmitter({ id, type in request = (id, type); got.fulfill() }, hasListener: { true })
        let cb = FakeCallback()
        wrapper(rig).requestData(withType: "vh", callback: cb)
        wait(for: [got], timeout: 20)
        let (id, type) = try XCTUnwrap(request)
        XCTAssertEqual(type, "vh")
        XCTAssertEqual(cb.count, 0)
        XCTAssertSuccess(rig.core.dataReply(id: id, hasPayload: true, payload: "{\"a\":1}"))
        XCTAssertEqual(cb.results, ["{\"a\":1}"])
        XCTAssertEqual(rig.state.dataRequests.pendingCount, 0)
    }

    func testHasPayloadFalseIsTheNullAnswer() throws {
        let rig = Rig()
        let got = expectation(description: "dataRequest")
        var id = ""
        rig.state.dataRequests.setEmitter({ i, _ in id = i; got.fulfill() }, hasListener: { true })
        let cb = FakeCallback()
        wrapper(rig).requestData(withType: "vh", callback: cb)
        wait(for: [got], timeout: 20)
        XCTAssertSuccess(rig.core.dataReply(id: id, hasPayload: false, payload: nil))
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
    }

    func testTheDeadlineAnswersNilOffMainAndALateReplyIsDiscarded() throws {
        let rig = Rig()   // the real 450 ms deadline
        let got = expectation(description: "dataRequest")
        var id = ""
        rig.state.dataRequests.setEmitter({ i, _ in id = i; got.fulfill() }, hasListener: { true })
        let cb = FakeCallback()
        let start = DispatchTime.now().uptimeNanoseconds
        wrapper(rig).requestData(withType: "vh", callback: cb)
        wait(for: [got], timeout: 20)
        XCTAssertEqual(cb.answered.wait(timeout: .now() + 2), .success, "the callback must be delivered at all")   // missing-callback check only
        let deliveredAt = try XCTUnwrap(cb.deliveredAtUptime())
        let elapsed = Double(deliveredAt - start) / 1_000_000_000   // callback delivery time, not test-thread resume time
        XCTAssertEqual(WrapperConstants.dataRequestDeadline, 0.45, "the configured deadline leaves 50 ms of the SDK's 500 ms budget")
        XCTAssertGreaterThan(elapsed, 0.40, "the nil answer waits for the deadline, it is not immediate")
        // Upper bound = the SDK's budget itself: a sanity check on delivery, not on the deadline value (checked above),
        // so a starved runner's scheduling lateness inside the 50 ms margin is not a failure.
        XCTAssertLessThan(elapsed, 0.5, "must answer inside the SDK's 500 ms budget")
        XCTAssertNil(cb.results.first ?? nil)
        XCTAssertEqual(rig.state.dataRequests.pendingCount, 0, "the id is forgotten")
        // late reply: discarded, resolves fine, the SDK is not answered twice
        XCTAssertSuccess(rig.core.dataReply(id: id, hasPayload: true, payload: "late"))
        XCTAssertEqual(cb.count, 1)
    }

    func testTheDeadlineAnswerComesOffMain() {
        let rig = Rig(deadline: 0.05)
        rig.state.dataRequests.setEmitter({ _, _ in }, hasListener: { true })
        let onMain = expectation(description: "answered")
        let cb = ThreadProbeCallback { isMain in XCTAssertFalse(isMain); onMain.fulfill() }
        wrapper(rig).requestData(withType: "vh", callback: cb)
        wait(for: [onMain], timeout: 20)
    }

    func testEachRequestIsAnsweredExactlyOnceUnderARace() throws {
        let rig = Rig(deadline: 0.02)
        var ids: [String] = []
        let lock = NSLock()
        rig.state.dataRequests.setEmitter({ i, _ in lock.lock(); ids.append(i); lock.unlock() }, hasListener: { true })
        var callbacks: [FakeCallback] = []
        for _ in 0..<50 {
            let cb = FakeCallback(); callbacks.append(cb)
            wrapper(rig).requestData(withType: "vh", callback: cb)
        }
        // reply from several threads at about the deadline
        for i in 0..<50 {
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.02) {
                lock.lock(); let id = i < ids.count ? ids[i] : ""; lock.unlock()
                _ = rig.core.dataReply(id: id, hasPayload: true, payload: "x")
            }
        }
        Thread.sleep(forTimeInterval: 0.5)
        for cb in callbacks { XCTAssertEqual(cb.count, 1) }
    }

    func testRequestNeverBlocksTheCallerEvenIfTheEmitterIsSlow() {
        let rig = Rig()
        rig.state.dataRequests.setEmitter({ _, _ in Thread.sleep(forTimeInterval: 1) }, hasListener: { true })
        let cb = FakeCallback()
        let start = Date()
        wrapper(rig).requestData(withType: "vh", callback: cb)   // on the main thread, like the SDK
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.1)
    }

    // the deadline has its own queue: a slow emit cannot delay the nil answer
    func testASlowEmitDoesNotDelayTheDeadline() {
        let rig = Rig(deadline: 0.1)
        rig.state.dataRequests.setEmitter({ _, _ in Thread.sleep(forTimeInterval: 1.5) }, hasListener: { true })
        let cb = FakeCallback()
        let start = Date()
        wrapper(rig).requestData(withType: "vh", callback: cb)
        XCTAssertEqual(cb.answered.wait(timeout: .now() + 1), .success)
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.5)
        XCTAssertNil(cb.results.first ?? nil)
    }

    func testDataReplyValidation() {
        let rig = Rig()
        XCTAssertFailure(rig.core.dataReply(id: nil, hasPayload: true, payload: "x"), "bugsee.dataReply.invalid")
        XCTAssertFailure(rig.core.dataReply(id: "", hasPayload: true, payload: "x"), "bugsee.dataReply.invalid")
        XCTAssertFailure(rig.core.dataReply(id: "a", hasPayload: nil, payload: "x"), "bugsee.dataReply.invalid")
        XCTAssertFailure(rig.core.dataReply(id: "a", hasPayload: true, payload: nil), "bugsee.dataReply.invalid")
        XCTAssertSuccess(rig.core.dataReply(id: "unknown", hasPayload: false, payload: nil))
    }
}

final class ThreadProbeCallback: NSObject, BGSDataRequestResultCallback {
    let handler: (Bool) -> Void
    init(_ handler: @escaping (Bool) -> Void) { self.handler = handler }
    @objc func onResult(_ data: String?) { handler(Thread.isMainThread) }
}
