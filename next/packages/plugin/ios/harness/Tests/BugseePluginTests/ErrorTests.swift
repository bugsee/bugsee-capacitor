@testable import BugseePlugin
import XCTest

final class ErrorTests: XCTestCase {
    private func frame(_ f: String, _ file: String, _ l: Int, _ c: Int) -> [String: Any] {
        ["function": f, "file": file, "line": l, "column": c]
    }

    private func jsonText(_ o: [String: Any]) -> String {
        String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!
    }

    /// An A43 document (as text) with the given parts.
    private func document(name: Any = "TypeError", message: Any = "x is not a function", frames: Any = [] as [Any],
                          signature: Any? = "0123abcd", extra: [String: Any] = [:]) -> String {
        var o: [String: Any] = ["name": name, "message": message, "frames": frames]
        if let signature = signature { o["signature"] = signature }
        for (k, v) in extra { o[k] = v }
        return jsonText(o)
    }

    /// The bridge payload: the document as a JSON string plus top-level extras.
    private func payload(_ document: Any? = nil, extra: [String: Any] = [:]) -> String {
        var o: [String: Any] = ["document": document ?? self.document()]
        for (k, v) in extra { o[k] = v }
        return jsonText(o)
    }

    private func causes(_ levels: Int) -> [String: Any] {
        var chain: [String: Any] = ["name": "C", "message": "c", "frames": [] as [Any]]
        if levels > 1 { for _ in 1..<levels { chain = ["name": "C", "message": "c", "frames": [] as [Any], "cause": chain] } }
        return chain
    }

    func testHandledForwardsTheDocumentVerbatimUnderTheMarkerNameAndResolvesEmpty() {
        let rig = Rig()
        let doc = document(frames: [frame("f", "https://localhost/a.js", 1, 2345)])
        XCTAssertSuccess(rig.core.logException(json: payload(doc)))
        XCTAssertEqual(rig.driver.errors.handled.count, 1)
        XCTAssertEqual(rig.driver.errors.handled[0].name, "CapacitorWebException")
        XCTAssertEqual(rig.driver.errors.handled[0].reason, doc)
        XCTAssertNil(rig.driver.errors.handled[0].options)
        XCTAssertTrue(rig.driver.errors.unhandledCalls.isEmpty)
    }

    func testTheMarkerNameIsStable() {
        XCTAssertEqual(BridgeCore.exceptionMarker, "CapacitorWebException")
    }

