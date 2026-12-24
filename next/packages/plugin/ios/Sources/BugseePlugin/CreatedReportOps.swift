// Created reports (A37): the six operations behind the bridge methods `createReport`, `readReport`, `updateReport`, `addAttachment`,
// `uploadReport` and `discardReport`. Native owns the report; JS holds an opaque handle. Every operation validates its input (a
// malformed argument is `invalid`), then looks the handle up (`stale` when it is gone: uploaded, discarded, expired, or released by a
// stop of the SDK or a page reload) and answers a code only. Nothing from an SDK object, a path or a user value is carried out.
//
// Operations on the held report run one at a time under `lock`, and the discard of an expired or released report takes the same lock,
// so a discard never races an attachment being added.
import Foundation

final class CreatedReportOps {
    static let ttlMinMs: Int64 = 1000
    static let ttlMaxMs: Int64 = 3_600_000
    /// How long the SDK may take to answer `createReport`; nothing guarantees that its completion arrives.
    static let createTimeout: TimeInterval = 45
    /// How long the SDK may take to say it took an uploaded report.
    static let uploadTimeout: TimeInterval = 45
    static let maxAttachments = 5
    static let maxAttachmentBytes = 3 * 1024 * 1024
    static let attachmentNameMaxUnits = 255
    private static let maxPathUnits = 4096

    private let registry: CreatedReports
    private let driver: SDKDriver
    private let scheduler: CreatedReports.Scheduler
    private let lock = NSLock()
    /// A52: the live reports of report-handler deliveries (`rh-` handles), which take read, update and add-attachment and nothing else.
    private let handlers: ReportHandlerPipeline?

    init(registry: CreatedReports, driver: SDKDriver, scheduler: @escaping CreatedReports.Scheduler = CreatedReports.realScheduler,
         handlers: ReportHandlerPipeline? = nil) {
        self.handlers = handlers
        self.registry = registry
        self.driver = driver
        self.scheduler = scheduler
    }

    private static func handleArg(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty else { return nil }
        return s
    }

    /// Runs `work` on the report a handle names (a created report, or the live report of a handler delivery); nil when it is gone.
    private func withReport<T>(_ id: String, _ work: (ReportModel) -> T) -> T? {
        if ReportHandlerPipeline.isHandle(id) { return handlers?.apply(id, work) }
        guard let report = registry.get(id) else { return nil }
        return work(report)
    }

    private func exists(_ id: String) -> Bool {
        if ReportHandlerPipeline.isHandle(id) { return handlers?.isLive(id) ?? false }
        return registry.get(id) != nil
    }

    // MARK: create

    /// Validates, then asks the SDK on main; `completion` runs once.
    func create(owner: Int = 0, timeToLiveMs: Any?, completion: @escaping (BridgeResult) -> Void) {
        let op = "createReport"
        guard let raw = timeToLiveMs, !JSONPayload.isBool(raw), let number = raw as? NSNumber,
              number.doubleValue.isFinite, number.doubleValue == number.doubleValue.rounded(),
              number.doubleValue >= Double(Self.ttlMinMs), number.doubleValue <= Double(Self.ttlMaxMs) else {
            completion(.failure(.invalid(op))); return
        }
        let ttl = TimeInterval(number.doubleValue / 1000)
        let once = Once()
        let registry = self.registry
        let scheduler = self.scheduler
        let reservation = registry.reserve(owner: owner, scheduler: scheduler, createTimeout: Self.createTimeout) {
            // The SDK did not answer; its late answer is refused and discarded.
            if once.claim() { completion(.failure(.failed(op))) }
        }
        guard case .stamp(let stamp) = reservation else {
            completion(.failure(.unavailable(op))); return
        }
        let driver = self.driver
        let seen = SeenReport()
        BridgeCore.onMain {
            // A stop or a page start between the reservation and this hop already answered the caller: the SDK is not asked.
            guard registry.isCurrent(stamp: stamp) else { return }
            driver.createReport { [weak self] created in
                guard let self = self else { return }
                if let created = created, seen.isRepeat(created) { return }   // answered twice with one report: the first answer decided its fate
                let handle = registry.fulfil(stamp: stamp, report: created, ttl: ttl, scheduler: scheduler) { [weak self] gone in
                    self?.discardNow(gone)
                }
                // Refused (timed out, or released): nobody will use it.
                if handle == nil, let created = created { self.discardLater(created) }
                if once.claim() {
                    if let handle = handle { completion(.success(["handle": handle])) } else { completion(.failure(.failed(op))) }
                } else if let handle = handle {
                    // The caller was told it failed: release what was just registered.
                    if let late = registry.take(handle) { self.discardLater(late) }
                }
            }
        }
    }

