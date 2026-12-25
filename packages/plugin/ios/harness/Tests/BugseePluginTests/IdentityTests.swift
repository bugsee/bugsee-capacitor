@testable import BugseePlugin
import Bugsee
import Bugsee.SPI
import XCTest

final class IdentityTests: XCTestCase {
    func testEarlyRegistrationUsesTheConstantsBeforeAnyLaunch() {
        let rig = Rig()
        XCTAssertEqual(rig.registrar.wrappers.count, 1)
        let w = rig.registrar.lastWrapper!
        XCTAssertEqual(w.wrapperType, WrapperConstants.wrapperType)
        XCTAssertEqual(w.wrapperVersion, WrapperConstants.wrapperVersion)
        XCTAssertEqual(w.context ?? [:], [:])
        XCTAssertTrue(rig.driver.launches.isEmpty)
        XCTAssertNotNil(rig.state.channel.current, "channel stored synchronously inside setWrapper")
    }

    func testSecondEarlyRegistrationIsANoOp() {
        let rig = Rig()
        rig.state.registry.registerEarly(state: rig.state)
        XCTAssertEqual(rig.registrar.wrappers.count, 1)
    }

    func testSetWrapperInfoBuildsANewWrapperAndReplacesTheChannel() {
        let rig = Rig()
        let first = rig.registrar.lastWrapper!
        let firstChannel = rig.channel
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["type": "capacitor", "version": "1.2.3", "build": "77", "context": ["a": "b"]])))
        let second = rig.registrar.lastWrapper!
        XCTAssertFalse(first === second, "reference identity: a NEW wrapper")
        XCTAssertEqual(second.wrapperType, WrapperConstants.wrapperType)
        XCTAssertEqual(second.wrapperVersion, WrapperConstants.wrapperVersion)
        XCTAssertEqual(second.wrapperBuild, "77")
        XCTAssertEqual(second.context, ["a": "b"])
        XCTAssertTrue(rig.state.channel.current === rig.channel)
        XCTAssertFalse(rig.state.channel.current === firstChannel)

        // forwarders use the NEWEST channel
        XCTAssertSuccess(rig.core.channelLog(tag: nil, message: "x", level: 3, source: nil, timestamp: nil))
        XCTAssertEqual(rig.channel.logs.count, 1)
        XCTAssertEqual(firstChannel.logs.count, 0)
    }

    func testMissingOrEmptyFactsBecomeUnknownAndNonStringContextIsDropped() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["type": "", "version": NSNull(), "context": ["s": "1", "n": 2, "z": NSNull(), "o": ["x": "y"], "t": true]])))
        let w = rig.registrar.lastWrapper!
        XCTAssertEqual(w.wrapperType, WrapperConstants.wrapperType)
        XCTAssertEqual(w.wrapperVersion, WrapperConstants.wrapperVersion)
        XCTAssertEqual(w.wrapperBuild, "unknown")
        XCTAssertEqual(w.context, ["s": "1"])
    }

    // A12
    func testJsCannotChangeTheNativeTypeOrVersion() {
        let rig = Rig()
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["type": "EXAMPLE", "version": "9.9.9", "build": "b"])))
        let w = rig.registrar.lastWrapper!
        XCTAssertEqual(w.wrapperType, WrapperConstants.wrapperType)
        XCTAssertEqual(w.wrapperVersion, WrapperConstants.wrapperVersion)
        XCTAssertEqual(w.wrapperBuild, "b")
    }

    func testAnUnchangedIdentityDoesNotChurnTheChannel() {
        let rig = Rig()
        let wrapper = rig.registrar.lastWrapper!, channel = rig.channel
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["build": "unknown", "context": [:]])))   // same as the initial identity
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["type": "ignored", "version": "ignored"])))
        XCTAssertEqual(rig.registrar.wrappers.count, 1)
        XCTAssertTrue(rig.registrar.lastWrapper === wrapper)
        XCTAssertTrue(rig.state.channel.current === channel)
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["build": "2"])))
        XCTAssertEqual(rig.registrar.wrappers.count, 2)
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["build": "2"])))
        XCTAssertEqual(rig.registrar.wrappers.count, 2, "identical to the current one: no new wrapper")
    }

    func testTheOldChannelStaysInUseUntilTheNewOneIsAnnouncedEvenIfTheAnnouncementIsAsynchronous() {
        let registrar = AsyncRegistrar(); registrar.delay = 0.05
        let state = BridgeState(registrar: registrar, rectangleSource: nil, dataRequests: DataRequestBroker(placement: { nil }))
        let core = BridgeCore(state: state, driver: FakeDriver(), breadcrumbs: FakeBreadcrumbFactory())
        state.registry.registerEarly(state: state)
        waitUntil("the first channel is announced") { state.channel.current != nil }
        let first = state.channel.current as? FakeChannel
        XCTAssertNotNil(first)
        registrar.delay = 0.4
        XCTAssertSuccess(core.setWrapperInfo(json: json(["build": "new"])))
        XCTAssertTrue(state.channel.current === first, "not swapped before the announcement")
        XCTAssertSuccess(core.channelLog(tag: nil, message: "in the gap", level: 3, source: nil, timestamp: nil))
        XCTAssertEqual(first?.logs.count, 1, "the forwarder keeps using a channel it was given, never a nil one")
        XCTAssertEqual(registrar.channels.count, 2, "the new wrapper was registered and handed a channel")
        waitUntil("the new channel is announced and stored") { state.channel.current === registrar.channels.last }
        XCTAssertTrue(state.channel.current === registrar.channels.last)
        XCTAssertFalse(state.channel.current === first)
    }

    /// Bounded poll: returns as soon as `condition` holds; fails the test (rather than hanging or
    /// relying on a fixed sleep) when it never does within `timeout`.
    private func waitUntil(_ what: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line,
                           _ condition: () -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() >= deadline { return XCTFail("timed out after \(timeout) s waiting until \(what)", file: file, line: line) }
            Thread.sleep(forTimeInterval: 0.01)
        }
    }

    func testMalformedPayloadsAreInvalid() {
        let rig = Rig()
        let before = rig.registrar.wrappers.count
        for bad in [nil, "", "{", "[]", "\"x\"", "null", "{\"context\":[1]}", "{\"context\":\"s\"}"] as [String?] {
            XCTAssertFailure(rig.core.setWrapperInfo(json: bad), "bugsee.setWrapperInfo.invalid", file: #filePath, line: #line)
        }
        XCTAssertEqual(rig.registrar.wrappers.count, before, "an invalid payload registers nothing")
    }

    func testRegistrationIsSerialisedAndTheLastRegisteredWrapperOwnsTheStoredChannel() {
        let rig = Rig()
        let group = DispatchGroup()
        for i in 0..<64 {
            group.enter()
            DispatchQueue.global().async {
                _ = rig.core.setWrapperInfo(json: json(["type": "t", "build": "b\(i)"]))
                group.leave()
            }
        }
        group.wait()
        // The wrapper registered last (in lock order) is the registry's current one, and the
        // channel it was handed is the stored one.
        XCTAssertTrue(rig.registrar.lastWrapper === rig.state.registry.current)
        XCTAssertTrue(rig.state.channel.current === rig.registrar.lastChannel)
    }

    func testRectanglesSurviveReplacingTheWrapper() {
        let rig = Rig()
        rig.geometry.geometries["main"] = SurfaceGeometry(origin: .zero, screenScale: 1, screenSize: CGSize(width: 390, height: 844))
        XCTAssertSuccess(rig.core.publishSecureRectangles(json: json(["surface": "main", "page": 1, "dpr": 1, "viewportScale": 1, "rects": [[10, 10, 20, 20]]])))
        let before = rig.registrar.lastWrapper
        // type/version are native constants (ignored from JS): only a build/context change is a new identity.
        XCTAssertSuccess(rig.core.setWrapperInfo(json: json(["build": "replacement"])))
        XCTAssertFalse(rig.registrar.lastWrapper === before, "the adapter was really replaced")
        let data = rig.registrar.lastWrapper!.secureRectangles?(forDisplay: 0)
        XCTAssertEqual(ints(data!), [1, 1, 10, 10, 20, 20])
    }

    func testReportHandlersAlwaysCompleteExactlyOnce() {
        let rig = Rig()
        let w = rig.registrar.lastWrapper!
        var count = 0
        // A full BGSReportContract is not worth faking: the adapter must not touch it.
        let report = unsafeBitCast(NSObject(), to: (any BGSReportContract).self)
        guard let adapter = w as? BugseeWrapperAdapter else { return XCTFail() }
        for terminating in [true, false] {
            adapter.onBeforeReportCreated(report, isTerminating: terminating) { count += 1 }
            adapter.onAfterReportCreated(report, isTerminating: terminating) { count += 1 }
        }
        XCTAssertEqual(count, 4)
    }

    func testConstants() throws {
        XCTAssertEqual(WrapperConstants.wrapperType, "capacitor")
        // The version constant is guarded against package.json.
        let pkg = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("package.json")
        let obj = try JSONSerialization.jsonObject(with: Data(contentsOf: pkg)) as! [String: Any]
        XCTAssertEqual(WrapperConstants.wrapperVersion, obj["version"] as? String)
    }
}

func ints(_ data: Data) -> [Int32] {
    var out: [Int32] = []
    var i = 0
    while i + 4 <= data.count {
        out.append(Int32(littleEndian: data.subdata(in: i..<i + 4).withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }))
        i += 4
    }
    return out
}
