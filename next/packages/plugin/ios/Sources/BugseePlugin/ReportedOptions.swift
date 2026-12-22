// The launch options as the plugin reads them back (A42): one JSON object text. Top-level keys that are internal (contain `$$`) or are
// the iOS wrapper identification map are left out; a number is written as its decimal (a 32-bit float as its shortest decimal, so 0.1f
// reads 0.1); nested dictionaries, arrays and sets are kept. A value with no JSON form (null, a non-finite number, a date, data, any other object, nesting
// deeper than `maxDepth`) is left out. The same rules as the Android side; nothing is read from an error.
import Foundation

enum ReportedOptions {
    /// A top-level key containing this marker is internal and never reported.
    static let hiddenMarker = "$$"
    /// The map the wrapper adds to identify itself; never reported.
    static let wrapperInfoKey = WrapperConstants.launchWrapperInfoKey
    static let maxDepth = 8

    /// The JSON object text of `options`. The sanitised value is always serialisable, so the `{}` fallback is unreachable.
    static func objectText(_ options: [String: Any]) -> String {
        var kept: [String: Any] = [:]
        for (key, value) in options {
            if key.contains(hiddenMarker) || key == wrapperInfoKey { continue }
            if let clean = sanitise(value, depth: 1) { kept[key] = clean }
        }
        return JSONPayload.text(of: kept) ?? "{}"
    }

    private static func sanitise(_ value: Any, depth: Int) -> Any? {
        if depth > maxDepth || value is NSNull { return nil }
        if let s = value as? String { return s }
        if let n = value as? NSNumber { return number(n) }
        if let map = value as? NSDictionary {
            // Entry by entry: an entry with a key that is not a string is skipped, the rest is kept.
            var out: [String: Any] = [:]
            for (k, v) in map { if let key = k as? String, let clean = sanitise(v, depth: depth + 1) { out[key] = clean } }
            return out
        }
        if let list = value as? [Any] { return list.compactMap { sanitise($0, depth: depth + 1) } }
        if let set = value as? NSSet { return set.allObjects.compactMap { sanitise($0, depth: depth + 1) } }
        return nil
    }

    private static func number(_ n: NSNumber) -> Any? {
        if JSONPayload.isBool(n) { return n.boolValue }
        if String(cString: n.objCType) == "f" {
            let f = n.floatValue
            // The shortest decimal that reads back as this float: 0.1f is 0.1, not 0.10000000149011612.
            guard f.isFinite, let d = Double(String(f)) else { return nil }
            return d
        }
        return JSONPayload.scalar(value: n)
    }
}
