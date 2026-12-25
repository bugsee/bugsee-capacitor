// The SDK's report-handler callbacks (A52): asks JS to run the app's handler on a live report, completes the SDK's callback EXACTLY ONCE and
// never blocks it.
//
// Whatever the path, a handler that cannot be run to its end (it threw or rejected, missed the deadline, JS could not be reached, the SDK does
// not wait for the callback, the page that set it is gone) leaves the report uploaded with its video and attachments removed (`strip`): the
// report is kept with its video and attachments removed, as a best effort (text, attributes, screenshots, logs and events are not touched). With no handler for the phase nothing is run and nothing is changed.
//
// Every edit JS makes holds the delivery's lock while it checks that the delivery is live and applies the change, and the deadline (or JS, or a
// page start) flips `done` under the same lock, so an edit that was reported as applied landed before the SDK's completion ran. The lock covers
// only the report's own setters; the SDK's completion, JS and the scheduler are called outside it.
import Foundation

/// A report the SDK hands to a report handler, behind the plugin's seam (the SDK's contract in production, a fake in tests).
protocol HandlerReport: ReportModel {
    var reportId: String { get }
    /// `bug`, `crash`, `error` or `unknown`.
    var kind: String { get }
    /// Leaves the captured video and every attachment out of the report. false when a step did not hold.
    func strip() -> Bool
}

/// Where the phases outlive the process. Calls are cheap.
protocol ReportHandlerMarker {
    func load() -> Int
    func save(_ phases: Int)
}

struct NoReportHandlerMarker: ReportHandlerMarker {
    func load() -> Int { 0 }
    func save(_ phases: Int) {}
}

/// The app's preferences: one integer under one key, nothing else.
struct DefaultsReportHandlerMarker: ReportHandlerMarker {
    static let key = "com.bugsee.capacitor.reporthandler.phases"
    func load() -> Int { UserDefaults.standard.integer(forKey: Self.key) }
    func save(_ phases: Int) { UserDefaults.standard.set(phases, forKey: Self.key) }
}

/// Which phases the app's JS report handler has, and whether the page that set them is still the current one. The phases are also kept through
/// a marker, so a report made before JS is up (a host that launches the SDK natively) still finds out that a handler existed in the run before
/// and is stripped instead of passed through. A JS `launch()` is followed, after a grace, by clearing them when the page did not call
/// `setReportHandler` in that time: JS had its chance to set the handler, so a handler the app has since removed stops stripping.
final class ReportHandlerState {
    static let before = 1
    static let after = 2

    private let lock = NSLock()
    /// Serialises the marker writes, outside `lock`: the SDK's callback reads the phases under `lock` and must not wait for the preferences.
    /// Two writes cannot interleave, and the later one always carries the newest value.
    private let writeLock = NSLock()
    private let marker: ReportHandlerMarker
    private var value: Int
    /// The page that last called `set`; 0 when none did in this process.
    private var registeredPage = 0
    /// How many times `set` has been called: a later page that set a handler is as good as the one that launched.
    private var sets = 0

    init(marker: ReportHandlerMarker = NoReportHandlerMarker()) {
        self.marker = marker
        self.value = marker.load() & (Self.before | Self.after)
    }

    func set(_ mask: Int, page: Int) {
        lock.lock()
        value = mask
        registeredPage = page
        sets += 1
        lock.unlock()
        writeMarker()
    }

    /// Writes what the phases are now, outside `lock`.
    private func writeMarker() {
        writeLock.lock(); defer { writeLock.unlock() }
        marker.save(phases)
    }

    /// The grace after a JS `launch` has ended: when no page set a handler in that time (neither the page that launched, as before the launch or
    /// since, nor a page it was reloaded into), none is wanted: the app has since removed it. Until then the phases of the run before stay, so a
    /// report made while the page is still setting its handler is stripped. `setsAtLaunch` is `setCount` when the launch was made.
    func clearUnless(page: Int, setsAtLaunch: Int) {
        lock.lock()
        guard registeredPage != page && sets == setsAtLaunch && value != 0 else { lock.unlock(); return }
        value = 0
        lock.unlock()
        writeMarker()
    }

    var setCount: Int { lock.lock(); defer { lock.unlock() }; return sets }

    var phases: Int { lock.lock(); defer { lock.unlock() }; return value }

    /// Whether the handler was set by the page that is current now.
    func registeredOn(page: Int) -> Bool { lock.lock(); defer { lock.unlock() }; return registeredPage != 0 && registeredPage == page }
}

