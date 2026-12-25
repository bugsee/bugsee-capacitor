@testable import BugseePlugin
import Bugsee
import Bugsee.SPI
import Capacitor
import XCTest

/// The Capacitor-facing class and the REAL SDK's registration path. The SDK is never launched
/// here: no test passes a valid launch to the real driver.
final class PluginTests: XCTestCase {
    private let contractMethods: Set<String> = ["setWrapperInfo", "launch", "stop", "channelLog", "channelNetworkEvent", "channelBreadcrumb",
                                                "channelNow", "dataReply", "publishSecureRectangles", "releaseSecureSurface", "wrapperReady", "getStatus", "deleteCollectedDataOnDevice",
                                                "setUserIdentifier", "getUserIdentifier", "clearUserIdentifier", "setAttribute", "getAttribute", "getAllAttributes",
                                                "clearAttribute", "clearAllAttributes", "event", "trace",
                                                "logException", "logUnhandledException", "testNativeCrash", "upload", "showReportDialog", "notify",
                                                "startBlackout", "endBlackout", "isBlackout",
                                                "createReport", "readReport", "updateReport", "addAttachment", "uploadReport", "discardReport",
                                                "startTransaction", "startChildSpan", "updateSpan", "finishSpan",
                                                "getLaunchOptions", "getHostLaunchOptions", "getBuildTokenFingerprint", "captureViewHierarchy", "setAppearance", "getAppearance",
                                                "setReportHandler", "completeReportHandler"]

    func testPluginNameAndMethodsMatchTheBridgeContract() {
        let plugin = BugseeWrapperBridge()
        XCTAssertEqual(plugin.jsName, "BugseeWrapperBridge")
        XCTAssertEqual(plugin.identifier, "BugseeWrapperBridge")
        XCTAssertEqual(Set(plugin.pluginMethods.map { $0.name }), contractMethods)
        XCTAssertEqual(plugin.pluginMethods.count, contractMethods.count)
        for m in plugin.pluginMethods {
            XCTAssertEqual(m.returnType, CAPPluginReturnPromise)
            XCTAssertTrue(plugin.responds(to: NSSelectorFromString("\(m.name!):")), "\(m.name!) must be an @objc method taking one call")
        }
    }

    private func call(_ plugin: BugseeWrapperBridge, _ method: String, _ options: [String: Any]) -> (CAPPluginCallResult?, CAPPluginCallError?) {
        let exp = expectation(description: method)
        var ok: CAPPluginCallResult?
        var err: CAPPluginCallError?
        let c = CAPPluginCall(callbackId: "cb", methodName: method, options: options,
                              success: { r, _ in ok = r; exp.fulfill() },
                              error: { e in err = e; exp.fulfill() })!
        plugin.perform(NSSelectorFromString("\(method):"), with: c)
        wait(for: [exp], timeout: 20)
        return (ok, err)
    }

    /// The created report (A37) a plugin instance handed out is released when the instance is deallocated; another instance's is not.
    func testDeallocatingAPluginReleasesTheReportItHandedOutAndOnlyThat() {
        let shared = BridgeRuntime.shared.state.createdReports
        _ = shared.release()
        let manual = ManualScheduler()
        let held = FakeReport()
        var other: BugseeWrapperBridge? = BugseeWrapperBridge()
        var plugin: BugseeWrapperBridge? = BugseeWrapperBridge()
        var token = 0
        autoreleasepool {
            // a bad argument still marks the instance as one that asked for a report
            _ = call(plugin!, "createReport", ["timeToLiveMs": 1])
            token = plugin!.reportOwnerToken
        }
        XCTAssertNotEqual(token, other!.reportOwnerToken)
        guard case .stamp(let stamp) = shared.reserve(owner: token, scheduler: manual.scheduler, createTimeout: 45, onTimeout: {}),
              let handle = shared.fulfil(stamp: stamp, report: held, ttl: 600, scheduler: manual.scheduler, expired: { _ in }) else {
            return XCTFail("could not hold a report")
        }
        other = nil   // an instance that never asked for a report changes nothing
        XCTAssertNotNil(shared.get(handle))
        autoreleasepool { plugin = nil }   // the perform(_:with:) of the call may hold the instance in an autorelease pool
        XCTAssertNil(shared.get(handle), "released with the instance")
        withExtendedLifetime(other) {}
        withExtendedLifetime(plugin) {}
    }

