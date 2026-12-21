// swift-tools-version:5.9
// Skeleton: replaced by the iOS plugin in part 5.
// Native versions are pinned in ../../versions.json; tests/pins.test.ts fails on drift.
import PackageDescription

let package = Package(
    name: "BugseeCapacitor",
    platforms: [.iOS(.v15)],
    products: [.library(name: "BugseeCapacitor", targets: ["BugseePlugin"])],
    dependencies: [
        .package(url: "https://github.com/bugsee/spm", exact: "7.1.0")
    ],
    targets: [
        .target(name: "BugseePlugin", dependencies: [.product(name: "Bugsee", package: "spm")], path: "ios/Sources/BugseePlugin")
    ]
)
