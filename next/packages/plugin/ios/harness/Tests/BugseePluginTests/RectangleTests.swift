@testable import BugseePlugin
import UIKit
import WebKit
import XCTest

final class RectangleTests: XCTestCase {
    /// Bound of the class warm-up below.
    private static let warmUpBound: TimeInterval = 120
    /// Set when the warm-up load did not finish within its bound; the first test that creates a web view reports it once.
    private static var warmUpTimedOut = false
    private static var warmUpReported = false

    /// The first WKWebView of a process pays for launching the WebContent process, which on a loaded hosted runner (or a simulator
    /// that has just booted) can exceed a single test's time allowance. Pay it once here, bounded, in a visible window like the
    /// tests' web views, so no test carries it. A timeout does not skip anything: the first WebKit test reports it (see makeWebView)
    /// so its own wait timing out is not mistaken for a defect of the code under test.
    override class func setUp() {
        super.setUp()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let vc = UIViewController(); window.rootViewController = vc; window.isHidden = false
        let wv = WKWebView(frame: CGRect(x: 0, y: 88, width: 390, height: 700))
        vc.view.addSubview(wv)
        var finished = false
        let nav = NavWaiter(onFinish: { finished = true }, onFail: { finished = true })
        wv.navigationDelegate = nav
        wv.loadHTMLString("<html></html>", baseURL: nil)
        let end = Date().addingTimeInterval(warmUpBound)
        while !finished && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        warmUpTimedOut = !finished
        wv.navigationDelegate = nil
        window.isHidden = true
    }

    /// The WebKit tests chain up to three 45 s navigation waits and a 20 s script wait (back/forward cache: 155 s worst case),
    /// more than the 60 s default allowance CI passes. They get the CI maximum (180 s), so a slow navigation fails with its own
    /// wait's message instead of being killed by the allowance first.
    override func setUp() {
        super.setUp()
        executionTimeAllowance = 180
    }

    private func geo(_ ox: Double = 0, _ oy: Double = 0, screen: Double = 1, w: Double = 390, h: Double = 844) -> SurfaceGeometry {
        SurfaceGeometry(origin: CGPoint(x: ox, y: oy), screenScale: screen, screenSize: CGSize(width: w, height: h))
    }

    private func rig(_ g: SurfaceGeometry? = nil) -> Rig {
        let r = Rig()
        r.geometry.geometries["main"] = g ?? geo()
        return r
    }

    private func payload(_ r: Rig, _ rects: [[Double]], surface: String = "main", dpr: Any? = 1, viewportScale: Any? = 1,
                         page: Any? = "current", extra: [String: Any] = [:]) -> [String: Any] {
        var p: [String: Any] = ["surface": surface, "rects": rects]
        if let d = dpr { p["dpr"] = d }
        if let v = viewportScale { p["viewportScale"] = v }
        if let pg = page { p["page"] = (pg as? String) == "current" ? r.state.page.current : pg }
        for (k, v) in extra { p[k] = v }
        return p
    }

    @discardableResult
    private func publish(_ r: Rig, _ rects: [[Double]], surface: String = "main", dpr: Any? = 1, viewportScale: Any? = 1,
                         page: Any? = "current", extra: [String: Any] = [:]) -> BridgeResult {
        let res = r.core.publishSecureRectangles(json: json(payload(r, rects, surface: surface, dpr: dpr, viewportScale: viewportScale, page: page, extra: extra)))
        return res
    }

    private func ok(_ r: Rig, _ rects: [[Double]], surface: String = "main", dpr: Any? = 1, viewportScale: Any? = 1) {
        XCTAssertSuccess(publish(r, rects, surface: surface, dpr: dpr, viewportScale: viewportScale))
    }

    private func buf(_ rig: Rig, display: Int = 0) -> [Int32] { ints(rig.state.rectangles.buffer(forDisplay: display)) }
    private let full: [Int32] = [1, 0, 0, 390, 844]

    func testBufferLayoutIsLittleEndianVersionCountThenLTRB() {
        let r = rig(); ok(r, [[1, 2, 3, 4], [5, 6, 7, 8]])
        let data = r.state.rectangles.buffer(forDisplay: 0)
        XCTAssertEqual(ints(data), [1, 2, 1, 2, 3, 4, 5, 6, 7, 8])
        XCTAssertEqual(Array(data.prefix(4)), [1, 0, 0, 0])
    }

    func testNoLanesAndAnEmptyLaneContributeNothing() {
        let r = rig()
        XCTAssertEqual(buf(r), [1, 0])
        ok(r, [])
        XCTAssertEqual(buf(r), [1, 0])
    }

    func testPullRefreshesTheSourceFirstWhenThereIsALaneAndDoesNothingWhenThereIsNone() {
        let r = rig(); let before = r.geometry.refreshes
        _ = buf(r)
        XCTAssertEqual(r.geometry.refreshes, before, "no lane: no UIKit work at all")
        ok(r, [[1, 1, 5, 5]])
        _ = buf(r)
        XCTAssertEqual(r.geometry.refreshes, before + 1, "a window drag moves the view with no layout: re-sample at pull")
    }

    // MARK: lazy tracking (PR #14 perf)
    func testTheStoreTellsTheSourceToTrackOnlyWhileALaneExistsAndTheSdkIsNotStopped() {
        let r = rig()
        XCTAssertEqual(r.geometry.activity, [])
        ok(r, [[1, 1, 5, 5]]); XCTAssertEqual(r.geometry.activity, [true])
        ok(r, [[2, 2, 6, 6]], surface: "m2"); XCTAssertEqual(r.geometry.activity, [true], "no change, no call")
        _ = r.core.releaseSecureSurface(surface: "m2"); XCTAssertEqual(r.geometry.activity, [true], "main is still served (unknown)")
        _ = r.core.releaseSecureSurface(surface: "main"); XCTAssertEqual(r.geometry.activity, [true], "main stays as an unknown lane: still tracked")
        r.state.rectangles.setSDKStopped(true); XCTAssertEqual(r.geometry.activity, [true, false], "stopped: lanes stay, tracking stops")
        r.state.rectangles.setSDKStopped(false); XCTAssertEqual(r.geometry.activity.last, true)
        XCTAssertTrue(r.state.rectangles.hasLane("main"))
    }