    /// The spans (A40) a plugin instance started are cancelled when the instance is deallocated; another instance's are not.
    func testDeallocatingAPluginCancelsTheSpansItStartedAndOnlyThose() {
        let table = BridgeRuntime.shared.state.spanHandles
        _ = table.removeAll(endingPage: false)
        let other: BugseeWrapperBridge? = BugseeWrapperBridge()
        var plugin: BugseeWrapperBridge? = BugseeWrapperBridge()
        var token = 0
        autoreleasepool {
            // a bad argument still marks the instance as one that started a span
            _ = call(plugin!, "startTransaction", ["name": "", "operation": "o"])
            token = plugin!.reportOwnerToken
        }
        let mine = FakeSpan(id: "m1", sampled: true)
        let theirs = FakeSpan(id: "t1", sampled: true)
        XCTAssertNotNil(table.add(mine, owner: token).handle)
        XCTAssertNotNil(table.add(theirs, owner: other!.reportOwnerToken).handle)
        autoreleasepool { plugin = nil }
        let drained = expectation(description: "main")
        DispatchQueue.main.async { drained.fulfill() }
        wait(for: [drained], timeout: 10)
        XCTAssertTrue(mine.isFinished, "cancelled with the instance")
        XCTAssertEqual(mine.status, 3)
        XCTAssertFalse(theirs.isFinished)
        XCTAssertEqual(table.count, 1)
        _ = table.removeAll(endingPage: false)
        withExtendedLifetime(other) {}
        withExtendedLifetime(plugin) {}
    }

    /// An instance that never started a span leaves the span table alone when it is deallocated.
    func testDeallocatingAPluginThatStartedNoSpanLeavesTheSpansAlone() {
        let table = BridgeRuntime.shared.state.spanHandles
        _ = table.removeAll(endingPage: false)
        let span = FakeSpan(id: "u1", sampled: true)
        XCTAssertNotNil(table.add(span, owner: 0).handle)
        var plugin: BugseeWrapperBridge? = BugseeWrapperBridge()
        autoreleasepool { plugin = nil }
        let drained = expectation(description: "main")
        DispatchQueue.main.async { drained.fulfill() }
        wait(for: [drained], timeout: 10)
        XCTAssertFalse(span.isFinished)
        XCTAssertEqual(table.count, 1)
        _ = table.removeAll(endingPage: false)
        withExtendedLifetime(plugin) {}
    }

    func testRejectsCarryTheStableCodeOnlyAndNothingElse() {
        let plugin = BugseeWrapperBridge()
        let cases: [(String, [String: Any], String)] = [
            ("setWrapperInfo", ["json": "{"], "bugsee.setWrapperInfo.invalid"),
            ("launch", ["token": "placeholder", "optionsJson": "[1]"], "bugsee.launch.invalid"),   // not an object: rejected before the driver
            ("channelLog", ["message": "m", "level": 99], "bugsee.channelLog.invalid"),
            ("channelNetworkEvent", ["json": "[]"], "bugsee.channelNetworkEvent.invalid"),
            ("channelBreadcrumb", ["json": "{}"], "bugsee.channelBreadcrumb.invalid"),
            ("dataReply", ["hasPayload": true], "bugsee.dataReply.invalid"),
            ("publishSecureRectangles", ["json": "nope"], "bugsee.publishSecureRectangles.invalid"),
            ("releaseSecureSurface", [:], "bugsee.releaseSecureSurface.invalid"),
            ("setUserIdentifier", [:], "bugsee.setUserIdentifier.invalid"),
            ("setAttribute", ["name": "k", "json": "[]"], "bugsee.setAttribute.invalid"),
            ("getAttribute", [:], "bugsee.getAttribute.invalid"),
            ("clearAttribute", ["name": ""], "bugsee.clearAttribute.invalid"),
            ("event", ["name": "e"], "bugsee.event.invalid"),
            ("trace", ["name": "t", "json": "null"], "bugsee.trace.invalid"),
        ]
        for (method, options, code) in cases {
            let (ok, err) = call(plugin, method, options)
            XCTAssertNil(ok, method)
            XCTAssertEqual(err?.code, code, method)
            XCTAssertEqual(err?.message, code, "message is the code too: no native text")
            XCTAssertNil(err?.error)
            XCTAssertNil(err?.data)
        }
    }

