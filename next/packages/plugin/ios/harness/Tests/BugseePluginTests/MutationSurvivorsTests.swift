@testable import BugseePlugin
import Bugsee
import Capacitor
import UIKit
import XCTest

/// Added by the retroactive TDD evidence pass (see next/docs/tdd-evidence.md). Each test pins a behaviour that a
/// deliberate mutation of the production code left undetected by the existing suite.
final class MutationSurvivorsTests: XCTestCase {
    func testTheStopSafetyDeadlineAndTheLaneCapKeepTheirDocumentedValues() {
        XCTAssertEqual(WrapperConstants.stopSafetyDeadline, 10)
        XCTAssertEqual(SecureRectangleStore.maxLanes, 32)
    }

    func testLaunchBoxReportsOnlySynchronousRefusals() {
        let refused = LaunchBox(); refused.report(false)
        XCTAssertTrue(refused.finishSynchronousPhase())
        let accepted = LaunchBox(); accepted.report(true)
        XCTAssertFalse(accepted.finishSynchronousPhase())
        let late = LaunchBox()
        XCTAssertFalse(late.finishSynchronousPhase())
        late.report(false)
        XCTAssertFalse(late.finishSynchronousPhase(), "a refusal after the synchronous phase is not a synchronous refusal")
    }

    func testNonFiniteNumbersAreNotNumbersAndNotLifecycleData() {
        XCTAssertNil(JSONPayload.number(["x": NSNumber(value: Double.nan)], "x"))
        XCTAssertNil(JSONPayload.number(["x": NSNumber(value: Double.infinity)], "x"))
        XCTAssertEqual(JSONPayload.number(["x": 1.5], "x"), 1.5)
        XCTAssertNil(JSONPayload.text(of: NSNumber(value: Double.nan)))
        XCTAssertNil(JSONPayload.text(of: NSNumber(value: -Double.infinity)))
        XCTAssertEqual(JSONPayload.text(of: NSNumber(value: 2)), "2")
    }

    func testReplyReportsWhetherItAnsweredARequest() {
        let broker = DataRequestBroker(deadline: 5, placement: { Rig.placed })
        let got = expectation(description: "emitted")
        var id: String?
        broker.setEmitter({ e in id = e.id; got.fulfill() }, hasListener: { true })
        broker.request(type: "vh", callback: FakeCallback())
        wait(for: [got], timeout: 2)
        XCTAssertFalse(broker.reply(id: "unknown", payload: nil))
        XCTAssertTrue(broker.reply(id: id!, payload: "x"))
        XCTAssertFalse(broker.reply(id: id!, payload: "y"), "a second reply finds nothing pending")
    }

    func testALiveLifecycleEventNeverOvertakesOnesStillBuffered() {
        let queue = DispatchQueue(label: "mutation.survivors.lifecycle")
        let forwarder = LifecycleForwarder(queue: queue)
        var emitted: [String] = []
        forwarder.setEmitter { name, _, _ in
            if name == "B" { emitted.append(name); return true }
            return false   // "A" is refused and stays buffered
        }
        forwarder.dispatch(eventType: "A", data: nil)
        forwarder.dispatch(eventType: "B", data: nil)
        queue.sync {}
        XCTAssertEqual(emitted, [], "B must wait behind A")
    }

    func testARectangleWithMoreThanFourNumbersIsInvalid() {
        let r = Rig()
        let body = json(["surface": "main", "page": r.state.page.current, "dpr": 1, "viewportScale": 1, "rects": [[0, 0, 1, 1, 9]]])
        XCTAssertFailure(r.core.publishSecureRectangles(json: body), "bugsee.publishSecureRectangles.invalid")
    }

    func testAnOverCapRectangleListCollapsesToOneFullScreenRectangle() {
        let r = Rig()
        r.geometry.geometries["main"] = SurfaceGeometry(origin: .zero, screenScale: 1, screenSize: CGSize(width: 390, height: 844))
        var rects: [[Double]] = []
        for i in 0..<WrapperConstants.maxRectanglesPerPublish { rects.append([Double(i % 64), Double(i / 64), Double(i % 64 + 1), Double(i / 64 + 1)]) }
        let page = r.state.page.current
        XCTAssertSuccess(r.core.publishSecureRectangles(json: json(["surface": "main", "page": page, "dpr": 1, "viewportScale": 1, "rects": rects])))
        XCTAssertEqual(ints(r.state.rectangles.buffer(forDisplay: 0))[1], Int32(WrapperConstants.maxRectanglesPerPublish))
        // a second lane adds one full-screen rectangle: 4097 > the cap, so everything collapses to the full screen
        XCTAssertSuccess(r.core.publishSecureRectangles(json: json(["surface": "modal", "page": page, "dpr": 1, "viewportScale": 1, "rects": [[0, 0, 1, 1]]])))
        XCTAssertEqual(Array(ints(r.state.rectangles.buffer(forDisplay: 0)).dropFirst()), [1, 0, 0, 390, 844])
    }

    func testTheRealScreenMapperHasNoMappingForAViewOutsideAWindow() {
        XCTAssertNil(ScreenMappers.real(UIView()))
    }

    final class RecordingPlugin: BugseeWrapperBridge {
        private let lock = NSLock()
        private var recorded: [String] = []
        var events: [String] { lock.lock(); defer { lock.unlock() }; return recorded }
        override func notifyListeners(_ eventName: String, data: [String: Any]?, retainUntilConsumed: Bool = false) {
            lock.lock(); recorded.append(eventName); lock.unlock()
        }
    }

    func testPageChangedIsOnlyHandedToCapacitorWhenAJsListenerExists() {
        let plugin = RecordingPlugin()
        plugin.setValue(NSMutableDictionary(), forKey: "eventListeners")
        plugin.setValue(NSMutableDictionary(), forKey: "retainedEventArguments")
        plugin.load()
        defer { Bugsee.setWrapper(nil) }
        BridgeRuntime.shared.state.pageStarted()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        XCTAssertFalse(plugin.events.contains("pageChanged"), "no listener: nothing is emitted")
        plugin.addListener(CAPPluginCall(callbackId: "L", methodName: "addListener", options: ["eventName": "pageChanged"], success: { _, _ in }, error: { _ in })!)
        BridgeRuntime.shared.state.pageStarted()
        let end = Date().addingTimeInterval(20)   // bounded poll: delivery is on a private queue
        while !plugin.events.contains("pageChanged") && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
        XCTAssertTrue(plugin.events.contains("pageChanged"))
    }
}
