// swift-tools-version: 5.9
// SwiftPM manifest for the Bugsee Capacitor plugin.
//
// This is the SPM consumption path — the long-term replacement for
// CocoaPods (which the iOS ecosystem is sunsetting). The matching
// CocoaPods spec is `BugseeCapacitor.podspec`; both build systems
// read the same Obj-C sources from `ios/Sources/BugseePlugin/`.
//
// The Bugsee iOS SDK ships its own SPM repository at
// https://github.com/bugsee/spm . Each SDK release carries the
// matching SwiftPM tag; we depend on the same major.minor as the
// CocoaPods pin tracked in `version.txt`.

import PackageDescription

let package = Package(
    name: "BugseeCapacitor",
    platforms: [.iOS(.v13)],
    products: [
        .library(
            name: "BugseeCapacitor",
            targets: ["BugseePlugin"]
        ),
    ],
    dependencies: [
        .package(
            url: "https://github.com/ionic-team/capacitor-swift-pm.git",
            from: "6.0.0"
        ),
        .package(
            url: "https://github.com/bugsee/spm.git",
            from: "6.1.2"
        ),
    ],
    targets: [
        .target(
            name: "BugseePlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova",   package: "capacitor-swift-pm"),
                .product(name: "Bugsee",    package: "spm"),
            ],
            path: "ios/Sources/BugseePlugin",
            publicHeadersPath: "."
        ),
    ]
)
