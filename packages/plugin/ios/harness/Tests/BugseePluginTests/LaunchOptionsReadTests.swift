@testable import BugseePlugin
import Capacitor
import XCTest

/// The launch-option reads (A42): JSON object text, internal keys and the wrapper map left out, numbers widened, no JSON form left out.
final class LaunchOptionsReadTests: XCTestCase {
    private let k = "com.bugsee.option."

    private func object(_ result: BridgeResult, file: StaticString = #filePath, line: UInt = #line) throws -> [String: Any] {
        guard case .success(let r) = result else { XCTFail("expected success", file: file, line: line); return [:] }
        XCTAssertEqual(r.count, 1, file: file, line: line)
        return try JSONSerialization.jsonObject(with: Data((r["json"] as! String).utf8)) as! [String: Any]
    }

    func testTheOptionsInEffectAreOneJsonObjectWithInternalKeysAndTheWrapperMapLeftOut() throws {
        let rig = Rig()
        rig.driver.launchOptions = [
            k + "capture.logs": true, k + "$$ENDPOINT": "https://example.invalid", "$$WRAPPER": ["a": 1],
            k + "a$$b": 1, "wrapper_info": ["type": "capacitor"], k + "config.max-data-size": 150,
        ]
        let parsed = try object(rig.core.getLaunchOptions())
        XCTAssertEqual(Set(parsed.keys), [k + "capture.logs", k + "config.max-data-size"])
        XCTAssertTrue(JSONPayload.isBool(parsed[k + "capture.logs"]!))
        XCTAssertEqual(parsed[k + "config.max-data-size"] as? Int, 150)
        XCTAssertEqual(rig.driver.optionReads, ["getLaunchOptions"])
    }

    func testTheReadsAreNotHoppedToMain() {
        let rig = Rig()
        let done = expectation(description: "reads")
        DispatchQueue.global().async {
            _ = rig.core.getLaunchOptions()
            _ = rig.core.getHostLaunchOptions()
            done.fulfill()
        }
        wait(for: [done], timeout: 20)
        XCTAssertEqual(rig.driver.optionReads, ["getLaunchOptions", "getHostLaunchOptions"])
        XCTAssertEqual(rig.driver.optionReadsOnMain, [false, false])
    }

    func testTheHostOptionsAreAnotherReadWithTheSameRules() throws {
        let rig = Rig()
        rig.driver.launchOptions = [k + "capture.logs": true]
        rig.driver.hostLaunchOptions = [k + "capture.video": false, k + "$$DEBUG": true]
        let parsed = try object(rig.core.getHostLaunchOptions())
        XCTAssertEqual(Set(parsed.keys), [k + "capture.video"])
        XCTAssertEqual(rig.driver.optionReads, ["getHostLaunchOptions"])
    }

    func testNumbersAreWidenedAndAFloatReadsAsItsShortestDecimal() throws {
        let rig = Rig()
        rig.driver.launchOptions = [
            "f": NSNumber(value: Float(0.1)), "f2": NSNumber(value: Float(1.5e10)), "d": 0.1, "i": NSNumber(value: Int32(-3)),
            "l": NSNumber(value: Int64(1) << 40), "s": NSNumber(value: Int16(2)), "u": NSNumber(value: UInt8(1)), "t": true,
            "nan": Double.nan, "finf": NSNumber(value: Float.infinity), "big": NSNumber(value: UInt64.max),
        ]
        let parsed = try object(rig.core.getLaunchOptions())
        // JSONSerialization writes a double with 17 significant digits (0.10000000000000001), which a reader parses back to exactly 0.1: the value is the float's shortest decimal, not its binary widening (0.10000000149...).
        XCTAssertEqual(parsed["f"] as? Double, 0.1)
        XCTAssertNotEqual(parsed["f"] as? Double, Double(Float(0.1)))
        XCTAssertEqual(parsed["f2"] as? Double, 1.5e10)
        XCTAssertEqual(parsed["d"] as? Double, 0.1)
        XCTAssertEqual(parsed["i"] as? Int, -3)
        XCTAssertEqual(parsed["l"] as? Int, 1 << 40)
        XCTAssertEqual(parsed["s"] as? Int, 2)
        XCTAssertEqual(parsed["u"] as? Int, 1)
        XCTAssertTrue(JSONPayload.isBool(parsed["t"]!))
        XCTAssertNil(parsed["nan"])
        XCTAssertNil(parsed["finf"])
        XCTAssertEqual(parsed["big"] as? Double, Double(UInt64.max))
    }

