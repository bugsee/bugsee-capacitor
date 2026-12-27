# @bugsee/capacitor

Bugsee SDK for Capacitor: crash and bug reporting with video, network and logs.
Sign up at [https://www.bugsee.com](https://www.bugsee.com).

## Status of the package

The package `@bugsee/capacitor` in [`packages/plugin`](packages/plugin) is marked `"private": true` (version `0.0.0`), so `npm publish` refuses it by design. The release
workflow is tracked in [#20](https://github.com/bugsee/bugsee-capacitor/issues/20). Nothing was ever published as `bugsee-capacitor` or `@bugsee/capacitor`, and the earlier plugin was removed
(see [`docs/design.md`](docs/design.md), "Packaging decisions").

There is no release to install from a registry: when this README was last checked (2026-12-25), `npm view @bugsee/capacitor` found no package on the npm
registry. Build and install it from this repository, as below.
What the package does is described in [`docs/status.md`](docs/status.md), including what has and has not been run
(nothing has run against a real token yet).

## Versions

The native SDK versions and the host ranges are pinned in [`versions.json`](versions.json), the one source of truth for them (`tests/pins.test.ts` fails when a copy disagrees,
and `tests/readme.test.ts` checks the version numbers of this table's rows (including the Node version CI runs, the Android minSdk of Capacitor 6 and the Capacitor 6 template's iOS target), the version texts of the install section, the Gradle plugin minimums, that the names in the API
overview are facade functions, and that the relative links and code-formatted repository paths exist; other prose is not checked).

| What | Version |
|---|---|
| Bugsee iOS SDK | 7.2.0 (Swift package `https://github.com/bugsee/spm`, tag 7.2.0) |
| Bugsee Android SDK (`bugsee-android`, `bugsee-android-ndk`) | 7.7.0 |
| Bugsee Gradle plugin for Android (`com.bugsee.android.gradle`) | 4.1.2 |
| iOS deployment target | 15.0 |
| Android `minSdk` | the host app's (the SDK's floor is 21; Capacitor 6 raises it to 22) |
| `@capacitor/core` (peer) | >=6.0.0 (on iOS with SPM the plugin accepts `capacitor-swift-pm` below 9.0.0 only) |
| Node | >=18 (the `engines` declaration; CI runs Node 22.12) |

## Install

The package is not on the registry (see above), so pack it from a checkout and install the tarball in your app:

```sh
git clone https://github.com/bugsee/bugsee-capacitor.git
cd bugsee-capacitor
npm ci                            # workspace tooling needs Node 22.12 or later
npx tsc -b packages/plugin        # builds packages/plugin/dist, which the tarball carries
cd packages/plugin && npm pack    # writes bugsee-capacitor-0.0.0.tgz (npm turns `@bugsee/capacitor` into `bugsee-capacitor` in the file name)

cd /path/to/your-app
npm install /path/to/bugsee-capacitor/packages/plugin/bugsee-capacitor-0.0.0.tgz
npx cap sync
```

Once it is published, the install is `npm install @bugsee/capacitor`. The package name is scoped. What `npx cap sync` derives from it was checked with real `npx cap sync` runs on
Capacitor CLI 6.2.4 and 8.7.1 (`docs/status.md` records both). `tests/package-name.test.ts` pins the derivation against the Capacitor CLI that the Playground installs.
The Gradle project is `:bugsee-capacitor` (the Capacitor CLI drops the `@` and turns the `/` into `-`), the CocoaPods pod and the Swift package and product are `BugseeCapacitor`
(the CLI camel-cases the package name, which is why `packages/plugin/BugseeCapacitor.podspec` and `packages/plugin/Package.swift` keep that name), and the plugin is found at `node_modules/@bugsee/capacitor`.

The package is ESM only: import it through your bundler (Vite, webpack, Rollup). Rollup needs `@rollup/plugin-json`: the package imports `@capacitor/core/package.json` to report the Capacitor version to Bugsee. The sample app in
[`examples/playground`](examples/playground) uses the workspace folder directly (`"@bugsee/capacitor": "file:../../packages/plugin"`).

### iOS: Swift Package Manager or CocoaPods

- **SPM** (Capacitor 7 and 8 hosts, though per `docs/status.md` Capacitor 7 has only been compiled with SPM, not run; a Capacitor 6 host is CocoaPods-only): `packages/plugin/Package.swift` depends on `capacitor-swift-pm` (6.0.0 up to, not including, 9.0.0) and on the Bugsee SPM package with
  `exact: "7.2.0"`. The wrapper uses an SDK interface that has no compatibility promise, so the SDK version is exact, not a range.