    func testTheSharedFixtureReachesTheSdkAsExactlyThatDocument() throws {
        var dir = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { dir.deleteLastPathComponent() }
        let url = dir.appendingPathComponent("tests/fixtures/capacitor-web-exception.expected.json")
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: [String: String]]
        let rig = Rig()
        XCTAssertSuccess(rig.core.logException(json: fixture["handled"]!["payload"]))
        XCTAssertSuccess(rig.core.logUnhandledException(json: fixture["unhandled"]!["payload"]))
        XCTAssertEqual(rig.driver.errors.handled[0].name, "CapacitorWebException")
        XCTAssertEqual(rig.driver.errors.handled[0].reason, fixture["handled"]!["document"])
        XCTAssertEqual(rig.driver.errors.handled[0].options?["domain"] as? String, "playground")
        XCTAssertEqual((rig.driver.errors.handled[0].options?["skipFrames"] as? NSNumber)?.intValue, 1)
        XCTAssertEqual(rig.driver.errors.unhandledCalls[0].name, "CapacitorWebException")
        XCTAssertEqual(rig.driver.errors.unhandledCalls[0].reason, fixture["unhandled"]!["document"])
    }

    func testTheWholeDocumentIsForwardedNotCutAtTheOldFourThousandCharacters() {
        let rig = Rig()
        let doc = document(message: String(repeating: "m", count: 20_000))
        XCTAssertSuccess(rig.core.logException(json: payload(doc)))
        XCTAssertEqual(rig.driver.errors.handled[0].reason.count, doc.count)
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

    func testUnhandledUsesTheUnhandledVariantWithTheMarkerAndTheDocumentOnly() {
        let rig = Rig()
        let doc = document()
        XCTAssertSuccess(rig.core.logUnhandledException(json: payload(doc, extra: ["domain": "d", "skipFrames": 1])))
        XCTAssertEqual(rig.driver.errors.unhandledCalls.count, 1)
        XCTAssertEqual(rig.driver.errors.unhandledCalls[0].name, "CapacitorWebException")
        XCTAssertEqual(rig.driver.errors.unhandledCalls[0].reason, doc)
        XCTAssertTrue(rig.driver.errors.handled.isEmpty)
    }

    func testBadPayloadsAreInvalidAndNeverReachTheSdk() {
        let rig = Rig()
        let ok = frame("f", "a.js", 1, 2)
        let many = (0..<65).map { _ in ok }
        let split = (0..<33).map { _ in ok }
        let bad: [Any?] = [
            nil, NSNull(), 1, "", "nope", "[]", "{}",
            // the document must be a string member of the payload
            document(), jsonText(["document": NSNull()]), jsonText(["document": 5]), jsonText(["document": [String: Any]()]),
            jsonText(["document": ""]), jsonText(["document": "[]"]), jsonText(["document": "{"]), jsonText(["document": "{} x"]),
            payload("{}"), payload("null"), payload("\"x\""),
            payload(document(name: 1)), payload(document(name: "")), payload(document(message: 1)), payload(document(message: NSNull())),
            payload(document(frames: "x")), payload(document(frames: [1])), payload(document(frames: [[Any]()])),
            payload("{\"name\":\"n\",\"message\":\"m\",\"signature\":\"s\"}"),
            payload("{\"message\":\"m\",\"frames\":[],\"signature\":\"s\"}"),
            payload("{\"name\":\"n\",\"frames\":[],\"signature\":\"s\"}"),
            // the signature
            payload(document(signature: nil)), payload(document(signature: "")), payload(document(signature: 1)), payload(document(signature: NSNull())),
            // frames
            payload(document(frames: [["function": 1, "file": "a", "line": 1, "column": 1]])),
            payload(document(frames: [["function": "f", "file": 1, "line": 1, "column": 1]])),
            payload(document(frames: [["function": "f", "file": "a", "line": "1", "column": 1]])),
            payload(document(frames: [["function": "f", "file": "a", "line": 1]])),
            payload(document(frames: [["function": "f", "line": 1, "column": 1]])),
            payload(document(frames: [["file": "a", "line": 1, "column": 1]])),
            payload(document(frames: [["function": "f", "file": "a", "line": 1, "column": 1, "debug_id": 5]])),
            payload(document(frames: [["function": "f", "file": "a", "line": 1, "column": 1, "debug_id": NSNull()]])),
            // too many frames, alone or across the cause chain
            payload(document(frames: many)),
            payload(document(frames: split, extra: ["cause": ["name": "C", "message": "c", "frames": split]])),
            // causes
            payload(document(extra: ["cause": 1])), payload(document(extra: ["cause": NSNull()])), payload(document(extra: ["cause": "x"])),
            payload(document(extra: ["cause": [Any]()])), payload(document(extra: ["cause": ["message": "c", "frames": [Any]()]])),
            payload(document(extra: ["cause": ["name": "C", "message": "c"]])), payload(document(extra: ["cause": causes(5)])),
            // debug ids
            payload(document(extra: ["debug_ids": 1])), payload(document(extra: ["debug_ids": NSNull()])), payload(document(extra: ["debug_ids": [Any]()])),
            payload(document(extra: ["debug_ids": ["a.js": 1]])), payload(document(extra: ["debug_ids": ["a.js": NSNull()]])),
            // a document over the size bound
            payload(document(extra: ["pad": String(repeating: "x", count: BridgeCore.maxDocument)])),
            // options
            payload(extra: ["domain": 5]), payload(extra: ["skipFrames": "1"]), payload(extra: ["skipFrames": true]),
        ]
        for b in bad {
            XCTAssertFailure(rig.core.logException(json: b), "bugsee.logException.invalid")
            XCTAssertFailure(rig.core.logUnhandledException(json: b), "bugsee.logUnhandledException.invalid")
        }
        XCTAssertTrue(rig.driver.errors.handled.isEmpty)
        XCTAssertTrue(rig.driver.errors.unhandledCalls.isEmpty)
    }

    func testADocumentAtEveryBoundIsAccepted() {
        let rig = Rig()
        let ok = frame("f", "a.js", 1, 2)
        XCTAssertSuccess(rig.core.logException(json: payload(document(frames: (0..<64).map { _ in ok }))))
        XCTAssertSuccess(rig.core.logUnhandledException(json: payload(document(extra: ["cause": causes(4)]))))
        XCTAssertSuccess(rig.core.logException(json: payload(document(
            frames: [["function": "", "file": "", "line": 0, "column": -1, "debug_id": "d"]], extra: ["debug_ids": ["a.js": "d"]]))))
        let base = document(extra: ["pad": ""]).utf16.count
        XCTAssertSuccess(rig.core.logException(json: payload(document(extra: ["pad": String(repeating: "x", count: BridgeCore.maxDocument - base)]))))
        XCTAssertEqual(rig.driver.errors.handled.count, 3)
        XCTAssertEqual(rig.driver.errors.unhandledCalls.count, 1)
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
            XCTAssertFailure(rig.core.logException(json: payload(document(frames: [f]))), "bugsee.logException.invalid")
            XCTAssertFailure(rig.core.logUnhandledException(json: payload(document(frames: [f]))), "bugsee.logUnhandledException.invalid")
        }
        XCTAssertTrue(rig.driver.errors.handled.isEmpty)
        XCTAssertSuccess(rig.core.logException(json: payload(document(frames: [frame("f", "a", 2147483647, -2147483648)]))))
    }

    func testTheLargestSkipFramesTheFacadeSendsIsPassedOn() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.logException(json: payload(extra: ["skipFrames": 999_999_999])))
        XCTAssertEqual((rig.driver.errors.handled[0].options?["skipFrames"] as? NSNumber)?.intValue, 999_999_999)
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
