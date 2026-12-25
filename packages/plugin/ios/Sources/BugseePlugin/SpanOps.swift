// Performance spans (A40): the four operations behind the bridge methods `startTransaction`, `startChildSpan`, `updateSpan` and
// `finishSpan`. Native owns the spans; JS holds opaque handles. Every operation validates its input (a malformed argument is
// `invalid`), then looks the handle up (`stale` when it is gone: finished, cancelled with its parent, evicted at the limit, or released
// by a stop of the SDK, a page reload or the deallocation of the plugin instance that owns it) and answers a code only. Nothing from an SDK object or a user value is carried out.
//
// The SDK is called on main, in the order the calls arrived, and each operation answers from inside the hop. Spans are reached only
// through their handle: nothing here reads or sets the SDK's per-thread active span.
import Foundation

final class SpanOps {
    /// The longest name, operation, description or attribute text, in UTF-16 units (wrapper policy; the facade checks the same).
    static let textMaxUnits = 1024

    private static let patchFields: Set<String> = ["name", "description", "attributeName", "attributeJson", "status"]

    private let table: SpanHandles
    private let driver: SDKDriver

    init(table: SpanHandles, driver: SDKDriver) {
        self.table = table
        self.driver = driver
    }

    private static func handleArg(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty else { return nil }
        return s
    }

    private static func textArg(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty, s.utf16.count <= textMaxUnits else { return nil }
        return s
    }

    /// 0 to 5 as an integral, non-boolean number.
    static func statusArg(_ value: Any?) -> Int? {
        guard let raw = value, !JSONPayload.isBool(raw), let n = raw as? NSNumber, n.doubleValue.isFinite,
              n.doubleValue == n.doubleValue.rounded(), n.doubleValue >= 0, n.doubleValue <= 5 else { return nil }
        return n.intValue
    }

    private static func attributeValid(_ name: String, _ value: Any) -> Bool {
        guard !name.isEmpty, name.utf16.count <= textMaxUnits else { return false }
        if let s = value as? String { return s.utf16.count <= textMaxUnits }
        return true
    }

    /// The span the handle names, or nil (unknown, or the SDK reports it finished: it is dropped then). Runs on main.
    private func live(_ handle: String) -> SpanHandles.Entry? {
        guard let entry = table.get(handle) else { return nil }
        if entry.span.isFinished { table.remove(handle); return nil }
        return entry
    }

    /// Cancels what is no longer held. Runs on main.
    private static func cancel(_ entries: [SpanHandles.Entry]) {
        for entry in entries where !entry.span.isFinished { entry.span.finish(status: 3) }
    }

    /// A span that is finished the moment it is made is the SDK's no-op span (performance monitoring is off): there is nothing to hold.
    private func admitted(_ span: SpanModel, owner: Int, op: String, child: Bool = false) -> BridgeResult {
        if span.isFinished { return .failure(.unavailable(op)) }
        let added = table.add(span, owner: owner)
        Self.cancel(added.evicted)
        // The instance that asked was deallocated while the start was queued: the span is cancelled, nobody could ever finish it.
        guard let handle = added.handle else { Self.cancel([SpanHandles.Entry(handle: "", span: span, stop: 0, owner: owner)]); return .failure(child ? .stale(op) : .failed(op)) }
        // Cancelling an evicted parent cancels the children still open under it (the span being made may be one of them): their handles go too.
        _ = table.removeFinished()
        if table.get(handle) == nil { return .failure(!child && table.isReleased(owner: owner) ? .failed(op) : .stale(op)) } // a transaction whose owner was deallocated meanwhile answers failed; otherwise stale: a stop or page release in that window, its parent evicted for it, or (a child) its owner deallocated
        var result: [String: Any] = ["handle": handle, "spanId": span.spanId, "traceId": span.traceId]
        if let sampled = span.sampled { result["sampled"] = sampled }
        return .success(result)
    }

    // MARK: start

    func startTransaction(name: Any?, operation: Any?, attributesJson: Any?, owner: Int = 0, completion: @escaping (BridgeResult) -> Void) {
        let op = "startTransaction"
        var attributes: [String: Any]?
        if let raw = attributesJson, !(raw is NSNull) {
            guard let text = raw as? String, let parsed = JSONPayload.scalarObject(text: text),
                  parsed.allSatisfy({ Self.attributeValid($0.key, $0.value) }) else { completion(.failure(.invalid(op))); return }
            attributes = parsed
        }
        guard let n = Self.textArg(name), let o = Self.textArg(operation) else { completion(.failure(.invalid(op))); return }
        let driver = self.driver
        let generation = table.generation
        BridgeCore.onMain { [self] in
            // A page start between the call and this hop already ended the page the call came from: the SDK is not asked.
            guard table.generation == generation else { completion(.failure(.failed(op))); return }
            // The instance that asked was deallocated meanwhile: the SDK is not asked.
            guard !table.isReleased(owner: owner) else { completion(.failure(.failed(op))); return }
            guard let transaction = driver.startTransaction(name: n, operation: o, attributes: attributes) else {
                completion(.failure(.unavailable(op))); return // the SDK gives no span (performance monitoring is off)
            }
            completion(admitted(transaction, owner: owner, op: op))
        }
    }