    // MARK: read

    func read(handle: Any?) -> BridgeResult {
        let op = "readReport"
        guard let id = Self.handleArg(handle) else { return .failure(.invalid(op)) }
        lock.lock(); defer { lock.unlock() }
        guard let text = withReport(id, { Self.snapshotJSON($0) }) else { return .failure(.stale(op)) }
        guard let json = text else { return .failure(.failed(op)) }
        return .success(["json": json])
    }

    /// The JSON text of the report's fields (A37). `severity` is the SDK's integer (0 = unset on iOS).
    static func snapshotJSON(_ report: ReportModel) -> String? {
        var attributes: [String: Any] = [:]
        for (key, value) in report.attributes {
            if let s = value as? String { attributes[key] = s; continue }
            guard let n = value as? NSNumber else { continue }
            if JSONPayload.isBool(n) || n.doubleValue.isFinite { attributes[key] = n }
        }
        let object: [String: Any] = [
            "summary": report.summary ?? NSNull(),
            "description": report.reportDescription ?? NSNull(),
            "severity": report.severity,
            "labels": report.labels,
            "attributes": attributes,
            "attachmentNames": report.attachmentNames,
            "videoIncluded": report.videoIncluded,
        ]
        // JSONSerialization raises an Objective-C exception for what is not valid JSON: validity is established first.
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    // MARK: update

    private struct Patch {
        var summary: String??
        var detail: String??
        var severity: Int?
        var labels: [String]?
        var videoIncluded: Bool?
        var attribute: (name: String, value: Any)?
        var removeAttribute: String?
        var clearAttributes = false
    }

    private static let patchFields: Set<String> = ["summary", "description", "severity", "labels", "videoIncluded", "attributeName",
                                                   "attributeJson", "removeAttribute", "clearAttributes"]

    /// Every field is checked before any is applied; nil is `invalid`.
    private static func parsePatch(_ json: Any?) -> Patch? {
        guard let text = json as? String, let dict = try? JSONPayload.object(text), Set(dict.keys).isSubset(of: patchFields) else { return nil }
        var patch = Patch()
        for key in ["summary", "description"] {
            guard let raw = dict[key] else { continue }
            let value: String?
            if raw is NSNull { value = nil } else if let s = raw as? String { value = s } else { return nil }
            if key == "summary" { patch.summary = .some(value) } else { patch.detail = .some(value) }
        }
        if dict["severity"] != nil {
            guard let level = JSONPayload.integer(dict, "severity"), level >= 1, level <= 5 else { return nil }
            patch.severity = Int(level)
        }
        if let raw = dict["labels"] {
            guard let list = raw as? [Any] else { return nil }
            var labels: [String] = []
            for item in list {
                guard let s = item as? String else { return nil }
                labels.append(s)
            }
            patch.labels = labels
        }
        if dict["videoIncluded"] != nil {
            guard let flag = JSONPayload.bool(dict, "videoIncluded") else { return nil }
            patch.videoIncluded = flag
        }
        if (dict["attributeName"] != nil) != (dict["attributeJson"] != nil) { return nil }
        if dict["attributeName"] != nil {
            guard let name = dict["attributeName"] as? String, !name.isEmpty, let value = JSONPayload.scalar(text: dict["attributeJson"]) else { return nil }
            patch.attribute = (name, value)
        }
        if let raw = dict["removeAttribute"] {
            guard let name = raw as? String, !name.isEmpty else { return nil }
            patch.removeAttribute = name
        }
        if dict["clearAttributes"] != nil {
            guard JSONPayload.bool(dict, "clearAttributes") == true else { return nil }
            patch.clearAttributes = true
        }
        return patch
    }

    func update(handle: Any?, json: Any?) -> BridgeResult {
        let op = "updateReport"
        guard let id = Self.handleArg(handle), let patch = Self.parsePatch(json) else { return .failure(.invalid(op)) }
        lock.lock(); defer { lock.unlock() }
        let applied: Void? = withReport(id) { report in
            if let summary = patch.summary { report.setSummary(summary) }
            if let detail = patch.detail { report.setDescription(detail) }
            if let severity = patch.severity { report.setSeverity(severity) }
            if let labels = patch.labels { report.setLabels(labels) }
            if let video = patch.videoIncluded { report.setVideoIncluded(video) }
            if patch.clearAttributes { report.clearAllAttributes() }
            if let attribute = patch.attribute { report.setAttribute(attribute.name, value: attribute.value) }
            if let name = patch.removeAttribute { report.clearAttribute(name) }
        }
        return applied == nil ? .failure(.stale(op)) : .success([:])
    }

    // MARK: attachments

    private static func absentOrText(_ value: Any?) -> Bool {
        value == nil || value is NSNull || value is String
    }

    private static func validName(_ value: Any?) -> Bool {
        guard let s = value as? String, !s.isEmpty, s.utf16.count <= attachmentNameMaxUnits else { return false }
        return !s.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7f }
    }

