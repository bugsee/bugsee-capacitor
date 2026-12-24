// The three things the plugin asks of the SDK that a unit test must be able to replace, so no
// test launches the real SDK. The real implementations are one-liners over the public API
// (launch/stop) and the SPI (setWrapper). Everything else goes through the wrapper channel.
import Foundation
import UIKit
import Bugsee
import Bugsee.SPI

protocol WrapperRegistrar {
    func setWrapper(_ wrapper: BugseeWrapper?)
}

protocol SDKDriver {
    /// Called on the main thread. false = the SDK REFUSED the launch synchronously.
    func launch(token: String, options: [String: Any]) -> Bool
    /// Called on the main thread; `completion` once the SDK has stopped.
    func stop(completion: @escaping () -> Void)
    /// Called on the main thread. The SDK must be stopped; it answers false (and deletes nothing) otherwise.
    func deleteCollectedData(includingIntermediate: Bool, includingBundles: Bool, completion: @escaping (Bool) -> Void)

    // Data calls (A29). Not main-bound; each is a direct call into the public API.
    func setUserIdentifier(_ identifier: String?)
    func getUserIdentifier() -> String?
    func clearUserIdentifier()
    /// false = the SDK answered NO.
    func setAttribute(_ name: String, value: Any) -> Bool
    func getAttribute(_ name: String) -> Any?
    func clearAttribute(_ name: String) -> Bool
    func clearAllAttributes() -> Bool
    func getAllAttributes() -> [String: Any]?
    /// Launch-option reads (A42). Not main-bound; each is a direct call into the public API.
    func getLaunchOptions() -> [String: Any]
    func getHostLaunchOptions() -> [String: Any]
    func event(_ name: String, params: [String: Any]?)
    func trace(_ name: String, value: Any)

    // Blackout (A34). Called on the main thread: a blackout made before launch must be applied in the order the calls were made,
    // and `launch` and `stop` run on main. The SDK honours the state before launch and ends it on a stop of a launched SDK.
    func startBlackout()
    func endBlackout()
    func isBlackout() -> Bool

    /// The SDK's public view-hierarchy trigger (A41). Called on the main thread; does nothing while the SDK is not running (by its documentation; not verified on a device).
    func captureViewHierarchy()

    // Report colors (A49). Both are called on the main thread: the theme's properties are plain (nonatomic) and read there. Only a name that is not
    // Android-only is passed. `reportColor` is nil when the theme holds none, or one that has no RGB form.
    func setReportColor(_ name: ReportColorName, _ color: ReportColor)
    func reportColor(_ name: ReportColorName) -> ReportColor?

    // Error calls (A30). The SDK files the report asynchronously; none of these is main-bound.
    func logException(name: String, reason: String, options: [String: Any]?)
    func logUnhandledException(name: String, reason: String)
    /// Does not return when the SDK crashes the process.
    func testCrash()

    // Report calls (A31). Both are called on the main thread. `severity` is nil (the SDK's default bug priority) or 1...5.
    func upload(summary: String, description: String, severity: Int?, labels: [String]?, videoIncluded: Bool)
    /// A nil summary or description leaves the dialog's field alone.
    func showReportDialog(summary: String?, description: String?, severity: Int?, labels: [String]?)

    // Notifications (A38). Called on the main thread. `severity` is nil (the SDK's own default) or 1...5.
    func notify(title: String, body: String?, severity: Int?, fields: [String: String]?, urgent: Bool)

    // Created reports (A37). Both are called on the main thread.
    /// The completion may run on any thread, once, or never (the plugin bounds the wait with a deadline).
    func createReport(completion: @escaping (ReportModel?) -> Void)
    /// `completion` runs on main once the SDK has the report; it says the report is on its way, not that it was sent.
    func uploadReport(_ report: ReportModel, completion: @escaping () -> Void)

    // Performance spans (A40). Called on main. nil = the SDK gave no span (performance monitoring is off).
    func startTransaction(name: String, operation: String, attributes: [String: Any]?) -> SpanModel?
}

protocol BreadcrumbFactory {
    func make(timestamp: Double?, category: String, level: Int, message: String, type: String,
              data: [String: Any]?) -> BGSBreadcrumb?
}

struct RealRegistrar: WrapperRegistrar {
    func setWrapper(_ wrapper: BugseeWrapper?) { Bugsee.setWrapper(wrapper) }
}

