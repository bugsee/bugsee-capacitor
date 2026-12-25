// A development-only endpoint for the SDK (A44). A host app may carry one Info.plist entry, `BugseeDebugEndpoint`, holding the base URL of
// another Bugsee backend (a staging or a local one). It is honoured only in a build compiled with DEBUG; a release build ignores it.
// It never comes from JavaScript: an internal (`$$`) launch option is still rejected, in every build. The Playground's native
// preparation step writes the entry from the developer's environment; nothing is committed.
import Foundation

enum DebugEndpoint {
    /// The Info.plist key.
    static let infoKey = "BugseeDebugEndpoint"
    /// The SDK option the value is sent under. The SDK appends its own API version.
    static let optionKey = WrapperConstants.optionPrefix + "$$ENDPOINT"

    /// The configuration is present but not usable: the launch is refused rather than sent to the default backend.
    struct Invalid: Error {}

    /// The app's Info.plist could not be read in a DEBUG build (no dictionary), so whether a development endpoint is configured is unknown:
    /// the launch is refused rather than sent to the default backend.
    struct Unreadable: Error {}

    /// Where the launch reads the endpoint from.
    typealias Source = () throws -> String?

    /// True only in a build compiled with DEBUG.
    static var isDebugBuild: Bool {
        #if DEBUG
        return true
        #else
        return false
        #endif
    }

    /// The host app's own endpoint: nil in a release build, or when the app has none.
    static func fromMainBundle() throws -> String? {
        try configured(info: Bundle.main.infoDictionary, isDebug: isDebugBuild)
    }

    /// The pure rule: a release build gives nil whatever the entry holds; a DEBUG build with no readable Info.plist throws `Unreadable`;
    /// otherwise the normalised entry.
    static func configured(info: [String: Any]?, isDebug: Bool) throws -> String? {
        guard isDebug else { return nil }
        guard let info = info else { throw Unreadable() }
        guard let raw = info[infoKey] else { return nil }
        guard let text = raw as? String else { throw Invalid() }
        return try normalize(text)
    }

    /// The one grammar all three validators share (the Playground script, the Android twin, this file): an ASCII http(s) URL, a host (a name of
    /// letters, digits, dot, dash and underscore, or a bracketed IPv6 literal), an optional port of 1 to 65535, and a path of valid
    /// characters and percent escapes. No user info, query, fragment, space or backslash can match.
    private static let grammar = try! NSRegularExpression(
        pattern: "^([Hh][Tt][Tt][Pp][Ss]?)://([A-Za-z0-9._-]+|\\[[0-9A-Fa-f:.]+\\])(?::([0-9]{1,5}))?((?:/(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})*)*)$")

    /// The base URL with trailing slashes and API-version segments on the path removed. Nil for an empty value (spaces, tabs and line breaks
    /// around it are ignored); `Invalid` for anything else that does not fit the grammar.
    static func normalize(_ raw: String) throws -> String? {
        let text = raw.trimmingCharacters(in: CharacterSet(charactersIn: " \t\r\n"))
        if text.isEmpty { return nil }
        let whole = NSRange(text.startIndex..., in: text)
        guard let match = grammar.firstMatch(in: text, options: [], range: whole), match.range == whole else { throw Invalid() }
        func group(_ i: Int) -> String? { Range(match.range(at: i), in: text).map { String(text[$0]) } }
        var port = ""
        if let digits = group(3) {
            guard let number = Int(digits), (1...65535).contains(number) else { throw Invalid() }
            port = ":\(number)"
        }
        var path = group(4) ?? ""
        while true {
            let before = path
            while path.hasSuffix("/") { path.removeLast() }
            if path.hasSuffix("/v2") { path.removeLast(3) }
            if path == before { break }
        }
        return "\(group(1)!.lowercased())://\(group(2)!)\(port)\(path)"
    }
}
