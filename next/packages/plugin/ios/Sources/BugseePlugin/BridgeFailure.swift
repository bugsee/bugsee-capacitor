// Rejects carry a stable code only: `bugsee.<operation>.<invalid|unavailable|failed|stale>` (bridge
// contract). Nothing else is ever put in a reject.
import Foundation

struct BridgeFailure: Error, Equatable {
    enum Reason: String {
        case invalid
        case unavailable
        case failed
        /// A21: a publish carrying a page token that is not the current generation. A37: a created-report handle that names no held report.
        case stale
    }

    let operation: String
    let reason: Reason

    var code: String { "bugsee.\(operation).\(reason.rawValue)" }

    static func invalid(_ operation: String) -> BridgeFailure { BridgeFailure(operation: operation, reason: .invalid) }
    static func unavailable(_ operation: String) -> BridgeFailure { BridgeFailure(operation: operation, reason: .unavailable) }
    static func stale(_ operation: String) -> BridgeFailure { BridgeFailure(operation: operation, reason: .stale) }
    static func failed(_ operation: String) -> BridgeFailure { BridgeFailure(operation: operation, reason: .failed) }
}

typealias BridgeResult = Result<[String: Any], BridgeFailure>
