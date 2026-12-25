@testable import BugseePlugin
import Bugsee
import XCTest

/// upload and showReportDialog (A31): validation, mapping, the main-thread hop, answering once.
final class ReportTests: XCTestCase {
    private func upload(_ rig: Rig, _ summary: Any? = "s", _ description: Any? = "d", severity: Any? = NSNull(), labels: Any? = NSNull(),
                        video: Any? = true) -> BridgeResult {
        let exp = expectation(description: "upload")
        exp.assertForOverFulfill = true
        var result: BridgeResult = .success([:])
        DispatchQueue.global().async {
            rig.core.upload(summary: summary, description: description, severity: severity, labelsJson: labels, videoIncluded: video) { r in
                result = r; exp.fulfill()
            }
        }
        wait(for: [exp], timeout: 20)
        return result
    }

    private func dialog(_ rig: Rig, _ summary: Any? = NSNull(), _ description: Any? = NSNull(), severity: Any? = NSNull(),
                        labels: Any? = NSNull()) -> BridgeResult {
        let exp = expectation(description: "dialog")
        exp.assertForOverFulfill = true
        var result: BridgeResult = .success([:])
        DispatchQueue.global().async {
            rig.core.showReportDialog(summary: summary, description: description, severity: severity, labelsJson: labels) { r in
                result = r; exp.fulfill()
            }
        }
        wait(for: [exp], timeout: 20)
        return result
    }

    func testUploadPassesEveryFieldOnMainAndResolvesEmpty() {
        let rig = Rig()
        XCTAssertSuccess(upload(rig, "sum", "desc", severity: 4, labels: "[\"a\",\"b\"]", video: false))
        XCTAssertEqual(rig.driver.reports.uploads.count, 1)
        let u = rig.driver.reports.uploads[0]
        XCTAssertEqual(u.summary, "sum")
        XCTAssertEqual(u.description, "desc")
        XCTAssertEqual(u.severity, 4)
        XCTAssertEqual(u.labels, ["a", "b"])
        XCTAssertFalse(u.video)
        XCTAssertTrue(u.onMain)
    }

    func testUploadWithNothingOptionalSendsNilsAndAnEmptyStringStaysEmpty() {
        let rig = Rig()
        XCTAssertSuccess(upload(rig, "", ""))
        let u = rig.driver.reports.uploads[0]
        XCTAssertEqual(u.summary, "")
        XCTAssertEqual(u.description, "")
        XCTAssertNil(u.severity)
        XCTAssertNil(u.labels)
        XCTAssertTrue(u.video)
        XCTAssertSuccess(upload(rig, "s", "d", severity: nil, labels: nil))
        XCTAssertNil(rig.driver.reports.uploads[1].severity)
    }

    func testUploadAcceptsBothEndsOfTheSeverityRangeAndAnEmptyLabelList() {
        let rig = Rig()
        XCTAssertSuccess(upload(rig, severity: 1, labels: "[]"))
        XCTAssertSuccess(upload(rig, severity: 5))
        XCTAssertEqual(rig.driver.reports.uploads.map { $0.severity }, [1, 5])
        XCTAssertEqual(rig.driver.reports.uploads[0].labels, [])
    }

    func testUploadRejectsEveryMalformedFieldInvalidAndNeverReachesTheSdk() {
        let rig = Rig()
        let bad: [(Any?, Any?, Any?, Any?, Any?)] = [
            (nil, "d", NSNull(), NSNull(), true), ("s", nil, NSNull(), NSNull(), true), (5, "d", NSNull(), NSNull(), true),
            ("s", "d", 0, NSNull(), true), ("s", "d", 6, NSNull(), true), ("s", "d", 2.5, NSNull(), true), ("s", "d", "3", NSNull(), true),
            ("s", "d", true, NSNull(), true), ("s", "d", NSNull(), "nope", true), ("s", "d", NSNull(), "{\"a\":1}", true),
            ("s", "d", NSNull(), "[1]", true), ("s", "d", NSNull(), "[\"a\"] x", true), ("s", "d", NSNull(), 7, true),
            ("s", "d", NSNull(), NSNull(), nil), ("s", "d", NSNull(), NSNull(), NSNull()), ("s", "d", NSNull(), NSNull(), "true"),
            ("s", "d", NSNull(), NSNull(), 1),
        ]
        for (s, d, sev, l, v) in bad {
            XCTAssertFailure(upload(rig, s, d, severity: sev, labels: l, video: v), "bugsee.upload.invalid")
        }
        XCTAssertTrue(rig.driver.reports.uploads.isEmpty)
    }