final class ReportHandlerPipeline {
    /// The SDK waits 30 s for each callback; native answers 10 s earlier.
    static let liveDeadline: TimeInterval = 20
    static let maxPending = 16
    /// Under this a round trip to JS cannot reliably fit: the handler is not asked.
    static let minUsefulWindow: TimeInterval = 1
    /// How many reports whose before phase failed are remembered, so the after phase strips again without asking.
    static let failedMemory = 64
    static let handlePrefix = "rh-"
    /// The SDK runs its callbacks one at a time and counts the time a callback waits in the line against that callback's own bound, so a delivery
    /// that follows another straight away has less of the window than a fresh one. Deliveries closer together than this are one run of the line.
    static let chainGap: TimeInterval = 2
    /// A run of the line whose last delivery was answered in time is counted for at most this long: a longer burst of back-to-back deliveries starts
    /// a new run, so a late report of a burst is not left under the minimum window for time it did not spend waiting. A run whose last delivery
    /// failed (the deadline, a page start) is not cut: the next one really did wait behind a hung one.
    static let maxChain: TimeInterval = 10
    /// How long after a JS `launch` the page has to call `setReportHandler` before a handler kept from the run before is dropped.
    static let launchGrace: TimeInterval = 10

    /// Sends the event to JS; false when nobody listens.
    typealias Emitter = (_ handle: String, _ phase: String, _ reportId: String, _ type: String, _ deadlineMs: Int) -> Bool

    private final class Handle {
        let id: String
        let reportId: String
        let report: HandlerReport
        let completion: () -> Void
        /// Guards `done` and `cancel`; whoever flips `done` runs the completion (after releasing it).
        let lock = NSLock()
        var done = false
        var cancel: (() -> Void)?

        init(id: String, reportId: String, report: HandlerReport, completion: @escaping () -> Void) {
            self.id = id; self.reportId = reportId; self.report = report; self.completion = completion
        }
    }

