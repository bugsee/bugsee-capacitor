@testable import BugseePlugin
import Bugsee
import XCTest

/// notify (A38): validation, mapping, the main-thread hop, answering once.
final class NotifyTests: XCTestCase {
    private func notify(_ rig: Rig, _ title: Any? = "t", body: Any? = NSNull(), severity: Any? = NSNull(), fields: Any? = NSNull(),
                        urgent: Any? = false) -> BridgeResult {
        let exp = expectation(description: "notify")
        exp.assertForOverFulfill = true
        var result: BridgeResult = .success([:])
        DispatchQueue.global().async {
            rig.core.notify(title: title, body: body, severity: severity, fieldsJson: fields, urgent: urgent) { r in
                result = r; exp.fulfill()
            }
        }
        wait(for: [exp], timeout: 20)
        return result
    }

    func testNotifyPassesEveryFieldOnMainAndResolvesEmpty() {
        let rig = Rig()
        XCTAssertSuccess(notify(rig, "title", body: "body", severity: 4, fields: "{\"a\":\"1\",\"b\":\"\"}", urgent: true))
        XCTAssertEqual(rig.driver.reports.notifies.count, 1)
        let n = rig.driver.reports.notifies[0]
        XCTAssertEqual(n.title, "title")
        XCTAssertEqual(n.body, "body")
        XCTAssertEqual(n.severity, 4)
        XCTAssertEqual(n.fields, ["a": "1", "b": ""])
        XCTAssertTrue(n.urgent)
        XCTAssertTrue(n.onMain)
    }

    func testNotifyNullsAreTheSdkDefaultsAndEmptyStringsStayEmpty() {
        let rig = Rig()
        XCTAssertSuccess(notify(rig, " "))
        XCTAssertSuccess(notify(rig, "t", body: nil, severity: nil, fields: nil))
        XCTAssertSuccess(notify(rig, "t", body: "", severity: 1, fields: "{}"))
        XCTAssertSuccess(notify(rig, "t", severity: 5))
        let all = rig.driver.reports.notifies
        XCTAssertEqual(all.count, 4)
        XCTAssertEqual(all[0].title, " ")
        for n in all.prefix(2) { XCTAssertNil(n.body); XCTAssertNil(n.severity); XCTAssertNil(n.fields); XCTAssertFalse(n.urgent) }
        XCTAssertEqual(all[2].body, "")
        XCTAssertEqual(all[2].severity, 1)
        XCTAssertEqual(all[2].fields, [:])
        XCTAssertEqual(all[3].severity, 5)
    }

    func testNotifyRejectsEveryMalformedFieldInvalidAndNeverReachesTheSdk() {
        let rig = Rig()
        let bad: [(Any?, Any?, Any?, Any?, Any?)] = [
            (nil, NSNull(), NSNull(), NSNull(), false), ("", NSNull(), NSNull(), NSNull(), false), (5, NSNull(), NSNull(), NSNull(), false),
            ("t", 3, NSNull(), NSNull(), false), ("t", true, NSNull(), NSNull(), false),
            ("t", NSNull(), 0, NSNull(), false), ("t", NSNull(), 6, NSNull(), false), ("t", NSNull(), 2.5, NSNull(), false),
            ("t", NSNull(), "3", NSNull(), false), ("t", NSNull(), true, NSNull(), false),
            ("t", NSNull(), NSNull(), "nope", false), ("t", NSNull(), NSNull(), "[\"a\"]", false), ("t", NSNull(), NSNull(), "{\"a\":1}", false),
            ("t", NSNull(), NSNull(), "{\"a\":null}", false), ("t", NSNull(), NSNull(), "{\"a\":true}", false),
            ("t", NSNull(), NSNull(), "{\"a\":{}}", false), ("t", NSNull(), NSNull(), "{\"a\":\"b\"} x", false), ("t", NSNull(), NSNull(), 7, false),
            ("t", NSNull(), NSNull(), NSNull(), nil), ("t", NSNull(), NSNull(), NSNull(), NSNull()), ("t", NSNull(), NSNull(), NSNull(), "true"),
            ("t", NSNull(), NSNull(), NSNull(), 1),
        ]
        for (t, b, sev, f, u) in bad {
            XCTAssertFailure(notify(rig, t, body: b, severity: sev, fields: f, urgent: u), "bugsee.notify.invalid")
        }
        XCTAssertTrue(rig.driver.reports.notifies.isEmpty)
    }

    func testNotifyAnswersInsideTheMainHopWhenCalledFromTheMainThread() {
        let rig = Rig()
        var answered = 0
        rig.core.notify(title: "t", body: nil, severity: nil, fieldsJson: nil, urgent: false) { _ in answered += 1 }
        XCTAssertEqual(answered, 1, "already on main: no hop, answered inline, exactly once")
        XCTAssertEqual(rig.driver.reports.notifies.count, 1)
    }
}
