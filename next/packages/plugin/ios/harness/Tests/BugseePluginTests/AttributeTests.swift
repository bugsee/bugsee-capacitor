@testable import BugseePlugin
import XCTest

final class AttributeTests: XCTestCase {
    private func set(_ rig: Rig, _ name: Any?, _ text: Any?) -> BridgeResult { rig.core.setAttribute(name: name, json: text) }

    // MARK: setAttribute

    func testScalarsAreForwardedWithTheirOwnKind() {
        let rig = Rig()
        let cases: [(String, String, String)] = [
            ("\"text\"", "string", "text"), ("true", "bool", "1"), ("false", "bool", "0"),
            ("7", "int", "7"), ("-7", "int", "-7"), ("0", "int", "0"), ("1.5", "double", "1.5"),
            ("2.0", "int", "2"), ("1e2", "int", "100"), ("9223372036854775807", "int", "9223372036854775807"),
            ("-9223372036854775808", "int", "-9223372036854775808"),
            ("9223372036854775808", "double", "9.223372036854776e+18"),
            ("1e30", "double", "1e+30"), ("-1e30", "double", "-1e+30"),
            ("18446744073709551615", "double", "1.8446744073709552e+19"),
        ]
        for (text, expectedKind, expectedValue) in cases {
            XCTAssertSuccess(set(rig, "k", text))
            let sent = rig.driver.data.attributeSets.last!
            XCTAssertEqual(sent.name, "k")
            XCTAssertEqual(kind(sent.value), expectedKind, text)
            if expectedKind == "string" { XCTAssertEqual(sent.value as? String, expectedValue) }
            else if expectedKind == "double" { XCTAssertEqual((sent.value as! NSNumber).doubleValue, Double(expectedValue)!, text) }
            else { XCTAssertEqual((sent.value as! NSNumber).int64Value, Int64(expectedValue)!, text) }
        }
        XCTAssertEqual(rig.driver.data.attributeSets.count, cases.count)
    }

    func testANumberReachesTheSdkAtFullPrecision() {
        // #159: a double is handed over as a double (never narrowed to a Float), an integer as an integer.
        let rig = Rig()
        let doubles: [(String, Double)] = [("0.1", 0.1), ("3.141592653589793", 3.141592653589793), ("1e-7", 1e-7), ("1e20", 1e20)]
        for (text, expected) in doubles {
            XCTAssertSuccess(set(rig, "k", text))
            let sent = rig.driver.data.attributeSets.last!.value
            XCTAssertEqual(kind(sent), "double", text)
            XCTAssertEqual((sent as! NSNumber).doubleValue, expected, text)
        }
        for (text, expected) in [("123456789", Int64(123456789)), ("9007199254740991", Int64(9007199254740991))] {
            XCTAssertSuccess(set(rig, "k", text))
            let sent = rig.driver.data.attributeSets.last!.value
            XCTAssertEqual(kind(sent), "int", text)
            XCTAssertEqual((sent as! NSNumber).int64Value, expected, text)
        }
    }

    func testTheKindHelperTellsAFloatFromADouble() {
        // The fake's `kind` must not call a 32-bit float a double, so a narrowing to Float is caught by the kind assertion itself, not only by a value mismatch.
        XCTAssertEqual(kind(NSNumber(value: Float(0.1))), "float")
        XCTAssertEqual(kind(NSNumber(value: Double(0.1))), "double")
        XCTAssertEqual(kind(NSNumber(value: Int64(1))), "int")
        XCTAssertEqual(kind(NSNumber(value: Int32(1))), "int")
        // Plain Swift values handed over as Any (the form the real code uses for a Double or an Int64).
        XCTAssertEqual(kind(Float(0.1) as Any), "float")
        XCTAssertEqual(kind(0.1 as Any), "double")
        XCTAssertEqual(kind(Int64(1) as Any), "int")
        XCTAssertEqual(kind("s" as Any), "string")
        XCTAssertEqual(kind(NSNumber(value: UInt64.max)), "other") // a UInt64 above Int64.max ("Q") is not one of the kinds the code hands over
        XCTAssertEqual(kind(NSNumber(value: true)), "bool")
    }

    func testABooleanIsNeverAnIntegerAndANumberIsNeverABoolean() {
        let rig = Rig()
        _ = set(rig, "b", "true"); _ = set(rig, "n", "1")
        XCTAssertEqual(kind(rig.driver.data.attributeSets[0].value), "bool")
        XCTAssertEqual(kind(rig.driver.data.attributeSets[1].value), "int")
    }

