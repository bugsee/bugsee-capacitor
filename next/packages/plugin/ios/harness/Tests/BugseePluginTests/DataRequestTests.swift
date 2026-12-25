@testable import BugseePlugin
import Bugsee.SPI
import XCTest

final class DataRequestTests: XCTestCase {
    private func wrapper(_ rig: Rig) -> BugseeWrapperAdapter { rig.state.registry.current! }

    func testUnknownTypeIsAnsweredNilOnTheSpotWithoutJS() {
        let rig = Rig()
        let emitted = Locked(0)
        rig.state.dataRequests.setEmitter({ _ in emitted.value += 1 }, hasListener: { true })
        let cb = FakeCallback()
        wrapper(rig).requestData(withType: "nope", callback: cb)
        XCTAssertEqual(cb.results.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
        rig.emitQueue.sync {}
        XCTAssertEqual(emitted.value, 0)
    }

    // A11
    func testTheThirtyThirdWaitingRequestIsAnsweredNilAtOnce() {
        let rig = Rig(deadline: 60)
        let allEmitted = expectation(description: "one event per waiting request")
        allEmitted.expectedFulfillmentCount = DataRequestBroker.maxPending
        allEmitted.assertForOverFulfill = true // the thirty-third must not emit
        rig.state.dataRequests.setEmitter({ _ in allEmitted.fulfill() }, hasListener: { true })
        let cbs = (0..<DataRequestBroker.maxPending).map { _ in FakeCallback() }
        for cb in cbs { wrapper(rig).requestData(withType: "vh", callback: cb) }
        XCTAssertEqual(rig.state.dataRequests.pendingCount, DataRequestBroker.maxPending)
        let extra = FakeCallback()
        wrapper(rig).requestData(withType: "vh", callback: extra)
        XCTAssertEqual(extra.count, 1)
        XCTAssertNil(extra.results.first ?? nil)
        XCTAssertEqual(rig.state.dataRequests.pendingCount, DataRequestBroker.maxPending)
        XCTAssertTrue(cbs.allSatisfy { $0.count == 0 }, "the waiting ones are untouched")
        wait(for: [allEmitted], timeout: 20)
        rig.emitQueue.sync {} // a stray thirty-third event would have been queued before this
    }

    func testConcurrentRequestsCannotOvershootTheCap() {
        let rig = Rig(deadline: 60)
        rig.state.dataRequests.setEmitter({ _ in }, hasListener: { true })
        let total = 96
        let cbs = (0..<total).map { _ in FakeCallback() }
        DispatchQueue.concurrentPerform(iterations: total) { i in
            rig.state.registry.current!.requestData(withType: "vh", callback: cbs[i])
        }
        XCTAssertEqual(rig.state.dataRequests.pendingCount, DataRequestBroker.maxPending)
        XCTAssertEqual(cbs.filter { $0.count == 1 }.count, total - DataRequestBroker.maxPending)
        XCTAssertTrue(cbs.allSatisfy { $0.count <= 1 }, "nobody is answered twice")
    }

    func testNoJsListenerMeansNilAtOnceAndNothingIsEmitted() {
        let rig = Rig()
        let emitted = Locked(0)
        rig.state.dataRequests.setEmitter({ _ in emitted.value += 1 }, hasListener: { false })
        let cb = FakeCallback()
        wrapper(rig).requestData(withType: "vh", callback: cb)
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
        XCTAssertEqual(rig.state.dataRequests.pendingCount, 0)
        rig.emitQueue.sync {}
        XCTAssertEqual(emitted.value, 0)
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
        rig.state.dataRequests.setEmitter({ e in request = (e.id, e.type); got.fulfill() }, hasListener: { true })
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
        rig.state.dataRequests.setEmitter({ e in id = e.id; got.fulfill() }, hasListener: { true })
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
        rig.state.dataRequests.setEmitter({ e in id = e.id; got.fulfill() }, hasListener: { true })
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
        rig.state.dataRequests.setEmitter({ _ in }, hasListener: { true })
        let onMain = expectation(description: "answered")
        let cb = ThreadProbeCallback { isMain in XCTAssertFalse(isMain); onMain.fulfill() }
        wrapper(rig).requestData(withType: "vh", callback: cb)
        wait(for: [onMain], timeout: 20)
    }

    func testEachRequestIsAnsweredExactlyOnceUnderARace() throws {
        let rig = Rig(deadline: 0.02)
        var ids: [String] = []
        let lock = NSLock()
        rig.state.dataRequests.setEmitter({ e in lock.lock(); ids.append(e.id); lock.unlock() }, hasListener: { true })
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
        rig.state.dataRequests.setEmitter({ _ in Thread.sleep(forTimeInterval: 1) }, hasListener: { true })
        let cb = FakeCallback()
        let start = Date()
        wrapper(rig).requestData(withType: "vh", callback: cb)   // on the main thread, like the SDK
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.1)
    }

