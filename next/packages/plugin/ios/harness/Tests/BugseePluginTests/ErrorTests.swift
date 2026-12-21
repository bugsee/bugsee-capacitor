@testable import BugseePlugin
import XCTest

final class ErrorTests: XCTestCase {
    private func payload(name: Any = "TypeError", message: Any = "x is not a function", frames: Any = [] as [Any],
                         extra: [String: Any] = [:]) -> String {
        var o: [String: Any] = ["name": name, "message": message, "frames": frames]
        for (k, v) in extra { o[k] = v }
        return String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!
    }
    private func frame(_ f: String, _ file: String, _ l: Int, _ c: Int) -> [String: Any] {
        ["function": f, "file": file, "line": l, "column": c]
    }

    func testHandledPassesNameAndMessageAndResolvesEmpty() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.logException(json: payload()))
        XCTAssertEqual(rig.driver.errors.handled.count, 1)
        XCTAssertEqual(rig.driver.errors.handled[0].name, "TypeError")
        XCTAssertEqual(rig.driver.errors.handled[0].reason, "x is not a function")
        XCTAssertNil(rig.driver.errors.handled[0].options)
        XCTAssertTrue(rig.driver.errors.unhandledCalls.isEmpty)
    }

    func testReasonCarriesTheMessageThenAtMostTheFirstTenFrames() {
        let rig = Rig()
        let frames = (1...12).map { frame("f\($0)", "app.js", $0, 5) }
        XCTAssertSuccess(rig.core.logException(json: payload(frames: frames)))
        let lines = rig.driver.errors.handled[0].reason.components(separatedBy: "\n")
        XCTAssertEqual(lines[0], "x is not a function")
        XCTAssertEqual(lines.count, 11)
        XCTAssertEqual(lines[1], "f1 (app.js:1:5)")
        XCTAssertEqual(lines[10], "f10 (app.js:10:5)")
    }

    func testReasonIsCappedAt4096Characters() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.logException(json: payload(message: String(repeating: "m", count: 4096), frames: [frame("f", "a.js", 1, 1)])))
        XCTAssertEqual(rig.driver.errors.handled[0].reason.count, 4096)
    }

    func testDomainAndSkipFramesGoInTheOptionsDictionary() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.logException(json: payload(extra: ["domain": "app.web", "skipFrames": 2])))
        let o = rig.driver.errors.handled[0].options!
        XCTAssertEqual(o["domain"] as? String, "app.web")
        XCTAssertEqual((o["skipFrames"] as? NSNumber)?.intValue, 2)
        XCTAssertFalse(JSONPayload.isBool(o["skipFrames"]!))
    }

    func testAnEmptyDomainAndNoSkipFramesLeaveNoOptions() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.logException(json: payload(extra: ["domain": ""])))
        XCTAssertNil(rig.driver.errors.handled[0].options)
    }

    func testUnhandledUsesTheUnhandledVariantWithNameAndReasonOnly() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.logUnhandledException(json: payload(extra: ["domain": "d", "skipFrames": 1])))
        XCTAssertEqual(rig.driver.errors.unhandledCalls.count, 1)
        XCTAssertEqual(rig.driver.errors.unhandledCalls[0].name, "TypeError")
        XCTAssertTrue(rig.driver.errors.handled.isEmpty)
    }

    func testBadPayloadsAreInvalidAndNeverReachTheSdk() {
        let rig = Rig()
        let bad: [Any?] = [nil, NSNull(), 1, "", "nope", "[]", "{}", "{\"name\":\"n\"}", "{\"name\":\"n\",\"message\":\"m\"}",
                           payload(name: 1), payload(message: 1), payload(name: ""), payload(frames: "x"), payload(frames: [1]),
                           payload(frames: [["function": 1, "file": "a", "line": 1, "column": 1]]),
                           payload(frames: [["function": "f", "file": "a", "line": "1", "column": 1]]),
                           payload(frames: [["function": "f", "file": "a", "line": 1]]),
                           payload(extra: ["domain": 5]), payload(extra: ["skipFrames": "1"]), payload(extra: ["skipFrames": true])]
        for b in bad {
            XCTAssertFailure(rig.core.logException(json: b), "bugsee.logException.invalid")
            XCTAssertFailure(rig.core.logUnhandledException(json: b), "bugsee.logUnhandledException.invalid")
        }
        XCTAssertTrue(rig.driver.errors.handled.isEmpty)
        XCTAssertTrue(rig.driver.errors.unhandledCalls.isEmpty)
    }

    func testFrameLineOrColumnOutsideInt32OrNotIntegralIsInvalidNotATrap() {
        let rig = Rig()
        let bad: [[String: Any]] = [["function": "f", "file": "a", "line": 1e20, "column": 1],
                                    ["function": "f", "file": "a", "line": 1, "column": -1e20],
                                    ["function": "f", "file": "a", "line": 2147483648, "column": 1],
                                    ["function": "f", "file": "a", "line": 1, "column": -2147483649],
                                    ["function": "f", "file": "a", "line": 1.5, "column": 1],
                                    ["function": "f", "file": "a", "line": true, "column": 1]]
        for f in bad {
            XCTAssertFailure(rig.core.logException(json: payload(frames: [f])), "bugsee.logException.invalid")
            XCTAssertFailure(rig.core.logUnhandledException(json: payload(frames: [f])), "bugsee.logUnhandledException.invalid")
        }
        XCTAssertTrue(rig.driver.errors.handled.isEmpty)
        XCTAssertSuccess(rig.core.logException(json: payload(frames: [frame("f", "a", 2147483647, -2147483648)])))
        XCTAssertEqual(rig.driver.errors.handled[0].reason.components(separatedBy: "\n")[1], "f (a:2147483647:-2147483648)")
    }

    func testAnOddSkipFramesIsDroppedNotRejected() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.logException(json: payload(extra: ["skipFrames": -1])))
        XCTAssertSuccess(rig.core.logException(json: payload(extra: ["skipFrames": 1.5])))
        XCTAssertNil(rig.driver.errors.handled[0].options)
        XCTAssertNil(rig.driver.errors.handled[1].options)
    }

    func testTestNativeCrashCallsTheSdkOnceAndResolvesEmptyOnlyIfItReturns() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.testNativeCrash())
        XCTAssertEqual(rig.driver.errors.crashes, 1)
    }
}
