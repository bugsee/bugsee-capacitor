// The one created report (A37) this process may hold, under an opaque handle, with a deadline on every stage so nothing the app forgot
// is kept for good.
//
// States: idle; RESERVED (the SDK was asked, its completion has not answered: bounded by the create timeout); HELD (handed to JS:
// bounded by the time to live). A second request while one is reserved or held is refused, so a forgotten report cannot be joined by
// another. The SDK has no way to cancel a created report, so the rate limit bounds how many can be started.
//
// Every reservation carries a STAMP and every answer must present it, so an SDK completion that arrives after its reservation timed out
// (or was released by a stop or a page start) can neither take the slot of a newer reservation nor publish its report. Handles are `cr-<n>`, numbered
// from 1 for the life of the process, never reused. The scheduler is the caller's; the callbacks run outside the lock.
import Foundation

/// What the plugin needs of a created report. The SDK's report is wrapped by `RealReport`; tests use a fake.
protocol ReportModel: AnyObject {
    var summary: String? { get }
    var reportDescription: String? { get }
    /// The SDK's integer (iOS 0 means unset).
    var severity: Int { get }
    var labels: [String] { get }
    var attributes: [String: Any] { get }
    var attachmentNames: [String] { get }
    var videoIncluded: Bool { get }
    /// Whether `other` stands for the same SDK report (the SDK may answer twice with one report; each answer is wrapped anew).
    func isSame(as other: ReportModel) -> Bool
    func setSummary(_ value: String?)
    func setDescription(_ value: String?)
    func setSeverity(_ value: Int)
    func setLabels(_ value: [String])
    func setVideoIncluded(_ value: Bool)
    func setAttribute(_ name: String, value: Any)
    func clearAttribute(_ name: String)
    func clearAllAttributes()
    /// false = the SDK declined the attachment.
    func addAttachment(name: String, data: Data) -> Bool
    func clearAllAttachments()
}

final class CreatedReports {
    enum Reservation: Equatable {
        case stamp(Int)
        case busy
        case rateLimited
    }

    /// Runs `task` once after `delay` seconds; the returned closure cancels it.
    typealias Scheduler = (_ delay: TimeInterval, _ task: @escaping () -> Void) -> () -> Void

    static let rateLimit = 6
    static let rateWindowMs: Int64 = 60_000