    func testStringsAreEscapedAndWhatHasNoJsonFormIsLeftOut() throws {
        let rig = Rig()
        rig.driver.launchOptions = ["s": "q\"\n\u{1}\\", "null": NSNull(), "date": Date(timeIntervalSince1970: 0), "data": Data([1]), "obj": NSObject()]
        let parsed = try object(rig.core.getLaunchOptions())
        XCTAssertEqual(Set(parsed.keys), ["s"])
        XCTAssertEqual(parsed["s"] as? String, "q\"\n\u{1}\\")
    }

    func testNestedMapsAndListsAreKeptAndInternalKeysOnlyMatterAtTheTopLevel() throws {
        let rig = Rig()
        rig.driver.launchOptions = [
            "m": ["$$kept": "x", "n": NSNumber(value: Float(2.5)), "bad": Date(), "deep": ["a", 2, NSNull(), Date(), ["k": true]]] as [String: Any],
            "arr": ["x", 7] as [Any],
        ]
        let parsed = try object(rig.core.getLaunchOptions())
        let m = parsed["m"] as! [String: Any]
        XCTAssertEqual(m["$$kept"] as? String, "x")
        XCTAssertEqual(m["n"] as? Double, 2.5)
        XCTAssertNil(m["bad"])
        let deep = m["deep"] as! [Any]
        XCTAssertEqual(deep.count, 3)
        XCTAssertEqual(deep[0] as? String, "a")
        XCTAssertEqual(deep[1] as? Int, 2)
        XCTAssertEqual((deep[2] as! [String: Any])["k"] as? Bool, true)
        XCTAssertEqual((parsed["arr"] as! [Any]).count, 2)
    }

    func testNestingBeyondTheDepthLimitIsCutOff() throws {
        var nested: Any = "leaf"
        for _ in 0..<(ReportedOptions.maxDepth + 3) { nested = ["n": nested] }
        let rig = Rig()
        rig.driver.launchOptions = ["deep": nested, "ok": true]
        let parsed = try object(rig.core.getLaunchOptions())
        XCTAssertEqual(parsed["ok"] as? Bool, true)
        var cursor = parsed["deep"] as! [String: Any]
        var maps = 1
        while let next = cursor["n"] as? [String: Any] { cursor = next; maps += 1 }
        XCTAssertEqual(maps, ReportedOptions.maxDepth)
        XCTAssertTrue(cursor.isEmpty)
    }

    func testSetsMapsAndDecimalsAreHandledLikeOnAndroid() throws {
        let rig = Rig()
        let odd = NSMutableDictionary()
        odd[1] = "x"
        odd["k"] = "v"
        rig.driver.launchOptions = ["set": NSSet(array: [1]), "odd": odd, "big": NSDecimalNumber(string: "2.5")]
        let parsed = try object(rig.core.getLaunchOptions())
        XCTAssertEqual((parsed["set"] as! [Any]).count, 1)
        XCTAssertEqual(parsed["odd"] as? [String: String], ["k": "v"])
        XCTAssertEqual(parsed["big"] as? Double, 2.5)
    }

    func testAnEmptySetIsTheEmptyObjectText() {
        let rig = Rig()
        guard case .success(let r) = rig.core.getLaunchOptions() else { return XCTFail() }
        XCTAssertEqual(r["json"] as? String, "{}")
        guard case .success(let h) = rig.core.getHostLaunchOptions() else { return XCTFail() }
        XCTAssertEqual(h["json"] as? String, "{}")
    }

    func testTheRealPluginAnswersBothReadsThroughTheBridge() throws {
        let plugin = BugseeWrapperBridge()
        func call(_ method: String) throws -> [String: Any] {
            let exp = expectation(description: method)
            var ok: CAPPluginCallResult?
            let c = CAPPluginCall(callbackId: "cb", methodName: method, options: [:],
                                  success: { r, _ in ok = r; exp.fulfill() }, error: { _ in exp.fulfill() })!
            plugin.perform(NSSelectorFromString("\(method):"), with: c)
            wait(for: [exp], timeout: 20)
            let text = try XCTUnwrap(ok?.data?["json"] as? String)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        }
        let inEffect = try call("getLaunchOptions")
        let host = try call("getHostLaunchOptions")
        // Only the shape is pinned (what the not-launched SDK holds depends on earlier runs): each read is one JSON object.
        XCTAssertNotNil(inEffect)
        XCTAssertNotNil(host)
    }
}
