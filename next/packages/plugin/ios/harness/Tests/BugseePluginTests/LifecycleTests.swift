@testable import BugseePlugin
import Bugsee.SPI
import XCTest

final class LifecycleTests: XCTestCase {
    /// Bounded poll: lifecycle delivery is asynchronous and a loaded runner can starve its queue, so fixed sleeps flake.
    @discardableResult
    func eventually(_ what: String = "condition", timeout: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line, _ cond: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while !cond() && Date() < end { Thread.sleep(forTimeInterval: 0.02) }
        let ok = cond()
        if !ok { XCTFail("timed out waiting for \(what)", file: file, line: line) }
        return ok
    }
    private func run(_ rig: Rig, _ name: String, _ data: Any?) -> (String, String?, Bool)? {
        let exp = expectation(description: name)
        var out: (String, String?, Bool)?
        rig.state.lifecycle.setEmitter { n, d, _ in out = (n, d, Thread.isMainThread); exp.fulfill(); return true }
        rig.state.registry.current!.onLifecycleEvent(name, data: data)
        wait(for: [exp], timeout: 20)
        return out
    }

    func testPrefixIsStrippedOnce() {
        let rig = Rig()
        XCTAssertEqual(run(rig, BGSLifecycleEventLaunched, nil)?.0, "Launched")
        XCTAssertEqual(run(rig, "com.bugsee.lifecycle.com.bugsee.lifecycle.X", nil)?.0, "com.bugsee.lifecycle.X")
    }

    func testUnrecognisedNamesAreForwardedUnchanged() {
        let rig = Rig()
        XCTAssertEqual(run(rig, "com.bugsee.lifecycle.BrandNew", nil)?.0, "BrandNew")
        XCTAssertEqual(run(rig, "something.else", nil)?.0, "something.else")
    }

    func testEveryKnownNameIsStrippedAndDataIsJsonTextOrNull() throws {
        let rig = Rig()
        for name in [BGSLifecycleEventLaunching, BGSLifecycleEventStopped, BGSLifecycleEventAfterReportAssembled, BGSLifecycleEventReportUploadFailed] {
            let r = try XCTUnwrap(run(rig, name, nil), "no lifecycle event delivered for \(name)")
            XCTAssertFalse(r.0.hasPrefix("com."))
            XCTAssertNil(r.1)
        }
        XCTAssertEqual(run(rig, BGSLifecycleEventAfterReportAssembled, "abc-123")?.1, "\"abc-123\"")
        XCTAssertNil(run(rig, BGSLifecycleEventLaunched, NSNull())?.1)
        XCTAssertEqual(run(rig, BGSLifecycleEventLaunched, ["a": 1])?.1, "{\"a\":1}")
        XCTAssertNil(run(rig, BGSLifecycleEventLaunched, Date())?.1, "unserialisable data is null, never a throw")
    }

    func testDeliveredOffTheCallingThreadAndNotOnMain() {
        let rig = Rig()
        let r = run(rig, BGSLifecycleEventLaunched, nil)
        XCTAssertEqual(r?.2, false)
    }

    // JSONSerialization RAISES (uncatchable by try?) for NaN/Infinity: validate first
    func testNonSerialisableDataIsNullAndNeverRaises() {
        for bad in [NSNumber(value: Double.nan), NSNumber(value: Double.infinity), NSNumber(value: -Double.infinity),
                    ["a": NSNumber(value: Double.nan)], ["a": [1, NSNumber(value: Double.infinity)]], [NSNumber(value: -Double.infinity)],
                    ["a": Date()], [1: 2], NSObject()] as [Any] {
            XCTAssertNil(JSONPayload.text(of: bad), "\(bad)")
        }
        XCTAssertEqual(JSONPayload.text(of: NSNumber(value: 1.5)), "1.5")
        XCTAssertEqual(JSONPayload.text(of: NSNumber(value: true)), "true")
        XCTAssertEqual(JSONPayload.text(of: "s\"q"), "\"s\\\"q\"")
        XCTAssertEqual(JSONPayload.text(of: ["a": [1, ["b": NSNull()]]]), "{\"a\":[1,{\"b\":null}]}")
        let rig = Rig()
        XCTAssertNil(run(rig, BGSLifecycleEventLaunched, NSNumber(value: Double.nan))?.1, "delivered as null, on a live worker")
    }

    func testNoEmitterIsHarmless() {
        let rig = Rig()
        rig.state.registry.current!.onLifecycleEvent(BGSLifecycleEventLaunched, data: nil)
    }

    // MARK: A1 / A11