    let state: ReportHandlerState
    private let page: () -> Int
    private let scheduler: CreatedReports.Scheduler
    private let lock = NSLock()
    private var emitter: Emitter?
    private var handles: [String: Handle] = [:]
    private var counter = 0
    private var failed: [String] = []
    /// Seconds on a monotonic clock; a seam for tests.
    var clock: () -> TimeInterval = { TimeInterval(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000 }
    private var chainStart: TimeInterval = 0
    private var lastEnd: TimeInterval?
    private var lastReportId = ""
    private var lastFailed = false

    init(state: ReportHandlerState, page: @escaping () -> Int, scheduler: @escaping CreatedReports.Scheduler = CreatedReports.realScheduler) {
        self.state = state
        self.page = page
        self.scheduler = scheduler
    }

    func setEmitter(_ emitter: Emitter?) { lock.lock(); self.emitter = emitter; lock.unlock() }

    // MARK: what the bridge methods call

    /// `setReportHandler`: the phases of the handler on the current page.
    func setPhases(before: Bool, after: Bool) {
        state.set((before ? ReportHandlerState.before : 0) | (after ? ReportHandlerState.after : 0), page: page())
    }

    /// A JS `launch`: the page has `launchGrace` to set its handler; a handler kept from the run before is dropped after that when it did not.
    /// Until then reports are stripped (a recovered report made at launch is the one this protects).
    func jsLaunch() {
        let launchPage = page()
        let state = self.state
        let setsAtLaunch = state.setCount
        _ = scheduler(Self.launchGrace) { state.clearUnless(page: launchPage, setsAtLaunch: setsAtLaunch) }
    }

    /// `completeReportHandler`: JS is done. A handle that is gone (the deadline passed) is ignored.
    func complete(handle id: String, failed: Bool) {
        lock.lock(); let handle = handles[id]; lock.unlock()
        if let handle = handle { finish(handle, failed: failed) }
    }

    /// A page start or renderer loss: the old page's JS can no longer answer, so every delivery in flight ends as a failed one.
    func pageStarted() {
        lock.lock(); let all = Array(handles.values); lock.unlock()
        for handle in all { finish(handle, failed: true) }
    }

    static func isHandle(_ id: String) -> Bool { id.hasPrefix(handlePrefix) }

    /// Runs `work` on the live report of `id` under its lock; nil when the handle is not live.
    func apply<T>(_ id: String, _ work: (ReportModel) -> T) -> T? {
        lock.lock(); let handle = handles[id]; lock.unlock()
        guard let live = handle else { return nil }
        live.lock.lock(); defer { live.lock.unlock() }
        if live.done { return nil }
        return work(live.report)
    }

    func isLive(_ id: String) -> Bool {
        lock.lock(); let handle = handles[id]; lock.unlock()
        guard let live = handle else { return false }
        live.lock.lock(); defer { live.lock.unlock() }
        return !live.done
    }

    var pendingCount: Int { lock.lock(); defer { lock.unlock() }; return handles.count }

    // MARK: the SDK's callback

    /// The SDK's entry point: returns promptly and arranges for `completion` to run exactly once.
    ///
    /// - Parameter awaited: whether the SDK waits for the completion on this call (`Bugsee.reportHandlerCompletionAwaited`, read inside the
    ///   callback): a report recovered on the next launch does not, so JS is not asked there.
    func dispatch(after: Bool, report: HandlerReport, isTerminating: Bool, awaited: Bool, completion: @escaping () -> Void) {
        let once = Once()
        let guarded: () -> Void = { if once.claim() { completion() } }
        let wanted = after ? ReportHandlerState.after : ReportHandlerState.before
        // Nothing is read from the report while no handler is set: the report is the SDK's, and untouched.
        if state.phases == 0 && !hasMemory { guarded(); return }
        let reportId = report.reportId
        if remembered(reportId) {
            // A report that was stripped stays stripped through its other phase, whether or not that phase has a handler.
            _ = report.strip()
            guarded()
            return
        }
        if state.phases & wanted == 0 { guarded(); return }   // no handler for this phase: pass through
        let admittedPage = page()   // read before the registration is checked: a page start after this is seen below
        if isTerminating || !awaited || !state.registeredOn(page: admittedPage) {
            stripAndRemember(report, reportId)
            guarded()
            return
        }
        lock.lock()
        let full = handles.count >= Self.maxPending
        let send = emitter
        let now = clock()
        // The after phase of the report whose delivery just ended did not exist yet while that one ran, so it cannot have waited behind it.
        let ownAfter = after && !reportId.isEmpty && reportId == lastReportId && lastEnd != nil
        if handles.isEmpty, ownAfter || (!lastFailed && now - chainStart >= Self.maxChain) || (lastEnd.map({ now - $0 >= Self.chainGap }) ?? true) { chainStart = now }
        let window = Self.liveDeadline - (now - chainStart)
        counter += 1
        let id = Self.handlePrefix + String(counter)
        lock.unlock()
        // Under a second a round trip to JS cannot reliably fit: the handler is not asked.
        guard !full, window >= Self.minUsefulWindow, let emit = send else {
            stripAndRemember(report, reportId)
            guarded()
            return
        }
        let handle = Handle(id: id, reportId: reportId, report: report, completion: guarded)
        lock.lock(); handles[id] = handle; lock.unlock()
        if page() != admittedPage {
            // The page started between the check and the publication: the sweep of that page start may have missed this handle. The bump
            // precedes the sweep, so either the sweep saw the handle or this does see the bump.
            finish(handle, failed: true)
            return
        }
        let cancel = scheduler(window) { [weak self] in self?.finish(handle, failed: true) }
        handle.lock.lock()
        let ended = handle.done
        if !ended { handle.cancel = cancel }
        handle.lock.unlock()
        if ended { cancel(); return }   // the deadline (or a page start) already ended it
        if !emit(id, after ? "after" : "before", reportId, report.kind, Int(window * 1000)) {
            finish(handle, failed: true)
        }
    }

    /// Ends a delivery once. `failed` strips the report first, under the lock, so no edit can follow the strip.
    private func finish(_ handle: Handle, failed isFailure: Bool) {
        handle.lock.lock()
        if handle.done { handle.lock.unlock(); return }
        handle.done = true
        if isFailure { _ = handle.report.strip() }
        let cancel = handle.cancel
        handle.cancel = nil
        handle.lock.unlock()
        lock.lock()
        if handles[handle.id] === handle { handles[handle.id] = nil }
        lock.unlock()
        cancel?()
        if isFailure { remember(handle.reportId) }
        lock.lock(); lastEnd = clock(); lastReportId = handle.reportId; lastFailed = isFailure; lock.unlock()
        handle.completion()
    }

    /// A report that is stripped without being asked about is remembered too: its after phase is not offered to JS either.
    private func stripAndRemember(_ report: HandlerReport, _ reportId: String) {
        _ = report.strip()
        remember(reportId)
    }

    private var hasMemory: Bool { lock.lock(); defer { lock.unlock() }; return !failed.isEmpty }

    private func remembered(_ reportId: String) -> Bool {
        if reportId.isEmpty { return false }
        lock.lock(); defer { lock.unlock() }
        return failed.contains(reportId)
    }

    private func remember(_ reportId: String) {
        if reportId.isEmpty { return }
        lock.lock(); defer { lock.unlock() }
        failed.removeAll { $0 == reportId }
        failed.append(reportId)
        if failed.count > Self.failedMemory { failed.removeFirst(failed.count - Self.failedMemory) }
    }
}