    func testDialogPassesFieldsOnMain() {
        let rig = Rig()
        XCTAssertSuccess(dialog(rig, "s", "d", severity: 2, labels: "[\"x\"]"))
        let d = rig.driver.reports.dialogs[0]
        XCTAssertEqual(d.summary, "s")
        XCTAssertEqual(d.description, "d")
        XCTAssertEqual(d.severity, 2)
        XCTAssertEqual(d.labels, ["x"])
        XCTAssertTrue(d.onMain)
    }

    func testDialogNullFieldsStayNilAndEmptyStringsStayEmpty() {
        let rig = Rig()
        XCTAssertSuccess(dialog(rig))
        XCTAssertSuccess(dialog(rig, nil, nil, severity: nil, labels: nil))
        XCTAssertSuccess(dialog(rig, "", ""))
        let all = rig.driver.reports.dialogs
        XCTAssertEqual(all.count, 3)
        for d in all.prefix(2) {
            XCTAssertNil(d.summary); XCTAssertNil(d.description); XCTAssertNil(d.severity); XCTAssertNil(d.labels)
        }
        XCTAssertEqual(all[2].summary, "")
        XCTAssertEqual(all[2].description, "")
    }

    func testDialogRejectsInvalidFieldsAndNeverReachesTheSdk() {
        let rig = Rig()
        let bad: [(Any?, Any?, Any?, Any?)] = [(5, NSNull(), NSNull(), NSNull()), (NSNull(), 5, NSNull(), NSNull()),
                                               (NSNull(), NSNull(), 0, NSNull()), (NSNull(), NSNull(), 6, NSNull()),
                                               (NSNull(), NSNull(), "2", NSNull()), (NSNull(), NSNull(), NSNull(), "[1]"),
                                               (NSNull(), NSNull(), NSNull(), "nope")]
        for (s, d, sev, l) in bad { XCTAssertFailure(dialog(rig, s, d, severity: sev, labels: l), "bugsee.showReportDialog.invalid") }
        XCTAssertTrue(rig.driver.reports.dialogs.isEmpty)
    }

    func testBothCallsAnswerInsideTheMainHopWhenCalledFromTheMainThread() {
        let rig = Rig()
        var answered = 0
        rig.core.upload(summary: "s", description: "d", severity: nil, labelsJson: nil, videoIncluded: true) { _ in answered += 1 }
        rig.core.showReportDialog(summary: nil, description: nil, severity: nil, labelsJson: nil) { _ in answered += 1 }
        XCTAssertEqual(answered, 2, "already on main: no hop, answered inline, exactly once each")
        XCTAssertEqual(rig.driver.reports.uploads.count, 1)
        XCTAssertEqual(rig.driver.reports.dialogs.count, 1)
    }

    func testTheSdkOverloadFollowsTheGivenFields() {
        typealias D = RealDriver
        XCTAssertEqual(D.uploadVariant(severity: nil, labels: nil, videoIncluded: true), .plain)
        XCTAssertEqual(D.uploadVariant(severity: 2, labels: nil, videoIncluded: true), .withSeverity)
        XCTAssertEqual(D.uploadVariant(severity: nil, labels: [], videoIncluded: true), .withSeverity)
        XCTAssertEqual(D.uploadVariant(severity: nil, labels: nil, videoIncluded: false), .withOptions)
        XCTAssertEqual(D.uploadVariant(severity: 5, labels: ["a"], videoIncluded: false), .withOptions)
        XCTAssertEqual(D.dialogVariant(summary: nil, description: nil, severity: nil, labels: nil), .noArguments)
        XCTAssertEqual(D.dialogVariant(summary: "", description: nil, severity: nil, labels: nil), .textOnly)
        XCTAssertEqual(D.dialogVariant(summary: nil, description: "d", severity: nil, labels: nil), .textOnly)
        XCTAssertEqual(D.dialogVariant(summary: nil, description: nil, severity: 1, labels: nil), .withSeverity)
        XCTAssertEqual(D.dialogVariant(summary: nil, description: nil, severity: nil, labels: ["x"]), .withSeverity)
    }

    func testTheDefaultSeverityIsTheLaunchOptionWithinOneToFiveElseHigh() {
        let key = BugseeOptionReportingDefaultBugPriority
        XCTAssertEqual(RealDriver.defaultSeverity(launchOptions: [:]), 3)
        XCTAssertEqual(RealDriver.defaultSeverity(launchOptions: [key: 5]), 5)
        XCTAssertEqual(RealDriver.defaultSeverity(launchOptions: [key: 1]), 1)
        for bad: Any in [0, 6, -1, 2.5, "4", true, NSNull()] {
            XCTAssertEqual(RealDriver.defaultSeverity(launchOptions: [key: bad]), 3, "\(bad)")
        }
    }
}