    func testAnEmptyNameAndEveryNonScalarOrMalformedTextIsInvalidAndNeverReachesTheSdk() {
        let rig = Rig()
        let badNames: [Any?] = [nil, NSNull(), "", 1, true, ["k"]]
        for n in badNames { XCTAssertFailure(set(rig, n, "1"), "bugsee.setAttribute.invalid") }
        let badJson: [Any?] = [nil, NSNull(), 1, true, "", "null", "[]", "[1]", "{}", "{\"a\":1}", "{", "nope", "1 2",
                               "\"unterminated", "NaN", "Infinity", "1e999", "-1e999", " ", "[", "tru"]
        for j in badJson { XCTAssertFailure(set(rig, "k", j), "bugsee.setAttribute.invalid") }
        XCTAssertTrue(rig.driver.data.attributeSets.isEmpty)
    }

    func testTheSdkAnsweringNoIsFailed() {
        let rig = Rig()
        rig.driver.data.setAttributeResult = false
        XCTAssertFailure(set(rig, "k", "1"), "bugsee.setAttribute.failed")
        XCTAssertEqual(rig.driver.data.attributeSets.count, 1)
    }

    // MARK: read-back

    func testAWriteTheSdkDroppedWhileAnsweringYesIsFailedAndTheOldValueStays() {
        let rig = Rig()
        rig.driver.data.storedAttributes = ["k": "old"]
        rig.driver.data.dropAttributeWrites = true
        XCTAssertFailure(set(rig, "k", "\"new\""), "bugsee.setAttribute.failed")
        XCTAssertEqual(rig.driver.data.storedAttributes["k"] as? String, "old")
        // the SDK was not asked to write the previous value back: it still held it
        XCTAssertEqual(rig.driver.data.attributeSets.count, 1)
    }

    func testAWriteThatAlsoRemovedTheKeyOnATotalOverflowPutsThePreviousValueBack() {
        let rig = Rig()
        rig.driver.data.storedAttributes = ["k": NSNumber(value: Int64(3))]
        rig.driver.data.dropAttributeWrites = true
        rig.driver.data.removeKeyOnDrop = true
        XCTAssertFailure(set(rig, "k", "\"new\""), "bugsee.setAttribute.failed")
        XCTAssertEqual(rig.driver.data.attributeSets.count, 2)
        XCTAssertEqual(rig.driver.data.attributeSets[1].name, "k")
        XCTAssertEqual((rig.driver.data.attributeSets[1].value as! NSNumber).int64Value, 3)
    }

    func testADroppedFirstWriteOfANameIsFailedAndNothingIsWrittenBack() {
        let rig = Rig()
        rig.driver.data.dropAttributeWrites = true
        XCTAssertFailure(set(rig, "k", "1"), "bugsee.setAttribute.failed")
        XCTAssertEqual(rig.driver.data.attributeSets.count, 1)
        XCTAssertNil(rig.driver.data.storedAttributes["k"])
    }

    func testEveryScalarKindIsKeptWhenTheSdkReadsItBack() {
        let rig = Rig()
        for text in ["\"s\"", "true", "false", "0", "7", "-7", "1.5", "9223372036854775807", "1e30"] {
            XCTAssertSuccess(set(rig, "k", text))
        }
        XCTAssertEqual(rig.driver.data.attributeSets.count, 9)
    }

    func testKeptComparesKindsExactly() {
        XCTAssertTrue(BridgeCore.kept("a", "a"))
        XCTAssertTrue(BridgeCore.kept(true, NSNumber(value: true)))
        XCTAssertTrue(BridgeCore.kept(Int64(5), NSNumber(value: Int64(5))))
        XCTAssertTrue(BridgeCore.kept(Int64(5), NSNumber(value: 5.0)))   // a whole number may come back as a real
        XCTAssertTrue(BridgeCore.kept(0.5, NSNumber(value: 0.5)))
        XCTAssertFalse(BridgeCore.kept("\u{e9}", "e\u{301}"))   // canonically equivalent is not the same text
        XCTAssertFalse(BridgeCore.kept("a", nil))
        XCTAssertFalse(BridgeCore.kept("a", "b"))
        XCTAssertFalse(BridgeCore.kept("1", NSNumber(value: Int64(1))))
        XCTAssertFalse(BridgeCore.kept(true, NSNumber(value: Int64(1))))
        XCTAssertFalse(BridgeCore.kept(Int64(1), NSNumber(value: true)))
        XCTAssertFalse(BridgeCore.kept(Int64(5), NSNumber(value: Int64(6))))
        XCTAssertFalse(BridgeCore.kept(0.5, NSNumber(value: 0.25)))
        XCTAssertFalse(BridgeCore.kept(Int64(1), ["x": 1]))
        XCTAssertFalse(BridgeCore.kept("a", ["a"]))
    }

    // MARK: getAttribute

