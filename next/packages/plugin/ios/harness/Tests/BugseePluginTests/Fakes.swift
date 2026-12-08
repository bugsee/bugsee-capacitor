@testable import BugseePlugin
import Bugsee
import Bugsee.SPI
import UIKit
import WebKit
import XCTest

/// A channel with every method (4- and 5-argument log).
final class FakeChannel: NSObject, BGSWrapperChannel {
    struct Log { let tag: String?; let message: String?; let level: UInt; let source: Int; let timestamp: Int64? }
    private let lock = NSLock()
    private(set) var logs: [Log] = []
    private(set) var networkEvents: [(BugseeNetworkEvent, Bool)] = []
    private(set) var breadcrumbs: [(BGSBreadcrumb, Bool)] = []
    var nowMs: Int64 = 1_700_000_000_000
    var id = UUID()

    @objc func log(tag: String?, message: String?, level: BugseeLogLevel, source: BGSLogEventSource) {
        lock.lock(); logs.append(Log(tag: tag, message: message, level: level.rawValue, source: source.rawValue, timestamp: nil)); lock.unlock()
    }
    @objc func log(tag: String?, message: String?, level: BugseeLogLevel, source: BGSLogEventSource, timestamp: Int64) {
        lock.lock(); logs.append(Log(tag: tag, message: message, level: level.rawValue, source: source.rawValue, timestamp: timestamp)); lock.unlock()
    }
    @objc func currentTimeMillis() -> Int64 { nowMs }
    @objc func addNetworkEvent(_ event: BugseeNetworkEvent?, requiresFiltering: Bool) {
        lock.lock(); if let e = event { networkEvents.append((e, requiresFiltering)) }; lock.unlock()
    }
    @objc func addBreadcrumb(_ breadcrumb: BGSBreadcrumb?, requiresFiltering: Bool) {
        lock.lock(); if let b = breadcrumb { breadcrumbs.append((b, requiresFiltering)) }; lock.unlock()
    }
}

/// An older SDK's channel: no 5-argument log, no currentTimeMillis.
final class OldChannel: NSObject, BGSWrapperChannel {
    private(set) var logs: [(String?, String?)] = []
    @objc func log(tag: String?, message: String?, level: BugseeLogLevel, source: BGSLogEventSource) {
        logs.append((tag, message))
    }
}

/// Mimics +setWrapper: a different wrapper gets a fresh channel delivered synchronously.
final class FakeRegistrar: WrapperRegistrar {
    private let lock = NSLock()
    private(set) var wrappers: [BugseeWrapper?] = []
    private(set) var channels: [FakeChannel] = []
    func setWrapper(_ wrapper: BugseeWrapper?) {
        lock.lock()
        let same = wrapper != nil && wrappers.last.flatMap({ $0 }) === wrapper
        lock.unlock()
        if same { return }
        lock.lock(); wrappers.append(wrapper); lock.unlock()
        guard let w = wrapper else { return }
        let ch = FakeChannel()
        lock.lock(); channels.append(ch); lock.unlock()
        w.onWrapperChannelAvailable?(ch)
    }
    var lastWrapper: BugseeWrapper? { lock.lock(); defer { lock.unlock() }; return wrappers.last ?? nil }
    var lastChannel: FakeChannel? { lock.lock(); defer { lock.unlock() }; return channels.last }
}

final class FakeDriver: SDKDriver {
    private let lock = NSLock()
    private(set) var launches: [(token: String, options: [String: Any], onMain: Bool)] = []
    private(set) var stops = 0
    var completeStop = true
    var accept = true
    func launch(token: String, options: [String: Any]) -> Bool {
        lock.lock(); launches.append((token, options, Thread.isMainThread)); lock.unlock()
        return accept
    }
    func stop(completion: @escaping () -> Void) {
        lock.lock(); stops += 1; lock.unlock()
        XCTAssertTrue(Thread.isMainThread)
        if completeStop { completion() }
    }

    private(set) var deletes: [(intermediate: Bool, bundles: Bool, onMain: Bool)] = []
    var deleteResult = true
    var completeDelete = true
    /// How many times the SDK calls the completion (a misbehaving SDK may call it twice).
    var deleteCallbacks = 1
    func deleteCollectedData(includingIntermediate: Bool, includingBundles: Bool, completion: @escaping (Bool) -> Void) {
        lock.lock(); deletes.append((includingIntermediate, includingBundles, Thread.isMainThread)); lock.unlock()
        if completeDelete { for _ in 0..<deleteCallbacks { completion(deleteResult) } }
    }
}