/// A launch refused before `launch` returns reports NO through `started:` and maps to failed; any
/// later outcome is observable only through lifecycle events.
///
/// Options are built with the public `BugseeOptions(from:)` and launched with `options:started:`;
/// a test checks the built object keeps every key (`makeOptions` is that seam).
struct RealDriver: SDKDriver {
    static func makeOptions(_ options: [String: Any]) -> BugseeOptions? {
        BugseeOptions(from: options)
    }

    func launch(token: String, options: [String: Any]) -> Bool {
        // `wrapper_info` is always in the dictionary, so it is never empty; a nil options object (the SDK could not build one) is a refusal.
        guard let opts = Self.makeOptions(options) else { return false }
        let box = LaunchBox()
        let started: BugseeStartedBlock = { success in box.report(success) }
        let result = Bugsee.launch(token: token, options: opts, started: started)
        let refusedSynchronously = box.finishSynchronousPhase()
        return result != nil && !refusedSynchronously
    }

    func stop(completion: @escaping () -> Void) {
        Bugsee.stop { completion() }
    }

    func deleteCollectedData(includingIntermediate: Bool, includingBundles: Bool, completion: @escaping (Bool) -> Void) {
        Bugsee.deleteCollectedDataOnDevice(includingIntermediate: includingIntermediate, includingBundles: includingBundles) { completion($0) }
    }

    func setUserIdentifier(_ identifier: String?) { Bugsee.setUserIdentifier(identifier) }
    func getUserIdentifier() -> String? { Bugsee.getUserIdentifier() }
    func clearUserIdentifier() { Bugsee.clearUserIdentifier() }
    func setAttribute(_ name: String, value: Any) -> Bool { Bugsee.setAttribute(name, value: value) }
    func getAttribute(_ name: String) -> Any? { Bugsee.getAttribute(name) }
    func clearAttribute(_ name: String) -> Bool { Bugsee.clearAttribute(name) }
    func clearAllAttributes() -> Bool { Bugsee.clearAllAttributes() }
    func getAllAttributes() -> [String: Any]? { Bugsee.getAllAttributes() }
    func getLaunchOptions() -> [String: Any] { Bugsee.getLaunchOptions() }
    func getHostLaunchOptions() -> [String: Any] { Bugsee.getHostLaunchOptions() }
    func event(_ name: String, params: [String: Any]?) { Bugsee.event(name, params: params) }
    func trace(_ name: String, value: Any) { Bugsee.trace(name, value: value) }
    func startBlackout() { Bugsee.startBlackout() }
    func endBlackout() { Bugsee.endBlackout() }
    func isBlackout() -> Bool { Bugsee.isBlackout() }
    func captureViewHierarchy() { Bugsee.captureViewHierarchy() }
    func setReportColor(_ name: ReportColorName, _ color: ReportColor) {
        guard let key = Self.themeKey(name) else { return }
        let value = Self.uiColor(color)
        Bugsee.getAppearance()[keyPath: key] = value
    }

    func reportColor(_ name: ReportColorName) -> ReportColor? {
        guard let key = Self.themeKey(name), let value = Bugsee.getAppearance()[keyPath: key] else { return nil }
        return ReportColor(uiColor: value)
    }

    /// The public `BugseeTheme` property of each name; nil for an Android-only name.
    static func themeKey(_ name: ReportColorName) -> ReferenceWritableKeyPath<BugseeTheme, UIColor?>? {
        switch name {
        case .actionBarColor: return \.reportNavigationBarColor
        case .editTextBackgroundColor: return \.reportCellBackgroundColor
        case .versionColor: return \.reportVersionColor
        case .textColor: return \.reportTextColor
        case .hintColor: return \.reportPlaceholderColor
        case .backgroundColor: return \.reportBackgroundColor
        case .actionBarTextColor, .actionBarButtonBackgroundClickedColor, .severityLabelActiveColor: return nil
        }
    }

    static func uiColor(_ color: ReportColor) -> UIColor {
        UIColor(red: CGFloat(color.red) / 255, green: CGFloat(color.green) / 255, blue: CGFloat(color.blue) / 255, alpha: CGFloat(color.alpha) / 255)
    }

