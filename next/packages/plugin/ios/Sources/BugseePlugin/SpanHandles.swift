// The open spans (A40) this process holds, under opaque handles `sp-<n>`, numbered from 1 for the life of the process and never reused.
// The table is bounded: adding a span at the limit evicts the oldest one, so a span the app forgot to finish cannot pile up. A pure
// table: it never calls into a span, it hands back the entries it removed and the caller finishes them.
//
// Each entry remembers the number of stops that had begun when it was added (a stop's late answer cannot end the next run's spans).
import Foundation

/// What the plugin needs of a span. The SDK's span is wrapped by `RealSpan`; tests use a fake.
protocol SpanModel: AnyObject {
    var spanId: String { get }
    var traceId: String { get }
    var isFinished: Bool { get }
    /// Non-nil only for a transaction.
    var sampled: Bool? { get }
    func setName(_ value: String)
    /// false = the SDK lacks the setter and nothing was set.
    func setDescription(_ value: String?) -> Bool
    func setAttribute(_ name: String, value: Any)
    /// 0 to 5, the SDK's order.
    /// false = the SDK lacks the setter and nothing was set.
    func setStatus(_ status: Int) -> Bool
    /// nil = the SDK gave no span.
    func startChild(operation: String, description: String?) -> SpanModel?
    /// nil = the SDK's no-argument finish.
    func finish(status: Int?)
}

final class SpanHandles {
    /// At most this many spans are open at a time (wrapper policy); the oldest is evicted for the next.
    static let maxLive = 128

    struct Entry {
        let handle: String
        let span: SpanModel
        let stop: Int
        /// The plugin instance whose deallocation cancels the span (0 = none); a child has its parent's.
        let owner: Int
    }

    private let lock = NSLock()
    private var order: [String] = []
    private var byHandle: [String: Entry] = [:]
    private var next = 1
    private var stopSeq = 0
    private var epoch = 0
    private var evictionCount = 0
    /// Owners (plugin instances) that were deallocated: a start still in flight for one adds nothing. Tokens are never reused, so the set only grows by one int per such instance.
    private var releasedOwners = Set<Int>()

    /// Holds `span`; the entries evicted to make room come back (oldest first) for the caller to cancel.
    /// A nil handle means the owner was deallocated meanwhile: nothing was added.
    func add(_ span: SpanModel, owner: Int = 0) -> (handle: String?, evicted: [Entry]) {
        lock.lock(); defer { lock.unlock() }
        if owner != 0 && releasedOwners.contains(owner) { return (nil, []) }
        var evicted: [Entry] = []
        while order.count >= Self.maxLive {
            let oldest = order.removeFirst()
            if let entry = byHandle.removeValue(forKey: oldest) { evicted.append(entry); evictionCount += 1 }
        }
        let handle = "sp-\(next)"
        next += 1
        order.append(handle)
        byHandle[handle] = Entry(handle: handle, span: span, stop: stopSeq, owner: owner)
        return (handle, evicted)
    }

    /// Whether `owner` was deallocated (a start for it adds nothing).
    func isReleased(owner: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return owner != 0 && releasedOwners.contains(owner)
    }

    /// How many spans were evicted at the limit over the life of the process (a count only: the iOS plugin writes no log lines, see the raw-message scanner).
    var evictions: Int {
        lock.lock(); defer { lock.unlock() }
        return evictionCount
    }

    func get(_ handle: String?) -> Entry? {
        lock.lock(); defer { lock.unlock() }
        return handle.flatMap { byHandle[$0] }
    }

    @discardableResult
    func remove(_ handle: String?) -> Entry? {
        lock.lock(); defer { lock.unlock() }
        guard let handle = handle, let entry = byHandle.removeValue(forKey: handle) else { return nil }
        order.removeAll { $0 == handle }
        return entry
    }

    /// Removes every entry the SDK reports finished (a parent's finish cancels its open children); returns them.
    func removeFinished() -> [Entry] {
        lock.lock(); defer { lock.unlock() }
        return removeLocked { $0.span.isFinished }
    }

    /// How many pages have started: a start that was queued before a page start must not add its span after it. (A stop does not bump it:
    /// a span started while a stop is running is released when the stop answers, through the stop number.)
    var generation: Int {
        lock.lock(); defer { lock.unlock() }
        return epoch
    }

    func removeAll(endingPage: Bool) -> [Entry] {
        lock.lock(); defer { lock.unlock() }
        if endingPage { epoch += 1 }
        return removeLocked { _ in true }
    }

    /// The plugin instance `owner` is deallocated: its spans (and no one else's) are removed, and it can add no more.
    func removeOwned(by owner: Int) -> [Entry] {
        guard owner != 0 else { return [] }
        lock.lock(); defer { lock.unlock() }
        releasedOwners.insert(owner)
        return removeLocked { $0.owner == owner }
    }

    /// A stop begins: what is held now belongs to a run that is ending. Returns the number to hand to `removeUpTo` when the stop answers.
    func beginStop() -> Int {
        lock.lock(); defer { lock.unlock() }
        stopSeq = stopSeq == Int.max ? 1 : stopSeq + 1
        return stopSeq
    }

    /// Removes what was added under stop `upToStop` or an earlier one; a span added after a later stop began is left alone.
    func removeUpTo(stop upToStop: Int) -> [Entry] {
        lock.lock(); defer { lock.unlock() }
        return removeLocked { $0.stop <= upToStop }
    }

    var count: Int {
        lock.lock(); defer { lock.unlock() }
        return order.count
    }

    private func removeLocked(_ matches: (Entry) -> Bool) -> [Entry] {
        var gone: [Entry] = []
        for handle in order {
            if let entry = byHandle[handle], matches(entry) { gone.append(entry) }
        }
        for entry in gone { byHandle.removeValue(forKey: entry.handle) }
        let handles = Set(gone.map { $0.handle })
        order.removeAll { handles.contains($0) }
        return gone
    }
}