    // the deadline has its own queue: a slow emit cannot delay the nil answer
    func testASlowEmitDoesNotDelayTheDeadline() {
        let rig = Rig(deadline: 0.1)
        rig.state.dataRequests.setEmitter({ _ in Thread.sleep(forTimeInterval: 1.5) }, hasListener: { true })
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

    // MARK: A41: emission time and placement

    func testTheEventCarriesTheWallClockAtRequestTimeAndThePlacementAsFlatNumbers() throws {
        let place = DataRequestPlacement(originX: 4, originY: 59.5, unit: 1.0 / 3.0, density: 3, tolerance: 0.05, decimals: 2)
        let broker = DataRequestBroker(deadline: 5, placement: { place }, clock: { 1_760_000_000_123 })
        let got = expectation(description: "emitted")
        var event: DataRequestEvent?
        broker.setEmitter({ e in event = e; got.fulfill() }, hasListener: { true })
        broker.request(type: "vh", callback: FakeCallback())
        wait(for: [got], timeout: 20)
        let fields = try XCTUnwrap(event).fields
        XCTAssertEqual(Set(fields.keys), ["id", "type", "emittedAt", "originX", "originY", "unit", "density", "tolerance", "decimals"])
        XCTAssertEqual(fields["type"] as? String, "vh")
        XCTAssertEqual(fields["emittedAt"] as? Double, 1_760_000_000_123)
        XCTAssertEqual(fields["originX"] as? Double, 4)
        XCTAssertEqual(fields["originY"] as? Double, 59.5)
        XCTAssertEqual(fields["unit"] as? Double, 1.0 / 3.0)
        XCTAssertEqual(fields["density"] as? Double, 3)
        XCTAssertEqual(fields["tolerance"] as? Double, 0.05)
        XCTAssertEqual(fields["decimals"] as? Int, 2)
    }

    func testTheClockIsReadAtRequestTimeNotAtEmitTime() throws {
        let now = Locked(1000.0)
        let queue = DispatchQueue(label: "test.datarequest.suspended")
        queue.suspend() // nothing on the emit queue runs until resumed, so any clock read there happens after the change below
        let broker = DataRequestBroker(deadline: 5, queue: queue, placement: { Rig.placed }, clock: { now.value })
        let got = expectation(description: "emitted")
        let event = Locked<DataRequestEvent?>(nil)
        broker.setEmitter({ e in event.value = e; got.fulfill() }, hasListener: { true })
        broker.request(type: "vh", callback: FakeCallback())
        now.value = 9999
        queue.resume()
        wait(for: [got], timeout: 20)
        XCTAssertEqual(try XCTUnwrap(event.value).emittedAt, 1000)
    }

    func testTheClockIsReadBeforeThePlacementIsSampled() throws {
        let now = Locked(1000.0)
        // Taking the sample is the slow part (a main-thread refresh): it moves the clock on.
        let broker = DataRequestBroker(deadline: 5, placement: { now.value = 9999; return Rig.placed }, clock: { now.value })
        let got = expectation(description: "emitted")
        let captured = Locked<DataRequestEvent?>(nil)
        broker.setEmitter({ e in captured.value = e; got.fulfill() }, hasListener: { true })
        broker.request(type: "vh", callback: FakeCallback())
        wait(for: [got], timeout: 20)
        XCTAssertEqual(try XCTUnwrap(captured.value).emittedAt, 1000)
    }

    func testAReplyAfterThePageGenerationMovedIsAnsweredNil() throws {
        let page = Locked(4)
        let broker = DataRequestBroker(deadline: 5, placement: { Rig.placed })
        broker.setPageSource { page.value }
        let got = expectation(description: "emitted")
        let event = Locked<DataRequestEvent?>(nil)
        broker.setEmitter({ e in event.value = e; got.fulfill() }, hasListener: { true })
        let cb = FakeCallback()
        broker.request(type: "vh", callback: cb)
        wait(for: [got], timeout: 20)
        page.value += 1 // a new page start, or a replaced web view's first one: the placement is from the earlier one
        XCTAssertTrue(broker.reply(id: try XCTUnwrap(event.value).id, payload: "{\"tree\":1}"))
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
        XCTAssertEqual(broker.pendingCount, 0)
    }

    func testAReplyInTheSamePageGenerationIsReturned() throws {
        let broker = DataRequestBroker(deadline: 5, placement: { Rig.placed })
        broker.setPageSource { 4 }
        let got = expectation(description: "emitted")
        let event = Locked<DataRequestEvent?>(nil)
        broker.setEmitter({ e in event.value = e; got.fulfill() }, hasListener: { true })
        let cb = FakeCallback()
        broker.request(type: "vh", callback: cb)
        wait(for: [got], timeout: 20)
        XCTAssertTrue(broker.reply(id: try XCTUnwrap(event.value).id, payload: "{\"tree\":1}"))
        XCTAssertEqual(cb.count, 1)
        XCTAssertEqual(cb.results.first ?? nil, "{\"tree\":1}")
    }

    func testAPageChangeBetweenTheGenerationReadAndThePlacementIsSeenAtReplyTime() throws {
        let page = Locked(1)
        // The sample is the slow step and the page changes during it: the generation was read first, so the reply is dropped.
        let broker = DataRequestBroker(deadline: 5, placement: { page.value += 1; return Rig.placed })
        broker.setPageSource { page.value }
        let got = expectation(description: "emitted")
        let event = Locked<DataRequestEvent?>(nil)
        broker.setEmitter({ e in event.value = e; got.fulfill() }, hasListener: { true })
        let cb = FakeCallback()
        broker.request(type: "vh", callback: cb)
        wait(for: [got], timeout: 20)
        XCTAssertTrue(broker.reply(id: try XCTUnwrap(event.value).id, payload: "{}"))
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
    }

    func testASlowGenerationReadAtReplyTimeCannotKeepTheDeadlineFromAnswering() throws {
        let broker = DataRequestBroker(deadline: 1.5, placement: { Rig.placed })
        let reads = Locked(0)
        let blocked = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        broker.setPageSource {
            reads.value += 1
            if reads.value > 1 {
                blocked.signal()
                _ = release.wait(timeout: .now() + 10)
            }
            return 3
        }
        let got = expectation(description: "emitted")
        let event = Locked<DataRequestEvent?>(nil)
        broker.setEmitter({ e in event.value = e; got.fulfill() }, hasListener: { true })
        let cb = FakeCallback()
        broker.request(type: "vh", callback: cb)
        wait(for: [got], timeout: 20)
        let id = try XCTUnwrap(event.value).id
        let done = DispatchSemaphore(value: 0)
        DispatchQueue.global().async { broker.reply(id: id, payload: "{}"); done.signal() }
        XCTAssertEqual(blocked.wait(timeout: .now() + 5), .success) // the reply is inside its slow read, the id not yet claimed
        XCTAssertEqual(cb.answered.wait(timeout: .now() + 5), .success, "the deadline answered while the read waited")
        XCTAssertNil(cb.results.first ?? nil)
        release.signal()
        XCTAssertEqual(done.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(cb.count, 1, "the late reply is discarded")
    }

    func testTheStateBindsTheBrokerToItsPageGeneration() throws {
        let broker = DataRequestBroker(deadline: 5, placement: { Rig.placed })
        let state = BridgeState(registrar: FakeRegistrar(), rectangleSource: nil, dataRequests: broker)
        let got = expectation(description: "emitted")
        let event = Locked<DataRequestEvent?>(nil)
        broker.setEmitter({ e in event.value = e; got.fulfill() }, hasListener: { true })
        let cb = FakeCallback()
        broker.request(type: "vh", callback: cb)
        wait(for: [got], timeout: 20)
        state.pageStarted()
        XCTAssertTrue(broker.reply(id: try XCTUnwrap(event.value).id, payload: "{}"))
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
    }

    func testNoPlacementMeansNilAtOnceNothingEmittedAndNothingKept() {
        let queue = DispatchQueue(label: "test.datarequest.none")
        let broker = DataRequestBroker(deadline: 5, queue: queue, placement: { nil })
        let emitted = Locked(0)
        broker.setEmitter({ _ in emitted.value += 1 }, hasListener: { true })
        let cb = FakeCallback()
        broker.request(type: "vh", callback: cb)
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
        XCTAssertEqual(broker.pendingCount, 0)
        queue.sync {} // anything the request had queued has run by now
        XCTAssertEqual(emitted.value, 0)
    }

    func testAnUnknownTypeNeverAsksForThePlacement() {
        var asked = 0
        let broker = DataRequestBroker(deadline: 5, placement: { asked += 1; return nil })
        broker.setEmitter({ _ in }, hasListener: { true })
        broker.request(type: "other", callback: FakeCallback())
        XCTAssertEqual(asked, 0)
    }

    func testThePlacementInPointsFromAUsableSample() throws {
        let geo = SurfaceGeometry(origin: CGPoint(x: 2, y: 91), screenScale: 3, screenSize: CGSize(width: 390, height: 844))
        let p = try XCTUnwrap(DataRequestPlacement(geometry: geo))
        XCTAssertEqual(p, DataRequestPlacement(originX: 2, originY: 91, unit: 1.0 / 3.0, density: 3,
                                               tolerance: SecureRectangleStore.densityTolerance, decimals: 2))
        XCTAssertEqual(p.tolerance, 0.05)
    }

    func testTheCurrentPlacementRefreshesTheSampleAndIsTheMainSurfacesOnly() throws {
        let source = FakeGeometry()
        source.geometries["other"] = SurfaceGeometry(origin: CGPoint(x: 1, y: 1), screenScale: 2, screenSize: CGSize(width: 10, height: 10))
        XCTAssertNil(DataRequestPlacement.current(from: source, onMain: { true }), "main was never sampled")
        XCTAssertEqual(source.refreshes, 1)
        source.geometries["main"] = SurfaceGeometry(origin: CGPoint(x: 5, y: 6), screenScale: 3, screenSize: CGSize(width: 390, height: 844))
        let p = try XCTUnwrap(DataRequestPlacement.current(from: source, onMain: { true }))
        XCTAssertEqual(p.originX, 5)
        XCTAssertEqual(p.originY, 6)
        XCTAssertEqual(p.density, 3)
        XCTAssertEqual(source.refreshes, 2)
    }

    func testARequestFromAnotherThreadIsNeverPlacedFromAnOldSample() {
        let source = FakeGeometry()
        source.geometries["main"] = SurfaceGeometry(origin: CGPoint(x: 5, y: 6), screenScale: 3, screenSize: CGSize(width: 390, height: 844))
        XCTAssertNil(DataRequestPlacement.current(from: source, onMain: { false }))
        XCTAssertEqual(source.refreshes, 0, "nothing can be refreshed off main")
    }

    func testTheProductionBrokerIsPlacedByTheSamplersMainSurfaceOnMainOnly() throws {
        let source = FakeGeometry()
        source.geometries["main"] = SurfaceGeometry(origin: CGPoint(x: 5, y: 6), screenScale: 3, screenSize: CGSize(width: 390, height: 844))
        let queue = DispatchQueue(label: "test.placed.emit")
        let broker = DataRequestBroker.placed(by: source, queue: queue)
        let got = expectation(description: "emitted")
        let captured = Locked<DataRequestEvent?>(nil)
        broker.setEmitter({ e in captured.value = e; got.fulfill() }, hasListener: { true })
        DispatchQueue.main.async { broker.request(type: "vh", callback: FakeCallback()) }
        wait(for: [got], timeout: 20)
        let placement = try XCTUnwrap(captured.value).placement
        XCTAssertEqual(placement.originX, 5)
        XCTAssertEqual(placement.originY, 6)
        XCTAssertEqual(placement.density, 3)
        XCTAssertEqual(placement.decimals, 2)
        XCTAssertEqual(source.refreshes, 1)

        // From a background thread the same broker answers nil at once and emits nothing.
        let off = FakeCallback()
        let emitted = Locked(0)
        broker.setEmitter({ _ in emitted.value += 1 }, hasListener: { true })
        let done = expectation(description: "asked")
        DispatchQueue.global().async { broker.request(type: "vh", callback: off); done.fulfill() }
        wait(for: [done], timeout: 20)
        XCTAssertEqual(off.count, 1)
        XCTAssertNil(off.results.first ?? nil)
        queue.sync {}
        XCTAssertEqual(emitted.value, 0)
        XCTAssertEqual(source.refreshes, 1)
    }

    func testTheBrokerDoesNotKeepTheSamplerAlive() {
        var source: FakeGeometry? = FakeGeometry()
        source!.geometries["main"] = SurfaceGeometry(origin: .zero, screenScale: 3, screenSize: CGSize(width: 390, height: 844))
        let broker = DataRequestBroker.placed(by: source!)
        weak var weakSource = source
        source = nil
        XCTAssertNil(weakSource)
        let cb = FakeCallback()
        XCTAssertTrue(Thread.isMainThread)
        broker.request(type: "vh", callback: cb) // the tests run on main
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil, "no sampler, no placement")
    }

    /// The production wiring: the state the plugin builds over its sampler places the web view from that sampler's main surface.
    func testTheProductionStateIsPlacedByItsSource() throws {
        let source = FakeGeometry()
        source.geometries["main"] = SurfaceGeometry(origin: CGPoint(x: 7, y: 8), screenScale: 2, screenSize: CGSize(width: 390, height: 844))
        let state = BridgeRuntime.makeState(registrar: FakeRegistrar(), source: source)
        let got = expectation(description: "emitted")
        let captured = Locked<DataRequestEvent?>(nil)
        state.dataRequests.setEmitter({ e in captured.value = e; got.fulfill() }, hasListener: { true })
        XCTAssertTrue(Thread.isMainThread)
        state.dataRequests.request(type: "vh", callback: FakeCallback())
        wait(for: [got], timeout: 20)
        let placement = try XCTUnwrap(captured.value).placement
        XCTAssertEqual(placement.originX, 7)
        XCTAssertEqual(placement.originY, 8)
        XCTAssertEqual(placement.density, 2)
    }

    func testNoPlacementFromAMissingOrUnusableSample() {
        XCTAssertNil(DataRequestPlacement(geometry: nil))
        let size = CGSize(width: 390, height: 844)
        for bad in [SurfaceGeometry(origin: .zero, screenScale: 0, screenSize: size),
                    SurfaceGeometry(origin: .zero, screenScale: -2, screenSize: size),
                    SurfaceGeometry(origin: .zero, screenScale: .nan, screenSize: size),
                    SurfaceGeometry(origin: CGPoint(x: CGFloat.infinity, y: 0), screenScale: 3, screenSize: size),
                    SurfaceGeometry(origin: CGPoint(x: 0, y: CGFloat.nan), screenScale: 3, screenSize: size),
                    SurfaceGeometry(origin: .zero, screenScale: 3, screenSize: CGSize(width: 0, height: 844)),
                    SurfaceGeometry(origin: .zero, screenScale: 3, screenSize: CGSize(width: 390, height: CGFloat.nan))] {
            XCTAssertNil(DataRequestPlacement(geometry: bad), "\(bad)")
        }
    }
}

final class ThreadProbeCallback: NSObject, BGSDataRequestResultCallback {
    let handler: (Bool) -> Void
    init(_ handler: @escaping (Bool) -> Void) { self.handler = handler }
    @objc func onResult(_ data: String?) { handler(Thread.isMainThread) }
}

/// A value read and written from several threads in a test.
final class Locked<T> {
    private let lock = NSLock()
    private var stored: T
    init(_ value: T) { stored = value }
    var value: T {
        get { lock.lock(); defer { lock.unlock() }; return stored }
        set { lock.lock(); stored = newValue; lock.unlock() }
    }
}
