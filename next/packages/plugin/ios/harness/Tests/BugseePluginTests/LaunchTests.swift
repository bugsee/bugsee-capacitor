@testable import BugseePlugin
import Bugsee
import XCTest

final class LaunchTests: XCTestCase {
    private let sig = WrapperConstants.crashSignalsOption

    private func launch(_ rig: Rig, token: String? = "placeholder-token", options: [String: Any]?) -> BridgeResult {
        let exp = expectation(description: "launch")
        var result: BridgeResult = .success([:])
        rig.core.launch(token: token, optionsJson: options.map(json)) { r in result = r; exp.fulfill() }
        wait(for: [exp], timeout: 20)
        return result
    }

    func testALaunchWithoutACrashMaskSendsNoMaskSoTheSdkDefaultApplies() throws {
        let rig = Rig()
        XCTAssertSuccess(launch(rig, options: [:]))
        XCTAssertSuccess(launch(rig, options: ["com.bugsee.option.config.duration": 30]))
        XCTAssertSuccess(launch(rig, options: [sig: NSNull()]))
        XCTAssertEqual(rig.driver.launches.count, 3)
        for call in rig.driver.launches { XCTAssertNil(call.options[sig], "no mask is invented") }
        // The real SDK options object built from such a launch carries the SDK's own default mask (128 at the pinned version).
        let built = try XCTUnwrap(RealDriver.makeOptions(try XCTUnwrap(rig.driver.launches.first?.options)))
        XCTAssertEqual(built.crashSignals.rawValue, 128)
        XCTAssertNil(try XCTUnwrap(built.userOptions())[sig])
    }

    func testACrashMaskThatIsGivenMustStillBeANumber() {
        let rig = Rig()
        XCTAssertFailure(launch(rig, options: [sig: "63"]), "bugsee.launch.invalid")
        XCTAssertFailure(launch(rig, options: [sig: true]), "bugsee.launch.invalid")
        XCTAssertFailure(launch(rig, options: [sig: [63]]), "bugsee.launch.invalid")
        XCTAssertTrue(rig.driver.launches.isEmpty)
    }

