@testable import BugseePlugin
import Bugsee
import Capacitor
import UIKit
import XCTest

/// Report colors (A49). Checked first and set on main, the Android-only names skipped; the SDK's theme cannot refuse a set.
final class AppearanceTests: XCTestCase {
    private func set(_ rig: Rig, _ payload: Any?, fromMain: Bool = false) -> BridgeResult {
        let exp = expectation(description: "setAppearance")
        exp.assertForOverFulfill = true
        var result: BridgeResult = .failure(.failed("none"))
        let work = { rig.core.setAppearance(json: payload) { r in result = r; exp.fulfill() } }
        if fromMain { work() } else { DispatchQueue.global().async(execute: work) }
        wait(for: [exp], timeout: 20)
        return result
    }

    private func get(_ rig: Rig) -> BridgeResult {
        let exp = expectation(description: "getAppearance")
        exp.assertForOverFulfill = true
        var result: BridgeResult = .failure(.failed("none"))
        DispatchQueue.global().async { rig.core.getAppearance { r in result = r; exp.fulfill() } }
        wait(for: [exp], timeout: 20)
        return result
    }

    private func object(_ result: BridgeResult) -> [String: String]? {
        guard case .success(let d) = result, let text = d["json"] as? String,
              let parsed = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: String] else { return nil }
        return parsed
    }

    private func array(_ result: BridgeResult) -> [String]? {
        guard case .success(let d) = result, let text = d["json"] as? String,
              let parsed = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String] else { return nil }
        return parsed
    }

    func testSetAppliesEachColorOnMainAndSkipsNothingForAnIosName() {
        let rig = Rig()
        let result = set(rig, json(["backgroundColor": "#11223344", "textColor": "#aabbccff", "actionBarColor": "#00000000"]))
        XCTAssertEqual(array(result), [])
        XCTAssertEqual(rig.driver.reportColors[.backgroundColor], ReportColor(red: 0x11, green: 0x22, blue: 0x33, alpha: 0x44))
        XCTAssertEqual(rig.driver.reportColors[.textColor], ReportColor(red: 0xaa, green: 0xbb, blue: 0xcc, alpha: 0xff))
        XCTAssertEqual(rig.driver.reportColors[.actionBarColor], ReportColor(red: 0, green: 0, blue: 0, alpha: 0))
        XCTAssertEqual(rig.driver.reportColors.count, 3)
        XCTAssertTrue(rig.driver.reportColorCalls.allSatisfy { $0.onMain && $0.call == "set" })
    }

    func testAnAndroidOnlyNameIsSkippedAndNamedTheRestAreSet() {
        let rig = Rig()
        let result = set(rig, json(["severityLabelActiveColor": "#010203ff", "hintColor": "#040506ff",
                                    "actionBarTextColor": "#070809ff", "actionBarButtonBackgroundClickedColor": "#0a0b0cff"]))
        XCTAssertEqual(Set(array(result) ?? []), ["severityLabelActiveColor", "actionBarTextColor", "actionBarButtonBackgroundClickedColor"])
        XCTAssertEqual(Array(rig.driver.reportColors.keys), [.hintColor])
    }

    func testOnlyAndroidNamesResolveWithoutTouchingTheSdk() {
        let rig = Rig()
        let result = set(rig, json(["actionBarTextColor": "#010203ff"]))
        XCTAssertEqual(array(result), ["actionBarTextColor"])
        XCTAssertTrue(rig.driver.reportColorCalls.isEmpty)
    }

    func testAnEmptyObjectResolvesAndSetsNothing() {
        let rig = Rig()
        XCTAssertEqual(array(set(rig, "{}")), [])
        XCTAssertTrue(rig.driver.reportColorCalls.isEmpty)
    }

    func testEveryNameIsKnownAndExactlyThreeAreAndroidOnly() {
        XCTAssertEqual(ReportColorName.allCases.map { $0.rawValue }, [
            "actionBarColor", "editTextBackgroundColor", "versionColor", "textColor", "hintColor", "backgroundColor",
            "actionBarTextColor", "actionBarButtonBackgroundClickedColor", "severityLabelActiveColor",
        ])
        XCTAssertEqual(ReportColorName.allCases.filter { $0.isAndroidOnly }.count, 3)
        for name in ReportColorName.allCases { XCTAssertEqual(RealDriver.themeKey(name) == nil, name.isAndroidOnly, name.rawValue) }
    }

    func testInvalidInputIsRejectedCodeOnlyAndNothingIsSetNotEvenTheValidPart() {
        let bad: [Any?] = [
            nil, NSNull(), 5, "", "[]", "\"x\"", "{", "{\"textColor\":\"#000000ff\"} x",
            json(["nope": "#000000ff"]),
            json(["textColor": "#000000ff", "nope": "#000000ff"]),
            json(["textColor": "#000000ff", "hintColor": "red"]),
            json(["textColor": "#000000ff", "actionBarTextColor": "red"]),
            json(["textColor": "#000"]), json(["textColor": "#000000FF"]), json(["textColor": "000000ff"]),
            json(["textColor": "#00000fff0"]), json(["textColor": "#0000\u{0663}fff"]), json(["textColor": "#00000g00"]),
            json(["textColor": -1]), json(["textColor": NSNull()]), json(["textColor": true]), json(["textColor": ["a": 1]]),
        ]
        for payload in bad {
            let rig = Rig()
            let result = set(rig, payload)
            guard case .failure(let failure) = result else { XCTFail("accepted \(String(describing: payload))"); continue }
            XCTAssertEqual(failure.code, "bugsee.setAppearance.invalid", String(describing: payload))
            XCTAssertTrue(rig.driver.reportColorCalls.isEmpty, String(describing: payload))
        }
    }

    func testCalledFromMainItRunsInlineBeforeTheCallReturns() {
        let rig = Rig()
        var answered = false
        rig.core.setAppearance(json: json(["textColor": "#010203ff"])) { _ in answered = true }
        XCTAssertTrue(answered)
        XCTAssertEqual(rig.driver.reportColors[.textColor], ReportColor(red: 1, green: 2, blue: 3, alpha: 255))
    }

    func testACallThatSetsNothingResolvesInlineWithoutAHopToMain() {
        for payload in ["{}", json(["actionBarTextColor": "#010203ff"])] {
            let rig = Rig()
            let exp = expectation(description: "inline")
            DispatchQueue.global().async {
                var inline = false
                var onMain = true
                rig.core.setAppearance(json: payload) { _ in inline = true; onMain = Thread.isMainThread }
                XCTAssertTrue(inline, "answered before the call returned, so no hop was queued")
                XCTAssertFalse(onMain)
                exp.fulfill()
            }
            wait(for: [exp], timeout: 20)
            XCTAssertTrue(rig.driver.reportColorCalls.isEmpty)
        }
    }

    func testNeedsNoLaunch() {
        let rig = Rig()
        _ = set(rig, json(["textColor": "#010203ff"]))
        XCTAssertTrue(rig.driver.launches.isEmpty)
        XCTAssertEqual(rig.driver.stops, 0)
    }

    func testGetAnswersOnlyTheColorsHeldAsRrggbbaaOnMain() {
        let rig = Rig()
        XCTAssertEqual(object(get(rig)), [:])
        rig.driver.holdReportColor(.backgroundColor, ReportColor(red: 0x11, green: 0x22, blue: 0x33, alpha: 0x44))
        rig.driver.holdReportColor(.hintColor, ReportColor(red: 255, green: 255, blue: 255, alpha: 255))
        rig.driver.holdReportColor(.versionColor, ReportColor(red: 0, green: 0, blue: 0, alpha: 0))
        rig.driver.holdReportColor(.severityLabelActiveColor, ReportColor(red: 1, green: 1, blue: 1, alpha: 1))
        XCTAssertEqual(object(get(rig)), ["backgroundColor": "#11223344", "hintColor": "#ffffffff", "versionColor": "#00000000"])
        XCTAssertTrue(rig.driver.reportColorCalls.allSatisfy { $0.onMain && $0.call == "get" })
        XCTAssertFalse(rig.driver.reportColorCalls.contains { $0.name.isAndroidOnly }, "an Android-only name is never asked of the theme")
    }

    func testASetCanBeReadBack() {
        let rig = Rig()
        _ = set(rig, json(["actionBarColor": "#80ff0001"]))
        XCTAssertEqual(object(get(rig)), ["actionBarColor": "#80ff0001"])
    }

    func testParseAndFormatRoundTripAtTheEdges() {
        XCTAssertEqual(ReportColor.parse("#ff000180"), ReportColor(red: 255, green: 0, blue: 1, alpha: 128))
        XCTAssertEqual(ReportColor.parse("#00000000")?.text, "#00000000")
        XCTAssertEqual(ReportColor.parse("#ffffffff")?.text, "#ffffffff")
        XCTAssertEqual(ReportColor(red: 255, green: 0, blue: 1, alpha: 128).text, "#ff000180")
        XCTAssertNil(ReportColor.parse(nil))
        XCTAssertNil(ReportColor.parse(1))
        XCTAssertNil(ReportColor.parse("#ABCDEF12"))
    }

    // The real SDK's theme, never launched: the properties the table names are the ones written and read.

    func testTheRealThemeKeepsEachIosColorUnderItsProperty() {
        let theme = Bugsee.getAppearance()
        let saved: [(ReportColorName, UIColor?)] = ReportColorName.allCases.compactMap { name in
            RealDriver.themeKey(name).map { (name, theme[keyPath: $0]) }
        }
        addTeardownBlock {
            for (name, color) in saved { if let key = RealDriver.themeKey(name) { theme[keyPath: key] = color } }
        }
        let driver = RealDriver()
        // A different color for each name, so a name pointing at another property is seen.
        let expected: [(ReportColorName, ReferenceWritableKeyPath<BugseeTheme, UIColor?>, ReportColor)] = [
            (.actionBarColor, \.reportNavigationBarColor, ReportColor(red: 10, green: 20, blue: 30, alpha: 40)),
            (.editTextBackgroundColor, \.reportCellBackgroundColor, ReportColor(red: 11, green: 21, blue: 31, alpha: 41)),
            (.versionColor, \.reportVersionColor, ReportColor(red: 12, green: 22, blue: 32, alpha: 42)),
            (.textColor, \.reportTextColor, ReportColor(red: 13, green: 23, blue: 33, alpha: 43)),
            (.hintColor, \.reportPlaceholderColor, ReportColor(red: 14, green: 24, blue: 34, alpha: 44)),
            (.backgroundColor, \.reportBackgroundColor, ReportColor(red: 15, green: 25, blue: 35, alpha: 45)),
        ]
        XCTAssertEqual(expected.count, ReportColorName.allCases.filter { !$0.isAndroidOnly }.count)
        for (name, _, color) in expected { driver.setReportColor(name, color) }
        for (name, key, color) in expected {
            XCTAssertEqual(theme[keyPath: key].flatMap(ReportColor.init(uiColor:)), color, "\(name.rawValue) is stored under its own property")
            XCTAssertEqual(driver.reportColor(name), color, name.rawValue)
        }
    }

    func testTheRealPluginAnswersAppearanceCallsThroughTheBridge() {
        let theme = Bugsee.getAppearance()
        let saved = theme.reportTextColor
        addTeardownBlock { theme.reportTextColor = saved }
        let plugin = BugseeWrapperBridge()
        func call(_ method: String, _ options: [String: Any]) -> CAPPluginCallResult? {
            let exp = expectation(description: method)
            var ok: CAPPluginCallResult?
            let c = CAPPluginCall(callbackId: "cb", methodName: method, options: options,
                                  success: { r, _ in ok = r; exp.fulfill() }, error: { _ in exp.fulfill() })!
            plugin.perform(NSSelectorFromString("\(method):"), with: c)
            wait(for: [exp], timeout: 20)
            return ok
        }
        XCTAssertEqual(call("setAppearance", ["json": json(["textColor": "#0a0b0cff", "severityLabelActiveColor": "#000000ff"])])?.data?["json"] as? String,
                       "[\"severityLabelActiveColor\"]")
        let held = call("getAppearance", [:])?.data?["json"] as? String
        let parsed = held.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: String] }
        XCTAssertEqual(parsed?["textColor"], "#0a0b0cff")
    }
}