    func testTheCreatedReportMethodsReadTheContractFields() {
        let plugin = BugseeWrapperBridge()
        // With no report held, a well-formed handle is `stale`: the answer shows the handle field (and the others each case sends) was
        // read under its contract name (an unread one would be `invalid`). Which fields each plugin method reads is pinned by cross.test.ts.
        let cases: [(String, [String: Any])] = [
            ("readReport", ["handle": "cr-9"]),
            ("updateReport", ["handle": "cr-9", "json": "{}"]),
            ("addAttachment", ["handle": "cr-9", "name": "n", "data": "aGk=", "path": NSNull()]),
            ("addAttachment", ["handle": "cr-9", "name": "n", "data": NSNull(), "path": "/tmp/x"]),
            ("uploadReport", ["handle": "cr-9"]),
            ("discardReport", ["handle": "cr-9"]),
        ]
        for (method, options) in cases {
            let (ok, err) = call(plugin, method, options)
            XCTAssertNil(ok, method)
            XCTAssertEqual(err?.code, "bugsee.\(method).stale", method)
        }
        // Only argument validation is shown here for createReport (an out-of-range time to live is refused before the SDK); the
        // `timeToLiveMs` name itself is pinned by cross.test.ts.
        let (ok, err) = call(plugin, "createReport", ["timeToLiveMs": 5])
        XCTAssertNil(ok)
        XCTAssertEqual(err?.code, "bugsee.createReport.invalid")
    }

    func testTheSpanMethodsReadTheContractFields() {
        let plugin = BugseeWrapperBridge()
        // A well-formed handle that names no open span is `stale`: the answer shows the handle field (and the others each case sends)
        // was read under its contract name (an unread one would be `invalid`). Which fields each method reads is pinned by cross.test.ts.
        let cases: [(String, [String: Any])] = [
            ("startChildSpan", ["handle": "sp-9", "operation": "op", "description": NSNull()]),
            ("updateSpan", ["handle": "sp-9", "json": "{}"]),
            ("finishSpan", ["handle": "sp-9", "status": NSNull()]),
        ]
        for (method, options) in cases {
            let (ok, err) = call(plugin, method, options)
            XCTAssertNil(ok, method)
            XCTAssertEqual(err?.code, "bugsee.\(method).stale", method)
        }
        let (ok, err) = call(plugin, "startTransaction", ["name": "", "operation": "o", "attributesJson": NSNull()])
        XCTAssertNil(ok)
        XCTAssertEqual(err?.code, "bugsee.startTransaction.invalid")
    }

    func testWrapperReadyResolvesAndDoesNothingOnIos() {
        let (ok, err) = call(BugseeWrapperBridge(), "wrapperReady", [:])
        XCTAssertNil(err)
        XCTAssertNotNil(ok)
    }

    func testWrapperReadyFailedResolvesAndDoesNothingOnIos() {
        // Contract A15 addendum: Android gives its startup hold up on `failed: true`; iOS has no hold and ignores the payload.
        for payload in [["failed": true], ["failed": false], ["failed": "x"]] as [[String: Any]] {
            let (ok, err) = call(BugseeWrapperBridge(), "wrapperReady", payload)
            XCTAssertNil(err)
            XCTAssertNotNil(ok)
        }
    }

    func testIntegralNumbersArriveAsEitherIntOrDouble() {
        let plugin = BugseeWrapperBridge()
        plugin.load()
        for level in [3, 3.0] as [Any] {
            let (ok, err) = call(plugin, "channelLog", ["message": "m", "level": level, "source": 98.0, "timestamp": -1])
            XCTAssertNil(err); XCTAssertNotNil(ok)
        }
        let (_, err) = call(plugin, "channelLog", ["message": "m", "level": 3.5])
        XCTAssertEqual(err?.code, "bugsee.channelLog.invalid")
        let (_, err2) = call(plugin, "channelLog", ["message": "m", "level": true])
        XCTAssertEqual(err2?.code, "bugsee.channelLog.invalid")
    }

    // MARK: the real SDK, never launched

    func testRealSdkDeliversTheChannelSynchronouslyInsideSetWrapperBeforeAnyLaunch() throws {
        defer { Bugsee.setWrapper(nil) }
        let state = BridgeState(registrar: RealRegistrar(), rectangleSource: nil, dataRequests: DataRequestBroker(placement: { nil }))
        let core = BridgeCore(state: state, driver: FakeDriver(), breadcrumbs: RealBreadcrumbFactory())
        XCTAssertNil(state.channel.current)
        state.registry.registerEarly(state: state)
        XCTAssertNotNil(state.channel.current, "stored before setWrapper returned")
        let first = state.channel.current

        // identity refinement: a NEW wrapper, a NEW channel, and the forwarders see the newest one
        XCTAssertSuccess(core.setWrapperInfo(json: json(["type": "capacitor", "version": "1", "build": "2"])))
        XCTAssertNotNil(state.channel.current)
        XCTAssertFalse(state.channel.current === first)

        // before launch: accepted and dropped, never thrown
        XCTAssertSuccess(core.channelLog(tag: nil, message: "dropped before launch", level: 3, source: nil, timestamp: nil))
        XCTAssertSuccess(core.channelNetworkEvent(json: json(["id": "1", "stage": "before", "url": "https://example.invalid"])))
        XCTAssertSuccess(core.channelBreadcrumb(json: json(["category": "c", "level": "info", "message": "m", "type": "t"])))
        // the SDK clock is always callable
        guard case .success(let now) = core.channelNow() else { return XCTFail("currentTimeMillis unavailable") }
        let ms = try XCTUnwrap((now["ms"] as? NSNumber)?.doubleValue)
        XCTAssertEqual(ms, Date().timeIntervalSince1970 * 1000, accuracy: 5_000)

        // the SDK's own wrapper accessors read back what was registered
        XCTAssertEqual(state.registry.currentIdentity?.build, "2")
    }

