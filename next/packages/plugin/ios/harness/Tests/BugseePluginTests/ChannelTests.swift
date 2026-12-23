@testable import BugseePlugin
import Bugsee
import Bugsee.SPI
import XCTest

final class ChannelTests: XCTestCase {
    // MARK: log

    func testLogMapsLevelSourceAndTimestamp() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.channelLog(tag: "t", message: "m", level: 4, source: 5, timestamp: 1234))
        let l = rig.channel.logs[0]
        XCTAssertEqual(l.tag, "t"); XCTAssertEqual(l.message, "m")
        XCTAssertEqual(l.level, BugseeLogLevelDebug.rawValue)
        XCTAssertEqual(l.source, BGSLogEventSource.webView.rawValue)
        XCTAssertEqual(l.timestamp, 1234)
    }

    func testLogDefaultsToCustomSourceAndNowTimestamp() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.channelLog(tag: nil, message: "m", level: 1, source: nil, timestamp: nil))
        XCTAssertSuccess(rig.core.channelLog(tag: nil, message: "m", level: 1, source: 3, timestamp: -1))   // OSLog is not claimable
        XCTAssertSuccess(rig.core.channelLog(tag: nil, message: "m", level: 1, source: 99, timestamp: nil))
        for l in rig.channel.logs {
            XCTAssertEqual(l.source, BGSLogEventSource.custom.rawValue)
            XCTAssertEqual(l.timestamp, wrapperChannelTimestampNow)
        }
    }

    func testLogLevelsAreTheSdkEnum() {
        let rig = Rig()
        for (n, expected) in [(1, BugseeLogLevelError), (2, BugseeLogLevelWarning), (3, BugseeLogLevelInfo), (4, BugseeLogLevelDebug), (5, BugseeLogLevelVerbose)] as [(Int64, BugseeLogLevel)] {
            _ = rig.core.channelLog(tag: nil, message: "m", level: n, source: nil, timestamp: nil)
            XCTAssertEqual(rig.channel.logs.last?.level, expected.rawValue)
        }
        XCTAssertFailure(rig.core.channelLog(tag: nil, message: "m", level: 0, source: nil, timestamp: nil), "bugsee.channelLog.invalid")
        XCTAssertFailure(rig.core.channelLog(tag: nil, message: "m", level: 6, source: nil, timestamp: nil), "bugsee.channelLog.invalid")
        XCTAssertFailure(rig.core.channelLog(tag: nil, message: nil, level: 3, source: nil, timestamp: nil), "bugsee.channelLog.invalid")
        XCTAssertFailure(rig.core.channelLog(tag: nil, message: "m", level: nil, source: nil, timestamp: nil), "bugsee.channelLog.invalid")
    }

    func testLogFallsBackToTheFourArgumentFormOnAnOlderChannel() {
        let state = BridgeState(registrar: FakeRegistrar(), rectangleSource: nil, dataRequests: DataRequestBroker(placement: { nil }))
        let old = OldChannel()
        state.channel.set(old)
        let core = BridgeCore(state: state, driver: FakeDriver(), breadcrumbs: FakeBreadcrumbFactory())
        XCTAssertSuccess(core.channelLog(tag: "t", message: "m", level: 3, source: nil, timestamp: 5))
        XCTAssertEqual(old.logs.count, 1)
        XCTAssertFailure(core.channelNow(), "bugsee.channelNow.unavailable")
    }

    func testCallsBeforeARegisteredChannelAreDroppedSilently() {
        let state = BridgeState(registrar: FakeRegistrar(), rectangleSource: nil, dataRequests: DataRequestBroker(placement: { nil }))
        let core = BridgeCore(state: state, driver: FakeDriver(), breadcrumbs: FakeBreadcrumbFactory())
        XCTAssertSuccess(core.channelLog(tag: nil, message: "m", level: 3, source: nil, timestamp: nil))
        XCTAssertSuccess(core.channelNetworkEvent(json: json(["id": "1", "stage": "before"])))
        XCTAssertSuccess(core.channelBreadcrumb(json: json(["category": "c", "level": "info", "message": "m", "type": "t"])))
        XCTAssertFailure(core.channelNow(), "bugsee.channelNow.unavailable")
    }

    func testChannelNow() throws {
        let rig = Rig()
        rig.channel.nowMs = 42
        guard case .success(let d) = rig.core.channelNow() else { return XCTFail() }
        XCTAssertEqual((d["ms"] as? NSNumber)?.int64Value, 42)
    }

    // MARK: network (A2)

    private func net(_ rig: Rig, _ d: [String: Any]) -> BridgeResult { rig.core.channelNetworkEvent(json: json(d)) }

    func testNetworkEventUsesThePublicInitializerAndAlwaysRequiresFiltering() throws {
        let rig = Rig()
        let payload: [String: Any] = [
            "stage": "complete", "id": "e1", "timestamp": 1_699_999_999_000, "mechanism": "fetch", "method": "POST",
            "url": "https://example.invalid/a", "redirectedUrl": NSNull(), "headers": ["h": "v"], "body": "hello", "size": 5,
            "bodyByteSize": 5, "bodyAbsenceReason": "size_too_large", "responseCode": 201, "statusText": "Created",
            "errorShortMessage": "x", "errorDescription": "y", "timings": ["a": 1], "webSocketEventType": NSNull(),
        ]
        XCTAssertSuccess(net(rig, payload))
        let (event, requires) = try XCTUnwrap(rig.channel.networkEvents.first)
        XCTAssertTrue(requires)
        XCTAssertEqual(event.id, "e1"); XCTAssertEqual(event.method, "POST"); XCTAssertEqual(event.mechanism, "fetch")
        XCTAssertEqual(event.url, "https://example.invalid/a")
        XCTAssertEqual(event.bugseeNetworkEventType, BugseeNetworkEventComplete)
        XCTAssertEqual(event.body, "hello".data(using: .utf8))
        XCTAssertEqual(event.headers as? [String: String], ["h": "v"])
        XCTAssertEqual(event.responseCode, 201); XCTAssertEqual(event.dataSize, 5)
        XCTAssertEqual(event.noBodyReason, "size_too_large")
        XCTAssertEqual(event.type, BugseeNetwork)
        XCTAssertEqual(event.timestamp, 1_699_999_999_000)
        XCTAssertNil(event.redirectedFromURL)
    }

    func testStagesMapByNameOntoTheSdkConstants() throws {
        let rig = Rig()
        let expected: [(String, String)] = [("before", BugseeNetworkEventBegin), ("complete", BugseeNetworkEventComplete),
                                            ("error", BugseeNetworkEventError), ("abort", BugseeNetworkEventCancel),
                                            ("redirect", BugseeNetworkEventBegin)]
        for (stage, sdk) in expected {
            XCTAssertSuccess(net(rig, ["stage": stage, "id": "i", "redirectedUrl": "https://a.invalid"]))
            XCTAssertEqual(rig.channel.networkEvents.last?.0.bugseeNetworkEventType, sdk, stage)
        }
        XCTAssertEqual(rig.channel.networkEvents.count, 5)
        XCTAssertEqual(rig.channel.networkEvents.last?.0.redirectedFromURL, "https://a.invalid")
    }

    // A19: the exact, case-sensitive stage spelling (Android NetworkEventStage strings)
    func testTheStageSpellingIsPinnedAndCaseSensitive() {
        XCTAssertEqual(NetworkWire.stages, ["before", "complete", "redirect", "error", "abort", "timing", "websocket"])
        let rig = Rig()
        let table: [(String, Bool)] = [("before", true), ("complete", true), ("redirect", true), ("error", true), ("abort", true),
                                       ("timing", false), ("websocket", false),   // second column: submitted to the channel
                                       ("Before", false), ("COMPLETE", false), ("request", false), ("cancel", false), ("", false)]
        for (stage, submitted) in table {
            let before = rig.channel.networkEvents.count
            var p: [String: Any] = ["stage": stage, "id": "i"]
            if stage == "websocket" { p["webSocketEventType"] = "open" }
            let known = NetworkWire.stages.contains(stage)
            let r = rig.core.channelNetworkEvent(json: json(p))
            if known { XCTAssertSuccess(r) } else { XCTAssertFailure(r, "bugsee.channelNetworkEvent.invalid") }
            let delta = rig.channel.networkEvents.count - before
            if stage == "websocket" { XCTAssertEqual(delta, 1) } else { XCTAssertEqual(delta, submitted ? 1 : 0, stage) }
        }
    }

    func testStagesWithNoIosSlotAreAcceptedAndNotSubmitted() {
        let rig = Rig()
        XCTAssertSuccess(net(rig, ["stage": "timing", "id": "i", "timings": ["a": 1]]))
        XCTAssertSuccess(net(rig, ["stage": "websocket", "id": "i", "webSocketEventType": "create"]))
        XCTAssertTrue(rig.channel.networkEvents.isEmpty)
    }

    func testWebSocketStageUsesTheSocketEventName() throws {
        let rig = Rig()
        for (name, sdk) in [("open", BugseeWebSocketEventOpen), ("send", BugseeWebSocketEventSend), ("message", BugseeWebSocketEventMessage),
                            ("close", BugseeWebSocketEventClose), ("error", BugseeWebSocketEventError)] {
            XCTAssertSuccess(net(rig, ["stage": "websocket", "id": "w", "webSocketEventType": name]))
            let e = try XCTUnwrap(rig.channel.networkEvents.last?.0)
            XCTAssertEqual(e.bugseeNetworkEventType, sdk); XCTAssertEqual(e.type, BugseeWebSocket)
        }
        XCTAssertFailure(net(rig, ["stage": "websocket", "id": "w"]), "bugsee.channelNetworkEvent.invalid")
        XCTAssertFailure(net(rig, ["stage": "websocket", "id": "w", "webSocketEventType": "nope"]), "bugsee.channelNetworkEvent.invalid")
    }

    func testTimestampAbsentOrNonPositiveMeansTheSdkStampsNow() throws {
        let rig = Rig()
        rig.channel.nowMs = 1_700_000_000_123
        for ts in [nil, 0, -5] as [Any?] {
            var p: [String: Any] = ["stage": "before", "id": "i"]; if let t = ts { p["timestamp"] = t }
            XCTAssertSuccess(net(rig, p))
            XCTAssertEqual(rig.channel.networkEvents.last?.0.timestamp, 1_700_000_000_123)
        }
    }

    // A21/A23 numbers and slots
    func testSizeAndBodyByteSizeAreNonNegativeIntegersAndResponseCodeIsZeroOr100To599() {
        let rig = Rig()
        for (k, v, good) in [("size", 0, true), ("size", -1, false), ("bodyByteSize", 0, true), ("bodyByteSize", -5, false),
                             ("responseCode", 0, true), ("responseCode", 100, true), ("responseCode", 599, true),
                             ("responseCode", 99, false), ("responseCode", 600, false), ("responseCode", -1, false), ("responseCode", 1, false)] as [(String, Int, Bool)] {
            let r = net(rig, ["stage": "complete", "id": "i", k: v])
            if good { XCTAssertSuccess(r) } else { XCTAssertFailure(r, "bugsee.channelNetworkEvent.invalid", file: #filePath, line: #line) }
        }
    }

    func testErrorDescriptionGoesIntoTheSdkErrorSlot() throws {
        let rig = Rig()
        XCTAssertSuccess(net(rig, ["stage": "error", "id": "i", "errorDescription": "boom", "errorShortMessage": "short"]))
        let e = try XCTUnwrap(rig.channel.networkEvents.last?.0)
        XCTAssertEqual(e.error as? [String: String], ["description": "boom"])
        XCTAssertSuccess(net(rig, ["stage": "error", "id": "j"]))
        XCTAssertNil(rig.channel.networkEvents.last?.0.error)
    }

    func testBodyAbsenceReasonsMapToTheSdkSymbolsAndKeepTheFiveWireStrings() throws {
        let rig = Rig()
        XCTAssertEqual(Set(NetworkWire.absenceReasons.keys), ["no_data", "size_too_large", "unsupported_content_type", "no_content_type", "cant_read_data"])
        let expected = ["no_data": "no_data", "size_too_large": BugseeNetworkBodySizeTooLarge, "unsupported_content_type": BugseeNetworkBodyUnsupportedContentType,
                        "no_content_type": BugseeNetworkBodyNoContentType, "cant_read_data": BugseeNetworkBodyCantReadData]
        for (wire, sdk) in expected {
            XCTAssertSuccess(net(rig, ["stage": "complete", "id": "i", "bodyAbsenceReason": wire]))
            XCTAssertEqual(rig.channel.networkEvents.last?.0.noBodyReason, sdk, wire)
        }
        XCTAssertFailure(net(rig, ["stage": "complete", "id": "i", "bodyAbsenceReason": "encoded_content"]), "bugsee.channelNetworkEvent.invalid")
    }

    func testMissingIdGetsAGeneratedOne() {
        let rig = Rig()
        XCTAssertSuccess(net(rig, ["stage": "before"]))
        XCTAssertFalse((rig.channel.networkEvents.last?.0.id ?? "").isEmpty)
    }

    func testNetworkEventRejectsUnknownFieldsAndMalformedPayloads() {
        let rig = Rig()
        let bad: [String?] = [nil, "{", "[]", json([:]), json(["id": "1"]), json(["stage": "nope"]),
                              json(["stage": "before", "eventType": "begin"]), json(["stage": "before", "type": "network"]),
                              json(["stage": "before", "requiresFiltering": true]),
                              json(["stage": "before", "headers": ["h": 1]]), json(["stage": "before", "headers": "h"]),
                              json(["stage": "before", "url": 5]), json(["stage": "before", "size": "5"]), json(["stage": "before", "size": 1.5]),
                              json(["stage": "before", "responseCode": true]), json(["stage": "before", "timestamp": "x"]),
                              json(["stage": "before", "bodyAbsenceReason": "weird"]), json(["stage": "before", "timings": 5]),
                              json(["stage": "before", "bodyByteSize": "x"])]
        for b in bad { XCTAssertFailure(rig.core.channelNetworkEvent(json: b), "bugsee.channelNetworkEvent.invalid") }
        XCTAssertTrue(rig.channel.networkEvents.isEmpty)
    }

    // MARK: breadcrumbs

    func testBreadcrumbLevelTableIsExtractedFromTheSdkSymbols() {
        // shared level table; a renumbered SDK enum fails here
        XCTAssertEqual(BreadcrumbLevels.sdkLevel(forName: "debug"), 4)
        XCTAssertEqual(BreadcrumbLevels.sdkLevel(forName: "info"), 3)
        XCTAssertEqual(BreadcrumbLevels.sdkLevel(forName: "warning"), 2)
        XCTAssertEqual(BreadcrumbLevels.sdkLevel(forName: "error"), 1)
        XCTAssertEqual(BreadcrumbLevels.sdkLevel(forName: "fatal"), 1, "no rung on iOS: stored as error")
        XCTAssertNil(BreadcrumbLevels.sdkLevel(forName: "verbose"))
        XCTAssertNil(BreadcrumbLevels.sdkLevel(forName: "5"))
        XCTAssertEqual(BreadcrumbLevels.table.map { $0.name }, ["debug", "info", "warning", "error", "fatal"])
    }

    private func crumb(_ rig: Rig, level: String, ts: Any? = nil, extra: [String: Any] = [:]) -> BridgeResult {
        var p: [String: Any] = ["category": "ui", "level": level, "message": "tapped", "type": "user", "data": ["k": "v"]]
        if let ts = ts { p["timestamp"] = ts }
        for (k, v) in extra { p[k] = v }
        return rig.core.channelBreadcrumb(json: json(p))
    }

    func testBreadcrumbIsBuiltWithTheFactoryAndMappedByName() throws {
        let rig = Rig()
        XCTAssertSuccess(crumb(rig, level: "warning", ts: 1_699_999_999_500.0))
        let made = try XCTUnwrap(rig.crumbs.made.first)
        XCTAssertEqual(made.level, 2)
        XCTAssertEqual(made.category, "ui"); XCTAssertEqual(made.message, "tapped"); XCTAssertEqual(made.type, "user")
        XCTAssertEqual(made.data?["k"] as? String, "v")
        let (b, requires) = try XCTUnwrap(rig.channel.breadcrumbs.first)
        XCTAssertTrue(requires)
        XCTAssertEqual(b.level, 2)
        XCTAssertEqual(b.timestamp, 1_699_999_999_500.0, "SDK-clock epoch ms, unchanged")
    }

    // A3: absent, <= 0 or later than now => the SDK stamps now (nil timestamp to the factory)
    func testBreadcrumbTimestampRules() throws {
        let rig = Rig()
        rig.channel.nowMs = 1_700_000_000_000
        let now = 1_700_000_000_000.0
        XCTAssertSuccess(crumb(rig, level: "info", ts: 0))
        XCTAssertSuccess(crumb(rig, level: "info", ts: -5))
        XCTAssertSuccess(crumb(rig, level: "info", ts: now + 60_000))
        XCTAssertSuccess(crumb(rig, level: "info"))
        XCTAssertSuccess(crumb(rig, level: "info", ts: now - 5_000))
        XCTAssertEqual(rig.crumbs.made.map { $0.timestamp }, [nil, nil, nil, nil, now - 5_000])
    }

    func testSdkStampedBreadcrumbCarriesTheSdkClockAndEveryField() throws {
        let b = try XCTUnwrap(RealBreadcrumbFactory().make(timestamp: nil, category: "c", level: 3, message: "m", type: "t", data: ["k": 1]))
        XCTAssertEqual(b.timestamp, Date().timeIntervalSince1970 * 1000, accuracy: 5_000)
        XCTAssertEqual(b.category, "c"); XCTAssertEqual(b.level, 3); XCTAssertEqual(b.message, "m"); XCTAssertEqual(b.type, "t")
        XCTAssertEqual(b.data?["k"] as? Int, 1)
    }

    func testRequiresFilteringIsNotAParameterAndIsAlwaysTrue() {
        let rig = Rig()
        _ = crumb(rig, level: "info", extra: ["requiresFiltering": false])
        _ = crumb(rig, level: "info", extra: ["requiresFiltering": true])
        _ = crumb(rig, level: "info")
        XCTAssertEqual(rig.channel.breadcrumbs.map { $0.1 }, [true, true, true])
    }

    func testBreadcrumbRejectsMalformedPayloads() {
        let rig = Rig()
        XCTAssertFailure(crumb(rig, level: "verbose"), "bugsee.channelBreadcrumb.invalid")
        XCTAssertFailure(crumb(rig, level: "3"), "bugsee.channelBreadcrumb.invalid")
        for missing in ["category", "message", "type", "level"] {
            var p: [String: Any] = ["category": "c", "level": "info", "message": "m", "type": "t"]
            p[missing] = nil
            XCTAssertFailure(rig.core.channelBreadcrumb(json: json(p)), "bugsee.channelBreadcrumb.invalid", file: #filePath, line: #line)
        }
        XCTAssertFailure(rig.core.channelBreadcrumb(json: "{"), "bugsee.channelBreadcrumb.invalid")
        XCTAssertFailure(crumb(rig, level: "info", extra: ["data": [1]]), "bugsee.channelBreadcrumb.invalid")
        XCTAssertFailure(crumb(rig, level: "info", extra: ["timestamp": "x"]), "bugsee.channelBreadcrumb.invalid")
        XCTAssertTrue(rig.channel.breadcrumbs.isEmpty)
    }

    func testNullDataIsAccepted() {
        let rig = Rig()
        XCTAssertSuccess(crumb(rig, level: "info", extra: ["data": NSNull()]))
        XCTAssertEqual(rig.channel.breadcrumbs.count, 1)
    }
}