    func testLifecycleEventsDriveTheStoppedFlag() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        let w = r.state.registry.current!
        w.onLifecycleEvent("com.bugsee.lifecycle.Stopped", data: nil)
        w.onLifecycleEvent("com.bugsee.lifecycle.Launching", data: nil)
        w.onLifecycleEvent("com.bugsee.lifecycle.Launched", data: nil)
        w.onLifecycleEvent("com.bugsee.lifecycle.Stopped", data: nil)
        Thread.sleep(forTimeInterval: 0.2)
        XCTAssertEqual(r.geometry.activity, [true, false, true, false])
    }

    private func spinMain(_ t: TimeInterval = 0.25) {
        let e = expectation(description: "spin"); DispatchQueue.main.asyncAfter(deadline: .now() + t) { e.fulfill() }
        wait(for: [e], timeout: 20)
    }

    func testNoRunLoopObserverUntilALaneExistsAndItIsRemovedWithTheLastLane() throws {
        let (window, wv) = makeWebView()
        let base = WebViewSampler.liveObserverCount
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        let store = SecureRectangleStore(source: s)
        s.bind(); spinMain()
        XCTAssertFalse(s.observerInstalled, "load / bind installs no per-turn observer")
        XCTAssertEqual(WebViewSampler.liveObserverCount, base)
        store.publish(surface: "main", page: Int64(store.currentPage), rects: [CSSRect(l: 0, t: 0, r: 5, b: 5)], dpr: 2, viewportScale: 1)
        spinMain()
        XCTAssertTrue(s.observerInstalled)
        XCTAssertEqual(WebViewSampler.liveObserverCount, base + 1)
        store.release(surface: "main"); spinMain()
        XCTAssertTrue(s.observerInstalled, "main stays as an unknown lane after a release, so it is still tracked")
        XCTAssertEqual(WebViewSampler.liveObserverCount, base + 1)
        _ = window
    }

    func testStopLaunchStopCyclesDoNotLeakObservers() throws {
        let (window, wv) = makeWebView()
        let base = WebViewSampler.liveObserverCount
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        let store = SecureRectangleStore(source: s)
        store.publish(surface: "main", page: Int64(store.currentPage), rects: [], dpr: 2, viewportScale: 1)
        for _ in 0..<20 { store.setSDKStopped(true); store.setSDKStopped(false) }
        spinMain()
        XCTAssertEqual(WebViewSampler.liveObserverCount, base + 1, "exactly one observer, not 20")
        store.setSDKStopped(true); spinMain()
        XCTAssertEqual(WebViewSampler.liveObserverCount, base)
        _ = window
    }

    func testTheFirstPullSamplesEvenBeforeTheObserverIsInstalled() throws {
        let (window, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        let store = SecureRectangleStore(source: s)
        store.publish(surface: "main", page: Int64(store.currentPage), rects: [CSSRect(l: 0, t: 0, r: 10, b: 10)], dpr: 2, viewportScale: 1)
        // no run-loop turn has happened: the pull itself must sample, not serve a stale "unknown"
        XCTAssertEqual(ints(store.buffer(forDisplay: 0)), [1, 1, 0, 88, 10, 98])
        _ = window
    }

    func testPointsAreCssTimesDprOverScreenScale() {
        let a = rig(geo(screen: 3)); ok(a, [[10, 10, 20, 20]], dpr: 3)
        XCTAssertEqual(buf(a), [1, 1, 10, 10, 20, 20])
        let b = rig(geo(screen: 3)); ok(b, [[100, 100, 200, 200]], dpr: 3.09)
        XCTAssertEqual(buf(b), [1, 1, 103, 103, 206, 206])
        let c = rig(geo(screen: 3)); ok(c, [[100, 100, 150, 150]], dpr: 2.91)
        XCTAssertEqual(buf(c), [1, 1, 97, 97, 146, 146])
    }

    func testDprDisagreeingWithTheScreenScaleByMoreThanFivePercentFailsClosed() {
        for pair in [[3.0, 2.0], [2.0, 3.0], [3.0, 3.2], [3.0, 2.8], [1.0, 2.0]] {
            let screen = pair[0], dpr = pair[1]
            let r = rig(geo(screen: screen)); ok(r, [[10, 10, 20, 20]], dpr: dpr)
            XCTAssertEqual(Array(buf(r).dropFirst()), full, "screen \(screen) dpr \(dpr)")
        }
        let edge = rig(geo(screen: 3)); ok(edge, [[10, 10, 20, 20]], dpr: 3.14)
        XCTAssertNotEqual(Array(buf(edge).dropFirst()), full)
    }

    func testOriginAndRoundOutwardAreAppliedAfterConversion() {
        let r = rig(SurfaceGeometry(origin: CGPoint(x: 10.5, y: 20.25), screenScale: 1, screenSize: CGSize(width: 390, height: 844))); ok(r, [[0.1, 0.1, 1.1, 1.1]], dpr: 1.04)
        XCTAssertEqual(buf(r), [1, 1, 10, 20, 12, 22])
    }

    func testRoundingBeforeConvertingWouldHaveGivenAnotherAnswer() {
        let r = rig(); ok(r, [[24.5, 24.5, 49.5, 49.5]], dpr: 1.04)
        XCTAssertEqual(buf(r), [1, 1, 25, 25, 52, 52])
    }

    func testClampingToTheScreenAndDroppingDegenerateRectangles() {
        let r = rig(geo(w: 100, h: 200))
        ok(r, [[-50, -50, 20, 20], [90, 190, 500, 900], [200, 10, 300, 20], [10, 10, 10, 50], [30, 30, 20, 40]])
        XCTAssertEqual(buf(r), [1, 2, 0, 0, 20, 20, 90, 190, 100, 200])
    }

    func testHugeValuesCannotTrap() {
        let r = rig(); ok(r, [[-1e300, -1e300, 1e300, 1e300]])
        XCTAssertEqual(buf(r), [1, 1, 0, 0, 390, 844])
    }

    // MARK: fail closed

    func testAnUnsampledMainSurfaceFailsClosedToTheFullScreenThenReadsOnceSampled() {
        let r = Rig(); ok(r, [[1, 1, 2, 2]])
        XCTAssertEqual(buf(r), [1] + full)
        r.geometry.geometries["main"] = geo()
        XCTAssertEqual(buf(r), [2, 1, 1, 1, 2, 2])
        r.geometry.geometries["main"] = nil
        XCTAssertEqual(buf(r), [3] + full)
    }

    func testMissingOrBadDprFailsClosed() {
        for bad in [nil, 0, -1, "2", NSNull()] as [Any?] {
            let r = rig(); ok(r, [[1, 1, 2, 2]], dpr: bad ?? nil)
            XCTAssertEqual(Array(buf(r).dropFirst()), full, "dpr \(String(describing: bad))")
        }
    }

    func testViewportScaleOtherThanOneOrMissingFailsClosed() {
        for bad in [nil, 1.5, 0.5, 0, 1.01] as [Any?] {
            let r = rig(); ok(r, [[1, 1, 2, 2]], viewportScale: bad ?? nil)
            XCTAssertEqual(Array(buf(r).dropFirst()), full, "viewportScale \(String(describing: bad))")
        }
        let good = rig(); ok(good, [[1, 1, 2, 2]], viewportScale: 1.0)
        XCTAssertEqual(Array(buf(good).dropFirst(2)), [1, 1, 2, 2])
    }

    func testAViewportScaleThatIsNotExactlyOneFailsClosedEvenWhenItIsNearOne() {
        for bad in [1.0005, 0.9995, 1.0000001] {
            let r = rig(); ok(r, [[1, 1, 2, 2]], viewportScale: bad)
            XCTAssertEqual(Array(buf(r).dropFirst()), full, "viewportScale \(bad)")
        }
    }

    func testAGoodPublishRecoversFromAFailClosedOne() {
        let r = rig(); ok(r, [[1, 1, 2, 2]], dpr: nil)
        XCTAssertEqual(Array(buf(r).dropFirst()), full)
        ok(r, [[1, 1, 2, 2]])
        XCTAssertEqual(Array(buf(r).dropFirst()), [1, 1, 1, 2, 2])
    }

    func testAnySurfaceOtherThanMainIsAnUnknownOrigin() {
        let r = rig(); r.geometry.geometries["modal"] = geo(0, 100)
        ok(r, [[1, 1, 5, 5]], surface: "modal")
        XCTAssertEqual(buf(r), [1] + full)
        ok(r, [], surface: "modal")
        XCTAssertEqual(buf(r), [2, 0])
    }

    // MARK: A21 page token

    func testPageTokenIsRequiredAndMustBeAnInteger() {
        let r = rig()
        for bad in [nil, "1", 1.5, true, NSNull()] as [Any?] {
            XCTAssertFailure(publish(r, [[1, 1, 2, 2]], page: bad ?? nil), "bugsee.publishSecureRectangles.invalid", file: #filePath, line: #line)
        }
        XCTAssertFalse(r.state.rectangles.hasLane("main"))
    }

    func testClaimAndOtherUnknownFieldsAreRejected() {
        let r = rig()
        for extra in [["claim": 3], ["claim": NSNull()], ["epoch": 1], ["x": "y"]] as [[String: Any]] {
            XCTAssertFailure(publish(r, [[1, 1, 2, 2]], extra: extra), "bugsee.publishSecureRectangles.invalid", file: #filePath, line: #line)
        }
        XCTAssertEqual(Array(buf(r).dropFirst()), full, "an invalid publish on the current page fails main closed; nothing of it is stored")
    }

    func testAPublishForAnotherPageIsStaleStoresNothingAndFailsClosed() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        XCTAssertFailure(publish(r, [[9, 9, 19, 19]], page: 99), "bugsee.publishSecureRectangles.stale")
        XCTAssertFailure(publish(r, [[9, 9, 19, 19]], page: 0), "bugsee.publishSecureRectangles.stale")
        XCTAssertEqual(Array(buf(r).dropFirst()), full, "main left unknown")
        ok(r, [[1, 1, 5, 5]])
        XCTAssertEqual(Array(buf(r).dropFirst(2)), [1, 1, 5, 5], "the current token recovers it")
    }

    func testAStalePublishForAnUnknownMainLaneCreatesAnUnknownOne() {
        let r = rig()
        XCTAssertFailure(publish(r, [[1, 1, 5, 5]], page: 7), "bugsee.publishSecureRectangles.stale")
        XCTAssertTrue(r.state.rectangles.hasLane("main"))
        XCTAssertEqual(Array(buf(r).dropFirst()), full)
    }

    func testGetStatusCarriesThePageAndEveryPageStartBumpsIt() {
        let r = rig()
        func page() -> Int { if case .success(let d) = r.core.getStatus() { return (d["page"] as? NSNumber)?.intValue ?? -1 }; return -1 }
        XCTAssertEqual(page(), 1)
        var seen: [Int] = []
        r.state.setPageEmitter { seen.append($0) }
        r.state.pageStarted(); r.state.pageStarted()
        XCTAssertEqual(page(), 3)
        XCTAssertEqual(seen, [2, 3])
    }

    // A26: a stale MAIN publish notifies the current page; a stale non-main one emits nothing
    func testAStaleMainPublishEmitsPageChangedWithTheCurrentGenerationAndNonMainEmitsNothing() {
        let r = rig()
        var seen: [Int] = []
        r.state.setPageEmitter { seen.append($0) }
        r.state.pageStarted()                       // page 2 (emits 2)
        seen.removeAll()
        XCTAssertFailure(publish(r, [[1, 1, 5, 5]], page: 1), "bugsee.publishSecureRectangles.stale")
        XCTAssertEqual(seen, [2], "main stale: the CURRENT generation, no bump")
        XCTAssertEqual(r.state.page.current, 2)
        XCTAssertFailure(publish(r, [[1, 1, 5, 5]], surface: "modal", page: 1), "bugsee.publishSecureRectangles.stale")
        XCTAssertEqual(seen, [2], "non-main stale emits nothing")
        XCTAssertSuccess(publish(r, [[1, 1, 5, 5]]))
        XCTAssertEqual(seen, [2], "an accepted publish emits nothing")
    }

    // A24 (probes R2/R2b): junk surface names must not exhaust the lane cap
    func testAStaleNonMainPublishStoresNothingNeverCreatesALaneAndMarksOnlyMainUnknown() {
        let r = rig()
        for i in 0..<(SecureRectangleStore.maxLanes + 8) {
            XCTAssertFailure(publish(r, [[1, 1, 5, 5]], surface: "junk\(i)", page: 99), "bugsee.publishSecureRectangles.stale")
        }
        XCTAssertFalse((0..<40).contains { r.state.rectangles.hasLane("junk\($0)") })
        XCTAssertEqual(r.state.rectangles.laneCount, 1, "only the main placeholder")
        XCTAssertEqual(r.state.rectangles.overflowCount, 0)
        // a legitimate non-main surface is then NOT an overflow
        ok(r, [[1, 1, 5, 5]], surface: "modal")
        XCTAssertTrue(r.state.rectangles.hasLane("modal"))
        XCTAssertEqual(r.state.rectangles.overflowCount, 0)
    }

    func testAStaleNonMainPublishMarksAKnownMainUnknown() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        XCTAssertEqual(Array(buf(r).dropFirst(2)), [1, 1, 5, 5])
        XCTAssertFailure(publish(r, [[1, 1, 5, 5]], surface: "modal", page: 99), "bugsee.publishSecureRectangles.stale")
        XCTAssertEqual(Array(buf(r).dropFirst()), full)
    }

    // P2 parity: an invalid publish for a valid surface on the CURRENT page fails closed
    func testAnInvalidPublishOnTheCurrentPageDoesNotLeaveThePreviousRectanglesInForce() {
        let bads: [(String, [String: Any])] = [
            ("malformed rect", payload(rig(), [[1, 1, 5]])),
            ("non-numeric", ["surface": "main", "page": 1, "dpr": 1, "viewportScale": 1, "rects": [[1, 1, 5, "x"]]]),
            ("bad display", payload(rig(), [[1, 1, 5, 5]], extra: ["display": "x"])),
            ("claim field", payload(rig(), [[1, 1, 5, 5]], extra: ["claim": 3])),
            ("rects not an array", ["surface": "main", "page": 1, "rects": "x"]),
        ]
        for (name, p) in bads {
            let r = rig(); ok(r, [[1, 1, 5, 5]])
            XCTAssertEqual(Array(buf(r).dropFirst(2)), [1, 1, 5, 5])
            XCTAssertFailure(r.core.publishSecureRectangles(json: json(p)), "bugsee.publishSecureRectangles.invalid", file: #filePath, line: #line)
            XCTAssertEqual(Array(buf(r).dropFirst()), full, "\(name): main must fail closed")
            ok(r, [[2, 2, 6, 6]])
            XCTAssertEqual(Array(buf(r).dropFirst(2)), [2, 2, 6, 6], "\(name): a later valid publish recovers")
        }
    }

    func testAnOverCapPublishFailsClosedAndTheCapIs4096() {
        XCTAssertEqual(WrapperConstants.maxRectanglesPerPublish, 4096)
        // a screen wide enough that all 4096 one-point strips survive the clamp to the screen
        let r = rig(geo(w: 10_000, h: 844)); r.geometry.fallback = CGSize(width: 10_000, height: 844); ok(r, [[1, 1, 5, 5]])
        let many = (0...WrapperConstants.maxRectanglesPerPublish).map { [Double($0), 0, Double($0) + 1, 1] }
        XCTAssertFailure(publish(r, many), "bugsee.publishSecureRectangles.invalid")
        XCTAssertEqual(Array(buf(r).dropFirst()), [1, 0, 0, 10_000, 844], "an invalid publish fails closed to the whole screen")
        let atCap = Array(many.dropLast())
        ok(r, atCap)
        let served = buf(r)
        XCTAssertEqual(served[1], 4096, "exactly the 4096 strips are served, none collapsed")
        XCTAssertEqual(Array(served[2..<6]), [0, 0, 1, 1])
        XCTAssertEqual(Array(served[(served.count - 4)...]), [4095, 0, 4096, 1])
        XCTAssertSuccess(publish(r, [[1, 1, 5, 5]]))
    }

    func testTwoAcceptedSurfacesWhoseServedOutputExceedsTheCapAreServedAsOneScreenRectangle() {
        let r = rig(geo(w: 10_000, h: 844)); r.geometry.fallback = CGSize(width: 10_000, height: 844)
        let atCap = (0..<WrapperConstants.maxRectanglesPerPublish).map { [Double($0), 0, Double($0) + 1, 1] }
        ok(r, atCap)                                  // main: 4096 strips, accepted (not over the publish cap)
        XCTAssertEqual(buf(r)[1], 4096)
        ok(r, [[1, 1, 5, 5]], surface: "modal")       // a second surface, also accepted: its unknown origin adds the screen rectangle
        XCTAssertEqual(buf(r).dropFirst().map { $0 }, [1, 0, 0, 10_000, 844], "4097 served rectangles exceed the output cap: one screen rectangle")
    }

    func testAnInvalidPublishForANonMainSurfaceMarksOnlyMainAndNeverCreatesALaneOrOverflow() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        for i in 0..<(SecureRectangleStore.maxLanes + 5) {
            XCTAssertFailure(r.core.publishSecureRectangles(json: json(["surface": "junk\(i)", "page": 1, "rects": [[1, 2, 3]]])), "bugsee.publishSecureRectangles.invalid")
        }
        XCTAssertEqual(r.state.rectangles.laneCount, 1)
        XCTAssertEqual(r.state.rectangles.overflowCount, 0)
        XCTAssertEqual(Array(buf(r).dropFirst()), full, "main failed closed")
    }

    func testAnInvalidPublishWithNoKnownSurfaceOrAStalePageChangesNothing() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        XCTAssertFailure(r.core.publishSecureRectangles(json: "{"), "bugsee.publishSecureRectangles.invalid")
        XCTAssertFailure(r.core.publishSecureRectangles(json: json(["page": 1, "rects": [[1]]])), "bugsee.publishSecureRectangles.invalid")      // no surface
        XCTAssertFailure(r.core.publishSecureRectangles(json: json(["surface": "", "page": 1, "rects": [[1]]])), "bugsee.publishSecureRectangles.invalid")
        XCTAssertFailure(r.core.publishSecureRectangles(json: json(["surface": "main", "page": 77, "rects": [[1]]])), "bugsee.publishSecureRectangles.invalid") // another page: not ours to fail closed on
        XCTAssertEqual(Array(buf(r).dropFirst(2)), [1, 1, 5, 5])
    }

    // A24: the page check and the write are one atomic step
    func testAPageStartRacingAPublishNeverLeavesAnOldPagesRectanglesWithTheUnknownMarkCleared() {
        let src = FakeGeometry(); src.geometries["main"] = geo()
        let store = SecureRectangleStore(source: src)
        let reached = DispatchSemaphore(value: 0)       // the publish is between its check and its write
        let aboutToBump = DispatchSemaphore(value: 0)   // the page-start thread is running and is about to take the lock
        let bumped = DispatchSemaphore(value: 0)
        var handshake: DispatchTimeoutResult = .timedOut
        var bumpedInsideTheStep: DispatchTimeoutResult = .success
        store.betweenCheckAndWriteForTesting = {
            reached.signal()
            // bounded handshake: the page-start thread must really be racing us, or the test proves nothing
            handshake = aboutToBump.wait(timeout: .now() + 5)
            // atomic: the bump blocks on the lock, so this must time out
            bumpedInsideTheStep = bumped.wait(timeout: .now() + 0.4)
        }
        let done = DispatchGroup(); done.enter(); done.enter()
        DispatchQueue.global().async {
            store.publish(surface: "main", page: 1, rects: [CSSRect(l: 1, t: 1, r: 5, b: 5)], dpr: 1, viewportScale: 1)
            done.leave()
        }
        DispatchQueue.global().async {
            if reached.wait(timeout: .now() + 5) == .success {
                aboutToBump.signal()
                store.pageStarted()          // a commit lands between the check and the write
                bumped.signal()
            }
            done.leave()
        }
        XCTAssertEqual(done.wait(timeout: .now() + 10), .success, "a missed signal must fail, not hang")
        XCTAssertEqual(handshake, .success, "the page-start thread did start racing the publish")
        XCTAssertEqual(bumpedInsideTheStep, .timedOut, "the bump must wait for the publish's lock, not slip between its check and write")
        // the new page has not published: main must be unknown, never the old page's rectangle
        XCTAssertEqual(Array(ints(store.buffer(forDisplay: 0)).dropFirst()), full)
    }

    // probe: an old page's publish already in flight across a navigation
    func testProbeInFlightPublishAcrossNavigation() {
        let r = rig()
        let oldPayload = json(payload(r, [[1, 1, 5, 5]]))            // page 1, built before the navigation
        r.state.pageStarted()                                         // page 2
        XCTAssertFailure(r.core.publishSecureRectangles(json: oldPayload), "bugsee.publishSecureRectangles.stale")
        XCTAssertEqual(r.state.page.current, 2)
        ok(r, [[7, 7, 9, 9]])                                         // the new page, new token
        XCTAssertEqual(Array(buf(r).dropFirst(2)), [7, 7, 9, 9])
    }

    // probe: the page-start notification arrives LATE; the page publishes with its old token
    func testProbeLateNotificationRecoversViaGetStatusAndRepublish() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        r.state.pageStarted()                                         // native moved to page 2
        XCTAssertFailure(publish(r, [[1, 1, 5, 5]], page: 1), "bugsee.publishSecureRectangles.stale")
        guard case .success(let status) = r.core.getStatus(), let page = (status["page"] as? NSNumber)?.intValue else { return XCTFail() }
        XCTAssertEqual(page, 2)
        XCTAssertSuccess(publish(r, [[1, 1, 5, 5]], page: page))
        XCTAssertEqual(Array(buf(r).dropFirst(2)), [1, 1, 5, 5])
    }

    // probe: release, then a stale old-page publish must not resurrect the lane
    func testProbeReleaseThenStaleOldPagePublishDoesNotResurrectTheLane() {
        let r = rig(); ok(r, [[1, 1, 5, 5]], surface: "modal")
        let oldPayload = json(payload(r, [[1, 1, 5, 5]], surface: "modal"))
        XCTAssertSuccess(r.core.releaseSecureSurface(surface: "modal"))
        r.state.pageStarted()
        XCTAssertFailure(r.core.publishSecureRectangles(json: oldPayload), "bugsee.publishSecureRectangles.stale")
        XCTAssertFalse(r.state.rectangles.hasLane("modal"), "a stale non-main publish never creates a lane")
        XCTAssertEqual(buf(r).dropFirst(2).count, 4, "only the unknown (fail-closed) placeholder, never the old rectangles")
        XCTAssertEqual(Array(buf(r).dropFirst()), full)
        // while a re-claim by the SAME page is legitimate
        let r2 = rig(); ok(r2, [[1, 1, 5, 5]], surface: "modal")
        _ = r2.core.releaseSecureSurface(surface: "modal")
        XCTAssertSuccess(publish(r2, [[1, 1, 5, 5]], surface: "modal"))
    }

    func testPageStartMarksMainUnknownAndDropsNonMainLanesAndOverflow() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        ok(r, [[1, 1, 5, 5]], surface: "modal")
        for i in 0..<SecureRectangleStore.maxLanes { ok(r, [], surface: "s\(i)") }
        ok(r, [[1, 1, 2, 2]], surface: "over")
        XCTAssertGreaterThan(r.state.rectangles.overflowCount, 0)
        r.state.pageStarted()
        XCTAssertEqual(r.state.rectangles.laneCount, 1)
        XCTAssertEqual(r.state.rectangles.overflowCount, 0)
        XCTAssertTrue(r.state.rectangles.hasLane("main"))
        XCTAssertEqual(Array(buf(r).dropFirst()), full, "main is unknown until the new page publishes")
        ok(r, [[1, 1, 5, 5]])
        XCTAssertEqual(Array(buf(r).dropFirst(2)), [1, 1, 5, 5])
    }

    func testPageStartWithNoMainLaneChangesNothing() {
        let r = rig(); r.state.pageStarted()
        XCTAssertEqual(buf(r), [1, 0])
    }

    func testPageStartFailsClosedEvenForAnEmptyMainLane() {
        let r = rig(); ok(r, [])
        r.state.pageStarted()
        XCTAssertEqual(Array(buf(r).dropFirst()), full)
    }

    func testReleasingMainMakesItUnknownNeverUncovered() {
        // a release carries no page token: a late one from a previous page must not leave the current page uncovered
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        XCTAssertSuccess(r.core.releaseSecureSurface(surface: "main"))
        XCTAssertEqual(Array(buf(r).dropFirst()), full, "main is unknown (screen bounds) until its next accepted publish")
        ok(r, [[1, 1, 5, 5]])
        XCTAssertEqual(Array(buf(r).dropFirst(2)), [1, 1, 5, 5])
    }

    func testAReleaseFromAnOldPageDoesNotRemoveTheCurrentPagesLaneOfTheSameName() {
        let r = rig(); ok(r, [[1, 1, 5, 5]], surface: "modal")
        let old = r.state.rectangles.currentPage
        r.state.pageStarted()                      // the new document: the old page's non-main lanes are gone
        ok(r, [[2, 2, 6, 6]], surface: "modal")    // the new page publishes a surface with the same name
        XCTAssertSuccess(r.core.releaseSecureSurface(surface: "modal", page: NSNumber(value: old)))
        XCTAssertTrue(r.state.rectangles.hasLane("modal"), "a late release from the old page must not uncover the new page's surface")
        XCTAssertSuccess(r.core.releaseSecureSurface(surface: "modal", page: NSNumber(value: r.state.rectangles.currentPage)))
        XCTAssertFalse(r.state.rectangles.hasLane("modal"), "a release under the current page removes the lane")
    }

    func testAReleaseWithoutAPageKeepsThePlainBehaviourAndAMalformedPageIsInvalid() {
        let r = rig(); ok(r, [[1, 1, 5, 5]], surface: "modal")
        XCTAssertFailure(r.core.releaseSecureSurface(surface: "modal", page: "x"), "bugsee.releaseSecureSurface.invalid")
        XCTAssertTrue(r.state.rectangles.hasLane("modal"))
        XCTAssertSuccess(r.core.releaseSecureSurface(surface: "modal", page: nil))
        XCTAssertFalse(r.state.rectangles.hasLane("modal"))
    }

    // MARK: version / display / lanes

    func testVersionMovesOnAnyChangeAndNeverOnANoOp() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        let v1 = buf(r)[0]
        XCTAssertEqual(buf(r)[0], v1)
        ok(r, [[1, 1, 5, 5]])
        XCTAssertEqual(buf(r)[0], v1, "a no-op write must not move the version")
        ok(r, [[1, 1, 6, 5]])
        let v2 = buf(r)[0]; XCTAssertNotEqual(v2, v1)
        r.geometry.geometries["main"] = geo(0, 40)
        let v3 = buf(r)[0]; XCTAssertNotEqual(v3, v2, "origin changed with no publish")
        r.geometry.geometries["main"] = geo(0, 40, screen: 2)
        let v4 = buf(r)[0]; XCTAssertNotEqual(v4, v3, "screen scale changed with no publish")
        ok(r, [[1, 1, 6, 5]], dpr: 2)
        XCTAssertNotEqual(buf(r)[0], v4)
        XCTAssertGreaterThan(v1, 0)
    }

    func testVersionMovesOnAnOriginOrScaleChangeEvenWhenTheRoundedRectanglesAreTheSame() {
        let r = rig(geo(0.1, 0.1)); ok(r, [[1, 1, 5, 5]])
        let v1 = buf(r)
        XCTAssertEqual(Array(v1.dropFirst(2)), [1, 1, 6, 6])
        r.geometry.geometries["main"] = geo(0.2, 0.2)
        let v2 = buf(r)
        XCTAssertEqual(Array(v2.dropFirst(2)), Array(v1.dropFirst(2)), "same rounded rectangles")
        XCTAssertNotEqual(v2[0], v1[0], "origin changed: the version must move")
        XCTAssertEqual(buf(r)[0], v2[0], "a true no-op does not move it")
        let s = rig(); ok(s, [[10.5, 10.5, 50.5, 50.5]])
        let w1 = buf(s)
        ok(s, [[10.5, 10.5, 50.5, 50.5]], dpr: 1.001)
        let w2 = buf(s)
        XCTAssertEqual(Array(w2.dropFirst(2)), Array(w1.dropFirst(2)), "same rounded rectangles")
        XCTAssertNotEqual(w2[0], w1[0], "scale changed: the version must move")
    }

    func testIosServesDisplayZeroOnlyAndIgnoresTheDisplayField() {
        let r = rig()
        XCTAssertSuccess(publish(r, [[1, 1, 5, 5]], extra: ["display": 3]))
        XCTAssertSuccess(publish(r, [[1, 1, 5, 5]], surface: "other", extra: ["display": 7]))
        XCTAssertEqual(Array(buf(r, display: 0).dropFirst(2)), [1, 1, 5, 5] + [0, 0, 390, 844])
        XCTAssertEqual(buf(r, display: 3), [1, 0])
        XCTAssertEqual(buf(r, display: 7), [1, 0])
        XCTAssertFailure(publish(r, [[1, 1, 5, 5]], extra: ["display": "x"]), "bugsee.publishSecureRectangles.invalid")
    }

    func testLanesAreIndependentAndTheScreenServesTheirUnion() {
        let r = rig()
        ok(r, [[1, 1, 5, 5]], surface: "main"); ok(r, [[7, 7, 9, 9]], surface: "zmodal")
        XCTAssertEqual(buf(r), [1, 2, 1, 1, 5, 5, 0, 0, 390, 844])
        ok(r, [], surface: "zmodal")
        XCTAssertEqual(Array(buf(r).dropFirst(2)), [1, 1, 5, 5])
    }

    func testReleaseRemovesTheLaneAndASamePageReclaimIsLegitimate() {
        let r = rig(); ok(r, [[1, 1, 5, 5]], surface: "modal")
        XCTAssertSuccess(r.core.releaseSecureSurface(surface: "modal"))
        XCTAssertEqual(r.state.rectangles.laneCount, 0)
        ok(r, [[1, 1, 5, 5]], surface: "modal")
        XCTAssertEqual(r.state.rectangles.laneCount, 1)
    }

    // overflow, tracked per surface
    func testOverflowIsPerSurfaceAndAnUnrelatedReleaseDoesNotUnOverflowOthers() {
        let r = rig()
        for i in 0..<SecureRectangleStore.maxLanes { ok(r, [], surface: "s\(i)") }
        ok(r, [[1, 1, 2, 2]], surface: "x"); ok(r, [[1, 1, 2, 2]], surface: "y")
        XCTAssertEqual(r.state.rectangles.overflowCount, 2)
        XCTAssertEqual(Array(buf(r).dropFirst()), full, "overflow: the whole screen, not nothing")
        XCTAssertSuccess(r.core.releaseSecureSurface(surface: "s0"))   // unrelated
        XCTAssertEqual(r.state.rectangles.overflowCount, 2)
        XCTAssertEqual(Array(buf(r).dropFirst()), full)
        ok(r, [[1, 1, 2, 2]], surface: "x")                            // room now: x gets a lane
        XCTAssertEqual(r.state.rectangles.overflowCount, 1)
        XCTAssertEqual(Array(buf(r).dropFirst()), full, "y is still overflowed")
        XCTAssertSuccess(r.core.releaseSecureSurface(surface: "y"))
        XCTAssertEqual(r.state.rectangles.overflowCount, 0)
    }

    func testReleasingTrackedOverflowNamesKeepsFailClosedWhileAnUntrackedSurfaceExists() {
        let r = rig()
        for i in 0..<SecureRectangleStore.maxLanes { ok(r, [], surface: "s\(i)") }
        for i in 0..<SecureRectangleStore.maxOverflowNames { ok(r, [[1, 1, 2, 2]], surface: "extra\(i)") }
        ok(r, [[1, 1, 2, 2]], surface: "untracked")   // accepted at the cap; its name cannot be stored
        for i in 0..<SecureRectangleStore.maxOverflowNames { XCTAssertSuccess(r.core.releaseSecureSurface(surface: "extra\(i)")) }
        XCTAssertEqual(Array(buf(r).dropFirst()), full, "the untracked surface is still unprotected: stay fail closed")
        r.state.rectangles.pageStarted()
        XCTAssertEqual(buf(r), [2, 0], "a new page clears the saturation")
    }

    func testMainIsNeverAffectedByTheLaneCap() {
        let r = rig()
        for i in 0..<SecureRectangleStore.maxLanes { ok(r, [], surface: "s\(i)") }
        ok(r, [[7, 7, 9, 9]], surface: "main")
        XCTAssertTrue(r.state.rectangles.hasLane("main"))
        XCTAssertEqual(r.state.rectangles.overflowCount, 0)
        XCTAssertEqual(buf(r), [1, 1, 7, 7, 9, 9])
    }

    func testSnapshotsAreImmutable() {
        let r = rig(); ok(r, [[1, 1, 5, 5]])
        let first = r.state.rectangles.buffer(forDisplay: 0)
        let copy = Data(first)
        ok(r, [[9, 9, 19, 19]])
        _ = r.state.rectangles.buffer(forDisplay: 0)
        XCTAssertEqual(first, copy)
    }

    func testConcurrentPublishAndPullNeverCrashesAndStaysConsistent() {
        let r = rig()
        let group = DispatchGroup()
        for _ in 0..<4 {
            group.enter()
            DispatchQueue.global().async {
                for i in 0..<300 {
                    _ = r.core.publishSecureRectangles(json: json(["surface": "main", "page": 1, "dpr": 1, "viewportScale": 1, "rects": [[Double(i), 0, Double(i) + 5, 5]]]))
                    let b = ints(r.state.rectangles.buffer(forDisplay: 0))
                    XCTAssertEqual(b.count, 2 + Int(b[1]) * 4)
                }
                group.leave()
            }
        }
        group.wait()
    }

    func testPublishValidation() {
        let r = rig()
        let bad: [String?] = [nil, "{", "[]", json(["page": 1, "rects": []]), json(["surface": "", "page": 1, "rects": []]),
                              json(["surface": "s", "page": 1]), json(["surface": "s", "page": 1, "rects": [[1, 2, 3]]]),
                              json(["surface": "s", "page": 1, "rects": [[1, 2, 3, "4"]]]), json(["surface": "s", "page": 1, "rects": [[1, 2, 3, true]]]),
                              json(["surface": "s", "page": 1, "rects": [[1, 2, 3, NSNull()]]]), json(["surface": "s", "page": 1, "rects": "x"])]
        for b in bad { XCTAssertFailure(r.core.publishSecureRectangles(json: b), "bugsee.publishSecureRectangles.invalid") }
        XCTAssertFalse(r.state.rectangles.hasLane("s"), "an invalid publish never creates a non-main lane")
        XCTAssertLessThanOrEqual(r.state.rectangles.laneCount, 1, "at most the fail-closed main placeholder")
        XCTAssertFailure(r.core.releaseSecureSurface(surface: nil), "bugsee.releaseSecureSurface.invalid")
        XCTAssertFailure(r.core.releaseSecureSurface(surface: ""), "bugsee.releaseSecureSurface.invalid")
    }

    // MARK: the sampler (real WKWebView)

    /// Window-space mapping with a simulated scene offset: what a Stage Manager / Split View scene
    /// looks like through screen.fixedCoordinateSpace.
    private func mapper(offset: CGPoint, screen: CGRect, scale: Double = 2) -> ScreenMapper {
        { _ in
            ScreenMapping(bounds: screen, scale: scale) { rect, v in
                let w = v.convert(rect, to: nil)
                return w.offsetBy(dx: offset.x, dy: offset.y)
            }
        }
    }

    /// Every test web view gets its own non-persistent data store, so one test's networking state
    /// (or a stalled load) cannot leak into the next one's.
    private func makeWebView(y: CGFloat = 88, configure: (WKWebViewConfiguration) -> Void = { _ in }) -> (UIWindow, WKWebView) {
        if Self.warmUpTimedOut && !Self.warmUpReported {
            Self.warmUpReported = true
            XCTFail("WebKit never became ready during the class warm-up (no load finished within \(Self.warmUpBound) s): a timeout below is the environment, not the code under test")
        }
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let vc = UIViewController(); window.rootViewController = vc; window.isHidden = false
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        configure(config)
        let wv = WKWebView(frame: CGRect(x: 0, y: y, width: 390, height: 700), configuration: config)
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        vc.view.addSubview(wv)
        return (window, wv)
    }

    private let screen = CGRect(x: 0, y: 0, width: 1000, height: 800)

    func testSamplerReportsSCREENPointsThroughTheMapperWithASimulatedSceneOffset() throws {
        let (window, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: CGPoint(x: 200, y: 100), screen: screen), onPageStart: {})
        XCTAssertNil(s.geometry(forSurface: "main"))
        s.sample()
        let g = try XCTUnwrap(s.geometry(forSurface: "main"))
        XCTAssertEqual(g.origin, CGPoint(x: 200, y: 188), "window origin (0,88) + scene offset (200,100)")
        XCTAssertEqual(g.screenSize, CGSize(width: 1000, height: 800), "the SCREEN, not the window")
        XCTAssertEqual(g.screenScale, 2)
        XCTAssertEqual(s.fallbackDisplaySize(forDisplay: 0), CGSize(width: 1000, height: 800))
        _ = window
    }

    // the REAL mapper's conversion order: view -> screen.fixedCoordinateSpace -> screen.coordinateSpace
    func testTheScreenMapperGoesThroughTheFixedSpaceThenTheInterfaceSpace() throws {
        let (window, wv) = makeWebView()
        let m = ScreenMappers.mapping(fixed: FixedSpaceFake(), interface: InterfaceSpaceFake(),
                                      bounds: CGRect(x: 0, y: 0, width: 1000, height: 800), scale: 2)
        let s = WebViewSampler(webView: { wv }, mapper: { _ in m }, onPageStart: {})
        s.sample()
        XCTAssertEqual(s.geometry(forSurface: "main")?.origin, CGPoint(x: 200, y: 188), "window (0,88) + the scene's offset on the screen")
        _ = window
    }

    func testRectanglesLandInScreenSpaceAndClampToTheScreenNotTheWindow() throws {
        let (window, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: CGPoint(x: 200, y: 100), screen: screen), onPageStart: {})
        let store = SecureRectangleStore(source: s)
        store.publish(surface: "main", page: Int64(store.currentPage), rects: [CSSRect(l: 10, t: 10, r: 110, b: 60), CSSRect(l: 700, t: 600, r: 900, b: 900)], dpr: 2, viewportScale: 1)
        XCTAssertEqual(ints(store.buffer(forDisplay: 0)), [1, 2, 210, 198, 310, 248, 900, 788, 1000, 800])
        store.markMainUnknown()
        XCTAssertEqual(ints(store.buffer(forDisplay: 0)).dropFirst(2).map { $0 }, [0, 0, 1000, 800], "fail closed = the full SCREEN")
        _ = window
    }

    func testRefreshResamplesOnMainAndThePullSeesAWindowDragWithNoLayout() throws {
        let (window, wv) = makeWebView()
        var offset = CGPoint(x: 0, y: 0)
        let m: ScreenMapper = { _ in ScreenMapping(bounds: self.screen, scale: 2) { rect, v in v.convert(rect, to: nil).offsetBy(dx: offset.x, dy: offset.y) } }
        let s = WebViewSampler(webView: { wv }, mapper: m, onPageStart: {})
        let store = SecureRectangleStore(source: s)
        store.publish(surface: "main", page: Int64(store.currentPage), rects: [CSSRect(l: 0, t: 0, r: 10, b: 10)], dpr: 2, viewportScale: 1)
        XCTAssertEqual(ints(store.buffer(forDisplay: 0)), [1, 1, 0, 88, 10, 98])
        offset = CGPoint(x: 300, y: 0)                   // the scene moved: no layout happened
        XCTAssertEqual(ints(store.buffer(forDisplay: 0)), [2, 1, 300, 88, 310, 98])
        let exp = expectation(description: "bg"); var off: SurfaceGeometry?
        DispatchQueue.global().async { s.refresh(); off = s.geometry(forSurface: "main"); exp.fulfill() }
        wait(for: [exp], timeout: 20)
        XCTAssertEqual(off?.origin.x, 300, "off main refresh is a no-op: the snapshot stays")
        _ = window
    }

    func testRunLoopObserverResamplesAfterLayoutWithoutAnyTimer() throws {
        let (window, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        s.setActive(true)
        let first = expectation(description: "first"); DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { first.fulfill() }
        wait(for: [first], timeout: 20)
        XCTAssertEqual(s.geometry(forSurface: "main")?.origin.y, 88)
        wv.frame.origin.y = 200
        let moved = expectation(description: "moved"); DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { moved.fulfill() }
        wait(for: [moved], timeout: 20)
        XCTAssertEqual(s.geometry(forSurface: "main")?.origin.y, 200)
        _ = window
    }

    func testSamplerReportsUnknownForDetachedZoomedInsetAndTransformedViews() throws {
        let (_, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        s.sample(); XCTAssertNotNil(s.geometry(forSurface: "main"))
        wv.transform = CGAffineTransform(rotationAngle: .pi / 2); s.sample()
        XCTAssertNil(s.geometry(forSurface: "main"), "rotated ancestor")
        wv.transform = .identity; s.sample(); XCTAssertNotNil(s.geometry(forSurface: "main"))
        wv.scrollView.minimumZoomScale = 0.5; wv.scrollView.maximumZoomScale = 3; wv.scrollView.zoomScale = 2; s.sample()
        XCTAssertNil(s.geometry(forSurface: "main"), "pinch zoom")
        wv.scrollView.zoomScale = 1; s.sample(); XCTAssertNotNil(s.geometry(forSurface: "main"))
        wv.scrollView.contentInsetAdjustmentBehavior = .always
        wv.scrollView.contentInset = UIEdgeInsets(top: 20, left: 0, bottom: 0, right: 0); s.sample()
        XCTAssertNil(s.geometry(forSurface: "main"), "content inset (kept fail-closed)")
        wv.scrollView.contentInset = .zero; wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.removeFromSuperview(); s.sample()
        XCTAssertNil(s.geometry(forSurface: "main"), "detached")
        XCTAssertGreaterThan(s.fallbackDisplaySize(forDisplay: 0).width, 0, "a screen size is known even with no geometry")
    }

    /// A mapping that keeps a rectangle's size (so a size check passes) but flips axes: rotation by 180 degrees or a mirror.
    private func flippingMapper(flipX: Bool, flipY: Bool) -> ScreenMapper {
        { _ in
            ScreenMapping(bounds: self.screen, scale: 2) { rect, v in
                let w = v.convert(rect, to: nil)
                let x = flipX ? self.screen.width - w.maxX : w.minX
                let y = flipY ? self.screen.height - w.maxY : w.minY
                return CGRect(x: x, y: y, width: w.width, height: w.height)
            }
        }
    }

    func testAFlippedOrMirroredMappingKeepsTheSizeButIsAnUnknownOrigin() throws {
        for (fx, fy, name) in [(true, true, "180 degrees"), (true, false, "mirrored x"), (false, true, "mirrored y")] {
            let (_, wv) = makeWebView()
            let s = WebViewSampler(webView: { wv }, mapper: flippingMapper(flipX: fx, flipY: fy), onPageStart: {})
            s.sample()
            XCTAssertNil(s.geometry(forSurface: "main"), "\(name): CSS offsets would be added in the wrong direction")
        }
        let (_, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: flippingMapper(flipX: false, flipY: false), onPageStart: {})
        s.sample()
        XCTAssertNotNil(s.geometry(forSurface: "main"), "a pure translation is still accepted")
    }

    /// A scale the size probe cannot see within half a point still moves a far edge: at 257/256 a
    /// protected edge at x=320 lands near 321.25 pt while the mask would stop at 320.
    func testATinyAncestorScaleFailsClosedButTranslationAndIdentityConvert() throws {
        let (window, wv) = makeWebView()
        let container = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        wv.superview?.addSubview(container)
        container.addSubview(wv)
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        s.sample()
        XCTAssertEqual(s.geometry(forSurface: "main")?.origin, CGPoint(x: 0, y: 88), "identity")
        container.transform = CGAffineTransform(scaleX: 257.0 / 256.0, y: 257.0 / 256.0); s.sample()
        XCTAssertNil(s.geometry(forSurface: "main"), "a scaled ancestor is unmodeled geometry: fail closed")
        container.transform = CGAffineTransform(translationX: 37.25, y: -12.5); s.sample()
        XCTAssertEqual(s.geometry(forSurface: "main")?.origin, CGPoint(x: 37.25, y: 75.5), "a pure translation still converts")
        container.transform = .identity; s.sample()
        XCTAssertEqual(s.geometry(forSurface: "main")?.origin, CGPoint(x: 0, y: 88))
        _ = window
    }

    func testAPersistentAnimationFailsClosedAndTheRetryTimerIsBounded() throws {
        let (window, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), retryBase: 0.002, onPageStart: {})
        let anim = CABasicAnimation(keyPath: "opacity"); anim.fromValue = 1; anim.toValue = 0.9; anim.duration = 100; anim.repeatCount = .infinity
        window.layer.add(anim, forKey: "persist")
        s.setActive(true)   // retries only run while tracking is on
        s.sample()
        XCTAssertNil(s.geometry(forSurface: "main"), "an in-flight animation has no stable origin")
        let wait1 = expectation(description: "retries run out"); DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { wait1.fulfill() }
        wait(for: [wait1], timeout: 20)
        XCTAssertEqual(s.retryCount, 12, "bounded: no standing timer")
        let wait2 = expectation(description: "still"); DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { wait2.fulfill() }
        wait(for: [wait2], timeout: 20)
        XCTAssertEqual(s.retryCount, 12)
        window.layer.removeAllAnimations(); s.sample()
        XCTAssertNotNil(s.geometry(forSurface: "main"), "recovers when the animation ends")
        XCTAssertEqual(s.retryCount, 0)
        s.setActive(false); spinMain(0.01)
    }

    func testAQueuedAnimationRetryStopsOnceTrackingIsInactive() throws {
        let (window, wv) = makeWebView()
        // Default backoff (50 ms doubling, capped at 500 ms): the whole chain lasts seconds, so it is
        // certainly still running when tracking stops right after the first sample.
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        let anim = CABasicAnimation(keyPath: "opacity"); anim.fromValue = 1; anim.toValue = 0.9; anim.duration = 100; anim.repeatCount = .infinity
        window.layer.add(anim, forKey: "persist")
        s.setActive(true); spinMain(0.01)
        XCTAssertTrue(s.observerInstalled)
        XCTAssertGreaterThanOrEqual(s.retryCount, 1, "the activation sampled during the animation and queued a retry")
        s.setActive(false); spinMain(0.01)
        XCTAssertFalse(s.observerInstalled)
        let atStop = s.retryCount
        XCTAssertLessThan(atStop, 12, "precondition: the retry chain was still running when tracking stopped")
        spinMain(1.5)
        XCTAssertEqual(s.retryCount, atStop, "an inactive sampler does not keep sampling on queued retries")
        window.layer.removeAllAnimations()
    }

    func testNeverSampledFallbackIsTheSceneOrScreenNotTheLastResort() {
        let (_, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        let size = s.fallbackDisplaySize(forDisplay: 0)
        XCTAssertGreaterThan(size.width, 0); XCTAssertLessThan(size.width, 5000)
    }

    func testSampleOffMainIsIgnored() {
        let (_, wv) = makeWebView()
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: {})
        let exp = expectation(description: "bg")
        DispatchQueue.global().async { s.sample(); exp.fulfill() }
        wait(for: [exp], timeout: 20)
        XCTAssertNil(s.geometry(forSurface: "main"))
    }

    // MARK: page start = commit of the new document (A23)

    private func loaded(_ wv: WKWebView, _ html: String) {
        let d = XCTestExpectation(description: "load")
        let nav = NavWaiter { d.fulfill() }
        wv.navigationDelegate = nav
        wv.loadHTMLString(html, baseURL: nil)
        wait(for: [d], timeout: 45)
        objc_setAssociatedObject(wv, "nav", nav, .OBJC_ASSOCIATION_RETAIN)
    }

    func testPageStartIsTheCommitOfANewDocumentOnARealWebView() throws {
        let (window, wv) = makeWebView()
        var starts = 0
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: { starts += 1 })
        s.sample()   // installs the document-start hook
        loaded(wv, "<html><body>one</body></html>")
        XCTAssertEqual(starts, 1)
        loaded(wv, "<html><body>two</body></html>")
        XCTAssertEqual(starts, 2)
        _ = window
    }

    func testRebindingAWebViewAfterAnotherDoesNotAddASecondCommitScript() throws {
        let (windowA, a) = makeWebView()
        let (windowB, b) = makeWebView()
        var current = a
        var starts = 0
        let s = WebViewSampler(webView: { current }, mapper: mapper(offset: .zero, screen: screen), onPageStart: { starts += 1 })
        func commitScripts(_ wv: WKWebView) -> Int {
            wv.configuration.userContentController.userScripts.filter { $0.source.contains(WebViewSampler.commitHandlerName) }.count
        }
        s.sample()
        s.sample()                      // A -> A: unchanged
        XCTAssertEqual(commitScripts(a), 1)
        current = b; s.sample()
        current = a; s.sample()         // A -> B -> A
        XCTAssertEqual(commitScripts(a), 1, "A already carries the document-start script")
        XCTAssertEqual(commitScripts(b), 1)
        loaded(a, "<html><body>one</body></html>")
        XCTAssertEqual(starts, 1, "one commit = one page start")
        _ = (windowA, windowB)
    }

    func testSameDocumentNavigationDoesNotStartAPage() throws {
        let (_, wv) = makeWebView()
        var starts = 0
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: { starts += 1 })
        s.sample()
        loaded(wv, "<html><body>one</body></html>")
        XCTAssertEqual(starts, 1)
        let js = expectation(description: "js"); var result: Any?; var jsError: Error?
        wv.evaluateJavaScript("history.pushState({}, '', '#route'); location.hash = '#other'; 'navigated'") { v, e in result = v; jsError = e; js.fulfill() }
        wait(for: [js], timeout: 20)
        XCTAssertNil(jsError, "the navigation script must run, or the generation check below proves nothing")
        XCTAssertEqual(result as? String, "navigated", "success sentinel: the same-document navigation really happened")
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        XCTAssertEqual(starts, 1, "pushState and hash changes keep the JS runtime")
    }

    func testAFailedProvisionalNavigationLeavesTheOldPageAndTheGenerationAlone() throws {
        // The failing load is served in-process by a scheme handler that fails every task at once: no socket,
        // no networking process, so the provisional failure is deterministic on any runner.
        let (_, wv) = makeWebView { $0.setURLSchemeHandler(FailingSchemeHandler(), forURLScheme: FailingSchemeHandler.scheme) }
        var starts = 0
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: { starts += 1 })
        s.sample()
        loaded(wv, "<html><body>one</body></html>")
        XCTAssertEqual(starts, 1)
        let settled = XCTestExpectation(description: "provisional failure")
        settled.assertForOverFulfill = false
        var unexpected: String?
        func fail(_ why: String) { if unexpected == nil { unexpected = why }; settled.fulfill() }
        let nav = NavWaiter(onFinish: { fail("the failing navigation finished") }, onFail: { settled.fulfill() })
        nav.onCommit = { fail("the failing navigation committed") }
        nav.onFailAfterCommit = { fail("the navigation failed after committing: \($0)") }
        nav.onTerminate = { fail("the web content process terminated") }
        wv.navigationDelegate = nav
        wv.load(URLRequest(url: URL(string: "\(FailingSchemeHandler.scheme)://host/page")!))
        wait(for: [settled], timeout: 30)
        if let why = unexpected { XCTFail(why) }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        XCTAssertEqual(starts, 1, "no commit, no page start")
        _ = nav
    }

    // forMainFrameOnly: an iframe's document must not bump the page
    func testAnIframeDocumentIsNotAPageStart() throws {
        let (_, wv) = makeWebView()
        var starts = 0
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: { starts += 1 })
        s.sample()
        // Test-only probe in its own content world, in EVERY frame: each document reports once when it has loaded.
        // Waiting for main + both iframes proves the child documents really exist before the count is checked
        // (not `loaded(...)`: a hosted runner may never report didFinish for a document with srcdoc iframes).
        let probe = FrameProbe(), world = WKContentWorld.world(name: "bugsee-test-frame-probe")
        let ucc = wv.configuration.userContentController
        ucc.add(probe, contentWorld: world, name: FrameProbe.name)
        ucc.addUserScript(WKUserScript(source: "window.webkit.messageHandlers.\(FrameProbe.name).postMessage(window === window.top)",
                                       injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: world))
        defer { ucc.removeScriptMessageHandler(forName: FrameProbe.name, contentWorld: world) }
        wv.loadHTMLString("<html><body><iframe srcdoc='<p>child</p>'></iframe><iframe srcdoc='<p>child2</p>'></iframe></body></html>", baseURL: nil)
        let deadline = Date().addingTimeInterval(30)
        while (probe.mains < 1 || probe.children < 2) && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        XCTAssertEqual(probe.mains, 1, "the main document loaded")
        XCTAssertEqual(probe.children, 2, "both iframe documents loaded")
        XCTAssertEqual(starts, 1, "only the main frame's document is a page start")
    }

    // MAJOR-1: restoring a page from the back/forward cache is a page start (probe R5)
    func testRestoreFromTheBackForwardCacheIsAPageStart() throws {
        let (_, wv) = makeWebView()
        var starts = 0
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: { starts += 1 })
        s.sample()
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("bfc-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let probe = "<script>addEventListener('pageshow',function(e){document.title=e.persisted?'P':'N'})</script>"
        try ("<html><body>A" + probe + "</body></html>").write(to: dir.appendingPathComponent("a.html"), atomically: true, encoding: .utf8)
        try ("<html><body>B" + probe + "</body></html>").write(to: dir.appendingPathComponent("b.html"), atomically: true, encoding: .utf8)
        func load(_ name: String) {
            let d = XCTestExpectation(description: name)
            let nav = NavWaiter { d.fulfill() }
            wv.navigationDelegate = nav
            wv.loadFileURL(dir.appendingPathComponent(name), allowingReadAccessTo: dir)
            wait(for: [d], timeout: 45)
            objc_setAssociatedObject(wv, "nav", nav, .OBJC_ASSOCIATION_RETAIN)
        }
        load("a.html"); load("b.html")
        XCTAssertEqual(starts, 2)
        let back = XCTestExpectation(description: "back")
        let nav = NavWaiter { back.fulfill() }
        wv.navigationDelegate = nav
        XCTAssertNotNil(wv.goBack())
        wait(for: [back], timeout: 45)
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        var title: String?
        let js = expectation(description: "title")
        wv.evaluateJavaScript("document.title") { v, _ in title = v as? String; js.fulfill() }
        wait(for: [js], timeout: 20)
        XCTAssertEqual(title, "P", "the probe needs a genuine bfcache restore (pageshow.persisted)")
        XCTAssertEqual(starts, 3, "the restored page is a page start even though no new document was created")
        _ = nav
    }

    func testPageScriptCannotSpoofThePageStartMessage() throws {
        let (_, wv) = makeWebView()
        var starts = 0
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: { starts += 1 })
        s.sample()
        loaded(wv, "<html><body>one</body></html>")
        XCTAssertEqual(starts, 1)
        let js = expectation(description: "js"); var typeName: Any?; var jsError: Error?
        wv.evaluateJavaScript("typeof (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(WebViewSampler.commitHandlerName))") { v, e in typeName = v; jsError = e; js.fulfill() }
        wait(for: [js], timeout: 20)
        XCTAssertNil(jsError, "the probe script must have been evaluated")
        XCTAssertEqual(typeName as? String, "undefined", "the handler lives in a private content world: the page world sees nothing")
        XCTAssertEqual(starts, 1)
    }

    func testPageStartDrivesTheBridgeStateEndToEnd() throws {
        let (_, wv) = makeWebView()
        var state: BridgeState!
        let s = WebViewSampler(webView: { wv }, mapper: mapper(offset: .zero, screen: screen), onPageStart: { state.pageStarted() })
        state = BridgeState(registrar: FakeRegistrar(), rectangleSource: s, dataRequests: DataRequestBroker(placement: { nil }))
        let core = BridgeCore(state: state, driver: FakeDriver(), breadcrumbs: FakeBreadcrumbFactory())
        var pages: [Int] = []; state.setPageEmitter { pages.append($0) }
        s.sample()
        XCTAssertSuccess(core.publishSecureRectangles(json: json(["surface": "main", "page": 1, "dpr": 2, "viewportScale": 1, "rects": [[0, 0, 10, 10]]])))
        loaded(wv, "<html><body>x</body></html>")
        XCTAssertEqual(state.page.current, 2)
        XCTAssertEqual(pages, [2])
        XCTAssertFailure(core.publishSecureRectangles(json: json(["surface": "main", "page": 1, "dpr": 2, "viewportScale": 1, "rects": [[0, 0, 10, 10]]])), "bugsee.publishSecureRectangles.stale")
        XCTAssertSuccess(core.publishSecureRectangles(json: json(["surface": "main", "page": 2, "dpr": 2, "viewportScale": 1, "rects": [[0, 0, 10, 10]]])))
    }
}

