@testable import BugseePlugin
import XCTest

final class EventTraceTests: XCTestCase {
    func testEventWithNullParamsSendsNoParameters() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.event(name: "e", paramsJson: NSNull()))
        XCTAssertEqual(rig.driver.data.events.count, 1)
        XCTAssertEqual(rig.driver.data.events[0].name, "e")
        XCTAssertNil(rig.driver.data.events[0].params)
    }

    func testEventForwardsAFlatObjectOfScalarsWithTheirKinds() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.event(name: "e", paramsJson: "{\"s\":\"v\",\"t\":true,\"i\":4,\"d\":0.5,\"big\":1e30,\"zero\":0}"))
        let p = rig.driver.data.events[0].params!
        XCTAssertEqual(Set(p.keys), ["s", "t", "i", "d", "big", "zero"])
        XCTAssertEqual(kind(p["s"]!), "string")
        XCTAssertEqual(kind(p["t"]!), "bool")
        XCTAssertEqual(kind(p["i"]!), "int")
        XCTAssertEqual(kind(p["d"]!), "double")
        XCTAssertEqual(kind(p["big"]!), "double")
        XCTAssertEqual(kind(p["zero"]!), "int")
    }

    func testAnEmptyObjectIsAnEmptyParameterDictionary() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.event(name: "e", paramsJson: "{}"))
        XCTAssertEqual(rig.driver.data.events[0].params?.count, 0)
    }

    func testEventRejectsABadNameOrBadParamsWithoutCallingTheSdk() {
        let rig = Rig()
        for n in [nil, NSNull(), "", 1, true] as [Any?] { XCTAssertFailure(rig.core.event(name: n, paramsJson: NSNull()), "bugsee.event.invalid") }
        let bad: [Any?] = [nil, 1, true, "", "null", "[]", "[1]", "1", "\"s\"", "true", "{", "nope", "{\"a\":null}", "{\"a\":[1]}",
                           "{\"a\":{\"b\":1}}", "{\"a\":1e999}", "{\"a\":1}{", ["a": 1]]
        for p in bad { XCTAssertFailure(rig.core.event(name: "e", paramsJson: p), "bugsee.event.invalid") }
        XCTAssertTrue(rig.driver.data.events.isEmpty)
    }

    func testTraceForwardsOneScalarAndRejectsTheRest() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.trace(name: "t", json: "12"))
        XCTAssertSuccess(rig.core.trace(name: "t", json: "\"x\""))
        XCTAssertSuccess(rig.core.trace(name: "t", json: "false"))
        XCTAssertSuccess(rig.core.trace(name: "t", json: "2.5"))
        XCTAssertEqual(rig.driver.data.traces.map { kind($0.value) }, ["int", "string", "bool", "double"])
        let before = rig.driver.data.traces.count
        for n in [nil, NSNull(), "", 1, true] as [Any?] { XCTAssertFailure(rig.core.trace(name: n, json: "1"), "bugsee.trace.invalid") }
        for j in [nil, NSNull(), 1, "", "null", "[]", "{}", "{", "nope", "1e999"] as [Any?] { XCTAssertFailure(rig.core.trace(name: "t", json: j), "bugsee.trace.invalid") }
        XCTAssertEqual(rig.driver.data.traces.count, before)
    }

    func testOnlyAnObjectWithNumbersBeyondInt64BecomesDoubles() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.event(name: "e", paramsJson: "{\"max\":9223372036854775807,\"over\":9223372036854775808,\"min\":-9223372036854775808}"))
        let p = rig.driver.data.events[0].params!
        XCTAssertEqual(kind(p["max"]!), "int")
        XCTAssertEqual(kind(p["over"]!), "double")
        XCTAssertEqual(kind(p["min"]!), "int")
    }
}
