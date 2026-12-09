@testable import BugseePlugin
import XCTest

final class UserIdentifierTests: XCTestCase {
    func testSetForwardsANonEmptyString() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.setUserIdentifier(identifier: "user-1"))
        XCTAssertEqual(rig.driver.data.userIdentifierSets, ["user-1"])
    }

    func testSetRejectsAnythingButANonEmptyStringAndNeverReachesTheSdk() {
        let rig = Rig()
        let bad: [Any?] = [nil, NSNull(), "", 5, 1.5, true, ["a"], ["a": 1]]
        for value in bad {
            XCTAssertFailure(rig.core.setUserIdentifier(identifier: value), "bugsee.setUserIdentifier.invalid")
        }
        XCTAssertTrue(rig.driver.data.userIdentifierSets.isEmpty)
    }

    func testGetResolvesTheIdentifierOrNullWhenNoneIsSet() {
        let rig = Rig()
        guard case .success(let none) = rig.core.getUserIdentifier() else { return XCTFail() }
        XCTAssertTrue(none["identifier"] is NSNull)
        _ = rig.core.setUserIdentifier(identifier: "u")
        guard case .success(let some) = rig.core.getUserIdentifier() else { return XCTFail() }
        XCTAssertEqual(some["identifier"] as? String, "u")
        XCTAssertEqual(rig.driver.data.userIdentifierGets, 2)
    }

    func testClearCallsTheSdkOnceAndResolvesEmpty() {
        let rig = Rig()
        _ = rig.core.setUserIdentifier(identifier: "u")
        guard case .success(let r) = rig.core.clearUserIdentifier() else { return XCTFail() }
        XCTAssertTrue(r.isEmpty)
        XCTAssertEqual(rig.driver.data.userIdentifierClears, 1)
    }
}