    func logException(name: String, reason: String, options: [String: Any]?) {
        Bugsee.logException(name: name, reason: reason, options: options, completion: nil)
    }
    func logUnhandledException(name: String, reason: String) {
        Bugsee.logUnhandledException(name: name, reason: reason, completion: nil)
    }
    func testCrash() { Bugsee.testCrash() }

    /// Which SDK overload a report call uses (decided in one place so a test can pin it).
    enum Variant: Equatable { case plain, withSeverity, withOptions, noArguments, textOnly }

    static func uploadVariant(severity: Int?, labels: [String]?, videoIncluded: Bool) -> Variant {
        if !videoIncluded { return .withOptions }
        return severity == nil && labels == nil ? .plain : .withSeverity
    }

    static func dialogVariant(summary: String?, description: String?, severity: Int?, labels: [String]?) -> Variant {
        if summary == nil && description == nil && severity == nil && labels == nil { return .noArguments }
        return severity == nil && labels == nil ? .textOnly : .withSeverity
    }

    /// The SDK's severity values are 1 (low) to 5 (blocker); High is the default of the default-bug-priority option.
    static let highSeverity: UInt = 3

    /// The severity the SDK applies to a report that names none: the launch option for the default bug priority (an integer 1...5), else High.
    static func defaultSeverity(launchOptions: [String: Any]) -> UInt {
        if let raw = launchOptions[BugseeOptionReportingDefaultBugPriority] as? NSNumber, !JSONPayload.isBool(raw),
           raw.doubleValue == raw.doubleValue.rounded(), raw.intValue >= 1, raw.intValue <= 5 {
            return UInt(raw.intValue)
        }
        return highSeverity
    }

    /// `severity` is validated to 1...5 before it gets here, and the default is read within the same range.
    private static func level(_ severity: Int?) -> BugseeSeverityLevel {
        BugseeSeverityLevel(rawValue: severity.map { UInt($0) } ?? defaultSeverity(launchOptions: Bugsee.getLaunchOptions()))
    }

    func upload(summary: String, description: String, severity: Int?, labels: [String]?, videoIncluded: Bool) {
        switch Self.uploadVariant(severity: severity, labels: labels, videoIncluded: videoIncluded) {
        case .withOptions:
            // The per-call option of SDK 7.2.0: this report is made without the video. The options variant takes a severity.
            Bugsee.upload(summary: summary, description: description, severity: Self.level(severity), labels: labels,
                          options: [BugseeReportOptionVideoIncluded: false])
        case .plain:
            Bugsee.upload(summary: summary, description: description)
        default:
            // No overload takes labels without a severity, so the default severity is spelled out.
            Bugsee.upload(summary: summary, description: description, severity: Self.level(severity), labels: labels)
        }
    }

    /// A summary or description left out next to a given field is sent as "" (the SDK's dialog takes no null).
    func showReportDialog(summary: String?, description: String?, severity: Int?, labels: [String]?) {
        switch Self.dialogVariant(summary: summary, description: description, severity: severity, labels: labels) {
        case .noArguments:
            Bugsee.showReportDialog()
        case .textOnly:
            Bugsee.showReportDialog(summary: summary ?? "", description: description ?? "")
        default:
            Bugsee.showReportDialog(summary: summary ?? "", description: description ?? "", severity: Self.level(severity), labels: labels)
        }
    }

    /// An absent severity is sent as 0 (unset), as the SDK's title-only and body-only overloads do; it is not turned into a default priority.
    func notify(title: String, body: String?, severity: Int?, fields: [String: String]?, urgent: Bool) {
        Bugsee.notify(title: title, body: body, severity: BugseeSeverityLevel(rawValue: severity.map { UInt($0) } ?? 0), fields: fields, urgent: urgent)
    }
}

/// The SDK's created report behind the plugin's seam.
final class RealReport: ReportModel {
    let report: BugseeExtendedReport
    init(_ report: BugseeExtendedReport) { self.report = report }

