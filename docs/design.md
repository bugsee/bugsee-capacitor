# Bugsee Capacitor SDK, next generation: design

Status: scaffold. This is the repository's only SDK: the earlier plugin was never published and was removed (issue 223).
Design notes for the wrapper layer. The decision history of the JS <-> native protocol is `bridge-contract.md`.

## Pins (one file: `../versions.json`, guarded by `../tests/pins.test.ts`)
Android SDK + NDK 7.7.0, Gradle plugin 4.1.2 (apply it in the host app: `android-gradle-plugin.md`); iOS 7.2.0 (SPM tag 7.2.0 of the public SPM package). Checked 2026-12-23 (Gradle plugin; the rest 2026-12-08).

## Floors (owner decision 2026-11-30)
- Capacitor `>=6.0.0` (same range as Sentry Capacitor). Share of `@capacitor/core` downloads last week: v8 78.1%, v7 13.5%, v6 6.2%. v6 is end-of-support upstream; v7 extended support ends 2026-12-08.
- Node `>=18` for consumers (Capacitor 6 CLI needs 18; 7 needs 20; 8 needs 22). Workspace tooling runs on Node 22.
- TypeScript: emitted `.d.ts` must typecheck under 5.0 (94.4% of downloads are >= 5.0). NOT confirmed by the owner.
- Bugsee Gradle plugin (build-time upload of the R8 mapping, native symbols and build info; the host app applies it): every 4.1.x release (the current line) needs AGP 8.6+ and Gradle 8.7+, so it works with the Capacitor 7 and 8 templates, and a Capacitor 6 host (template AGP 8.2.1) must raise AGP and Gradle first. The earlier note "4.0.7 or later" is replaced by the pin (4.1.2) and this toolchain minimum. Steps and the Capacitor 6 decision (raise the host's toolchain; the CLI-only route is unverified): `android-gradle-plugin.md`.
- iOS 15 (Bugsee SDK floor; Capacitor 6 and 7 templates default to 13 and 14, so those apps must raise it, and Xcode 27 refuses below 15 anyway). Android: the SDK's minSdk 21 is below every Capacitor floor, so Capacitor's own minSdk governs.
- iOS packaging: SPM, plus a CocoaPods path for Capacitor 6 (Pods-only) that pulls the published xcframework zip. The Bugsee SDK itself is SPM-only.
- Verified on this machine: a bare Capacitor 6.2.4 app builds on Node 18.20.6 + JDK 17 (Android `assembleDebug`) and on Xcode 27.1 (iOS simulator, deployment target raised to 15). Not verified at the time: Capacitor 7 and 8, Node 20/22 consumers, any plugin code (Capacitor 8 and the plugin code have since run, see `status.md`; Capacitor 7 has not run on either platform: iOS was only compiled with SPM).

## Architecture rules
1. Two layers. Customer API forwards to PUBLIC native APIs. Everything the wrapper exchanges with the SDK itself (own filters, logs, network events, breadcrumbs, lifecycle events, requestData, secure rectangles, report handlers) goes ONLY through the object registered with `setWrapper`.
2. Filters run in JS before submit; submit through the wrapper channel with `requiresFiltering = true` so the embedder's native filter still runs. Fail closed. Wrapper-owned filter getters are NOT shipped on either platform.
3. Register natively before launch. Android: a `ContentProvider` at `initOrder` 200 extending `BugseeExtensionInitProviderBase`. Plugin 4.0.7 to 4.1.2 strip only nine known class names, but the name still avoids `Bugsee*InitProvider`. iOS: register at plugin load, before any launch; never `dispatch_sync` to main from the bridge queue. Adopt the Android `com.bugsee.wrapper-hold` startup hold and call `onWrapperReady()` once secure regions are known.
4. iOS wrapper SPI is imported as `import Bugsee.SPI` / `@import Bugsee.SPI;`, has no compatibility promise: pin SPM `exact:`.
5. Crash signals: `capture.crash-signals` is optional. When the customer passes none the plugin sends nothing and each SDK applies its own default (128 at the pinned versions per the published option manifests). The wrapper type string is `capacitor` (owner decision 2026-12-23, bridge-contract A50). Nothing is invented here.
6. A Capacitor app is a WebView. Secure regions come from DOM elements (`getBoundingClientRect`), converted per platform (iOS points, Android physical pixels) before rounding outward, re-measured continuously, per webview and modal, fail closed on unknown origin. The `vh` payload comes from the DOM/app framework tree, never text content.
7. Nothing from a native error message or user value goes into a reject or a log; enforced by a scanner over the shipped sources.
8. Enum values and option keys come from the pinned SDK artefacts (committed tables) and are tested, never hand-written; re-derived on every version bump.
9. Wrapper policy: at most 5 attachments of 3 MB each, enforced by the wrapper (confirmed by the owner; `status.md`, item 6 under "Open owner decisions", marked confirmed).

## Layout and ownership
```
./
  versions.json            orchestrator
  package.json, tsconfig.base.json, tests/   orchestrator (shared)
  packages/plugin/
    src/core/**            WP-core    (channel, identity, lifecycle, filters)
    src/privacy/**         WP-privacy (secure regions, report value rules, options registry, safety helpers, raw-message scanner)
    src/index.ts           orchestrator (integration)
    android/**             WP-android
    ios/**, Package.swift, BugseeCapacitor.podspec   WP-ios
  docs/                    orchestrator
```
Later phases: customer-facing API, symbol upload and build integrations (Android: the Gradle plugin in the host app, `android-gradle-plugin.md`; iOS: dSYM upload from a build phase, `ios-dsym-upload.md`; build registration from the scheme's Archive post-action, `ios-build-registration.md`; the JS bundle's source maps: `source-maps.md`).

## Public API surface
- `src/index.ts` is the whole public API: one explicit list of names, never `export *`. Values: `Bugsee`, `LogLevel`, `BugseeError`, and the constant `LIFECYCLE_EVENT_NAMES` (the known lifecycle event names a customer matches on). Types: every type that appears in a facade method signature (`BugseeApi` and its parts, option and event shapes: `LaunchOptions` with `SharedLaunchOptions`, `IosLaunchOptions`, `AndroidLaunchOptions`, generated from the option tables).
- Runtime, bridge, registry, option helpers, channel/filter classes and all other constants are internal. Tests import them by source path (`packages/plugin/src/...`).
- `createBugsee` (a facade over an injected bridge/platform) is not customer API. It lives in the `@bugsee/capacitor/testing` subpath (`src/testing.ts`, with `BugseeDeps`) for tests that inject a mock bridge.
- The rule for later PRs: a new facade method adds the types its signature uses to `index.ts` and the names to the pinned lists in `tests/public-api.test.ts` in the same PR. The test fails with the added and removed names when they differ.

## Known limitations and open items
- Capacitor logs plugin payloads in debug builds (bridge-contract A13). Tokens and forwarded lines can leak into logcat/console. Needs customer docs and possibly a runtime warning.
- Console-echo drop is deferred: it needs wrapper-owned filter getters, which neither SDK ships. Automatic console capture (A39) therefore can duplicate a line the native SDK also records, and `setLogFilter` does not reach that native copy (redaction gap, #158: Capacitor's `Capacitor/Console` logcat line on Android, device-verified; the iOS stdout copy was seen on an iPhone, 2026-12-23, #163); documented, with the switches that avoid it (Capacitor's `loggingBehavior: none` (read from its sources), an app-owned native log filter, `captureLogs: false` (the last two not device-verified)). Closing it needs the public filter slot (rules 1 and 2) and is an owner decision (`status.md` decisions 3 and 8).
- Device and simulator behaviour: a physical Android device and an iPhone ran the Playground on 2026-12-23 (`examples/playground/VALIDATION.md`: on Android a crash signal sent from outside and secure rectangles; on iOS crash signals and an exception raised from inside the app (six signals, a background-thread signal, an NSException; some of them software-raised, not hardware faults) and secured boxes in report screenshots); still not verified: wrapper hold behaviour beyond a normal launch, a native fault raised inside native code on Android, bridge null/long-number/surrogate handling and call ordering on a device, and secure-rectangle accuracy on iOS.
- Open owner decisions: TypeScript floor; for console capture (bridge-contract A39): whether it prints object values by default (`status.md` decision 7) and whether it needs a switch that drops only the native copy (decision 8).

## Packaging decisions
- The package is **ESM only** (`"type": "module"` and an `exports` map). A Capacitor app is always bundled (Vite, webpack, Rollup), so consumers import it through their bundler (which must handle a JSON import: it reads `@capacitor/core/package.json` for the Capacitor version, A12; Rollup needs `@rollup/plugin-json`); loading it with a bare `require` on Node 18 is not supported. `engines.node >=18` describes the toolchain that runs the bundler and the CLI.
- The package is `"private": true` until the first release (issue 20), so `npm publish` fails by design. Nothing from this repository was ever published as `bugsee-capacitor` or `@bugsee/capacitor`; the package name is `@bugsee/capacitor` (issue 224: the Capacitor CLI derives the Gradle project `:bugsee-capacitor` and the pod, Swift package and product `BugseeCapacitor` from it, so the podspec and `Package.swift` names stay; the CLI binary keeps the name `bugsee-capacitor`, and so do the markers and the `.bugsee-capacitor-setup.json` record that the setup writes into a project, because `--undo` finds what it wrote by them; the README, "Set up the build integrations", documents the command); the earlier plugin was removed and the workspace moved to the repository root (issue 223), so the release needs no cut-over step beyond removing `private` and setting the version.
- Workspace tooling (the root `package.json`) requires Node `>=22.12.0`, the minimum of the locked Vite release.
