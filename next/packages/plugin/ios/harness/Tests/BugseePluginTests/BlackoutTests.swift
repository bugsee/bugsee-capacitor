@testable import BugseePlugin
import Bugsee
import Capacitor
import XCTest

/// Blackout (A34). The bridge calls run on main, in call order with launch and stop; the wrapper adds nothing to stop (the SDK ends a
/// blackout of a launched SDK itself, and holds one made before launch).
final class BlackoutTests: XCTestCase {
    override func tearDown() {
        Bugsee.endBlackout()   // the real-SDK tests below must not leak a blackout into other tests
        super.tearDown()
    }

    private enum Op { case start, end, isOn }

    private func run(_ rig: Rig, _ op: Op, fromMain: Bool = false) -> BridgeResult {
        let exp = expectation(description: "blackout")
        exp.assertForOverFulfill = true
        var result: BridgeResult = .failure(.failed("none"))
        let work = {
            let done: (BridgeResult) -> Void = { r in result = r; exp.fulfill() }
            switch op {
            case .start: rig.core.startBlackout(completion: done)
            case .end: rig.core.endBlackout(completion: done)
            case .isOn: rig.core.isBlackout(completion: done)
            }
        }
        if fromMain { work() } else { DispatchQueue.global().async(execute: work) }
        wait(for: [exp], timeout: 20)
        return result
    }

    private func isOn(_ rig: Rig) -> Bool? {
        guard case .success(let d) = run(rig, .isOn) else { return nil }
        return d["blackout"] as? Bool
    }

    func testStartAndEndResolveEmptyAndRunOnMain() {
        let rig = Rig()
        for result in [run(rig, .start), run(rig, .end)] {
            guard case .success(let d) = result else { return XCTFail("expected success") }
            XCTAssertTrue(d.isEmpty)
        }
        XCTAssertEqual(rig.driver.blackoutCalls.map { $0.call }, ["start", "end"])
        XCTAssertTrue(rig.driver.blackoutCalls.allSatisfy { $0.onMain })
    }

    func testIsBlackoutAnswersTheSdkStateAsABooleanOnMain() {
        let rig = Rig()
        XCTAssertEqual(isOn(rig), false)
        _ = run(rig, .start)
        XCTAssertEqual(isOn(rig), true)
        _ = run(rig, .end)
        XCTAssertEqual(isOn(rig), false)
        XCTAssertTrue(rig.driver.blackoutCalls.allSatisfy { $0.onMain })
    }

    func testCalledFromMainItRunsInlineBeforeTheCallReturns() {
        let rig = Rig()
        var answered = false
        rig.core.startBlackout { _ in answered = true }
        XCTAssertTrue(answered, "on main there is no hop: the SDK was called and the answer given before the call returned")
        XCTAssertEqual(rig.driver.blackoutCalls.map { $0.call }, ["start"])
    }

    func testNeedsNoLaunchAndTouchesNeitherLaunchNorStop() {
        let rig = Rig()
        _ = run(rig, .start)
        XCTAssertTrue(rig.driver.launches.isEmpty)
        XCTAssertEqual(rig.driver.stops, 0)
    }

    func testStopDoesNotCallTheBlackoutApi() {
        let rig = Rig()
        _ = run(rig, .start)
        let exp = expectation(description: "stop")
        rig.core.stop { _ in exp.fulfill() }
        wait(for: [exp], timeout: 20)
        XCTAssertEqual(rig.driver.stops, 1)
        XCTAssertEqual(rig.driver.blackoutCalls.map { $0.call }, ["start"], "the SDK ends the blackout on stop; the wrapper does not")
    }

    func testABlackoutMadeBeforeLaunchReachesTheSdkBeforeTheLaunchDoes() {
        let rig = Rig()
        let exp = expectation(description: "both")
        exp.expectedFulfillmentCount = 2
        // Queued from one background thread: both hop to main in this order.
        DispatchQueue.global().async {
            rig.core.startBlackout { _ in exp.fulfill() }
            rig.core.launch(token: "t", optionsJson: json([WrapperConstants.crashSignalsOption: 63])) { _ in exp.fulfill() }
        }
        wait(for: [exp], timeout: 20)
        XCTAssertEqual(rig.driver.order, ["start", "launch"])
        XCTAssertTrue(rig.driver.blackoutCalls.allSatisfy { $0.onMain })
        XCTAssertTrue(rig.driver.blackout)
    }

    // The real SDK, never launched: the published behaviour the contract relies on.

    func testTheRealSdkHoldsABlackoutBeforeLaunchAndAStopOfANeverLaunchedSdkLeavesItOn() {
        let driver = RealDriver()
        XCTAssertFalse(driver.isBlackout())
        driver.startBlackout()
        XCTAssertTrue(driver.isBlackout())
        let stopped = expectation(description: "stop")
        driver.stop { stopped.fulfill() }
        wait(for: [stopped], timeout: 20)
        XCTAssertTrue(driver.isBlackout(), "a stop made before any launch leaves a blackout asked for before launch")
        driver.endBlackout()
        XCTAssertFalse(driver.isBlackout())
    }

    func testTheRealPluginAnswersBlackoutCallsThroughTheBridge() {
        let plugin = BugseeWrapperBridge()
        func call(_ method: String) -> CAPPluginCallResult? {
            let exp = expectation(description: method)
            var ok: CAPPluginCallResult?
            let c = CAPPluginCall(callbackId: "cb", methodName: method, options: [:],
                                  success: { r, _ in ok = r; exp.fulfill() }, error: { _ in exp.fulfill() })!
            plugin.perform(NSSelectorFromString("\(method):"), with: c)
            wait(for: [exp], timeout: 20)
            return ok
        }
        XCTAssertEqual(call("isBlackout")?.data?["blackout"] as? Bool, false)
        XCTAssertNotNil(call("startBlackout"))
        XCTAssertEqual(call("isBlackout")?.data?["blackout"] as? Bool, true)
        XCTAssertNotNil(call("endBlackout"))
        XCTAssertEqual(call("isBlackout")?.data?["blackout"] as? Bool, false)
    }
}