    /// `name`: 1 to 255 units, no control character. `data` (base64) or `path` (absolute): exactly one is a string, the other null.
    func addAttachment(handle: Any?, name: Any?, data: Any?, path: Any?) -> BridgeResult {
        let op = "addAttachment"
        guard let id = Self.handleArg(handle), Self.validName(name), let name = name as? String,
              Self.absentOrText(data), Self.absentOrText(path), (data is String) != (path is String) else { return .failure(.invalid(op)) }
        var bytes: Data?
        if let text = data as? String {
            guard let decoded = Self.decodeBase64(text) else { return .failure(.invalid(op)) }
            bytes = decoded
        } else if let file = path as? String {
            guard Self.validPath(file) else { return .failure(.invalid(op)) }
        }
        if !exists(id) { return .failure(.stale(op)) }
        // The file is read before the lock is taken, so that an expiry, a discard or an upload waiting for running operations never waits behind file I/O. It is opened without blocking and must be a regular file, so a pipe swapped in for it is refused.
        let payload: Data
        if let bytes = bytes {
            payload = bytes
        } else {
            switch Self.boundedRead(path: (path as? String) ?? "") {
            case .data(let read): payload = read
            case .invalid: return .failure(.invalid(op))
            case .failed: return .failure(.failed(op))
            }
        }
        lock.lock(); defer { lock.unlock() }
        let result: BridgeResult? = withReport(id) { report in
            if report.attachmentNames.count >= Self.maxAttachments { return .failure(.invalid(op)) }
            return report.addAttachment(name: name, data: payload) ? .success([:]) : .failure(.failed(op))
        }
        return result ?? .failure(.stale(op))
    }

    private static func validPath(_ path: String) -> Bool {
        path.hasPrefix("/") && path.utf16.count <= maxPathUnits && !path.contains("\u{0}")
    }

    /// The same split on both platforms: a path that does not name a readable file is the caller's mistake; anything else is a failure.
    static func reasonForErrno(_ code: Int32) -> ReadOutcome {
        switch code {
        case EPERM, ENOENT, ENXIO, EACCES, ENOTDIR, EISDIR, ENAMETOOLONG, ELOOP: return .invalid
        default: return .failed
        }
    }

    enum ReadOutcome {
        case data(Data)
        case invalid
        case failed
    }

