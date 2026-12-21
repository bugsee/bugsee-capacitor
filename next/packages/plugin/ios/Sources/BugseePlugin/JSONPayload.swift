// JSON text payloads (bridge contract): parsed with NSJSONSerialization, NSNull handled,
// malformed means invalid. No error text is ever read.
import Foundation

struct PayloadInvalid: Error {}

enum JSONPayload {
    /// Parses `text` as a JSON OBJECT. Anything else (array, scalar, malformed, nil) is invalid.
    static func object(_ text: String?) throws -> [String: Any] {
        guard let text = text, let data = text.data(using: .utf8) else { throw PayloadInvalid() }
        guard let parsed = try? JSONSerialization.jsonObject(with: data, options: []),
              let dict = parsed as? [String: Any] else { throw PayloadInvalid() }
        return dict
    }

    static func isBool(_ value: Any) -> Bool {
        guard let n = value as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
    }

    /// nil for a missing key AND for NSNull ("null" in the contract).
    static func value(_ dict: [String: Any], _ key: String) -> Any? {
        guard let v = dict[key], !(v is NSNull) else { return nil }
        return v
    }

    static func string(_ dict: [String: Any], _ key: String) -> String? {
        value(dict, key) as? String
    }

    /// A finite, non-boolean JSON number.
    static func number(_ dict: [String: Any], _ key: String) -> Double? {
        guard let v = value(dict, key), !isBool(v), let n = v as? NSNumber else { return nil }
        let d = n.doubleValue
        return d.isFinite ? d : nil
    }

    static func bool(_ dict: [String: Any], _ key: String) -> Bool? {
        guard let v = value(dict, key), isBool(v), let n = v as? NSNumber else { return nil }
        return n.boolValue
    }

    /// An integral number inside Int64 range, else nil.
    static func integer(_ dict: [String: Any], _ key: String) -> Int64? {
        guard let d = number(dict, key), d == d.rounded(), abs(d) < 9.0e18 else { return nil }
        return Int64(d)
    }

    /// JSON text for a lifecycle `data` value; nil for nil/NSNull/anything that is not valid JSON.
    /// JSONSerialization RAISES an Objective-C exception (which `try?` does not catch, and which
    /// would take down the SDK's lifecycle worker thread) for NaN, infinities and non-JSON
    /// values, so validity is established first with isValidJSONObject on the exact value passed
    /// (a top-level scalar is wrapped in an array, a fragment being only legal inside one).
    static func text(of value: Any?) -> String? {
        guard let value = value, !(value is NSNull) else { return nil }
        let scalar = value is String || value is NSNumber
        if let n = value as? NSNumber, !isBool(n), !n.doubleValue.isFinite { return nil }
        let wrapped: Any = scalar ? [value] : value
        guard JSONSerialization.isValidJSONObject(wrapped),
              let data = try? JSONSerialization.data(withJSONObject: wrapped, options: []),
              var s = String(data: data, encoding: .utf8) else { return nil }
        if scalar {
            s.removeFirst()   // [x] -> x : a JSON fragment is valid JSON text
            s.removeLast()
        }
        return s
    }
}