    func testRealExchangeFactoryBuildsTheBreadcrumbWithEpochMillisecondsAndTheSdkLevel() throws {
        let crumb = try XCTUnwrap(RealBreadcrumbFactory().make(timestamp: 1_700_000_000_123, category: "c", level: 2, message: "m", type: "t", data: ["k": "v"]))
        XCTAssertEqual(crumb.timestamp, 1_700_000_000_123)
        XCTAssertEqual(crumb.level, Int(BugseeLogLevelWarning.rawValue))
        XCTAssertEqual(crumb.category, "c")
    }

    func testRealPluginLoadRegistersTheConstantsAtLoadBeforeLaunch() {
        defer { Bugsee.setWrapper(nil) }
        let plugin = BugseeWrapperBridge()
        plugin.load()
        let id = BridgeRuntime.shared.state.registry.currentIdentity
        XCTAssertNotNil(id)
        XCTAssertNotNil(BridgeRuntime.shared.state.channel.current)
        plugin.load()   // a re-created plugin instance must not replace the registration
        XCTAssertEqual(BridgeRuntime.shared.state.registry.currentIdentity, id)
    }

    // A11 through the real Capacitor listener plumbing
    private func pluginWithListenerTable() -> BugseeWrapperBridge {
        // `init()` leaves Capacitor's listener tables nil (they are built by the bridge-taking init)
        let p = BugseeWrapperBridge()
        p.setValue(NSMutableDictionary(), forKey: "eventListeners")
        p.setValue(NSMutableDictionary(), forKey: "retainedEventArguments")
        return p
    }

    func testLifecycleBuffersUntilAJsListenerAttachesThenDrainsInOrder() {
        let plugin = pluginWithListenerTable()
        plugin.load()
        let w = BridgeRuntime.shared.state.registry.current!
        defer { Bugsee.setWrapper(nil) }
        for n in ["Launching", "Launched"] { w.onLifecycleEvent("com.bugsee.lifecycle." + n, data: nil) }
        // both events must sit in the buffer BEFORE a listener exists (otherwise they could be delivered live afterwards and the
        // order assertions below would pass without any buffering)
        let forwarder = BridgeRuntime.shared.state.lifecycle
        forwarder.flushForTesting()
        XCTAssertFalse(plugin.hasListeners("lifecycle"))
        XCTAssertEqual(forwarder.bufferedCountForTesting, 2)

        var names: [String] = []
        let lock = NSLock()
        let exp = expectation(description: "two buffered events")
        exp.expectedFulfillmentCount = 2
        let live = expectation(description: "live event")
        let listener = CAPPluginCall(callbackId: "L", methodName: "addListener", options: ["eventName": "lifecycle"],
                                     success: { r, _ in
                                         lock.lock(); names.append(r?.data?["name"] as? String ?? "?"); let n = names.count; lock.unlock()
                                         if n <= 2 { exp.fulfill() } else { live.fulfill() }
                                     }, error: { _ in })!
        plugin.addListener(listener)
        wait(for: [exp], timeout: 20)   // attaching alone drains the buffer, no live event needed
        lock.lock(); XCTAssertEqual(names, ["Launching", "Launched"]); lock.unlock()
        w.onLifecycleEvent("com.bugsee.lifecycle.Stopping", data: nil)
        wait(for: [live], timeout: 20)
        lock.lock(); XCTAssertEqual(Array(names.suffix(3)), ["Launching", "Launched", "Stopping"]); lock.unlock()
        XCTAssertEqual(BridgeRuntime.shared.core.getStatusValue, "stopping")
    }

    func testDataRequestWithoutAJsListenerIsAnsweredNilAtOnce() {
        let plugin = pluginWithListenerTable()
        plugin.load()
        XCTAssertFalse(plugin.hasListeners("dataRequest"))
        let cb = FakeCallback()
        BridgeRuntime.shared.state.dataRequests.request(type: "vh", callback: cb)
        XCTAssertEqual(cb.count, 1)
        XCTAssertNil(cb.results.first ?? nil)
    }

