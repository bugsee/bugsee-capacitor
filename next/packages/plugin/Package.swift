// swift-tools-version:5.9
// Owned by the iOS work package. Native versions are pinned in ../../versions.json;
// tests/pins.test.ts fails on drift.
// The Bugsee SPI is not covered by a compatibility promise: pin EXACTLY.
// Capacitor: capacitor-swift-pm publishes tags 6.0.0 ... 8.x (verified with `git ls-remote`
// on 2026-11-30). A Capacitor 6 host is CocoaPods-only (see BugseeCapacitor.podspec); this
// manifest serves Capacitor 7/8 hosts (CapApp-SPM) and the unit-test harness.
import PackageDescription

let package = Package(
    name: "BugseeCapacitor",
    platforms: [.iOS(.v15)],
    products: [.library(name: "BugseeCapacitor", targets: ["BugseePlugin"])],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", "6.0.0"..<"9.0.0"),
        .package(url: "https://github.com/bugsee/spm", exact: "7.1.0")
    ],
    targets: [
        .target(
            name: "BugseePlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "Bugsee", package: "spm")
            ],
            path: "ios/Sources/BugseePlugin"
        )
    ]
)
