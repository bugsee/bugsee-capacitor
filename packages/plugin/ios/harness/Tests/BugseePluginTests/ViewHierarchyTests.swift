@testable import BugseePlugin
import Capacitor
import XCTest

/// The view-hierarchy trigger (A41). The SDK's public call cannot fail and does nothing while the SDK is not running, so the bridge call
/// always resolves `{}`; it runs on main like the blackout calls.
final class ViewHierarchyTests: XCTestCase {
    private func capture(_ rig: Rig, fromMain: Bool = false) -> BridgeResult {
        let exp = expectation(description: "captureViewHierarchy")
        exp.assertForOverFulfill = true
        var result: BridgeResult = .failure(.failed("none"))
        let work = { rig.core.captureViewHierarchy { r in result = r; exp.fulfill() } }
        if fromMain {
            work()
            XCTAssertEqual(rig.driver.viewHierarchyCalls, [true], "already on main: the SDK was asked before the call returned")
        } else {
            DispatchQueue.global().async(execute: work)
        }
        wait(for: [exp], timeout: 20)
        return result
    }

    func testItResolvesEmptyAndAsksTheSdkOnceOnMain() {
        let rig = Rig()
        guard case .success(let d) = capture(rig) else { return XCTFail("expected success") }
        XCTAssertTrue(d.isEmpty)
        XCTAssertEqual(rig.driver.viewHierarchyCalls, [true])
    }

    func testFromMainItRunsInlineAndStillAsksOnce() {
        let rig = Rig()
        XCTAssertSuccess(capture(rig, fromMain: true))
        XCTAssertEqual(rig.driver.viewHierarchyCalls, [true])
    }

    func testItReachesTheSdkInCallOrderWithLaunchAndStop() {
        let rig = Rig()
        let exp = expectation(description: "all three")
        exp.expectedFulfillmentCount = 3
        // Queued from one background thread: all three hop to main in this order.
        DispatchQueue.global().async {
            rig.core.launch(token: "t", optionsJson: json([WrapperConstants.crashSignalsOption: 63])) { _ in exp.fulfill() }
            rig.core.captureViewHierarchy { _ in exp.fulfill() }
            rig.core.stop { _ in exp.fulfill() }
        }
        wait(for: [exp], timeout: 20)
        XCTAssertEqual(rig.driver.order, ["launch", "vh", "stop"])
    }

    func testEveryCallAsksTheSdkAgain() {
        let rig = Rig()
        for _ in 0..<3 { XCTAssertSuccess(capture(rig)) }
        XCTAssertEqual(rig.driver.viewHierarchyCalls.count, 3)
    }

    func testThePluginDeclaresTheMethodAndImplementsItsSelector() {
        let plugin = BugseeWrapperBridge()
        XCTAssertTrue(plugin.pluginMethods.contains { $0.name == "captureViewHierarchy" })
        XCTAssertTrue(plugin.responds(to: NSSelectorFromString("captureViewHierarchy:")))
    }
}
