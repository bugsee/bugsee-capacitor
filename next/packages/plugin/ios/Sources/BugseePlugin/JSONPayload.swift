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

    /// The Boolean a bridge argument holds; nil for anything else (a number or a text is not a Boolean).
    static func boolValue(_ value: Any?) -> Bool? {
        guard let v = value, isBool(v), let n = v as? NSNumber else { return nil }
        return n.boolValue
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

    // MARK: one JSON scalar (A29)

    /// The JSON text of ONE scalar (string, finite number, boolean) as the value the SDK takes:
    /// String, Bool, Int64 (an integral number inside the 64-bit range) or Double. nil for anything
    /// else: null, array, object, malformed or empty text, a number that is not finite.
    static func scalar(text: Any?) -> Any? {
        guard let text = text as? String, let data = text.data(using: .utf8),
              let parsed = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else { return nil }
        return scalar(value: parsed)
    }

    /// Classifies an already parsed JSON value; nil unless it is a scalar.
    static func scalar(value: Any) -> Any? {
        if let s = value as? String { return s }
        guard let n = value as? NSNumber else { return nil }
        if isBool(n) { return n.boolValue }
        switch String(cString: n.objCType) {
        case "q", "i", "s", "l", "c", "C", "S", "I", "L":
            return n.int64Value
        case "Q":
            return n.uint64Value <= UInt64(Int64.max) ? n.int64Value as Any : n.doubleValue as Any
        default:
            let d = n.doubleValue
            guard d.isFinite else { return nil }
            // [-2^63, 2^63) holds exactly the doubles that convert to Int64.
            if d == d.rounded(), d >= -9223372036854775808.0, d < 9223372036854775808.0 { return Int64(d) }
            return d
        }
    }

    /// A flat JSON object whose values are all scalars; nil otherwise.
    static func scalarObject(text: String) -> [String: Any]? {
        guard let dict = try? object(text) else { return nil }
        var out: [String: Any] = [:]
        for (k, v) in dict {
            guard let s = scalar(value: v) else { return nil }
            out[k] = s
        }
        return out
    }

    /// JSON text of a scalar the SDK returned; nil for anything that is not a string, boolean or finite number.
    static func scalarText(of value: Any?) -> String? {
        guard let value = value, value is String || value is NSNumber else { return nil }
        return text(of: value)
    }
}