    var summary: String? { report.summary }
    var reportDescription: String? { report.reportDescription }
    var severity: Int { Int(report.severity.rawValue) }
    var labels: [String] { report.labels ?? [] }
    var attributes: [String: Any] { report.attributes as? [String: Any] ?? [:] }
    var attachmentNames: [String] {
        let list: [BugseeAttachment] = (report.attachments as? [BugseeAttachment]) ?? []
        return list.map { $0.name }
    }
    var videoIncluded: Bool { report.videoIncluded }
    func isSame(as other: ReportModel) -> Bool { (other as? RealReport).map { $0.report === report } ?? false }
    func setSummary(_ value: String?) { report.setSummary(value) }
    func setDescription(_ value: String?) { report.setDescription(value) }
    func setSeverity(_ value: Int) { report.setSeverity(BugseeSeverityLevel(rawValue: UInt(value))) }
    func setLabels(_ value: [String]) { report.labels = value }
    func setVideoIncluded(_ value: Bool) { report.videoIncluded = value }
    func setAttribute(_ name: String, value: Any) { report.setAttribute(name, value: value) }
    func clearAttribute(_ name: String) { report.clearAttribute(name) }
    func clearAllAttributes() { report.clearAllAttributes() }
    func addAttachment(name: String, data: Data) -> Bool {
        guard let attachment = BugseeAttachment(name: name, filename: Self.safeFilename(name), data: data) else { return false }
        report.setAttachment(attachment)
        return true
    }
    func clearAllAttachments() { report.clearAllAttachments() }

    /// The name is a display name and may hold anything printable; the SDK gets a file name that is its last path component, with no
    /// separator and no leading dot.
    static func safeFilename(_ name: String) -> String {
        // On unicode scalars: a separator or dot followed by a combining mark is one Character that equals neither.
        let scalars = name.unicodeScalars
        let last = scalars.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last ?? Substring.UnicodeScalarView()
        let trimmed = String(String.UnicodeScalarView(last.drop(while: { $0 == "." })))
        return trimmed.isEmpty ? "attachment" : trimmed
    }
}

extension RealDriver {
    func createReport(completion: @escaping (ReportModel?) -> Void) {
        Bugsee.createReport { report in completion(report.map { RealReport($0) }) }
    }

    func uploadReport(_ report: ReportModel, completion: @escaping () -> Void) {
        guard let real = report as? RealReport else { completion(); return }
        Bugsee.upload(real.report) { completion() }
    }
}

/// Sets a property through its declared setter by key-value coding, and only when the object answers that exact setter selector:
/// an object without it would raise an Objective-C exception, which Swift cannot catch and which would end the host app.
/// Without the setter nothing is set, `skipped` counts it and the answer is false (the span keeps what it had).
enum GuardedSetter {
    private static let lock = NSLock()
    private static var count = 0
    /// How many sets were skipped because the object lacked the setter.
    static var skipped: Int {
        lock.lock(); defer { lock.unlock() }
        return count
    }

    @discardableResult
    static func set(_ value: Any?, forKey key: String, setter: String, on object: AnyObject) -> Bool {
        guard object.responds(to: NSSelectorFromString(setter)) else {
            lock.lock(); count += 1; lock.unlock()
            return false
        }
        object.setValue(value, forKey: key)
        return true
    }
}

/// The SDK's span behind the plugin's seam.
final class RealSpan: SpanModel {
    private let span: Span
    init(_ span: Span) { self.span = span }

    var spanId: String { span.spanId }
    var traceId: String { span.traceId }
    var isFinished: Bool { span.isFinished }
    var sampled: Bool? { (span as? Transaction)?.isSampled }
    func setName(_ value: String) { _ = span.setName(value) }
    // The SDK's header declares the setters `setSpanDescription:` and `setStatus:` next to read-only properties of the same names, and
    // Swift imports neither as callable (the property is get-only and the setter is hidden). Key-value coding reaches the declared setter.
    @discardableResult
    func setDescription(_ value: String?) -> Bool { GuardedSetter.set(value, forKey: "spanDescription", setter: "setSpanDescription:", on: span as AnyObject) }
    func setAttribute(_ name: String, value: Any) { _ = span.setAttribute(name, value: value) }
    @discardableResult
    func setStatus(_ status: Int) -> Bool {
        guard let value = SpanStatus(rawValue: status) else { return true }
        return GuardedSetter.set(value.rawValue, forKey: "status", setter: "setStatus:", on: span as AnyObject)
    }
    func startChild(operation: String, description: String?) -> SpanModel? {
        let child = description.map { span.startChildSpan(operation: operation, description: $0) } ?? span.startChildSpan(operation: operation)
        return RealSpan(child)
    }
    func finish(status: Int?) {
        guard let status = status else { span.finish(); return }
        guard let value = SpanStatus(rawValue: status) else { return }
        span.finish(status: value)
    }
}

