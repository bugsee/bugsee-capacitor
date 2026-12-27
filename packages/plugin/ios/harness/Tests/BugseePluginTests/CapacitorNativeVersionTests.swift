@testable import BugseePlugin
import Bugsee.SPI
import Capacitor
import XCTest

/// The Capacitor runtime version in the wrapper context (A12): what is read from Capacitor's own bundle and how it reaches the SDK.
final class CapacitorNativeVersionTests: XCTestCase {
    private func info(_ version: Any, executable: String = "Capacitor") -> [String: Any] { ["CFBundleShortVersionString": version, "CFBundleExecutable": executable] }

    func testTheKeyIsTheOneTheFacadeUses() {
        XCTAssertEqual(CapacitorNativeVersion.contextKey, "capacitor-native")
    }

    func testTheVersionOfAFrameworkBundleIsRead() {
        // A CocoaPods build of Capacitor is a framework whose bundle version is the pod (package) version.
        for good in ["6.0.0", "6.2.4", "8.7.1", "10.0.0", "8.0.0-rc.1", "7.0.0-alpha.3+build.5"] {
            XCTAssertEqual(CapacitorNativeVersion.parse(good), good)
            XCTAssertEqual(CapacitorNativeVersion.facts(info: info(good), isMainBundle: false), ["capacitor-native": good])
        }
        XCTAssertEqual(CapacitorNativeVersion.parse(" 8.7.1\r\n"), "8.7.1")
    }

    func testTheMainBundleIsNeverUsedBecauseItsVersionIsTheAppsOwn() {
        // A pod linked statically has no bundle of its own: the lookup lands on the app, whose version is not Capacitor's.
        XCTAssertEqual(CapacitorNativeVersion.facts(info: info("1.2.3"), isMainBundle: true), ["capacitor-native": "unknown"])
        // The test process's own bundle is never reported either (it is not Capacitor's framework).
        XCTAssertEqual(CapacitorNativeVersion.fromCapacitorBundle(Bundle.main), ["capacitor-native": "unknown"])
    }

    func testAFrameworkThatIsNotCapacitorsOwnIsNeverUsed() {
        // Capacitor linked into another framework of the host: that framework's version is not Capacitor's.
        let unknown = ["capacitor-native": "unknown"]
        XCTAssertEqual(CapacitorNativeVersion.facts(info: info("1.2.3", executable: "AppCore"), isMainBundle: false), unknown)
        XCTAssertEqual(CapacitorNativeVersion.facts(info: ["CFBundleShortVersionString": "1.2.3"], isMainBundle: false), unknown)
    }

    func testTheSwiftPMBinaryIsUnknownWhateverItsBundleVersionSays() {
        var swiftPM = info("8.7.2")
        swiftPM["CFBundleIdentifier"] = "com.capacitorjs.ios.Capacitor"
        XCTAssertEqual(CapacitorNativeVersion.facts(info: swiftPM, isMainBundle: false), ["capacitor-native": "unknown"])
        var pod = info("6.0.0")
        pod["CFBundleIdentifier"] = "org.cocoapods.Capacitor"
        XCTAssertEqual(CapacitorNativeVersion.facts(info: pod, isMainBundle: false), ["capacitor-native": "6.0.0"])
    }

    func testNothingRecordedOrNotAVersionIsUnknown() {
        let unknown = ["capacitor-native": "unknown"]
        XCTAssertEqual(CapacitorNativeVersion.facts(info: nil, isMainBundle: false), unknown)
        XCTAssertEqual(CapacitorNativeVersion.facts(info: [:], isMainBundle: false), unknown)
        XCTAssertEqual(CapacitorNativeVersion.facts(info: info(8), isMainBundle: false), unknown)
        // "1.0" is what the Swift Package Manager build of Capacitor reports whatever its version.
        let bad = ["1.0", "", "  \n", "8", "8.7", "v8.7.1", "8.7.1 beta", "8.7.x", "8.7.1\n9.0.0", "\u{0668}.7.1", "8..1", ".7.1", "8.7.1-", "8.7.1+", "8.7.1-" + String(repeating: "a", count: 80), "8.7.1_x", "8.7.1-\u{00E9}"]
        for text in bad {
            XCTAssertEqual(CapacitorNativeVersion.parse(text), "", text)
            XCTAssertEqual(CapacitorNativeVersion.facts(info: info(text), isMainBundle: false), unknown, text)
        }
        XCTAssertEqual(CapacitorNativeVersion.parse(nil), "")
    }

    func testTheProductionReaderGivesTheKeyAndNeverTheAppsOwnVersion() {
        // The harness links Capacitor through Swift Package Manager, whose prebuilt framework reports "1.0": unknown, never empty or missing.
        let bundle = Bundle(for: CAPPlugin.self)
        // Pinned on purpose, as an early warning: if Capacitor ever fixes its SwiftPM bundle version this fails, and the rule above wants a second look.
        XCTAssertEqual(bundle.infoDictionary?["CFBundleShortVersionString"] as? String, "1.0")
        XCTAssertEqual(bundle.infoDictionary?["CFBundleIdentifier"] as? String, "com.capacitorjs.ios.Capacitor")
        let facts = CapacitorNativeVersion.fromCapacitorBundle(bundle)
        XCTAssertEqual(Array(facts.keys), ["capacitor-native"])
        XCTAssertEqual(facts["capacitor-native"], "unknown")
    }

    func testTheProductionStateRegistersWithTheCapacitorVersionFactInTheContext() {
        let registrar = FakeRegistrar()
        let state = BridgeRuntime.makeState(registrar: registrar, source: FakeGeometry())
        state.registry.registerEarly(state: state)
        // SwiftPM hosts (this harness) cannot tell: unknown, but the key is there from the first registration.
        XCTAssertEqual(registrar.lastWrapper!.context, ["capacitor-native": "unknown"])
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
