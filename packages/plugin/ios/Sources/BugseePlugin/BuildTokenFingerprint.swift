// The fingerprint the build recorded of the app token it uploads dSYMs and build records for (A48). The helper script of the dSYM Run Script
// phase writes it into the built app's Info.plist under `BugseeBuildTokenFingerprint`, when the build has a token; the facade compares it
// with the token the app launches with. It is a one-way tag (the first 8 bytes of the SHA-256 of the token, 16 lower-case hex characters):
// the token is never in the app, on the bridge or in a log.
import Foundation

enum BuildTokenFingerprint {
    /// The Info.plist key.
    static let infoKey = "BugseeBuildTokenFingerprint"

    /// Where the fingerprint is read from.
    typealias Source = () -> String

    /// The fingerprint in the host app's Info.plist, or the empty string.
    static func fromMainBundle() -> String { recorded(info: Bundle.main.infoDictionary) }

    /// The pure rule: the entry as a fingerprint, or the empty string when there is none or it is not one.
    static func recorded(info: [String: Any]?) -> String { parse(info?[infoKey]) }

    /// A string of 16 hex digits (surrounding whitespace and upper case tolerated) as lower case; anything else is the empty string.
    static func parse(_ value: Any?) -> String {
        guard let text = value as? String else { return "" }
        let trimmed = text.trimmingCharacters(in: CharacterSet(charactersIn: " \t\r\n")).lowercased()
        let hex = Set("0123456789abcdef")
        guard trimmed.utf8.count == 16, trimmed.allSatisfy({ hex.contains($0) }) else { return "" }
        return trimmed
    }
}