extension RealDriver {
    func startTransaction(name: String, operation: String, attributes: [String: Any]?) -> SpanModel? {
        let transaction = attributes.map { Bugsee.startTransaction(name: name, operation: operation, attributes: $0) }
            ?? Bugsee.startTransaction(name: name, operation: operation)
        return RealSpan(transaction)
    }
}

/// Mints breadcrumbs with the SDK's public exchange factory.
struct RealBreadcrumbFactory: BreadcrumbFactory {
    func make(timestamp: Double?, category: String, level: Int, message: String, type: String,
              data: [String: Any]?) -> BGSBreadcrumb? {
        let factory = Bugsee.getExchangeFactory()
        guard let ts = timestamp else {
            // The SDK stamps now: the no-argument factory method uses its own clock.
            let crumb = factory.createBreadcrumb()
            crumb.category = category
            crumb.level = level
            crumb.message = message
            crumb.type = type
            crumb.data = data
            return crumb
        }
        return factory.createBreadcrumb(withTimestamp: ts, category: category, level: level,
                                        message: message, type: type, data: data)
    }
}

/// Collects the `started:` result only while `launch` is still running; only the result
/// delivered before `launch` returns is used.
final class LaunchBox {
    private let lock = NSLock()
    private var inSyncPhase = true
    private var refused = false
    func report(_ success: Bool) {
        lock.lock(); defer { lock.unlock() }
        if inSyncPhase && !success { refused = true }
    }
    func finishSynchronousPhase() -> Bool {
        lock.lock(); defer { lock.unlock() }
        inSyncPhase = false
        return refused
    }
}

/// The report a report handler is handed (A52), behind the plugin's seam. Only the SDK's public contract is used.
final class ContractReport: HandlerReport {
    /// `var`: the contract is a protocol that is not class-bound, so a setter needs a mutable reference.
    private var report: BGSReportContract
    init(_ report: BGSReportContract) { self.report = report }

    var reportId: String { report.reportId }
    var kind: String {
        switch report.type {
        case "bug", "crash", "error": return report.type
        default: return "unknown"
        }
    }
    var summary: String? { report.summary }
    var reportDescription: String? { report.reportDescription }
    var severity: Int { Int(report.severity.rawValue) }
    var labels: [String] { (report.labels as? [String]) ?? [] }
    var attributes: [String: Any] { (report.attributes as? [String: Any]) ?? [:] }
    var attachmentNames: [String] { report.attachments.compactMap { ($0 as? BGSAttachmentContract)?.name } }
    /// The SDK reads it as YES when the report has no such property.
    private var supportsVideoFlag: Bool { (report as AnyObject).responds(to: #selector(setter: BGSReportContract.videoIncluded)) }
    var videoIncluded: Bool { supportsVideoFlag ? (report.videoIncluded ?? true) : true }
    func isSame(as other: ReportModel) -> Bool { (other as? ContractReport).map { $0.report === report } ?? false }
    func setSummary(_ value: String?) { report.summary = value }
    func setDescription(_ value: String?) { report.reportDescription = value }
    func setSeverity(_ value: Int) { report.severity = BugseeSeverityLevel(rawValue: UInt(value)) }
    func setLabels(_ value: [String]) { report.replaceLabels(value) }
    /// An optional property of an Objective-C protocol cannot be assigned from Swift; key-value coding reaches the setter the check above found.
    func setVideoIncluded(_ value: Bool) { if supportsVideoFlag { (report as AnyObject).setValue(value, forKey: "videoIncluded") } }
    func setAttribute(_ name: String, value: Any) { report.setAttribute(value, forName: name) }
    func clearAttribute(_ name: String) { report.removeAttribute(forName: name) }
    func clearAllAttributes() { report.clearAllAttributes() }
    func addAttachment(name: String, data: Data) -> Bool {
        report.addAttachment(data: data, name: name, mimeType: nil) != nil
    }
    func clearAllAttachments() { report.clearAttachments() }

    func strip() -> Bool {
        var held = true
        if supportsVideoFlag {
            setVideoIncluded(false)
            if report.videoIncluded ?? true { held = false }
        } else {
            held = false
        }
        report.clearAttachments()
        if report.attachments.count > 0 { held = false }
        return held
    }
}