    func testStatusIsTheLastTransitionAndUnknownBeforeAny() {
        let rig = Rig()
        let w = rig.state.registry.current!
        XCTAssertEqual(rig.core.getStatusValue, "unknown")
        for (event, expected) in [(BGSLifecycleEventLaunching, "launching"), (BGSLifecycleEventLaunched, "launched"),
                                  (BGSLifecycleEventStopping, "stopping"), (BGSLifecycleEventStopped, "stopped")] {
            w.onLifecycleEvent(event, data: nil)
            XCTAssertEqual(rig.core.getStatusValue, expected)
        }
        w.onLifecycleEvent(BGSLifecycleEventAfterReportShown, data: nil)
        w.onLifecycleEvent("com.bugsee.lifecycle.Brand", data: nil)
        XCTAssertEqual(rig.core.getStatusValue, "stopped", "non-transition events do not change it")
    }

    func testStatusIsRecordedWithNoListenerAttached() {
        let rig = Rig()   // no emitter at all
        rig.state.registry.current!.onLifecycleEvent(BGSLifecycleEventLaunched, data: nil)
        XCTAssertEqual(rig.core.getStatusValue, "launched")
    }

    func testEventsBufferUntilTheFirstListenerThenDrainInOrder() {
        let rig = Rig()
        let w = rig.state.registry.current!
        var delivered: [String] = []
        let lock = NSLock()
        var listening = false
        var attempts = 0
        rig.state.lifecycle.setEmitter { n, _, _ in
            lock.lock(); defer { lock.unlock() }
            attempts += 1
            guard listening else { return false }
            delivered.append(n); return true
        }
        for n in ["A", "B", "C"] { w.onLifecycleEvent("com.bugsee.lifecycle." + n, data: nil) }
        eventually("A, B, C offered") { lock.lock(); defer { lock.unlock() }; return attempts >= 3 }   // all three were offered and refused
        lock.lock(); XCTAssertEqual(delivered, []); listening = true; lock.unlock()
        rig.state.lifecycle.listenerAttached()
        w.onLifecycleEvent("com.bugsee.lifecycle.D", data: nil)   // live, right behind the drain
        eventually { lock.lock(); defer { lock.unlock() }; return delivered.count >= 4 }
        lock.lock(); XCTAssertEqual(delivered, ["A", "B", "C", "D"], "a live event never overtakes a buffered one"); lock.unlock()
    }

    // the listener flag flips before the drain ran: a live event must still queue behind the buffer
    func testALiveEventDoesNotOvertakeBufferedOnesEvenIfTheListenerIsAlreadyUp() {
        let rig = Rig()
        let w = rig.state.registry.current!
        var listening = false
        var delivered: [String] = []
        let lock = NSLock()
        var attempts = 0
        rig.state.lifecycle.setEmitter { n, _, _ in
            lock.lock(); defer { lock.unlock() }
            attempts += 1
            if listening { delivered.append(n); return true }
            return false
        }
        w.onLifecycleEvent("com.bugsee.lifecycle.A", data: nil)
        w.onLifecycleEvent("com.bugsee.lifecycle.B", data: nil)
        eventually { lock.lock(); defer { lock.unlock() }; return attempts >= 2 }
        lock.lock(); listening = true; lock.unlock()
        w.onLifecycleEvent("com.bugsee.lifecycle.C", data: nil)   // drain has not been requested yet
        eventually { lock.lock(); defer { lock.unlock() }; return delivered.count >= 3 }
        lock.lock(); XCTAssertEqual(delivered, ["A", "B", "C"], "buffered events go first, in order"); lock.unlock()
    }

    func testBufferKeepsTheNewest32() {
        let rig = Rig()
        let w = rig.state.registry.current!
        let lock = NSLock()
        var attempts = 0
        rig.state.lifecycle.setEmitter { _, _, _ in lock.lock(); attempts += 1; lock.unlock(); return false }
        for i in 0..<40 { w.onLifecycleEvent("com.bugsee.lifecycle.E\(i)", data: nil) }
        eventually { lock.lock(); defer { lock.unlock() }; return attempts >= 40 }
        var delivered: [String] = []
        rig.state.lifecycle.setEmitter { n, _, _ in lock.lock(); delivered.append(n); lock.unlock(); return true }
        rig.state.lifecycle.listenerAttached()
        eventually { lock.lock(); defer { lock.unlock() }; return delivered.count >= LifecycleForwarder.bufferCap }
        lock.lock(); defer { lock.unlock() }
        XCTAssertEqual(delivered.count, LifecycleForwarder.bufferCap)
        XCTAssertEqual(delivered.first, "E8"); XCTAssertEqual(delivered.last, "E39")
    }

