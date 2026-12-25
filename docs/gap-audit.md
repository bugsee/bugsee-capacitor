# Phase 2 gap audit

Which customer-facing calls the phase 1 bridge already supports, which need new native methods, and which are
JavaScript only. Scope reference: the customer surface of the sibling React Native package (about 55 calls). This document sizes the work and fixes the order; rows noted as done are implemented,
and later steps have shipped more than the notes record (see `status.md`).

## Bridged today (phase 1)

<!-- bridged:start -->
`setWrapperInfo` `launch` `stop` `deleteCollectedDataOnDevice` `getStatus` `setUserIdentifier` `getUserIdentifier` `clearUserIdentifier` `setAttribute` `getAttribute` `getAllAttributes` `getLaunchOptions` `getHostLaunchOptions` `getBuildTokenFingerprint` `clearAttribute` `clearAllAttributes` `event` `trace` `logException` `logUnhandledException` `testNativeCrash` `upload` `showReportDialog` `notify` `createReport` `readReport` `updateReport` `addAttachment` `uploadReport` `discardReport` `startTransaction` `startChildSpan` `updateSpan` `finishSpan` `setReportHandler` `completeReportHandler` `captureViewHierarchy` `setAppearance` `getAppearance` `startBlackout` `endBlackout` `isBlackout` `channelLog` `channelNetworkEvent` `channelBreadcrumb` `channelNow`
`publishSecureRectangles` `releaseSecureSurface` `wrapperReady` `dataReply` `addListener`
<!-- bridged:end -->

A test (`tests/cross.test.ts`) fails if this list drifts from the TypeScript bridge interface, the Android plugin or the iOS plugin.

## Classification

Legend: **B** = reachable through the existing bridge, **J** = JavaScript only, **N** = needs a new native method on
both platforms (one contract amendment, then Android and iOS tests first).

