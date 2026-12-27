// The version of the Capacitor iOS runtime the app runs (wrapper context key `capacitor-native`, contract A12).
//
// Capacitor exports no version constant, but a Capacitor built by CocoaPods is a framework whose Info.plist carries the pod's version, which is
// the `@capacitor/ios` package version, as CFBundleShortVersionString (seen on a Capacitor 6.0.0 pod build). The Swift Package Manager build of
// Capacitor is a prebuilt framework whose bundle version is a fixed "1.0" (checked in the published binaries 6.0.0, 6.2.4, 7.0.0, 7.6.11, 8.0.0, 8.6.3 and 8.7.2), and a pod linked
// statically has no bundle of its own (the lookup then lands on the app's own bundle, whose version is the APP's). So the bundle is used only
// when it is not the main bundle, is Capacitor's own framework, and its version is semver-shaped with three parts; anything else is
// "unknown", never a guess. CocoaPods writes the version as major.minor.patch only, so a pre-release package reads as its release number.
import Foundation

enum CapacitorNativeVersion {
    /// Context key: the version of the native Capacitor runtime. Native adds it, JS never sends it (any JS value is replaced).
    static let contextKey = "capacitor-native"

    private static let maxLength = 64

    /// The context facts native adds: the runtime version, or "unknown". Never empty.
    static func facts(info: [String: Any]?, isMainBundle: Bool) -> [String: String] {
        // The bundle must be Capacitor's own framework (executable "Capacitor", under CocoaPods and the SwiftPM binaries alike): Capacitor linked
        // into some other framework would give that framework's version.
        let ownFramework = (info?["CFBundleExecutable"] as? String) == "Capacitor"
        // The SwiftPM binary is told apart by its two-part "1.0" and by its bundle id, in case a fixed three-part value ever ships.
        let swiftPMBinary = (info?["CFBundleIdentifier"] as? String) == "com.capacitorjs.ios.Capacitor"
        let recorded = isMainBundle || !ownFramework || swiftPMBinary ? "" : parse(info?["CFBundleShortVersionString"])
        return [contextKey: recorded.isEmpty ? WrapperConstants.unknownFact : recorded]
    }

    /// What the production wiring uses: the bundle Capacitor's own classes live in.
    static func fromCapacitorBundle(_ bundle: Bundle) -> [String: String] {
        facts(info: bundle.infoDictionary, isMainBundle: bundle.bundleURL == Bundle.main.bundleURL)
    }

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
            guard first == "-" || first == "+", chars.count > 1, chars.allSatisfy({ tail.contains($0) }) else { return "" }
        }
        return trimmed
    }
}
