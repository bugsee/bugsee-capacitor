// swift-tools-version:5.9
// NOT PUBLISHED. Unit-test harness for the iOS plugin: depends on the plugin package by path,
// so the tests compile exactly the published sources. Run (simulator):
//   xcodebuild test -scheme BugseeHarness -destination 'platform=iOS Simulator,name=<device>'
import PackageDescription

let package = Package(
    name: "BugseeHarness",
    platforms: [.iOS(.v15)],
    dependencies: [.package(name: "BugseeCapacitor", path: "../..")],
    targets: [
        .testTarget(
            name: "BugseePluginTests",
            dependencies: [.product(name: "BugseeCapacitor", package: "BugseeCapacitor")],
            path: "Tests/BugseePluginTests"
        )
    ]
)
