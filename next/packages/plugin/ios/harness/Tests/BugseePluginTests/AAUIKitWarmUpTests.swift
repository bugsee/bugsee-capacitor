import UIKit
import XCTest

/// Runs first (XCTest orders classes by name; CI runs the harness serially) and takes the first UIKit touch of
/// the test process, so that a suspected first-use cost is not charged to a test with a one-minute allowance.
///
/// This harness has no host app. In some runs on hosted macOS runners a test that touches UIKit took
/// 50 to 60 s: `testTheRealScreenMapperHasNoMappingForAViewOutsideAWindow` (which does nothing else) was killed
/// at the one-minute default allowance in one run and passed at 55 s in another, and in the process xcodebuild
/// restarted after the kill, a plugin test that reads the screen size stalled about 50 s. Normally such a test
/// takes about 0.3 s. Presumably the first UIKit use in a process is what stalls (earlier tests that drive the real plugin and SDK
/// may or may not have touched UIKit before it); it could not be reproduced
/// locally. Doing the first touch here, in a test with the maximum allowance, keeps that cost out of every
/// other test's allowance. It is not plugin behaviour: an app has a UIApplication from the start. The duration
/// is printed so a CI log shows whether this is where the time goes. A process restarted after some other test
/// is killed is not warmed again.
final class AAUIKitWarmUpTests: XCTestCase {
    override func setUp() {
        super.setUp()
        executionTimeAllowance = 180   // the maximum the CI passes with -maximum-test-execution-time-allowance
    }

    func testTouchTheUIKitSingletonsOnce() {
        let start = Date()
        _ = UIView()
        _ = UIApplication.shared.connectedScenes.count
        _ = UIScreen.main.bounds
        print("UIKit warm-up took \(String(format: "%.3f", Date().timeIntervalSince(start))) s")
    }
}