    /// A14: the 3 MB limit holds for the bytes that are attached, not for a size read earlier. The file is read with a bound of
    /// 3 MB + 1 byte into memory the report then owns, so a file that grows between a check and the read cannot exceed the limit and
    /// later changes to the file change nothing. A file that is missing, not a regular file, unreadable or too large is `invalid`; a
    /// read that fails is `failed`.
    static func boundedRead(path: String) -> ReadOutcome {
        // The path is opened as given (the kernel follows symlinks; no text tidying, so `f/` and `missing/../f` fail as they do on Android).
        // Opened without blocking and checked on the descriptor, so a path swapped for a pipe after a look cannot stall the read.
        let fd = open(path, O_RDONLY | O_NONBLOCK)
        if fd < 0 { return reasonForErrno(errno) }
        var info = stat()
        if fstat(fd, &info) != 0 {
            let code = errno
            close(fd)
            return reasonForErrno(code)
        }
        guard (info.st_mode & S_IFMT) == S_IFREG else { close(fd); return .invalid }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? file.close() }
        let read: Data
        do {
            read = try file.read(upToCount: maxAttachmentBytes + 1) ?? Data()
        } catch {
            return .failed
        }
        if read.count > maxAttachmentBytes { return .invalid }
        return .data(Data(read))
    }

    /// Strict base64 (standard alphabet, padded to a multiple of four); nil for anything else or more than 3 MB decoded. The size is known from the
    /// length, so an oversized text is refused before it is decoded.
    static func decodeBase64(_ text: String) -> Data? {
        let bytes = Array(text.utf8)
        guard bytes.count % 4 == 0 else { return nil }
        var pad = 0
        if let last = bytes.last, last == UInt8(ascii: "=") { pad = bytes.count > 1 && bytes[bytes.count - 2] == UInt8(ascii: "=") ? 2 : 1 }
        guard bytes.count / 4 * 3 - pad <= maxAttachmentBytes else { return nil }
        for (index, byte) in bytes.enumerated() {
            switch byte {
            case UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "0")...UInt8(ascii: "9"),
                 UInt8(ascii: "+"), UInt8(ascii: "/"):
                continue
            case UInt8(ascii: "="):
                if index >= bytes.count - pad { continue }
                return nil
            default:
                return nil
            }
        }
        return Data(base64Encoded: text)
    }

    // MARK: upload, discard, release

    /// The report is taken at once (a later call finds nothing), after the operations already running on it; then the SDK is asked on
    /// main. `completion` runs once: the SDK's own completion says the report is on its way.
    func upload(handle: Any?, completion: @escaping (BridgeResult) -> Void) {
        let op = "uploadReport"
        guard let id = Self.handleArg(handle) else { completion(.failure(.invalid(op))); return }
        guard let report = registry.take(id) else { completion(.failure(.stale(op))); return }
        let once = Once()
        let cancel = CancelBox()
        // A deadline on the SDK's answer: nothing says its completion must come. The report may still be sent after this.
        cancel.set(scheduler(Self.uploadTimeout) {
            if once.claim() { completion(.failure(.failed(op))) }
        })
        // Waits for an attachment that was being added when the report was taken.
        beforeOperationLock?()
        lock.lock(); lock.unlock()
        let driver = self.driver
        BridgeCore.onMain {
            driver.uploadReport(report) {
                if once.claim() {
                    cancel.run()
                    completion(.success([:]))
                }
            }
        }
    }

    func discard(handle: Any?) -> BridgeResult {
        let op = "discardReport"
        guard let id = Self.handleArg(handle) else { return .failure(.invalid(op)) }
        guard let report = registry.take(id) else { return .failure(.stale(op)) }
        discardLater(report)
        return .success([:])
    }

    /// A stop of the SDK or a page reload: whatever is reserved or held is gone, and its attachments are dropped.
    func release() {
        if let held = registry.release() { discardLater(held) }
    }

    /// The plugin instance `owner` was deallocated: drops the report it reserved or holds (A37). Another instance's report, or one
    /// made after a page start replaced it, is left alone.
    func releaseOwned(by owner: Int) {
        if let held = registry.release(owner: owner) { discardLater(held) }
    }

    /// A stop begins; see `CreatedReports.beginStop()`.
    func beginStop() -> Int {
        let stop = registry.beginStop()
        release()
        return stop
    }

    /// A stop answered (also late): drops what the run it ended still holds.
    func releaseAfterStop(_ stop: Int) {
        if let held = registry.release(upToStop: stop) { discardLater(held) }
    }

    /// Drops the attachments of a report that will not be sent, off the caller's thread.
    private func discardLater(_ report: ReportModel) {
        _ = scheduler(0) { [weak self] in self?.discardNow(report) }
    }

    /// Test hook: runs just before `upload` and `discardNow` wait for the operation lock, so a test knows the contender has arrived.
    var beforeOperationLock: (() -> Void)?

    private func discardNow(_ report: ReportModel) {
        beforeOperationLock?()
        lock.lock(); defer { lock.unlock() }
        report.clearAllAttachments()
    }
}

/// The first report an SDK completion answered with, so that a repeated answer can be recognised.
final class SeenReport {
    private let lock = NSLock()
    private var first: ReportModel?
    func isRepeat(_ report: ReportModel) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if let first = first { return first.isSame(as: report) }
        first = report
        return false
    }
}

/// Holds the cancel closure of a deadline so the completion that beats it can stop it.
final class CancelBox {
    private let lock = NSLock()
    private var cancel: (() -> Void)?
    func set(_ cancel: @escaping () -> Void) { lock.lock(); self.cancel = cancel; lock.unlock() }
    func run() {
        lock.lock(); let c = cancel; cancel = nil; lock.unlock()
        c?()
    }
}