    // as on Android: an integral number inside the 32-bit range (a whole Double is fine), nothing else
    func testACrashMaskMustBeAnIntegerInsideTheInt32Range() {
        let rig = Rig()
        for bad in [1.5, 63.5, 2147483648.0, -2147483649.0, 1.0e300] {
            XCTAssertFailure(launch(rig, options: [sig: bad]), "bugsee.launch.invalid", file: #filePath, line: #line)
        }
        XCTAssertTrue(rig.driver.launches.isEmpty)
        XCTAssertSuccess(launch(rig, options: [sig: 63.0]))
        XCTAssertSuccess(launch(rig, options: [sig: 2147483647]))
        XCTAssertSuccess(launch(rig, options: [sig: -2147483648]))
        XCTAssertEqual(rig.driver.launches.map { $0.options[sig] as? Int }, [63, 2147483647, -2147483648])
    }

    // internal and non-namespaced keys must never come from customer input
    func testInternalAndNonNamespacedKeysAreNeverForwarded() {
        let rig = Rig()
        for key in ["$$internal-example", "com.bugsee.option.$$internal-example", "not-a-prefix-key", "wrapper_info"] {
            XCTAssertFailure(launch(rig, options: [sig: 63, key: "value"]), "bugsee.launch.invalid", file: #filePath, line: #line)
        }
        XCTAssertTrue(rig.driver.launches.isEmpty)
    }

    // a key in the public namespace that the SDK does not list rejects the launch (Android does the same); pass-through of listed keys is covered below
    func testAPrefixedKeyOutsideTheGeneratedAllowListRejectsTheLaunch() {
        let rig = Rig()
        for key in ["com.bugsee.option.not.a.key", "com.bugsee.option.detect.memory_leaks"] {
            XCTAssertFailure(launch(rig, options: [sig: 63, key: true]), "bugsee.launch.invalid", file: #filePath, line: #line)
            XCTAssertFailure(launch(rig, options: [sig: 63, key: NSNull()]), "bugsee.launch.invalid", file: #filePath, line: #line)
        }
        XCTAssertTrue(rig.driver.launches.isEmpty)
        XCTAssertTrue(GeneratedOptions.keys.contains("com.bugsee.option.capture.video"))
        XCTAssertFalse(GeneratedOptions.keys.contains(where: { $0.contains("$$") }))
    }

    // The plugin reads this option through the SDK's constant; next/tests/options-manifest-usage.test.ts maps the constant to this key.
    func testTheDefaultBugPriorityConstantIsThePublishedKey() {
        XCTAssertEqual(BugseeOptionReportingDefaultBugPriority, "com.bugsee.option.reporting.defaults.bug-priority")
    }

    func testRejectsMalformedInput() {
        let rig = Rig()
        for text in [nil, "", "{", "[1]"] as [String?] {
            let exp = expectation(description: "x")
            var r: BridgeResult = .success([:])
            rig.core.launch(token: "t", optionsJson: text) { r = $0; exp.fulfill() }
            wait(for: [exp], timeout: 20)
            XCTAssertFailure(r, "bugsee.launch.invalid")
        }
        XCTAssertFailure(launch(rig, token: nil, options: [sig: 63]), "bugsee.launch.invalid")
        XCTAssertFailure(launch(rig, token: "", options: [sig: 63]), "bugsee.launch.invalid")
        XCTAssertFailure(launch(rig, options: [sig: 63, "not.an.option": 1]), "bugsee.launch.invalid")
        XCTAssertTrue(rig.driver.launches.isEmpty)
    }

    // A44: a development endpoint configured on the host app
    func testAConfiguredDevelopmentEndpointIsSentUnderTheHiddenKey() {
        let rig = Rig(endpointSource: { "https://staging.example.invalid" })
        XCTAssertSuccess(launch(rig, options: [sig: 63]))
        XCTAssertEqual(rig.driver.launches.first?.options[DebugEndpoint.optionKey] as? String, "https://staging.example.invalid")
        XCTAssertEqual(DebugEndpoint.optionKey, "com.bugsee.option.$$ENDPOINT")
    }

    func testNoConfiguredEndpointSendsNoEndpointKey() {
        let rig = Rig()
        XCTAssertSuccess(launch(rig, options: [sig: 63]))
        XCTAssertNil(rig.driver.launches.first?.options[DebugEndpoint.optionKey])
    }

    func testABadConfiguredEndpointRefusesTheLaunch() {
        let rig = Rig(endpointSource: { throw DebugEndpoint.Invalid() })
        XCTAssertFailure(launch(rig, options: [sig: 63]), "bugsee.launch.invalid")
        XCTAssertTrue(rig.driver.launches.isEmpty)
    }

    func testAnEndpointThatCannotBeReadRefusesTheLaunchInsteadOfUsingTheDefaultBackend() {
        let rig = Rig(endpointSource: { throw DebugEndpoint.Unreadable() })
        XCTAssertFailure(launch(rig, options: [sig: 63]), "bugsee.launch.unavailable")
        XCTAssertTrue(rig.driver.launches.isEmpty)
        struct Other: Error {}
        let other = Rig(endpointSource: { throw Other() })
        XCTAssertFailure(launch(other, options: [sig: 63]), "bugsee.launch.unavailable")
        XCTAssertTrue(other.driver.launches.isEmpty)
    }

    func testTheEndpointStillCannotComeFromTheLaunchOptionsEvenWhenOneIsConfigured() {
        let rig = Rig(endpointSource: { "https://staging.example.invalid" })
        XCTAssertFailure(launch(rig, options: [sig: 63, DebugEndpoint.optionKey: "https://other.example.invalid"]), "bugsee.launch.invalid")
        XCTAssertTrue(rig.driver.launches.isEmpty)
    }

    func testNormalisesLikeThePeerWrappers() throws {
        XCTAssertEqual(try DebugEndpoint.normalize("https://staging.example.invalid"), "https://staging.example.invalid")
        XCTAssertEqual(try DebugEndpoint.normalize("  https://staging.example.invalid/  "), "https://staging.example.invalid")
        XCTAssertEqual(try DebugEndpoint.normalize("https://staging.example.invalid/v2"), "https://staging.example.invalid")
        XCTAssertEqual(try DebugEndpoint.normalize("https://staging.example.invalid/api/v2/v2//"), "https://staging.example.invalid/api")
        XCTAssertEqual(try DebugEndpoint.normalize("HTTP://localhost:8080/"), "http://localhost:8080")
        XCTAssertEqual(try DebugEndpoint.normalize("https://v2.example.invalid"), "https://v2.example.invalid")
        XCTAssertEqual(try DebugEndpoint.normalize("http://bugsee_api:8000/"), "http://bugsee_api:8000")
        XCTAssertNil(try DebugEndpoint.normalize(""))
        XCTAssertNil(try DebugEndpoint.normalize("   "))
    }

    func testRefusesWhatIsNotAPlainHttpBaseUrl() {
        for bad in ["staging.example.invalid", "ftp://staging.example.invalid", "https://", "https://user:pw@staging.example.invalid",
                    "https://staging.example.invalid?x=1", "https://staging.example.invalid#f", "https://staging.example.invalid/?", "https://staging.example.invalid/#", "https://staging example.invalid"] {
            XCTAssertThrowsError(try DebugEndpoint.normalize(bad), bad)
        }
    }

    // The same table runs against the Playground script and the Android twin: the three validators accept and refuse the same inputs.
    func testSharedTableOfRefusedAndAcceptedValues() throws {
        for bad in ["https://x.example:/", "https://x.example/a%zz", "https://ex%41mple.com", "https://exämple.com", "https://x.example/a b", "https://@x.example", "http:x.example", "https:///x.example", "https://x.example\\path", "https://x.example:99999", "https://x.example:0", "http\u{17f}://x.example", "https://x.example/\u{212a}"] {
            XCTAssertThrowsError(try DebugEndpoint.normalize(bad), bad)
        }
        XCTAssertEqual(try DebugEndpoint.normalize("http://[::1]:9"), "http://[::1]:9")
        XCTAssertEqual(try DebugEndpoint.normalize("https://x.example/a%20b/"), "https://x.example/a%20b")
        XCTAssertEqual(try DebugEndpoint.normalize("https://x.example:0080"), "https://x.example:80")
    }

    func testAReleaseBuildIgnoresTheEntryWhateverItHolds() throws {
        XCTAssertNil(try DebugEndpoint.configured(info: [DebugEndpoint.infoKey: "https://staging.example.invalid"], isDebug: false))
        XCTAssertNil(try DebugEndpoint.configured(info: [DebugEndpoint.infoKey: "nonsense"], isDebug: false))
        XCTAssertNil(try DebugEndpoint.configured(info: [DebugEndpoint.infoKey: 5], isDebug: false))
        XCTAssertEqual(try DebugEndpoint.configured(info: [DebugEndpoint.infoKey: "https://staging.example.invalid/"], isDebug: true),
                       "https://staging.example.invalid")
        XCTAssertNil(try DebugEndpoint.configured(info: [:], isDebug: true))
        XCTAssertNil(try DebugEndpoint.configured(info: nil, isDebug: false))
        XCTAssertThrowsError(try DebugEndpoint.configured(info: nil, isDebug: true)) { XCTAssertTrue($0 is DebugEndpoint.Unreadable) }
        XCTAssertThrowsError(try DebugEndpoint.configured(info: [DebugEndpoint.infoKey: "nonsense"], isDebug: true))
        XCTAssertThrowsError(try DebugEndpoint.configured(info: [DebugEndpoint.infoKey: 5], isDebug: true))
    }

    // the SDK's synchronous refusal is a failure; accepted (including deferred) resolves
    func testASynchronousSdkRefusalIsLaunchFailed() {
        let rig = Rig(); rig.driver.accept = false
        XCTAssertFailure(launch(rig, options: [sig: 63]), "bugsee.launch.failed")
        XCTAssertEqual(rig.driver.launches.count, 1)
        rig.driver.accept = true
        XCTAssertSuccess(launch(rig, options: [sig: 63]))
    }

    func testLaunchBoxOnlyCountsARefusalReportedWhileLaunchIsStillRunning() {
        let a = LaunchBox(); a.report(false); XCTAssertTrue(a.finishSynchronousPhase())
        let b = LaunchBox(); b.report(true); XCTAssertFalse(b.finishSynchronousPhase())
        let c = LaunchBox(); XCTAssertFalse(c.finishSynchronousPhase()); c.report(false)   // a later failure: not reportable
        XCTAssertFalse(c.finishSynchronousPhase())
    }

    /// The real SDK refuses an EMPTY token synchronously, before starting anything.
    func testTheRealDriverMapsTheSdksSynchronousRefusalToFalseWithoutStartingAnything() {
        XCTAssertFalse(RealDriver().launch(token: "", options: [:]))
    }

    /// The options object the real driver launches with, built by the public `BugseeOptions(from:)`
    /// and inspected WITHOUT launching: wrapper_info must reach the built options, and every
    /// com.bugsee.option.* key must survive.
    func testTheOptionsObjectKeepsWrapperInfoAndEveryOptionKey() throws {
        let rig = Rig()
        XCTAssertSuccess(launch(rig, options: [sig: 63, "com.bugsee.option.config.duration": 30, "com.bugsee.option.detect.hang": true]))
        let sent = try XCTUnwrap(rig.driver.launches.first?.options)
        let built = try XCTUnwrap(RealDriver.makeOptions(sent))
        let user = try XCTUnwrap(built.userOptions())
        let info = try XCTUnwrap(user["wrapper_info"] as? [String: Any], "wrapper_info must reach the SDK's options")
        XCTAssertEqual(info["type"] as? String, WrapperConstants.wrapperType)
        XCTAssertEqual(info["version"] as? String, WrapperConstants.wrapperVersion)
        XCTAssertEqual(user[sig] as? Int, 63, "crash-signals")
        XCTAssertEqual(user["com.bugsee.option.config.duration"] as? Int, 30)
        XCTAssertEqual(user["com.bugsee.option.detect.hang"] as? Bool, true, "a key with no typed property is kept as a direct option")
        XCTAssertEqual(built.crashSignals.rawValue, 63)
    }

    func testForwardsOptionsAndSetsWrapperInfoType() throws {
        let rig = Rig()
        XCTAssertSuccess(launch(rig, options: [sig: 63, "com.bugsee.option.config.duration": 30, "com.bugsee.option.capture.logs": NSNull()]))
        let call = try XCTUnwrap(rig.driver.launches.first)
        XCTAssertEqual(call.token, "placeholder-token")
        XCTAssertEqual(call.options[sig] as? Int, 63)
        XCTAssertEqual(call.options["com.bugsee.option.config.duration"] as? Int, 30)
        XCTAssertNil(call.options["com.bugsee.option.capture.logs"], "NSNull dropped")
        let info = try XCTUnwrap(call.options["wrapper_info"] as? [String: String])
        XCTAssertEqual(info["type"], WrapperConstants.wrapperType)
        XCTAssertEqual(info["version"], WrapperConstants.wrapperVersion)
    }

    func testWrapperInfoTypeIsTheConstantEvenAfterIdentityIsRefined() throws {
        let rig = Rig()
        _ = rig.core.setWrapperInfo(json: json(["type": "other", "version": "5", "build": "9"]))
        XCTAssertSuccess(launch(rig, options: [sig: 63]))
        XCTAssertFailure(launch(rig, options: [sig: 63, "wrapper_info": ["type": "EXAMPLE"]]), "bugsee.launch.invalid")
        let info = try XCTUnwrap(rig.driver.launches.first?.options["wrapper_info"] as? [String: String])
        XCTAssertEqual(info["type"], WrapperConstants.wrapperType)
        XCTAssertEqual(info["version"], WrapperConstants.wrapperVersion)
        XCTAssertEqual(info["build"], "9")
    }

    // off main -> ASYNC hop, resolved from inside it.
    func testLaunchFromABackgroundQueueHopsToMainAndResolvesInsideTheHop() {
        let rig = Rig()
        let exp = expectation(description: "resolved")
        var resolvedOnMain = false
        DispatchQueue.global().async {
            rig.core.launch(token: "t", optionsJson: json([self.sig: 63])) { _ in
                resolvedOnMain = Thread.isMainThread
                exp.fulfill()
            }
        }
        wait(for: [exp], timeout: 20)
        XCTAssertTrue(resolvedOnMain)
        XCTAssertEqual(rig.driver.launches.first?.onMain, true)
    }

    func testLaunchOnMainRunsInline() {
        let rig = Rig()
        var done = false
        rig.core.launch(token: "t", optionsJson: json([sig: 63])) { _ in done = true }
        XCTAssertTrue(done, "already on main: no hop at all")
        XCTAssertEqual(rig.driver.launches.count, 1)
    }

    // The deadlock the contract forbids: the bridge queue must never wait on main. This test body
    // IS the main thread and stays blocked (no run loop) while the bridge call is made from a
    // background thread: a dispatch_sync onto main would never return.
    func testLaunchFromBackgroundDoesNotWaitWhileMainIsBusy() {
        let rig = Rig()
        let returned = DispatchSemaphore(value: 0)
        let resolved = expectation(description: "resolved once main is free")
        DispatchQueue.global().async {
            rig.core.launch(token: "t", optionsJson: json([self.sig: 63])) { _ in resolved.fulfill() }
            returned.signal()
        }
        // main blocked right here, not spinning its run loop
        XCTAssertEqual(returned.wait(timeout: .now() + 3), .success, "the bridge call must return while main is blocked")
        XCTAssertTrue(rig.driver.launches.isEmpty, "nothing ran on main yet")
        wait(for: [resolved], timeout: 20)   // now main spins and runs the hop
        XCTAssertEqual(rig.driver.launches.first?.onMain, true)
    }

    func testStopHopsAndResolvesOnCompletion() {
        let rig = Rig()
        let exp = expectation(description: "stop")
        DispatchQueue.global().async { rig.core.stop { r in XCTAssertSuccess(r); exp.fulfill() } }
        wait(for: [exp], timeout: 20)
        XCTAssertEqual(rig.driver.stops, 1)
    }

    func testStopThatNeverCompletesRejectsAfterTheSafetyDeadline() {
        let rig = Rig(stopDeadline: 0.2)
        rig.driver.completeStop = false
        let exp = expectation(description: "stop")
        rig.core.stop { r in XCTAssertFailure(r, "bugsee.stop.failed"); exp.fulfill() }
        wait(for: [exp], timeout: 20)
    }

    func testStopDeadlineRunsFromTheCallEvenWhileMainIsBusy() {
        let rig = Rig(stopDeadline: 0.2)
        let lock = NSLock()
        var results: [BridgeResult] = []
        let timedOut = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            rig.core.stop { r in lock.lock(); results.append(r); lock.unlock(); timedOut.signal() }
        }
        // main blocked well past the deadline: the hop (and driver.stop) cannot run yet
        XCTAssertEqual(timedOut.wait(timeout: .now() + 3), .success, "the deadline must fire while main is busy")
        XCTAssertEqual(rig.driver.stops, 0, "driver.stop has not run yet")
        // now main spins: the hop runs and the driver completes late; that completion is ignored
        let drained = expectation(description: "hop ran")
        DispatchQueue.main.async { DispatchQueue.main.async { drained.fulfill() } }
        wait(for: [drained], timeout: 20)
        XCTAssertEqual(rig.driver.stops, 1)
        lock.lock(); let all = results; lock.unlock()
        XCTAssertEqual(all.count, 1, "exactly one outcome")
        if let first = all.first { XCTAssertFailure(first, "bugsee.stop.failed") }
    }
}
