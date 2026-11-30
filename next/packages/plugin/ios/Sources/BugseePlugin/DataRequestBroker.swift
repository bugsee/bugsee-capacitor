// requestData: answer promptly and never block the caller. So this broker:
//   * never blocks the caller and never waits on main or on JS;
//   * answers an unknown type nil on the spot, without involving JS;
//   * emits `dataRequest` {id,type} from its own queue (off main) and starts its own 450 ms
//     deadline at request time; on expiry it answers nil itself and forgets the id;
//   * answers every request exactly once (the id is claimed by whoever removes it first);
//   * a reply for an unknown or expired id is discarded.
import Foundation
import Bugsee.SPI

final class DataRequestBroker {
    static let viewHierarchyType = "vh"

    private struct Pending {
        let callback: BGSDataRequestResultCallback
        let deadline: DispatchWorkItem
    }

    /// Emits to JS. The 450 ms deadline has its OWN queue so a slow emit can never delay it.
    private let queue: DispatchQueue
    private let deadlineQueue = DispatchQueue(label: "com.bugsee.capacitor.datarequest.deadline", qos: .userInitiated)
    private let deadline: TimeInterval
    private let knownTypes: Set<String>
    private let lock = NSLock()
    private var pending: [String: Pending] = [:]
    /// Set by the plugin; nil means JS cannot be reached (answer nil at once).
    private var emitter: ((String, String) -> Void)?
    /// A JS `dataRequest` listener exists (A11); without one the SDK is answered nil at once.
    private var hasListener: (() -> Bool)?

    init(deadline: TimeInterval = WrapperConstants.dataRequestDeadline,
         knownTypes: Set<String> = [DataRequestBroker.viewHierarchyType],
         queue: DispatchQueue = DispatchQueue(label: "com.bugsee.capacitor.datarequest", qos: .userInitiated)) {
        self.deadline = deadline
        self.knownTypes = knownTypes
        self.queue = queue
    }

    func setEmitter(_ emitter: ((String, String) -> Void)?, hasListener: (() -> Bool)? = nil) {
        lock.lock()
        self.emitter = emitter
        self.hasListener = hasListener
        lock.unlock()
    }

    var pendingCount: Int {
        lock.lock(); defer { lock.unlock() }
        return pending.count
    }

    /// Never throws, never blocks.
    func request(type: String, callback: BGSDataRequestResultCallback) {
        guard knownTypes.contains(type) else {
            callback.onResult(nil)
            return
        }
        lock.lock()
        let emit = emitter
        let listening = hasListener
        lock.unlock()
        guard let emit = emit, listening?() ?? true else {
            callback.onResult(nil)
            return
        }

        let id = UUID().uuidString
        let item = DispatchWorkItem { [weak self] in self?.complete(id: id, payload: nil) }
        lock.lock()
        pending[id] = Pending(callback: callback, deadline: item)
        lock.unlock()
        deadlineQueue.asyncAfter(deadline: .now() + deadline, execute: item)
        queue.async { emit(id, type) }
    }

    /// JS answered. false = unknown/expired id (discarded).
    @discardableResult
    func reply(id: String, payload: String?) -> Bool {
        complete(id: id, payload: payload)
    }

    @discardableResult
    private func complete(id: String, payload: String?) -> Bool {
        lock.lock()
        let entry = pending.removeValue(forKey: id)
        lock.unlock()
        guard let entry = entry else { return false }
        entry.deadline.cancel()
        entry.callback.onResult(payload)
        return true
    }
}
