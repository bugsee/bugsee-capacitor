// The version of the Capacitor iOS runtime the app was built with (wrapper context key `capacitor-native`, contract A12).
//
// Capacitor exports no version at run time, and the Capacitor framework's own bundle version is a fixed "1.0" (checked in the published
// 6.0.0 to 8.7.2 binaries), so the only source is the installed `@capacitor/ios` package. A CocoaPods host gets it from this plugin's podspec,
// which reads the package when the Podfile is installed and writes it into the Info.plist of the plugin framework under `infoKey`.
// A Swift Package Manager host has no such step (SwiftPM caches a package manifest by its own text, so a version a manifest reads from
// disk could be stale after an upgrade), so there the fact is "unknown" rather than possibly wrong.
import Foundation

enum CapacitorNativeVersion {
    /// The key in the plugin framework's Info.plist that the podspec writes.
    static let infoKey = "BugseeCapacitorNativeVersion"
    /// Context key: the version of the native Capacitor runtime. Native adds it, JS never sends it (any JS value is replaced).
    static let contextKey = "capacitor-native"

    private static let maxLength = 64

    /// The context facts native adds: the runtime version, or "unknown". Never empty.
    static func facts(info: [String: Any]?) -> [String: String] {
        let recorded = parse(info?[infoKey])
        return [contextKey: recorded.isEmpty ? WrapperConstants.unknownFact : recorded]
    }

    /// What the production wiring uses: the Info.plist of the bundle this plugin's code is in (the plugin framework under CocoaPods; the app
    /// itself when the plugin is linked statically, which has no such entry).
    static func fromPluginBundle() -> [String: String] { facts(info: Bundle(for: BundleToken.self).infoDictionary) }

    /// A semver-shaped string (surrounding whitespace tolerated, with an optional pre-release or build part), else the empty string.
    static func parse(_ value: Any?) -> String {
        guard let text = value as? String else { return "" }
        let trimmed = text.trimmingCharacters(in: CharacterSet(charactersIn: " \t\r\n"))
        guard trimmed.utf8.count <= maxLength else { return "" }
        let digits = Set("0123456789")
        let tail = Set("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz.+-")
        var chars = Substring(trimmed)
        for part in 0..<3 {
            let run = chars.prefix(while: { digits.contains($0) })
            guard !run.isEmpty else { return "" }
            chars = chars.dropFirst(run.count)
            if part < 2 {
                guard chars.first == "." else { return "" }
                chars = chars.dropFirst()
            }
        }
        if let first = chars.first {
            guard first == "-" || first == "+", chars.allSatisfy({ tail.contains($0) }) else { return "" }
        }
        return trimmed
    }

    private final class BundleToken {}
}