final class FakeGeometry: SurfaceGeometrySource {
    var geometries: [String: SurfaceGeometry] = [:]
    var fallback = CGSize(width: 390, height: 844)
    var refreshes = 0
    private(set) var activity: [Bool] = []
    func setActive(_ active: Bool) { activity.append(active) }
    func refresh() { refreshes += 1 }
    func geometry(forSurface surface: String) -> SurfaceGeometry? { geometries[surface] }
    func fallbackDisplaySize(forDisplay display: Int) -> CGSize { fallback }
}

final class FakeBreadcrumbFactory: BreadcrumbFactory {
    private(set) var made: [(timestamp: Double?, category: String, level: Int, message: String, type: String, data: [String: Any]?)] = []
    func make(timestamp: Double?, category: String, level: Int, message: String, type: String, data: [String: Any]?) -> BGSBreadcrumb? {
        made.append((timestamp, category, level, message, type, data))
        return RealBreadcrumbFactory().make(timestamp: timestamp, category: category, level: level, message: message, type: type, data: data)
    }
}

final class FakeCallback: NSObject, BGSDataRequestResultCallback {
    private let lock = NSLock()
    private(set) var results: [String?] = []
    /// Monotonic time of the FIRST delivery, taken inside the callback (not when a waiting thread resumes).
    private var firstAnswerUptime: UInt64?
    let answered = DispatchSemaphore(value: 0)
    @objc func onResult(_ data: String?) {
        let now = DispatchTime.now().uptimeNanoseconds
        lock.lock(); results.append(data); if firstAnswerUptime == nil { firstAnswerUptime = now }; lock.unlock()
        answered.signal()
    }
    var count: Int { lock.lock(); defer { lock.unlock() }; return results.count }
    func deliveredAtUptime() -> UInt64? { lock.lock(); defer { lock.unlock() }; return firstAnswerUptime }
}

/// A fully faked runtime.
struct Rig {
    let registrar = FakeRegistrar()
    let geometry = FakeGeometry()
    let driver = FakeDriver()
    let crumbs = FakeBreadcrumbFactory()
    let state: BridgeState
    let core: BridgeCore

    init(deadline: TimeInterval = WrapperConstants.dataRequestDeadline, stopDeadline: TimeInterval = 10) {
        state = BridgeState(registrar: registrar, rectangleSource: geometry, dataRequests: DataRequestBroker(deadline: deadline))
        core = BridgeCore(state: state, driver: driver, breadcrumbs: crumbs, stopDeadline: stopDeadline)
        state.registry.registerEarly(state: state)
    }

    var channel: FakeChannel { registrar.lastChannel! }

}

func json(_ object: Any) -> String {
    String(data: try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), encoding: .utf8)!
}

func XCTAssertFailure(_ result: BridgeResult, _ code: String, file: StaticString = #filePath, line: UInt = #line) {
    switch result {
    case .success: XCTFail("expected \(code)", file: file, line: line)
    case .failure(let f): XCTAssertEqual(f.code, code, file: file, line: line)
    }
}

func XCTAssertSuccess(_ result: BridgeResult, file: StaticString = #filePath, line: UInt = #line) {
    if case .failure(let f) = result { XCTFail("unexpected failure \(f.code)", file: file, line: line) }
}

extension BridgeCore {
    var getStatusValue: String {
        if case .success(let d) = getStatus() { return d["status"] as? String ?? "?" }
        return "?"
    }
}

/// A registrar whose channel announcement arrives LATER than setWrapper returns.
final class AsyncRegistrar: WrapperRegistrar {
    let queue = DispatchQueue(label: "async-announce")
    var delay: TimeInterval = 0.3
    private(set) var channels: [FakeChannel] = []
    private let lock = NSLock()
    private var last: BugseeWrapper?
    func setWrapper(_ wrapper: BugseeWrapper?) {
        guard let w = wrapper else { return }
        lock.lock(); if last === w { lock.unlock(); return }; last = w; lock.unlock()
        let ch = FakeChannel()
        lock.lock(); channels.append(ch); lock.unlock()
        queue.asyncAfter(deadline: .now() + delay) { w.onWrapperChannelAvailable?(ch) }
    }
}
