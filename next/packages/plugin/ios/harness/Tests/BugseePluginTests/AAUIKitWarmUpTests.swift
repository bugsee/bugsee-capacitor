import UIKit
import XCTest

/// Runs first (XCTest orders classes by name) and pays, once per test process, for UIKit's first-use set-up.
///
/// This harness has no host app, so the first time a test process touches UIKit (a view, the application
/// object, the main screen) UIKit connects to the simulator's display and window services. On a hosted macOS
/// runner that connection sometimes takes close to a minute, and the first test that happened to touch UIKit
/// (`testTheRealScreenMapperHasNoMappingForAViewOutsideAWindow`, which does nothing else) was killed by the
/// one-minute default allowance. Locally the same call takes under a millisecond. Doing it here, in a test
/// with the maximum allowance, keeps the cost out of every other test's allowance; it is not a plugin
/// behaviour and an app has a UIApplication from the start.
final class AAUIKitWarmUpTests: XCTestCase {
    override func setUp() {
        super.setUp()
        executionTimeAllowance = 180   // the maximum the CI passes with -maximum-test-execution-time-allowance
    }

    func testTouchTheUIKitSingletonsOnce() {
        _ = UIView()
        _ = UIApplication.shared.connectedScenes.count
        XCTAssertGreaterThan(UIScreen.main.bounds.width, 0)
    }
}