    // listener bookkeeping is our own (Capacitor's storage is unlocked)
    func testListenerRegistryTracksCallbackIdsSoADuplicateOrUnknownRemovalCannotOverDecrement() {
        let r = ListenerRegistry()
        XCTAssertFalse(r.has("a"))
        r.add("a", id: "1"); r.add("a", id: "2"); r.add("b", id: "9")
        r.remove("a", id: "1"); XCTAssertTrue(r.has("a"))
        r.remove("a", id: "1"); XCTAssertTrue(r.has("a"), "a duplicate removal must not drop listener 2")
        r.remove("a", id: "zzz"); XCTAssertTrue(r.has("a"), "an unknown id must not drop listener 2")
        r.remove("a", id: "2"); XCTAssertFalse(r.has("a"))
        r.remove("a", id: "2"); XCTAssertFalse(r.has("a"))
        XCTAssertTrue(r.has("b"))
        r.removeAll(); XCTAssertFalse(r.has("b"))
    }

    func testLoadInstallsNoPerTurnObserver() {
        let before = WebViewSampler.liveObserverCount
        let plugin = BugseeWrapperBridge()
        plugin.load()
        let e = expectation(description: "spin"); DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { e.fulfill() }
        wait(for: [e], timeout: 20)
        XCTAssertEqual(WebViewSampler.liveObserverCount, before, "a plugin that never publishes costs the main thread nothing per turn")
    }

    func testPluginListenerOverridesFeedTheRegistry() {
        let plugin = pluginWithListenerTable()
        let state = BridgeRuntime.shared.state
        var pages: [Int] = []
        let exp = expectation(description: "pageChanged")
        plugin.load()
        let l = CAPPluginCall(callbackId: "P", methodName: "addListener", options: ["eventName": "pageChanged"],
                              success: { r, _ in pages.append((r?.data?["page"] as? Int) ?? -1); exp.fulfill() }, error: { _ in })!
        plugin.addListener(l)
        let before = state.page.current
        state.pageStarted()
        wait(for: [exp], timeout: 20)
        XCTAssertEqual(pages, [before + 1])
        let rm = CAPPluginCall(callbackId: "R", methodName: "removeAllListeners", options: [:], success: { _, _ in }, error: { _ in })!
        plugin.removeAllListeners(rm)
        pages.removeAll()
        state.pageStarted()   // no listener now: nothing emitted
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(pages, [])
    }

    func testGetStatusReturnsStatusAndPageThroughThePlugin() {
        let plugin = BugseeWrapperBridge()
        let exp = expectation(description: "s"); var data: [String: Any]?
        let c = CAPPluginCall(callbackId: "G", methodName: "getStatus", options: [:], success: { r, _ in data = r?.data; exp.fulfill() }, error: { _ in })!
        plugin.perform(NSSelectorFromString("getStatus:"), with: c)
        wait(for: [exp], timeout: 20)
        XCTAssertNotNil(data?["status"] as? String)
        XCTAssertNotNil(data?["page"] as? Int)
    }

    // A26 goes through the same listener-gated emitter as every other page notification
    func testAStaleMainPublishReachesAPageChangedListenerOnlyIfOneExists() {
        let plugin = pluginWithListenerTable()
        plugin.load()
        let state = BridgeRuntime.shared.state
        let core = BridgeRuntime.shared.core
        let stalePayload = json(["surface": "main", "page": 0, "dpr": 1, "viewportScale": 1, "rects": [[1, 1, 2, 2]]])
        var pages: [Int] = []
        let exp = expectation(description: "pageChanged")
        let l = CAPPluginCall(callbackId: "S", methodName: "addListener", options: ["eventName": "pageChanged"],
                              success: { r, _ in pages.append((r?.data?["page"] as? Int) ?? -1); exp.fulfill() }, error: { _ in })!
        plugin.addListener(l)
        XCTAssertFailure(core.publishSecureRectangles(json: stalePayload), "bugsee.publishSecureRectangles.stale")
        wait(for: [exp], timeout: 20)
        XCTAssertEqual(pages, [state.page.current])
        plugin.removeAllListeners(CAPPluginCall(callbackId: "R", methodName: "removeAllListeners", options: [:], success: { _, _ in }, error: { _ in })!)
        pages.removeAll()
        XCTAssertFailure(core.publishSecureRectangles(json: stalePayload), "bugsee.publishSecureRectangles.stale")
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(pages, [], "no listener: nothing emitted")
    }
}
