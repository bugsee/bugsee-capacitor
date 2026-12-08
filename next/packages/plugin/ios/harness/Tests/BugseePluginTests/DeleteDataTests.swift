@testable import BugseePlugin
import XCTest

final class DeleteDataTests: XCTestCase {
    private func delete(_ rig: Rig, _ intermediate: Any?, _ bundles: Any?) -> BridgeResult {
        let exp = expectation(description: "delete")
        exp.assertForOverFulfill = true
        var result: BridgeResult = .success([:])
        DispatchQueue.global().async {
            rig.core.deleteCollectedData(includingIntermediate: intermediate, includingBundles: bundles) { r in result = r; exp.fulfill() }
        }
        wait(for: [exp], timeout: 20)
        return result
    }

    func testForwardsBothFlagsOnMainAndResolvesWhenTheSdkSaysYes() {
        let rig = Rig()
        XCTAssertSuccess(delete(rig, true, false))
        XCTAssertSuccess(delete(rig, false, true))
        XCTAssertEqual(rig.driver.deletes.count, 2)
        XCTAssertEqual(rig.driver.deletes[0].intermediate, true)
        XCTAssertEqual(rig.driver.deletes[0].bundles, false)
        XCTAssertEqual(rig.driver.deletes[1].intermediate, false)
        XCTAssertEqual(rig.driver.deletes[1].bundles, true)
        XCTAssertTrue(rig.driver.deletes.allSatisfy { $0.onMain })
    }

    func testARefusalFromTheSdkIsFailed() {
        let rig = Rig()
        rig.driver.deleteResult = false
        XCTAssertFailure(delete(rig, true, true), "bugsee.deleteCollectedData.failed")
    }

    func testAnythingButTwoBooleansIsInvalidAndNeverReachesTheSdk() {
        let rig = Rig()
        let bad: [(Any?, Any?)] = [(nil, true), (true, nil), ("true", true), (true, 1), (NSNull(), true), (1, 0)]
        for (a, b) in bad { XCTAssertFailure(delete(rig, a, b), "bugsee.deleteCollectedData.invalid") }
        XCTAssertTrue(rig.driver.deletes.isEmpty)
    }

    func testACompletionThatFiresTwiceAnswersOnce() {
        let rig = Rig()
        rig.driver.deleteCallbacks = 2
        XCTAssertSuccess(delete(rig, true, true))
    }

    func testACompletionThatNeverArrivesFailsAfterTheSafetyDeadline() {
        let rig = Rig(stopDeadline: 0.2)
        rig.driver.completeDelete = false
        XCTAssertFailure(delete(rig, true, true), "bugsee.deleteCollectedData.failed")
    }
}