    static let realScheduler: Scheduler = { delay, task in
        let item = DispatchWorkItem(block: task)
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + delay, execute: item)
        return { item.cancel() }
    }

    /// Milliseconds on a monotonic clock; a seam for tests.
    var clock: () -> Int64 = { Int64(DispatchTime.now().uptimeNanoseconds / 1_000_000) }

    private let lock = NSLock()
    private var recent: [Int64] = []
    private var creating = false
    private var currentStamp = 0
    private var nextStamp = 1
    private var report: ReportModel?
    private var handle: String?
    private var next = 1
    private var cancelTimer: (() -> Void)?
    /// What answers the caller of the reservation in progress when nothing else will.
    private var abandon: (() -> Void)?
    /// How many stops have begun; a reservation remembers the count it was made under.
    private var stopSeq = 0
    private var reservedUnderStop = 0
    /// The plugin instance that asked for the reservation or holds the report (0 = none, as in the unit tests of the registry).
    private var owner = 0

    /// `onTimeout` runs (outside the lock) when the SDK has not answered within `createTimeout`; the reservation is then released.
    func reserve(owner by: Int = 0, scheduler: Scheduler, createTimeout: TimeInterval, onTimeout: @escaping () -> Void) -> Reservation {
        lock.lock(); defer { lock.unlock() }
        if creating || report != nil { return .busy }
        let now = clock()
        recent.removeAll { now - $0 >= Self.rateWindowMs }
        if recent.count >= Self.rateLimit { return .rateLimited }
        recent.append(now)
        creating = true
        let stamp = nextStamp
        nextStamp = nextStamp == Int.max ? 1 : nextStamp + 1
        currentStamp = stamp
        abandon = onTimeout
        reservedUnderStop = stopSeq
        owner = by
        cancelTimer = scheduler(createTimeout) { [weak self] in
            guard let self = self else { return }
            self.lock.lock()
            let timedOut = self.creating && self.currentStamp == stamp
            if timedOut {
                self.creating = false
                self.currentStamp = 0
                self.cancelTimer = nil
                self.abandon = nil
            }
            self.lock.unlock()
            if timedOut { onTimeout() }
        }
        return .stamp(stamp)
    }

    /// Ends the reservation `stamp` names. A report gets `cr-<n>` and is held for `ttl` seconds; nil frees the slot. A stamp that is not
    /// the current one (timed out, released, or a second answer) changes nothing and returns nil: the caller then discards `report`.
    func fulfil(stamp: Int, report created: ReportModel?, ttl: TimeInterval, scheduler: Scheduler,
                expired: @escaping (ReportModel) -> Void) -> String? {
        lock.lock(); defer { lock.unlock() }
        guard creating, stamp != 0, stamp == currentStamp else { return nil }
        cancelTimerLocked()
        creating = false
        currentStamp = 0
        abandon = nil
        guard let created = created else { return nil }
        let minted = "cr-\(next)"
        next += 1
        handle = minted
        report = created
        cancelTimer = scheduler(ttl) { [weak self] in
            if let gone = self?.take(minted) { expired(gone) }
        }
        return minted
    }

    /// Whether `stamp` still names the open reservation (not timed out, released or answered).
    func isCurrent(stamp: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return creating && stamp != 0 && stamp == currentStamp
    }

    /// The held report the handle names, or nil (unknown, expired, taken, released).
    func get(_ id: String?) -> ReportModel? {
        lock.lock(); defer { lock.unlock() }
        return getLocked(id)
    }

    /// Removes the report and frees the slot. An unknown handle removes nothing.
    func take(_ id: String?) -> ReportModel? {
        lock.lock(); defer { lock.unlock() }
        guard let held = getLocked(id) else { return nil }
        cancelTimerLocked()
        report = nil
        handle = nil
        return held
    }

    /// Drops what is reserved or held (a stop of the SDK, a page reload); every stamp issued so far fails `fulfil`. A reservation still
    /// waiting for the SDK is answered at once (its timeout action runs, outside the lock) because its deadline is cancelled with it and
    /// the SDK may never answer. Returns the held report.
    func release() -> ReportModel? {
        release(upToStop: Int.max)
    }

    /// A stop begins: what is reserved or held now belongs to a run that is ending. Returns the number to hand to `release(upToStop:)`
    /// when the stop answers.
    func beginStop() -> Int {
        lock.lock(); defer { lock.unlock() }
        stopSeq = stopSeq == Int.max ? 1 : stopSeq + 1
        return stopSeq
    }

    /// Like `release()`, but a reservation or report made after a later stop began belongs to a newer run and is left alone: a stop's
    /// late answer cannot end the next run's report.
    func release(upToStop: Int) -> ReportModel? {
        release(upToStop: upToStop, owner: nil)
    }

    /// The plugin instance `by` is gone: drops what it reserved or holds, and nothing another instance (or the page that replaced it)
    /// made. Returns the held report.
    func release(owner by: Int) -> ReportModel? {
        release(upToStop: Int.max, owner: by)
    }

    private func release(upToStop: Int, owner by: Int?) -> ReportModel? {
        lock.lock()
        if (creating || report != nil) && reservedUnderStop > upToStop { lock.unlock(); return nil }
        if let by = by, !(creating || report != nil) || owner != by { lock.unlock(); return nil }
        cancelTimerLocked()
        let held = report
        let answer = creating ? abandon : nil
        creating = false
        currentStamp = 0
        abandon = nil
        report = nil
        handle = nil
        lock.unlock()
        answer?()
        return held
    }

    private func getLocked(_ id: String?) -> ReportModel? {
        guard let held = report, let id = id, id == handle else { return nil }
        return held
    }

    private func cancelTimerLocked() {
        let cancel = cancelTimer
        cancelTimer = nil
        cancel?()
    }
}