    // A22: no lifecycle re-buffer after the first listener (a reloaded page recovers via getStatus)
    func testAnEventMissedAfterTheFirstListenerIsDroppedNotBufferedAgain() {
        let rig = Rig()
        let w = rig.state.registry.current!
        let lock = NSLock()
        var listening = true
        var attempts = 0
        var delivered: [String] = []
        rig.state.lifecycle.setEmitter { n, _, _ in
            lock.lock(); defer { lock.unlock() }
            attempts += 1
            if listening { delivered.append(n); return true }
            return false
        }
        rig.state.lifecycle.listenerAttached()
        w.onLifecycleEvent("com.bugsee.lifecycle.A", data: nil)
        eventually { lock.lock(); defer { lock.unlock() }; return attempts >= 1 }
        lock.lock(); listening = false; lock.unlock()   // the page went away
        w.onLifecycleEvent("com.bugsee.lifecycle.B", data: nil)
        eventually { lock.lock(); defer { lock.unlock() }; return attempts >= 2 }
        lock.lock(); listening = true; lock.unlock()
        rig.state.lifecycle.listenerAttached()
        // The lifecycle queue is serial: once a LATER event (Z) has been delivered, the drain queued before it has completed, so a
        // wrongly re-buffered B would already have been delivered ahead of Z. No sleep, no dependence on worker speed.
        w.onLifecycleEvent("com.bugsee.lifecycle.Z", data: nil)
        eventually("Z delivered") { lock.lock(); defer { lock.unlock() }; return delivered.contains("Z") }
        lock.lock(); defer { lock.unlock() }
        XCTAssertEqual(delivered, ["A", "Z"], "B was lost; getStatus is the catch-up")
        XCTAssertEqual(rig.core.getStatusValue, "unknown")
    }

    // MARK: A54 run counter

    func testEachEventCarriesTheRunCounterAndLaunchingCountsItself() {
        let rig = Rig()
        let w = rig.state.registry.current!
        XCTAssertEqual(rig.state.lifecycle.currentRun, 0)
        let lock = NSLock()
        var seen: [(String, Int)] = []
        rig.state.lifecycle.setEmitter { n, _, r in lock.lock(); seen.append((n, r)); lock.unlock(); return true }
        for event in [BGSLifecycleEventLaunching, BGSLifecycleEventLaunched, BGSLifecycleEventAfterReportShown, BGSLifecycleEventStopping,
                      BGSLifecycleEventStopped, BGSLifecycleEventLaunching, BGSLifecycleEventLaunched] {
            w.onLifecycleEvent(event, data: nil)
        }
        eventually("seven events") { lock.lock(); defer { lock.unlock() }; return seen.count == 7 }
        lock.lock(); defer { lock.unlock() }
        XCTAssertEqual(seen.map { $0.0 }, ["Launching", "Launched", "AfterReportShown", "Stopping", "Stopped", "Launching", "Launched"])
        XCTAssertEqual(seen.map { $0.1 }, [1, 1, 1, 1, 1, 2, 2])
        XCTAssertEqual(rig.state.lifecycle.currentRun, 2)
    }

    func testABufferedEventKeepsTheRunItWasDispatchedIn() {
        let rig = Rig()
        let w = rig.state.registry.current!
        w.onLifecycleEvent(BGSLifecycleEventLaunching, data: nil)
        w.onLifecycleEvent(BGSLifecycleEventStopped, data: nil)
        w.onLifecycleEvent(BGSLifecycleEventLaunching, data: nil)
        XCTAssertEqual(rig.state.lifecycle.bufferedCountForTesting, 3)
        let lock = NSLock()
        var seen: [Int] = []
        rig.state.lifecycle.setEmitter { _, _, r in lock.lock(); seen.append(r); lock.unlock(); return true }
        rig.state.lifecycle.listenerAttached()
        eventually("drained") { lock.lock(); defer { lock.unlock() }; return seen.count == 3 }
        lock.lock(); defer { lock.unlock() }
        XCTAssertEqual(seen, [1, 1, 2])
    }

    func testStatusAndRunAreReadAsOnePair() {
        let rig = Rig()
        let w = rig.state.registry.current!
        XCTAssertEqual(rig.state.lifecycle.currentStatusAndRun.status, "unknown")
        XCTAssertEqual(rig.state.lifecycle.currentStatusAndRun.run, 0)
        w.onLifecycleEvent(BGSLifecycleEventLaunching, data: nil)
        w.onLifecycleEvent(BGSLifecycleEventStopped, data: nil)
        w.onLifecycleEvent(BGSLifecycleEventLaunching, data: nil)
        XCTAssertEqual(rig.state.lifecycle.currentStatusAndRun.status, "launching")
        XCTAssertEqual(rig.state.lifecycle.currentStatusAndRun.run, 2)
    }

    func testGetStatusAnswersTheRunCounter() {
        let rig = Rig()
        let w = rig.state.registry.current!
        func run() -> Int? { if case .success(let d) = rig.core.getStatus() { return (d["run"] as? NSNumber)?.intValue }; return nil }
        XCTAssertEqual(run(), 0)
        w.onLifecycleEvent(BGSLifecycleEventLaunching, data: nil)
        XCTAssertEqual(run(), 1)
        w.onLifecycleEvent(BGSLifecycleEventStopped, data: nil)
        XCTAssertEqual(run(), 1)
        w.onLifecycleEvent(BGSLifecycleEventLaunching, data: nil)
        XCTAssertEqual(run(), 2)
    }
}
