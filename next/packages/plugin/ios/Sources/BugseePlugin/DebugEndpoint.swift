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

    /// The pure rule: a release build gives nil whatever the entry holds; otherwise the normalised entry.
    static func configured(info: [String: Any]?, isDebug: Bool) throws -> String? {
        guard isDebug, let raw = info?[infoKey] else { return nil }
        guard let text = raw as? String else { throw Invalid() }
        return try normalize(text)
    }

    /// An absolute http(s) URL with a host, no user info, query or fragment; trailing slashes and API-version segments on the path
    /// are removed. Nil for an empty value; `Invalid` for anything else that does not fit.
    static func normalize(_ raw: String) throws -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        guard let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil
        else { throw Invalid() }
        var path = parts.percentEncodedPath
        while true {
            let before = path
            while path.hasSuffix("/") { path.removeLast() }
            if path.hasSuffix("/v2") { path.removeLast(3) }
            if path == before { break }
        }
        let shownHost = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        let port = parts.port.map { ":\($0)" } ?? ""
        return "\(scheme)://\(shownHost)\(port)\(path)"
    }
}