- **CocoaPods** (Capacitor 6; CocoaPods on Capacitor 7 or 8 has not been tried here): `packages/plugin/BugseeCapacitor.podspec` downloads the published Bugsee xcframework zip for 7.2.0,
  checks its SHA-256 against the pinned value, and installs it into the plugin folder (the Bugsee SDK itself is SPM-only).
  The plugin folder must be writable. `BUGSEE_IOS_SDK_ZIP` points it at a local copy of the zip to install offline.
- Deployment target 15.0: the Capacitor 6 template defaults to 13.0 (and its Podfile has `platform :ios, '13.0'`), so raise it in your app (`docs/design.md` says the Capacitor 7 template defaults to 14; that was not checked here).

### Android

The plugin declares `com.bugsee:bugsee-android` and `com.bugsee:bugsee-android-ndk`, both 7.7.0. Nothing else to add for the SDK itself.

## Set up the build integrations

Run the command from your app's root, after installing the package (see "Install" above). The package has one binary, named `bugsee-capacitor`, and `npx @bugsee/capacitor` runs it: use this form,
because the unscoped name `bugsee-capacitor` is not this package and `npx` would look it up on the registry when the package is not installed locally.
(With the package installed, `npx bugsee-capacitor setup` runs the same binary.)

```sh
npx @bugsee/capacitor setup --dry-run   # prints a diff of what it would change, writes nothing
npx @bugsee/capacitor setup             # Bugsee Gradle plugin (Android) and the iOS Archive post-action
npx @bugsee/capacitor setup --undo      # removes exactly what it added
```

`npx @bugsee/capacitor setup --help` lists the options (`--android`, `--ios`, `--ios-mode post-action|dsym-phase|both`, `--ios-target`,
`--ios-configuration`, `--root`). The command is idempotent and never writes your app token: it tells you where the token goes.
It refuses, without changing a file, when it cannot edit a project safely (for example an Android Gradle Plugin (AGP) older than 8.6.0 or a Kotlin
script build file); the docs below give the manual steps (the Bugsee Gradle plugin also needs the Kotlin Gradle plugin on the build classpath, even in a Java-only app, which the command adds unless the project already declares one).

- **Bugsee Gradle plugin** (`com.bugsee.android.gradle` 4.1.2, required for build-time upload of the R8 mapping, native symbols and build
  registration; the app, not the Capacitor plugin, applies it; it needs AGP 8.6.0 or later and Gradle 8.7 or later, so a Capacitor 6
  host must raise both): [`docs/android-gradle-plugin.md`](docs/android-gradle-plugin.md).
- **iOS dSYM upload and build registration** (Run Script phase or Archive post-action, needs `@bugsee/cli` in your app's `devDependencies` or `bugsee-cli` on the build's `PATH`):
  [`docs/ios-dsym-upload.md`](docs/ios-dsym-upload.md) and [`docs/ios-build-registration.md`](docs/ios-build-registration.md).
- **JavaScript source maps** (build plugins from the public `bugsee/bugsee-javascript` repository; stamp, upload, delete before `cap sync`):
  [`docs/source-maps.md`](docs/source-maps.md).
- **Build token check** (some builds record a fingerprint of the token they upload for, and `launch()` compares it with its own; which builds record one depends on the
  setup mode and on where the token is given, and the mismatch line goes only to a diagnostic sink, which the default `Bugsee` import does not have; read the doc
  for what an app sees today):
  [`docs/build-token-check.md`](docs/build-token-check.md).

## Use it

```ts
import { Bugsee } from '@bugsee/capacitor';

await Bugsee.launch('<your-app-token>', {
  reportingTriggersShake: true,
  captureLogsLevel: 'Info',
});
```

`LaunchOptions` has typed camelCase names shared by both platforms, plus `ios` and `android` sections for options that exist on one platform
only. An option no platform accepts, or a wrong value, rejects with `bugsee.launch.invalid`. A `launch()` while the SDK is launching or launched, or after it stopped on its own and before `stop()` is called, returns the first result and ignores the new token and options (options that are not an object still reject `bugsee.launch.invalid`); to change options,
`await Bugsee.stop()` and launch again, or call `Bugsee.relaunch(options)`.

Failures reject, or throw for the synchronous methods, with a code only (`bugsee.<op>.<invalid|unavailable|failed|stale>`, class `BugseeError`; `testJsCrash()` is the exception, it throws a plain `Error` on purpose); native error text never reaches JavaScript.

### API at a glance

`packages/plugin/src/index.ts` is the whole public API: the values `Bugsee`, `LogLevel`, `BugseeError`, `LIFECYCLE_EVENT_NAMES`, and the types of the facade.
(`@bugsee/capacitor/testing` is a separate entry point for tests that inject a mock bridge.)