/// Stand-ins for screen.fixedCoordinateSpace / screen.coordinateSpace: a scene that sits at
/// on the screen. A view converts to the FIXED space as window coordinates; only the
/// fixed -> interface step knows the scene offset, so skipping the fixed hop loses it.
final class FixedSpaceFake: NSObject, UICoordinateSpace {
    var bounds: CGRect { CGRect(x: 0, y: 0, width: 1000, height: 800) }
    func convert(_ point: CGPoint, to coordinateSpace: UICoordinateSpace) -> CGPoint { coordinateSpace.convert(point, from: self) }
    func convert(_ point: CGPoint, from coordinateSpace: UICoordinateSpace) -> CGPoint { (coordinateSpace as? UIView)?.convert(point, to: nil) ?? point }
    func convert(_ rect: CGRect, to coordinateSpace: UICoordinateSpace) -> CGRect { coordinateSpace.convert(rect, from: self) }
    func convert(_ rect: CGRect, from coordinateSpace: UICoordinateSpace) -> CGRect { (coordinateSpace as? UIView)?.convert(rect, to: nil) ?? rect }
}
final class InterfaceSpaceFake: NSObject, UICoordinateSpace {
    var bounds: CGRect { CGRect(x: 0, y: 0, width: 1000, height: 800) }
    func convert(_ point: CGPoint, to coordinateSpace: UICoordinateSpace) -> CGPoint { point }
    func convert(_ point: CGPoint, from coordinateSpace: UICoordinateSpace) -> CGPoint {
        coordinateSpace is FixedSpaceFake ? CGPoint(x: point.x + 200, y: point.y + 100) : point
    }
    func convert(_ rect: CGRect, to coordinateSpace: UICoordinateSpace) -> CGRect { rect }
    func convert(_ rect: CGRect, from coordinateSpace: UICoordinateSpace) -> CGRect {
        coordinateSpace is FixedSpaceFake ? rect.offsetBy(dx: 200, dy: 100) : rect
    }
}

final class NavWaiter: NSObject, WKNavigationDelegate {
    let onFinish: () -> Void
    let onFail: () -> Void
    /// Optional: lets a test fail at once on an event it does not expect instead of waiting for a timeout.
    var onCommit: (() -> Void)?
    var onFailAfterCommit: ((Error) -> Void)?
    var onTerminate: (() -> Void)?
    init(onFinish: @escaping () -> Void, onFail: @escaping () -> Void = {}) { self.onFinish = onFinish; self.onFail = onFail }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { onCommit?() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { onFinish() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { onFail() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { onFailAfterCommit?(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { onTerminate?() }
}

/// Serves a test scheme whose every load fails before any response: a provisional failure with no socket.
final class FailingSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "bugsee-test-fail"
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        urlSchemeTask.didFailWithError(URLError(.cannotConnectToHost))
    }
    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

/// Counts the per-frame probe posts (main thread).
final class FrameProbe: NSObject, WKScriptMessageHandler {
    static let name = "bugseeTestFrameProbe"
    private(set) var mains = 0, children = 0
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        if (message.body as? Bool) == true { mains += 1 } else { children += 1 }
    }
}
