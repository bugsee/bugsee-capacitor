@testable import BugseePlugin
import Bugsee.SPI
import XCTest

/// The Capacitor runtime version in the wrapper context (A12): what is read from the plugin framework's Info.plist and how it reaches the SDK.
final class CapacitorNativeVersionTests: XCTestCase {
    func testTheKeysAreTheOnesThePodspecAndTheFacadeUse() {
        XCTAssertEqual(CapacitorNativeVersion.infoKey, "BugseeCapacitorNativeVersion")
        XCTAssertEqual(CapacitorNativeVersion.contextKey, "capacitor-native")
    }

    func testTheRecordedVersionIsRead() {
        for good in ["6.2.4", "8.7.1", "10.0.0", "8.0.0-rc.1", "7.0.0-alpha.3+build.5"] {
            XCTAssertEqual(CapacitorNativeVersion.parse(good), good)
            XCTAssertEqual(CapacitorNativeVersion.facts(info: [CapacitorNativeVersion.infoKey: good]), ["capacitor-native": good])
        }
        XCTAssertEqual(CapacitorNativeVersion.parse(" 8.7.1\r\n"), "8.7.1")
    }

    func testNothingRecordedOrNotAVersionIsUnknown() {
        let unknown = ["capacitor-native": "unknown"]
        XCTAssertEqual(CapacitorNativeVersion.facts(info: nil), unknown)
        XCTAssertEqual(CapacitorNativeVersion.facts(info: [:]), unknown)
        XCTAssertEqual(CapacitorNativeVersion.facts(info: [CapacitorNativeVersion.infoKey: 8]), unknown)
        let bad = ["", "  \n", "8", "8.7", "v8.7.1", "8.7.1 beta", "8.7.x", "8.7.1\n9.0.0", "\u{0668}.7.1", "8..1", ".7.1", "8.7.1-" + String(repeating: "a", count: 80), "8.7.1_x", "8.7.1-\u{00E9}"]
        for text in bad {
            XCTAssertEqual(CapacitorNativeVersion.parse(text), "", text)
            XCTAssertEqual(CapacitorNativeVersion.facts(info: [CapacitorNativeVersion.infoKey: text]), unknown, text)
        }
        XCTAssertEqual(CapacitorNativeVersion.parse(nil), "")
    }

    func testTheProductionReaderAlwaysGivesTheKey() {
        // Under test the code is not in a CocoaPods framework, so nothing was recorded: unknown, never missing or empty.
        let facts = CapacitorNativeVersion.fromPluginBundle()
        XCTAssertEqual(Array(facts.keys), ["capacitor-native"])
        XCTAssertFalse(facts["capacitor-native"]!.isEmpty)
    }

    func testNativeFactsAreInTheEarlyRegistrationAndWinOverWhatJsSends() {
        let registrar = FakeRegistrar()
        let state = BridgeState(registrar: registrar, rectangleSource: nil, dataRequests: DataRequestBroker(placement: { nil }),
                                nativeFacts: ["capacitor-native": "8.7.1"])
        let core = BridgeCore(state: state, driver: FakeDriver(), breadcrumbs: FakeBreadcrumbFactory())
        state.registry.registerEarly(state: state)
        XCTAssertEqual(registrar.lastWrapper!.context ?? [:], ["capacitor-native": "8.7.1"])

        XCTAssertSuccess(core.setWrapperInfo(json: json(["context": ["capacitor-core": "8.7.0", "capacitor-native": "1.0.0", "a": "b"]])))
        XCTAssertEqual(registrar.lastWrapper!.context, ["capacitor-core": "8.7.0", "capacitor-native": "8.7.1", "a": "b"])
        XCTAssertEqual(registrar.wrappers.count, 2)

        // The same context again is the same identity: no new wrapper, no churn of the channel.
        XCTAssertSuccess(core.setWrapperInfo(json: json(["context": ["capacitor-core": "8.7.0", "capacitor-native": "9.9.9", "a": "b"]])))
        XCTAssertEqual(registrar.wrappers.count, 2)
        XCTAssertEqual(state.registry.currentIdentity?.context["capacitor-native"], "8.7.1")
    }

    func testWithoutNativeFactsTheContextIsExactlyWhatJsSent() {
        let identity = WrapperIdentity(type: "capacitor", version: "1", build: "1", context: ["x": "y"])
        XCTAssertEqual(identity.withFacts([:]), identity)
        let rig = Rig()
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["context": ["x": "y"]])))
        XCTAssertEqual(rig.registrar.lastWrapper!.context, ["x": "y"])
    }
}