    func startChild(handle: Any?, operation: Any?, description: Any?, completion: @escaping (BridgeResult) -> Void) {
        let op = "startChildSpan"
        var text: String?
        if let raw = description, !(raw is NSNull) {
            guard let s = raw as? String, s.utf16.count <= Self.textMaxUnits else { completion(.failure(.invalid(op))); return }
            text = s
        }
        guard let id = Self.handleArg(handle), let o = Self.textArg(operation) else { completion(.failure(.invalid(op))); return }
        BridgeCore.onMain { [self] in
            guard let parent = live(id) else { completion(.failure(.stale(op))); return }
            guard let child = parent.span.startChild(operation: o, description: text) else {
                completion(.failure(.unavailable(op))); return
            }
            completion(admitted(child, owner: parent.owner, op: op, child: true))
        }
    }

    // MARK: update

    private struct Patch {
        var name: String?
        var detail: String??
        var attribute: (name: String, value: Any)?
        var status: Int?
    }

    /// Every field is checked before any is applied; nil is `invalid`.
    private static func parsePatch(_ json: Any?) -> Patch? {
        guard let text = json as? String, let dict = try? JSONPayload.object(text), Set(dict.keys).isSubset(of: patchFields) else { return nil }
        var patch = Patch()
        if let raw = dict["name"] {
            guard let name = textArg(raw) else { return nil }
            patch.name = name
        }
        if let raw = dict["description"] {
            if raw is NSNull {
                patch.detail = .some(nil)
            } else if let s = raw as? String, s.utf16.count <= textMaxUnits {
                patch.detail = .some(s)
            } else {
                return nil
            }
        }
        if (dict["attributeName"] != nil) != (dict["attributeJson"] != nil) { return nil }
        if dict["attributeName"] != nil {
            guard let name = dict["attributeName"] as? String, let value = JSONPayload.scalar(text: dict["attributeJson"]),
                  attributeValid(name, value) else { return nil }
            patch.attribute = (name, value)
        }
        if let raw = dict["status"] {
            guard let status = statusArg(raw) else { return nil }
            patch.status = status
        }
        return patch
    }

    func update(handle: Any?, json: Any?, completion: @escaping (BridgeResult) -> Void) {
        let op = "updateSpan"
        guard let id = Self.handleArg(handle), let patch = Self.parsePatch(json) else { completion(.failure(.invalid(op))); return }
        BridgeCore.onMain { [self] in
            guard let entry = live(id) else { completion(.failure(.stale(op))); return }
            // Every field the SDK can take is applied; a setter this SDK build lacks is not faked, and the call says so.
            var lacking = false
            if let name = patch.name { entry.span.setName(name) }
            if let detail = patch.detail, !entry.span.setDescription(detail) { lacking = true }
            if let attribute = patch.attribute { entry.span.setAttribute(attribute.name, value: attribute.value) }
            if let status = patch.status, !entry.span.setStatus(status) { lacking = true }
            completion(lacking ? .failure(.unavailable(op)) : .success([:]))
        }
    }

    // MARK: finish

    /// `status` is nil or NSNull (the SDK's no-argument finish) or an integer 0 to 5.
    func finish(handle: Any?, status: Any?, completion: @escaping (BridgeResult) -> Void) {
        let op = "finishSpan"
        var given: Int?
        if let raw = status, !(raw is NSNull) {
            guard let s = Self.statusArg(raw) else { completion(.failure(.invalid(op))); return }
            given = s
        }
        guard let id = Self.handleArg(handle) else { completion(.failure(.invalid(op))); return }
        BridgeCore.onMain { [self] in
            guard let entry = live(id) else { completion(.failure(.stale(op))); return }
            table.remove(id) // spent whatever the SDK does
            entry.span.finish(status: given)
            _ = table.removeFinished() // a parent's finish cancels the children still open under it: their handles go too
            completion(.success([:]))
        }
    }

    // MARK: release

    /// A page reload: every open span is cancelled and dropped (the SDK is told on main), and a start still queued for main is refused.
    func release() { release(endingPage: true) }

    private func release(endingPage: Bool) {
        let gone = table.removeAll(endingPage: endingPage)
        if !gone.isEmpty { BridgeCore.onMain { Self.cancel(gone) } }
    }

    /// The plugin instance `owner` is deallocated: its open spans (and no one else's) are cancelled on main, and a start of its still queued is refused.
    func releaseOwned(by owner: Int) {
        guard owner != 0 else { return }
        let gone = table.removeOwned(by: owner)
        if !gone.isEmpty { BridgeCore.onMain { Self.cancel(gone) } }
    }

    /// A stop begins; see `SpanHandles.beginStop()`.
    func beginStop() -> Int {
        let stop = table.beginStop()
        release(endingPage: false)
        return stop
    }

    /// A stop answered (also late): drops what the run it ended still holds.
    func releaseAfterStop(_ stop: Int) {
        let gone = table.removeUpTo(stop: stop)
        if !gone.isEmpty { BridgeCore.onMain { Self.cancel(gone) } }
    }
}