    func testGetResolvesTheScalarAsJsonTextAndNullWhenAbsent() {
        let rig = Rig()
        rig.driver.data.storedAttributes = ["s": "a\"b", "i": NSNumber(value: Int64(5)), "d": 1.5, "t": true, "f": false]
        func text(_ name: String) -> Any? {
            guard case .success(let r) = rig.core.getAttribute(name: name) else { XCTFail(name); return nil }
            return r["json"]
        }
        XCTAssertEqual(text("s") as? String, "\"a\\\"b\"")
        XCTAssertEqual(text("i") as? String, "5")
        XCTAssertEqual(text("d") as? String, "1.5")
        XCTAssertEqual(text("t") as? String, "true")
        XCTAssertEqual(text("f") as? String, "false")
        XCTAssertTrue(text("missing") is NSNull)
        XCTAssertEqual(rig.driver.data.attributeGets, ["s", "i", "d", "t", "f", "missing"])
    }

    func testGetOfANonScalarOrNonFiniteSdkValueIsNull() {
        let rig = Rig()
        rig.driver.data.storedAttributes = ["a": [1, 2], "o": ["x": 1], "n": Double.nan, "i": Double.infinity, "z": NSNull()]
        for name in ["a", "o", "n", "i", "z"] {
            guard case .success(let r) = rig.core.getAttribute(name: name) else { return XCTFail(name) }
            XCTAssertTrue(r["json"] is NSNull, name)
        }
    }

    func testGetRejectsABadNameWithoutCallingTheSdk() {
        let rig = Rig()
        for n in [nil, NSNull(), "", 1, true] as [Any?] { XCTAssertFailure(rig.core.getAttribute(name: n), "bugsee.getAttribute.invalid") }
        XCTAssertTrue(rig.driver.data.attributeGets.isEmpty)
    }

    // MARK: getAllAttributes

    func testGetAllResolvesAnObjectTextAndEmptyObjectWhenTheSdkHasNone() {
        let rig = Rig()
        guard case .success(let none) = rig.core.getAllAttributes() else { return XCTFail() }
        XCTAssertEqual(none["json"] as? String, "{}")
        rig.driver.data.allAttributes = [:]
        guard case .success(let empty) = rig.core.getAllAttributes() else { return XCTFail() }
        XCTAssertEqual(empty["json"] as? String, "{}")
        XCTAssertEqual(rig.driver.data.getAlls, 2)
    }

    func testGetAllKeepsScalarsAndLeavesOutEverythingElse() throws {
        let rig = Rig()
        rig.driver.data.allAttributes = ["s": "v", "i": NSNumber(value: Int64(3)), "d": 0.5, "t": true,
                                         "arr": [1], "obj": ["a": 1], "nul": NSNull(), "nan": Double.nan, "inf": -Double.infinity]
        guard case .success(let r) = rig.core.getAllAttributes() else { return XCTFail() }
        let parsed = try JSONSerialization.jsonObject(with: Data((r["json"] as! String).utf8)) as! [String: Any]
        XCTAssertEqual(Set(parsed.keys), ["s", "i", "d", "t"])
        XCTAssertEqual(parsed["s"] as? String, "v")
        XCTAssertEqual(parsed["i"] as? Int, 3)
        XCTAssertEqual(parsed["d"] as? Double, 0.5)
        XCTAssertTrue(JSONPayload.isBool(parsed["t"]!))
    }

    func testGetAllEscapesKeysAndStringValues() throws {
        let rig = Rig()
        rig.driver.data.allAttributes = ["a\"b\n": "c\\d\u{1}"]
        guard case .success(let r) = rig.core.getAllAttributes() else { return XCTFail() }
        let parsed = try JSONSerialization.jsonObject(with: Data((r["json"] as! String).utf8)) as! [String: Any]
        XCTAssertEqual(parsed["a\"b\n"] as? String, "c\\d\u{1}")
    }

    // MARK: clear

    func testClearAttributeForwardsTheNameAndMapsNoToFailed() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.clearAttribute(name: "k"))
        XCTAssertEqual(rig.driver.data.attributeClears, ["k"])
        rig.driver.data.clearAttributeResult = false
        XCTAssertFailure(rig.core.clearAttribute(name: "k"), "bugsee.clearAttribute.failed")
    }

    func testClearAttributeRejectsABadNameWithoutCallingTheSdk() {
        let rig = Rig()
        for n in [nil, NSNull(), "", 1, true] as [Any?] { XCTAssertFailure(rig.core.clearAttribute(name: n), "bugsee.clearAttribute.invalid") }
        XCTAssertTrue(rig.driver.data.attributeClears.isEmpty)
    }

    func testClearAllCallsTheSdkOnceAndMapsNoToFailed() {
        let rig = Rig()
        guard case .success(let r) = rig.core.clearAllAttributes() else { return XCTFail() }
        XCTAssertTrue(r.isEmpty)
        XCTAssertEqual(rig.driver.data.clearAlls, 1)
        rig.driver.data.clearAllResult = false
        XCTAssertFailure(rig.core.clearAllAttributes(), "bugsee.clearAllAttributes.failed")
    }
}