| Group | Call | Class | Notes |
|---|---|---|---|
| Lifecycle | `launch`, `stop`, `getStatus` | B | the startup hold is JS work (P2-1); typed options (A35, generated from the option tables) are done (#50); the crash-signals mask is optional (SDK default), the wrapper type is final `capacitor`, the Android leak-detection options are forwarded, and web checks the options (#75, #80, contract A50) |
| Lifecycle | `relaunch` | J | done (#49): an internal stop then `launch` composed in the facade, no native method (contract A42) |
| Lifecycle | `onStatusChange`, `onLifecycleEvent`, `isLaunched` | B | done (#48, merged as PR #81): TS facade over the `lifecycle` event, no new native method; listeners kept by the facade across stop and relaunch; no replay (see `bridge-contract.md`, A33); the `lifecycle` event and `getStatus` carry a run counter and the facade keeps its hub through a failed stop (#86, A54) |
| Lifecycle | `getLaunchOptions`, `getHostLaunchOptions` | B | added (#49): native reads of the SDK's options, internal keys hidden, values normalised (contract A42) |
| Lifecycle | `getBuildTokenFingerprint` | N | added (#106): native reads of the fingerprint the build recorded of its app token, compared with the launch token in JS (contract A48) |
| Lifecycle | `deleteCollectedDataOnDevice` | B | added in P2-1 (contract A28) |
| Privacy | `setSecureRectangles`, secure DOM elements | B | done (contract A36): `Bugsee.secure(element)`, the `data-bugsee-secure` attribute and `setSecureRectangles(rects)`; TS only, no new native method |
| Privacy | `startBlackout`, `endBlackout`, `isBlackout` | B | added (contract A34); allowed before launch, SDK ends it on stop |
| Privacy | `addSecureActivity` family (Android) | N | Android only; iOS resolves a no-op |
| Capture | `log`, `addNetworkEvent`, `addBreadcrumb` | B | channel exists |
| Capture | `setLogFilter`, `setNetworkFilter`, `setBreadcrumbFilter` | J | filters run in JS (phase 1 filters); the log filter does not reach a copy the native SDK records itself (Android `Capacitor/Console` logcat line, #158; A39) |
| Capture | navigation breadcrumbs (`setNavigationCapture`) | J | done (contract A47): opt-in wrapper of `history.pushState` / `replaceState` plus `popstate` and `hashchange`, path only by default, through `channelBreadcrumb`; no peer wrapper has it |
| Capture | console capture (`setConsoleCapture`, launch option `captureLogs`) | J | done (contract A39): patch after launch through `channelLog`; native echo duplicates documented, not removable (no wrapper-owned native filter slot); the native copy bypasses `setLogFilter` (#158, needs an owner decision) |
| Capture | WebView network capture (`setNetworkCapture`, launch options `captureNetwork` and `captureWebview*`) | J | done (contract A53): wraps `fetch`, `XMLHttpRequest` and `WebSocket` after launch, through `channelNetworkEvent`; no bridged-method change; duplicates with the native SDK's own WebView capture are a known limitation |
| Errors | window `error` and `unhandledrejection` capture, `setGlobalErrorsAsCrash` | J | done (contract A30, A51): error reports (`logException`) by default, crash reports (the bridge's `logUnhandledException`) on opt-in; same error once per 30 s, 10 per 60 s, dropped count in a diagnostic |
| Errors | `logException`, `logUnhandledException` | N | done (contract A43): one JS-built document (name, message, frames with column, causes, stable signature, debug ids) forwarded verbatim under the `CapacitorWebException` marker on both platforms; since A55 the public `logUnhandledException` files an error report (unhandled signature), not a crash report |
| Errors | `testJsCrash` | J | done: throws an uncaught `Error` from a zero-delay timer; global capture reports it once, as an error report by default (contract A30, A51) |
| Errors | `testNativeCrash` | N | |
| Data | `setUserIdentifier`, `getUserIdentifier`, `clearUserIdentifier` | N | |
| Data | attributes (set, get, getAll, clear, clearAll) | N | `setAttribute` reads the value back and rejects `failed` when the SDK silently dropped it (contract A45) |
| Data | `event`, `trace` | N | |
| Reports | `upload`, `showReportDialog` | B | added (contract A31); not-launched calls resolve and do nothing |
| Notifications | `notify` | B | added (contract A38); one bridge method, no report is created; fields cross as JSON text of an object of strings |
| Created reports | `createReport` and the handle methods (`read`, setters, `addFileAttachment`, `addDataAttachment`, `upload`, `discard`) | B | added (contract A37); six bridge methods, native handle registry with a time to live; attachments keep the 5 x 3 MB limit |
| Reports | `setReportHandler` | N | done (contract A52): two bridge methods and the `reportHandler` event, the proxy reuses `readReport`, `updateReport`, `addAttachment` with a handler handle; native completes the SDK's callback exactly once, under the SDK's own deadline less a third; a throw, a reject, a missed deadline or an unreachable JS uploads the report with its video and attachments stripped (owner decision 2026-12-23) |
| Performance | `startTransaction`, child spans (`startChild`), span methods (`setName`, `setDescription`, `setAttribute`, `setStatus`, `finish`) | B | added (contract A40); four bridge methods, native handle table bounded at 128 open spans, open spans cancelled on stop, page reload and plugin destruction (its own spans, both platforms) |
| Performance | `startSpan`, `getActiveSpan` | - | deliberately not built: the SDKs keep the active span per native thread, which a bridge call cannot rely on (Flutter skipped spans for the same reason); a child is started from a held span |
| View hierarchy | `captureViewHierarchy` | B | done (contract A41): the SDK's public trigger is one new native method on both platforms; the DOM walk is JS and answers the existing `vh` data request (the event now carries emission time and the web view's placement) |
| Appearance | `setAppearance`, `getAppearance` (report dialog colors) | B | done (contract A49): two new bridge methods, one camelCase name set for both platforms, validated as a whole, a name with no key on the platform skipped and named; placeholder texts and feedback colors are not covered |

## Native methods to add (proposed contract amendment A28)

Grouped so each group is one PR with Android and iOS tests written first:

1. **Data** (P2-2): `setUserIdentifier`, `clearUserIdentifier`, `getUserIdentifier`, `setAttribute`, `getAttribute`,
   `getAllAttributes`, `clearAttribute`, `clearAllAttributes`, `event`, `trace`.
2. **Errors** (P2-2): `logException`, `logUnhandledException`, `testNativeCrash`.
3. **Privacy** (P2-3): `secure`, `setSecureRectangles` (done, A36), `startBlackout`, `endBlackout`, `isBlackout`, `addSecureActivity`, `removeSecureActivity`,
   `isSecureActivity`.
4. **Reports** (P2-4): `upload`, `showReportDialog` (done, A31), `createReport` and handle methods (done, A37), `notify` (done, A38), report-handler phases (done, A52).
5. **Spans** (P2-5): span start, child, attribute, status, finish (done, A40).
6. **Lifecycle** (P2-1): `deleteCollectedDataOnDevice` (done, A28); `getLaunchOptions`, `getHostLaunchOptions` (done, A42).
7. **View hierarchy**: `captureViewHierarchy` (done, A41).

Dependency on the SDKs: every N call must be implemented through the public SDK API only. If a call has no public API
on one platform, the facade rejects with a documented `unsupported` code rather than approximating.

## Consequences for the plan

- P2-2 is the largest PR (data and errors together are 13 native methods); split it if review needs it.
- P2-1 needed one native method (`deleteCollectedDataOnDevice`, now done) plus JS only.
- The sample app (S1) can launch with only P2-1, so the first on-device check does not wait for the rest.
