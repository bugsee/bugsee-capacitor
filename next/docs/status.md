# Status of the next-generation Bugsee Capacitor SDK (as of 2026-12-21)

Delivered as a stack of seven pull requests, merged into `main` in order: 1 workspace, pin file and bridge contract (#10); 2 JS core (#11); 3 privacy core (#12); 4 Android plugin (#13); 5 iOS plugin (#14); 6 runtime wiring, cross-package tests, CI and docs (#15); 7 phase 2 facade and Playground (#16). No test launches the real SDK or contacts a Bugsee endpoint. The legacy SDK at the repository root is untouched.

## Progress snapshot (2026-12-21)

**Phase 2 plan** (customer-facing layer plus the Playground sample app), by step:

| Step | Scope | State |
|---|---|---|
| P2-0 | Gap audit of the customer calls (`gap-audit.md`, pinned by a test) | done (#16) |
| P2-1 | Facade: launch, stop, status, typed option gate, startup hold after page settle; Playground Setup with paste or QR | done (#16) |
| P2-2 | Data (A29), errors (A30), capture, `deleteCollectedDataOnDevice` (A28); Playground Capture, Data and Errors tabs | done on TS, Android and iOS (#16) |
| SDK adoption | Android 7.7.0 and iOS 7.2.0 (pins, manifests, checksum) | done (#16) |
| Launch options in Setup | Explicit crash-signals choice, crash-detection and breadcrumb toggles (stored) | done (#16 review fixes); Setup also sets the log level through the typed options; a full editor for every option is not planned (Setup offers the options a sample needs) |
| Lifecycle API | `onLifecycleEvent`, `onStatusChange`, `isLaunched` on the facade (A33, #48); Playground Lifecycle tab | done (TS only; no new native method) |
| Typed launch options | `LaunchOptions` with generated camelCase names, `ios` / `android` sections and the raw keys (A35, #50); Setup uses them | done on TS (JS only, no native change) |
| P2-3 | Privacy: `Bugsee.secure()`, `<bugsee-secure>`, blackout, secure activities; Privacy tab | blackout done on TS, Android and iOS with a Privacy tab (A34); secure helpers and secure activities not started |
| P2-4 | Reports and feedback: upload, createReport, dialog, report handler, attachments; Reports tab and demo shop | `upload` and `showReportDialog` done on TS, Android, iOS and the Playground (A31); createReport, report handler and attachments not started |
| P2-5 | Performance spans, DOM view-hierarchy walker; Perf tab; run through `VALIDATION.md` | not started |
| P2-6 | Web platform (no-op with one warning), packaging, docs, migration notes | not started |
| Also open | Home tab; console capture | not started |

**Review round (2026-12-21).** Every open review thread on #10 to #16 was triaged against the code and either fixed test-first, answered with the evidence that it was already fixed, or answered with the reason it is not a defect. Fixes, by PR:
- #12: a hung page-change refresh is abandoned by the registry's own timer; the `track()` calls of one task coalesce into one publish.
- #13 (Android): launch resolves unless the SDK refuses synchronously (A27); stop fails after 10 s without completion (A17); commit-mode navigation is robust to a foreign or replaced web view client and keeps the old page's rectangles until the commit; `responseCode` and breadcrumb `timestamp` validation match iOS; secure rectangles are served from one immutable snapshot computed under the serve lock; `viewportScale` must be 1 within 1e-6 (A8); the lifecycle drain is owner-aware.
- #14 (iOS): queued animation retries stop once tracking is inactive; launch is refused if the options cannot be built; the stop deadline starts at the call; any ancestor scale, rotation or mirror fails closed (only a pure translation converts; the tolerance needs a device check); the commit script is added once per content controller; WebKit navigation tests no longer depend on runner networking.
- #15: `stop()` shares one teardown; the runtime reads the page scale from the global window when no window is passed (the default `Bugsee` instance masked the whole display before); `releaseStartupHold()` re-confirms `main` after a page change; CI pins Xcode 26.3, matches the simulator runtime to the SDK, pre-boots it, uploads the result bundle on failure, keeps `main` runs, and has a manual trigger; vitest resolves `bugsee-capacitor` to the workspace source.
- #16: see "Review fixes (PR 16)" below; also, a `launch()` called during a `stop()` starts again after that stop, a `launch()` after a failed native stop retries the stop first, and global error capture is throttled (identical reports within 2 s dropped, at most 10 per second).

**Verified on the blackout branch (#82), on top of main at the merge of #81** (run locally): vitest 41 files, 1495 tests (including the Playground's); `tsc -b` clean; Android harness 296 JVM tests plus the merged-manifest check; iOS harness 228 tests on a simulator plus the SPM compile; raw-message scanner 0 findings. GitHub CI (`next-ci`: js, android, ios, playground-android) is green on the final heads of #15 and #16. One `ios` run on #15 hit a one-minute main-thread stall on the hosted runner in a test that does no work (`ScreenMappers.real(UIView())`), during WebKit process start-up, and passed on re-run: hosted-runner WebKit start-up remains a flake risk.

**Not verified.** Nothing has run on a device, against a real token, or against the real SDK launched. `examples/playground/VALIDATION.md` is a manual checklist nobody has run. There is no iOS Playground CI job.

**Next, in order:** a device run of `VALIDATION.md` on Android and iOS; then P2-3 privacy.

## What exists
Phase 1, wrapper layer only: `next/packages/plugin/` = JS core (identity, lifecycle, channel, JS filters, data requests), privacy core (secure regions, report values, option/enum tables and the registry that gates customer input, safety helpers, the raw-message scanner in `next/tools/privacy`), Android native plugin with the early-registration provider, iOS native plugin with SPM and a CocoaPods path, the runtime wiring (`src/runtime.ts`), the pin file `next/versions.json` with its drift guard, and cross-package tests. Contract and decision history: `bridge-contract.md`. Measured bridge behaviour: `bridge-semantics.md`.

Phase 2 (in progress): the `Bugsee` facade (launch/stop/status, data, errors, capture, lifecycle observation) and the Playground sample app in `next/examples/playground`; see `gap-audit.md` for what is bridged. Adopted SDKs: Android 7.7.0, iOS 7.2.0.

Not built (later phases): privacy helpers (secure regions helpers and secure activities; blackout is built), created reports and the report handler (`upload` and `showReportDialog` exist), performance spans, DOM view-hierarchy (`vh`) walker, symbol upload, build integrations, report proxy (report handlers only pass through and always complete).

## Verified (what was actually run)
- `cd next && npm ci && npx vitest run`: 41 files, 1495 tests (including the Playground's unit tests) (pin guard, cross-package tests over TS / Android / iOS, runtime integration tests over an in-memory bridge, the raw-message scanner over the package). `npx tsc -b packages/plugin` is clean. Each drift guard was shown failing by mutating the copies it compares.
- Android: `./gradlew harnessCheck` (JVM tests against the pinned 7.7.0 artefacts plus a merged-manifest check: provider at initOrder 200, hold set, NDK provider present). JDK 17, Gradle 8.2.1 wrapper (checksum verified).
- iOS: `xcodebuild test` on an iPhone simulator (228 tests, including real WKWebView page-start and bfcache tests), SPM builds against capacitor-swift-pm 6.2.4 and 8.6.3, and a real `cap sync` plus build of a bare Capacitor 6.2.4 app through the CocoaPods path (the podspec downloads the pinned zip and verifies its SHA-256).
- Capacitor floor: a bare Capacitor 6.2.4 app builds on Node 18 (Android, JDK 17) and with a current Xcode (iOS simulator, deployment target raised to 15).
- Bridge behaviour measured on an iOS 18.5 simulator and an Android API 33 emulator, Capacitor 6.2.4 and 8.6.3 (`bridge-semantics.md`): nested nulls are kept on both; integers are exact to 2^53; a lone surrogate passes through plain strings on both, but `\ud800` in JSON text fails the native JSON parse on iOS only, so replacing lone surrogates before `JSON.stringify` is required; void and returning plugin calls ran in program order on both.
- CI (`.github/workflows/next-ci.yml`): vitest, `tsc` and the raw-message scanner; the Android Gradle harness; the iOS XCTest harness plus an SPM compile.

## NOT verified (do not read as working on a device)
- Nothing was run with the real Bugsee SDK launched: no real native crash by signal (NDK path), no wrapper-hold behaviour, no early registration before launch on a device, no secure-rectangle accuracy against screenshots or video, no report-handler behaviour, no `vh`, no upload. Plugin code was tested with fakes and compiled against the pinned SDKs only.
- Capacitor 7 and 8 were only compiled (iOS SPM) or not exercised (Android plugin): a floor of 6 is verified for the bare app only.
- Android with the Bugsee Gradle plugin 4.1.1 applied in a real app (provider survival was only inspected statically in the published plugin jar).
- iPad Split View / Stage Manager / external displays, keyboard visual-viewport offset, bfcache on Android, renderer loss without a reload, display density overrides (Android fails closed on a dpr/density mismatch over 0.5%), content insets (iOS fails closed).
- The podspec path only ran inside `cap sync` of a Capacitor 6 app; `pod lint` and a published-pod flow were not tried.
- The option and enum tables (`options.json`, `enums.json`, `data.ts`, `GeneratedOptions.java`, `GeneratedOptions.swift`) are generated by `next/tools/options/generate.mjs` from the option manifests the native SDKs publish at `download.bugsee.com/sdk/options/<platform>/<version>.json`, committed byte for byte under `next/tools/options/fixtures/` with their SHA-256. Generation is offline and reproducible; CI (the `js` job, plus `tests/options-tables.test.ts`) fails when a committed table differs from a fresh generation or a fixture is not the version `versions.json` pins. `tools/options/refresh-fixtures.mjs` re-downloads the pinned versions (run it after changing a pin; a real table change also needs the SHA pins in `options-registry.test.ts` and the entry count in `OptionsGateTest.java` updated). The manifests carry no enum constants beyond the enums options reference, so `tools/options/enum-constants.json` holds the few public constant tables and the iOS constant-name prefixes. The Android allow-list is also checked against the pinned AAR's public option constants in both directions and against `options.json` by a cross test. Open: the Android allow-list leaves out the leak-detection options (`detect.memory_leaks*`, `detect.thread_leaks`, module `bugsee-android-leak`); `options.json` lists them flagged `nativeUnsupported`: JS value-checks them, names them in the `launch.options dropped` diagnostic and does not forward them.

## Open owner decisions
1. Default `capture.crash-signals` mask for a WebView host and the wrapper type string (provisional `capacitor`). `launch` rejects `bugsee.launch.invalid` without an explicit mask: nothing is invented.
2. TypeScript floor (assumed 5.0 for the emitted `.d.ts`; checked with 5.0.4).
3. Console-echo drop is deferred: it needs wrapper-owned filter getters, which are not shipped; using the public filter slots would break the two-layer rule.
4. Customer docs must tell users to disable Capacitor's debug payload logging (bridge-contract A13): Capacitor logs plugin payloads (tokens, forwarded log lines) at verbose level in debug builds.
5. `releaseStartupHold()` (Android startup hold) is NOT called automatically: the customer-facing layer must call it once the page's secure components have registered, or Android stays blacked out (fail closed).
6. Attachment policy: the wrapper enforces 5 attachments of 3 MB each on its own path. Confirmed by the owner.

## Review fixes (PR 16)
- Facade: a failure after native launch (page-ready, startup-hold release) now stops native too; `stop()` tracks whether native is running, so a failed native stop can be retried; concurrent stops share one native stop and a launch called during a stop waits for it. The crash-capture decision is read once, before any await.
- Facade: a launch after a failed native stop first retries that stop (shared with any concurrent `stop()`); if it fails again, or a stop the launch was queued behind fails, `launch()` rejects with the stop's code and native launch is not called, so the SDK is never started over a running one. Playground: after a failed Stop, Save / Scan / Launch stay disabled until a Stop succeeds.
- Errors: stack parsing has length caps (64 KB per stack, 2048 characters per line), maps a line or column outside 32 bits to 0, and no longer turns a blank V8 line into a frame. iOS rejects a non-integral or out-of-32-bit frame position as `invalid` (it trapped before), as Android does. Android `testNativeCrash` now really crashes (scheduled on the main looper instead of being caught and rejected `failed`).
- Errors: global capture (window `error`, unhandled rejections) is throttled: an identical error (name, message, top frame) is dropped for 2 s, at most 10 captured reports go out per rolling 1 s, and one count-only sink diagnostic is emitted per window that dropped something. The customer's own `logException` / `logUnhandledException` calls are not throttled (contract A30).
- Data: attribute, event and trace JSON goes through `toJsonText` (lone surrogates replaced); a throwing getter in event params rejects `bugsee.event.invalid`.
- Android allow-list regenerated for 7.7.0 (`detect.exit.memory_limit`, and the deprecated `capture.webview.domain-allowlist`).
- Playground: Setup has an explicit crash-signals choice and crash-detection / breadcrumb toggles (stored); launch is blocked until a mask is chosen; browser launch is a reported no-op; token changes are disabled while launched; stop failures are shown; the scanner releases a late camera stream.
- Contract: the phase-2 amendments that reused A25-A27 are now A28-A30.

## Known minors left open
- Blackout (A34): the iOS behaviour that `stop` ends a blackout is taken from the pinned SDK's public header; no test launches the real SDK, so only the never-launched half (a blackout made before launch survives a stop) is run against the real SDK in the iOS harness. Android's equivalents (honoured before launch from 7.4.0, ended on stop) are taken from the public React Native wrapper's notes and are not run either. Needs a device check (`VALIDATION.md` rows 31 to 34).
- `launch()` after the SDK stopped on its own (for example a later native failure, contract A27) returns the cached result of the earlier launch and does nothing. Call `stop()` and then `launch()` to start again. Documented on `launch()`; behaviour unchanged.
- iOS: the SDK has no public way to attach JavaScript frames to a logged exception, so `logException` passes the message plus the first ten frames as reason text and the SDK records the native call stack. Issues for JavaScript errors may therefore group by that native stack on iOS (Android attaches the parsed frames). iOS also has no `failed` path for these calls (the SDK API cannot throw).
- iOS: no test pins that the `removeAllListeners` override clears the plugin's own listener registry.
- iOS: a stale publish creates a `main` placeholder lane marked unknown; the contract should say whether the placeholder is created or only an existing `main` lane is marked.
- Privacy: a registry used with only imperative rectangles (no tracker) notices a page-scale change only on its next flush (the Android density cross-check is the backstop).
- Android assumes the Capacitor WebView does not restore from bfcache (documented, unverified).
- Scanner: shipped `.gradle` and `.podspec` files are an explicit allow-listed gap (build-time scripts); a few idiom classes are listed in its header.
- The Android harness commits the Gradle wrapper jar (checksum verified).
- Android: a web view client replaced after a navigation started in commit mode is handled by recording a pending commit and bumping at page load (A25); this relies on `onPageCommitVisible` arriving before `onPageFinished`, which is tested with fakes only. The page listener is re-registered after Capacitor's builder replaces its list (fake bridge, not a device). Needs a device check.
- Android: after the Capacitor activity is destroyed the `main` lane stays in the store with no sample, so native serves a full-display rectangle for the rest of the process (over-masking of any native screens still recorded). This is deliberate: dropping the lane would leave the recreated activity's web view unmasked between its load and its first page commit. A destroy-aware design needs a device check.
- Privacy: the `track()` calls of one task coalesce into one publish, but the registry does not yet coalesce sends while one is in flight. Performance follow-up before the tracker is wired by the customer layer.
- Page token is per generation, not per document (residual risk, A25): on Android API 22 the bump happens at `onPageStarted`, and an old document still running after the new one commits (a frozen bfcache page, a `beforeunload` handler) can publish with the new token. Long-term fix: a per-document nonce injected at document start, returned by `getStatus` and carried by every publish; native rejects `stale` on a mismatch.
- Release of a non-`main` surface carries an optional `page`; a release without it keeps the plain behaviour (an old page's late release without a token is not detectable).
