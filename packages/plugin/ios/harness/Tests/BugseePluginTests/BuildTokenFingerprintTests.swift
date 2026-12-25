@testable import BugseePlugin
import Capacitor
import XCTest

/// The recorded build token fingerprint (A48): what is read from the app's Info.plist, and what counts as a fingerprint.
final class BuildTokenFingerprintTests: XCTestCase {
    private let fp = "0123456789abcdef"

    func testTheInfoKeyIsTheOneTheHelperScriptWrites() {
        XCTAssertEqual(BuildTokenFingerprint.infoKey, "BugseeBuildTokenFingerprint")
    }

    func testTheEntryIsReadAsLowerCaseHex() {
        XCTAssertEqual(BuildTokenFingerprint.recorded(info: ["BugseeBuildTokenFingerprint": fp]), fp)
        XCTAssertEqual(BuildTokenFingerprint.recorded(info: ["BugseeBuildTokenFingerprint": " \(fp.uppercased())\n"]), fp)
    }

    func testNothingRecordedIsTheEmptyString() {
        XCTAssertEqual(BuildTokenFingerprint.recorded(info: nil), "")
        XCTAssertEqual(BuildTokenFingerprint.recorded(info: [:]), "")
        XCTAssertEqual(BuildTokenFingerprint.recorded(info: ["BugseeBuildTokenFingerprint": ""]), "")
        XCTAssertEqual(BuildTokenFingerprint.recorded(info: ["BugseeBuildTokenFingerprint": 7]), "")
    }

    func testAnythingThatIsNotAFingerprintIsNotPassedOn() {
        for bad in ["0123456789abcde", "0123456789abcdef0", "0123456789abcdeg", "0123456789abcde\u{0131}", "a token that is not a fingerprint", "\u{FF10}123456789abcdef"] {
            XCTAssertEqual(BuildTokenFingerprint.parse(bad), "", bad)
        }
        XCTAssertEqual(BuildTokenFingerprint.parse(nil), "")
    }

    func testTheBridgeAnswersOneFieldAndNeverFailsForAMissingRecord() {
        guard case .success(let some) = Rig(fingerprintSource: { self.fp }).core.getBuildTokenFingerprint() else { return XCTFail() }
        XCTAssertEqual(some.count, 1)
        XCTAssertEqual(some["fingerprint"] as? String, fp)
        guard case .success(let none) = Rig().core.getBuildTokenFingerprint() else { return XCTFail() }
        XCTAssertEqual(none["fingerprint"] as? String, "")
        // A source that returns something else is filtered the same way.
        guard case .success(let odd) = Rig(fingerprintSource: { "not a fingerprint" }).core.getBuildTokenFingerprint() else { return XCTFail() }
        XCTAssertEqual(odd["fingerprint"] as? String, "")
    }

    func testTheRealPluginAnswersThroughTheBridge() throws {
        let plugin = BugseeWrapperBridge()
        let exp = expectation(description: "getBuildTokenFingerprint")
        var ok: CAPPluginCallResult?
        let c = CAPPluginCall(callbackId: "cb", methodName: "getBuildTokenFingerprint", options: [:],
                              success: { r, _ in ok = r; exp.fulfill() }, error: { _ in exp.fulfill() })!
        plugin.perform(NSSelectorFromString("getBuildTokenFingerprint:"), with: c)
        wait(for: [exp], timeout: 20)
        // The test host's own Info.plist has no record.
        XCTAssertEqual(ok?.data?["fingerprint"] as? String, "")
    }
}
