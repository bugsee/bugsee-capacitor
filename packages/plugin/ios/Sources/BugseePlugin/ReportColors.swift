// The report dialog colors (A49): the wrapper's camelCase names, which of them iOS has a key for, and the wire form of a color. A color
// crosses the bridge as `#rrggbbaa` (alpha last), lowercase hex only.
import Foundation
import UIKit

enum ReportColorName: String, CaseIterable {
    case actionBarColor
    case editTextBackgroundColor
    case versionColor
    case textColor
    case hintColor
    case backgroundColor
    case actionBarTextColor
    case actionBarButtonBackgroundClickedColor
    case severityLabelActiveColor

    /// The three names with no `BugseeTheme` property: they exist on Android only, and iOS skips them. The deprecated close and send button colors are
    /// not applied by the SDK, so they are not offered at all.
    var isAndroidOnly: Bool {
        switch self {
        case .actionBarTextColor, .actionBarButtonBackgroundClickedColor, .severityLabelActiveColor: return true
        default: return false
        }
    }
}

/// One color as 0...255 components.
struct ReportColor: Equatable {
    let red: Int
    let green: Int
    let blue: Int
    let alpha: Int

    /// Exactly `#rrggbbaa` in lowercase hex (as the facade sends it); nil for any other text.
    static func parse(_ text: Any?) -> ReportColor? {
        guard let text = text as? String else { return nil }
        let bytes = Array(text.utf8)
        guard bytes.count == 9, bytes[0] == UInt8(ascii: "#") else { return nil }
        var parts: [Int] = []
        var index = 1
        while index < 9 {
            guard let high = nibble(bytes[index]), let low = nibble(bytes[index + 1]) else { return nil }
            parts.append(high << 4 | low)
            index += 2
        }
        return ReportColor(red: parts[0], green: parts[1], blue: parts[2], alpha: parts[3])
    }

    private static func nibble(_ byte: UInt8) -> Int? {
        switch byte {
        case UInt8(ascii: "0")...UInt8(ascii: "9"): return Int(byte) - Int(UInt8(ascii: "0"))
        case UInt8(ascii: "a")...UInt8(ascii: "f"): return Int(byte) - Int(UInt8(ascii: "a")) + 10
        default: return nil
        }
    }

    init(red: Int, green: Int, blue: Int, alpha: Int) {
        self.red = red; self.green = green; self.blue = blue; self.alpha = alpha
    }

    /// nil for a color with no RGB form (a pattern color).
    init?(uiColor: UIColor) {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard uiColor.getRed(&r, green: &g, blue: &b, alpha: &a) else { return nil }
        func part(_ v: CGFloat) -> Int { max(0, min(255, Int((v * 255).rounded()))) }
        self.init(red: part(r), green: part(g), blue: part(b), alpha: part(a))
    }

    var text: String {
        func hex(_ v: Int) -> String { (v < 16 ? "0" : "") + String(v, radix: 16) }
        return "#" + hex(red) + hex(green) + hex(blue) + hex(alpha)
    }
}