```ts
// Lifecycle
Bugsee.launch(token, options?)      Bugsee.relaunch(options?)      Bugsee.stop()
Bugsee.getStatus()                  Bugsee.isLaunched()
Bugsee.onStatusChange(listener)     Bugsee.onLifecycleEvent(listener)
Bugsee.getLaunchOptions()           Bugsee.getHostLaunchOptions()
Bugsee.deleteCollectedDataOnDevice(options?)

// Data
Bugsee.setUserIdentifier(id)        Bugsee.getUserIdentifier()     Bugsee.clearUserIdentifier()
Bugsee.setAttribute(name, value)    Bugsee.getAttribute(name)      Bugsee.getAllAttributes()
Bugsee.clearAttribute(name)         Bugsee.clearAllAttributes()
Bugsee.event(name, params?)         Bugsee.trace(name, value)

// Reports
Bugsee.upload(summary, description?, options?)     Bugsee.showReportDialog(options?)
Bugsee.createReport(options?)       Bugsee.notify(title, options?)
Bugsee.setReportHandler(handler | null)
Bugsee.setAppearance(colors)        Bugsee.getAppearance()

// Errors
Bugsee.logException(error, options?)   Bugsee.logUnhandledException(error)
Bugsee.setGlobalErrorsAsCrash(enabled) Bugsee.testNativeCrash()    Bugsee.testJsCrash()

// Capture
Bugsee.log(message, level?)         Bugsee.addBreadcrumb(breadcrumb)   Bugsee.addNetworkEvent(event)
Bugsee.setLogFilter(f | null)       Bugsee.setNetworkFilter(f | null)  Bugsee.setBreadcrumbFilter(f | null)
Bugsee.setConsoleCapture(on)        Bugsee.setNetworkCapture(on, options?)
Bugsee.setNavigationCapture(on, options?)
Bugsee.captureViewHierarchy()

// Privacy
Bugsee.secure(element)              Bugsee.setSecureRectangles(rects)
Bugsee.startBlackout()              Bugsee.endBlackout()           Bugsee.isBlackout()

// Performance
Bugsee.startTransaction(name, operation, attributes?)   // then span.startChild(...), span.finish()
```

Every name above is in `BugseeApi` (`packages/plugin/src/bugsee.ts` and the `*Api` interfaces it extends). The bridge to the native
plugins is documented in [`docs/bridge-contract.md`](docs/bridge-contract.md) (the contract) and
[`docs/bridge-semantics.md`](docs/bridge-semantics.md) (a measured experiment on how Capacitor carries nulls, numbers, lone surrogates and call order; it also lists which thread the plugin makes each iOS SDK call on); which calls are bridged and which run in
JavaScript only is in [`docs/gap-audit.md`](docs/gap-audit.md) (its bridged-method list is pinned by a test; its notes lag behind `status.md`). In a browser (no native SDK) `launch()` and `relaunch()` check their
options and then do nothing; the web platform as a whole is listed as not started in `status.md` (step P2-6), so treat other calls there as untested.

### Known limits

- Console lines of the WebView can reach the native log capture as well, so a line can appear twice, and `setLogFilter` does not reach the native
  copy (redaction gap, tracked as [#158](https://github.com/bugsee/bugsee-capacitor/issues/158) for Android and [#163](https://github.com/bugsee/bugsee-capacitor/issues/163) for the iOS copy; details in [`docs/design.md`](docs/design.md)).
- Capacitor logs plugin payloads in debug builds, so a token passed to `launch` can show up in logcat or the Xcode console. On an iPhone those per-call lines reached the session log
  (the one that held a token was the result of a stored-value read), so a token can end up in a report. Set Capacitor's `loggingBehavior` to `none`
  (`production` keeps logging on in every build; that this stops the native copy has not been checked on a device); see A13 in
  [`docs/bridge-contract.md`](docs/bridge-contract.md).
- Network filters: `setNetworkFilter` applies to the requests the wrapper records from the WebView (`fetch`, `XMLHttpRequest`, WebSocket). Traffic the native SDK
  records itself (CapacitorHttp-routed requests, other plugins' native HTTP) is seen only by the native filter and the SDK's default sanitizer, and while the SDK's own
  in-page capture is active (Android) a page request is also recorded by it without passing the JS filter. For the same reason `captureWebviewNetwork: false` or
  `captureWebviewWebsocket: false` stops only the wrapper's capture and is not a privacy opt-out; `captureNetwork: false` is the off switch for all network capture.
- Nothing has run against a real token yet; the current verification state is in [`docs/status.md`](docs/status.md).

## Contributing and the sample app

[`examples/playground`](examples/playground) is a sample app and the device-verification tool (its README explains how to run it with a
token pasted or scanned on the device). Run the tests with `npm ci && (cd examples/playground && npm ci) && npx vitest run` (the suite includes the Playground's tests).
