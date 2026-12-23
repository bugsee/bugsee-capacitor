// Wrapper identity constants. ONE place for the wrapper type on iOS.
// The final value (owner decision); identifies this wrapper in the launch options.
// The version is a constant guarded by a harness test against package.json.
import Foundation

enum WrapperConstants {
    static let wrapperType = "capacitor"
    static let wrapperVersion = "0.0.0"
    /// Used for any identity fact that is missing or empty.
    static let unknownFact = "unknown"
    static let lifecyclePrefix = "com.bugsee.lifecycle."
    static let optionPrefix = "com.bugsee.option."
    static let crashSignalsOption = "com.bugsee.option.capture.crash-signals"
    static let launchWrapperInfoKey = "wrapper_info"
    static let dataRequestDeadline: TimeInterval = 0.450
    static let stopSafetyDeadline: TimeInterval = 10
    /// Per-publish rectangle cap; the same 4096 as the Android package. Over it the publish is
    /// rejected `invalid` AND, for a valid surface on the current page, `main` fails closed.
    static let maxRectanglesPerPublish = 4096
}
