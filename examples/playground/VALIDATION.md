# Validation checklist

Run on a real device or emulator with a real token entered at run time. Record the date, platform, OS version and SDK versions with each pass. Runs so far: row 10 and the Android section titled "Android: native crash capture with the Bugsee Gradle plugin" on an emulator (2026-12-23, dummy token), and the Android rows of every table on a physical Android 14 device (the section "Android device run"; dummy token, nothing reached the real API, so rows not run or needing a real upload are marked there). The iOS rows were run on a physical iPhone XS with a dummy token (the section "iOS: device run": a result per row, driven as that section describes) and a subset again on 2026-12-27 against a real backend (staging; the section "iOS: staging run").

| # | Screen | Action | Expected |
|---|---|---|---|
| 1 | Setup | Open the app with no token | "No token yet", status "not launched" |
| 2 | Setup | Paste a malformed value, Save | "Not a Bugsee app token"; nothing stored |
| 3 | Setup | Scan the dashboard QR | "Token saved on this device."; last four characters shown |
| 4 | Setup | Scan a QR of anything else | "Not a Bugsee app token" |
| 5 | Setup | Deny the camera permission | Falls back to paste with "Camera not available. Paste the token instead." |
| 5a | Setup | Fresh install: Launch Bugsee without choosing crash signals ("SDK default (none sent)") | Status becomes "launched" (the SDK applies its own mask) |
| 5b | Setup | Choose crash signals ("Use all six signals"), restart the app | The choice is still selected |
| 5c | Setup | Pick a Log level, restart the app | The choice is still selected; "SDK default" clears it |
| 6 | Setup | Launch Bugsee | Status becomes "launched"; the session appears in the dashboard |
| 6a | Setup | While launched | Save, Scan and Launch are disabled ("Stop Bugsee to change the token") |
| 7 | Setup | Stop | Status "not launched" |
| 8 | Setup | Launch automatically, restart the app | Launches without a tap |
| 9 | Setup | Forget token | Token and auto-launch cleared |
| 10 | Android only | Launch, then log a handled exception (Errors tab) and read the report's screenshot and video | Not blacked out after launch (the startup hold is released). The device screen itself is never black (the hold masks the recording only): look at the report's screenshot and video, and at the SDK's internal log in the report bundle for `wrapper ready; startup hold released` (that line was absent in 2 of 8 launched runs while the video was lit, so the video and screenshot decide, not the line). Result below |
| 10b | Android only | Launch, and kill the WebView renderer process after the SDK's launch banner but before the release (adb shell kill of the app's `sandboxed_process` pid; a logcat watcher that fires on the banner is easiest) | #69: in the Playground nobody handles the renderer loss (the plugin's listener returns false), so Android ends the app process right after the callback: the check is that the app dies, and that starting it again behaves as row 10 (the hold is per process, nothing stale). The release line may not be written before the process dies. The release on renderer loss matters for a host app that recovers the WebView itself; the JVM tests are its evidence
| 10c | Android only | Launch, then reload the page (`location.reload()` from a debugger, or a link) before the release | #69: the release line after the new document commits (the SDK's release is sticky, so the new page's own launch adds no second line; its report is not black) |
| 10d | Android only | Launch, then destroy the activity before the release (back out of the app while it is still starting) and watch the SDK log | #69: the release line appears when the plugin is destroyed; no warning at 15 s |
| 10e | Android only | Auto-launch off, wait 20 s (reload the page once, or destroy and reopen the activity, meanwhile), then press Launch | #69: a reload or an activity destroy before the SDK was launched does not release (the warning at 15 s may print once); the release comes after the launch, as in the late-launch run of row 10 |

### Row 10 result (Android, run 2026-12-23)
Playground release build, SDK 7.7.0, Android 15 arm64 `google_apis` emulator, airplane mode, dummy token (nothing reached the real API). Built with and without the Bugsee Gradle plugin (4.1.2), `captureCrashSignals` 63. Times are from one emulator, a cold start of the process in each run used for timing.
- **Auto-launch at start:** the hold is released after the launch. In 5 of 6 auto-launch runs (both builds) the report bundle's internal log has `wrapper ready; startup hold released`, between 0.1 s before and 0.3 s after the screen-capture start entry in the report's internal log; the sixth run (plugin build) has no such line (why is not known; its log window starts 0.08 s after the SDK's launch banner, so the release may have come before the log began recording), and its not-black frames and screenshot show the release; the missing 15 s warning in its logcat is consistent with it, but that warning was never seen with a launched SDK, so it is not proof. A further plugin-build run (a warm start, no logcat kept) also lacks the line, with not-black frames. From the process start to that line: 0.8 and 1.6 s (build without the plugin), about 0.9 to 1.1 s (plugin build, estimated from the report's cold-start span, not from a process-start line), 2.4 and 4.1 s (plugin build). No "has not been released" warning was logged in the 3 runs whose logcat covers the 15 s point (both builds, including the plugin run that has no release line); the other logcats were taken earlier than that (about 10 s after the start, judged from when each logcat was dumped, about 2 s before the taps that log the handled exception) or not kept; the 3 were taken about 30 s after the start. A handled exception logged from the Errors tab about 8 to 31 s after the release (67 s in one run) produced a report whose screenshot is not black (mean luma about 220 in the screenshots of all eight launched runs) and whose video frames, apart from the first ones (next bullet), are not black (mean luma 108 to 110 of 255).
- **Launch only after the 15 s warning (auto-launch off, Launch pressed by hand, plugin build):** the SDK logged the warning "The wrapper startup hold ... has not been released" once, 15.2 s after the process started, because JS had not launched yet. The SDK launched 25.6 s after the start: the release line came 0.09 s after the SDK's launch banner and no second warning followed (logcat kept). A report taken afterwards has a screenshot and video frames (apart from the first one) that are not black.
- **JS never calls launch (plugin build, same run, watched from the start to 24 s; the warning came at 15.2 s; an earlier run for #116 watched 40 s with the same single warning):** one warning, nothing else, and the SDK's data folder was not created: the SDK was not launched, so nothing is recorded and there is nothing to black out. That warning is a notice the SDK prints once while the hold is still in force about 15 s after the start, whether or not JS is about to launch; it is not evidence of a stuck hold. An auto-launch run on a loaded emulator in the #116 checks printed it 1.0 s before the SDK's launch banner (JS launched about 16 s after the start; inferred, that log has no process-start line, and it assumes the warning fires at 15 s as in the one run that measured it), so a slow JS start can outlast the warning; that is input for #69.
- In the runs whose video starts at the session start, the first one to four frames are black (the last black frame is at 0.0 to 0.31 s, and the first frame after it comes 0.15 to 0.69 s into the video). In the five runs whose video starts at the session start and whose log has the release line (the two runs without the plugin, two of the plugin auto-launch runs, and the late-launch run with a logcat), the release is logged 0.09 to 0.15 s before the video's start (its first aux event, the black first frame), so the hold is probably not the cause (that does not prove the capture side had applied the release by then); a build without the hold was not run to compare.
- Not run: a comparison with the hold kept on (what a held recording looks like with a launched SDK: the reading "not black means released" rests on the contract that the hold blacks out every display and on the log line in 6 of 8 runs); an element secured before launch masked from the first frame after the release (no element was secured in these runs, so the `main` set was empty when the hold was released; run later on a physical device, row 38 of the "Android device run" section: black in the first frames after the always-black first one, not timed against the release); JS that launches the SDK and then never reaches `wrapperReady` (native has no release timer, so the recording would stay black; status.md, owner decision 5, and #69); an event or report raised in the short window between the SDK's launch banner and the release (0.06 to 0.43 s in the 5 runs that kept a logcat and have the line) (nothing else was seen delayed, but it was not probed); a physical device (run later: see "Row 10 (physical device)" in the "Android device run" section); other API levels.

## Data tab (needs a launched session)

| # | Action | Expected |
|---|---|---|
| 11 | Set user identifier, then Read | Shows `playground-user`; a report created afterwards shows that user in the dashboard |
| 12 | Clear user identifier, then Read | Shows `none` |
| 13 | Set string, number and boolean attributes, then Read all attributes | JSON with `plan`, `seats`, `beta` with the right types |
| 13b | Set an oversized attribute (refused), then Read all attributes | The result shows `bugsee.setAttribute.failed`; `oversize` is not in the list, and a value set earlier under that name is unchanged |
| 14 | Read attribute "plan", Clear attribute "plan", Read again | `"pro"`, then `none` |
| 15 | Clear all attributes, Read all | `{}` |
| 16 | Send an event with parameters, then create a report | The report lists the event `purchase` with `sku` and `qty` |
| 17 | Send a trace value, then create a report | The report shows the trace `cart_value` = 42.5 |
| 18 | Any action before launching | Buttons are disabled with "Bugsee not launched" |

## Errors tab (needs a launched session)

| # | Action | Expected |
|---|---|---|
| 19 | Log a handled exception | A report with the domain `playground`, whose exception is named `CapacitorWebException` and whose reason is a JSON document with the error name, message, JavaScript frames (with columns) and a signature; same shape on Android and iOS (the backend renders it once its processor exists) |
| 20 | Log a thrown string | A report for a `CapacitorWebException` whose document carries the string as its `message`, with no frames |
| 21 | Log an unhandled exception | An ERROR report with the unhandled signature, not a crash report (always, whatever the choice in 23b; #193) |
| 22 | Throw an uncaught JavaScript error | App keeps running; an ERROR report (not a crash) for `Uncaught demo error`; the crash-free statistics do not count it |
| 23 | Reject a promise nobody handles | App keeps running; an ERROR report for `Unhandled rejection demo` |
| 23a | Test the JavaScript crash path (tap once; tap again within 30 s) | App keeps running; exactly one ERROR report for `Bugsee test JS crash`, the second tap adds nothing |
| 23b | Wait 30 s after row 23a (the same error is dropped before that), tap "Report global errors as crashes", repeat 22 and 23 | Each is now a CRASH report; app keeps running. Tap "Report global errors as errors (default)" and 22 is an error report again (the same error is dropped within 30 s of its last report: wait, or Stop and Launch again, which starts the limits from zero) |
| 23c | Throw 15 distinct uncaught errors within a minute (for example a `setTimeout` throw loop added to the app; code typed into DevTools may not reach the window handler) | At most 10 reports reach the dashboard (the Playground sets no diagnostic sink, so the dropped count is not shown there; it is covered by unit tests) |
| 24 | Untick Crash detection in Setup, Stop, Launch, repeat 22, 23 and 23a | No report |
| 25 | Crash the app (a native crash on iOS; confirm dialog first) | App closes; after the next launch (auto-launch on) a crash report appears: a native one on iOS, a Java-exception one on Android (see the Android section near the end for a real native crash) |

## Capture tab (needs a launched session)

| # | Action | Expected |
|---|---|---|
| 26 | Log at Error, Warning, Info, Debug | Four lines in the session log at the matching levels |
| 27 | Tick Breadcrumbs in Setup, Stop, Launch, add a breadcrumb | Breadcrumb "Opened the cart" in category ui |
| 28 | Add a network event | A GET to the example URL appears |
| 29 | Make a real web request | The request and a 200 response appear (captured for the web view by the SDK) |
| 30 | Redact "secret", then log a line containing it | The line arrives as `******`; after Remove the filter it arrives unchanged |

### Console capture (Capture tab, needs a launched session)

| # | Action | Expected |
|---|---|---|
| C1 | Print with console.log | The session log has "Playground console line {cart: {items: 2}}" at Info, tag `console`. Note whether the native console mirror adds a second copy (Android logcat reader, iOS stdout/WebView capture): the duplicate behaviour: seen on Android (tag `Capacitor/Console`, see "Android device run"), seen on an iPhone too (see "iOS: device run"). In a debug build an uncaught error is also printed by Capacitor with `console.error`, so it can appear once as an exception report and once as a console Error line. In a debug build also check whether Capacitor's per-call logging (its `console.dir` lines for the two plugin calls per forwarded line) reaches logcat and the session |
| C2 | Print an Error with console.error | "Playground console error Error: boom" plus up to 8 stack lines at Error |
| C3 | Turn console capture off, print with console.log | No wrapper line (the browser console still shows it); Turn on restores it |
| C4 | Redact "secret", then print `console.log('card secret')` from a debugger | The captured line arrives redacted |
| C5 | Not run yet (#158): build with Capacitor's `loggingBehavior` set to `none` in `capacitor.config` (the Playground's `capacitor.config.ts` sets no `loggingBehavior`, so add it; a per-platform `android.`/`ios.` entry wins), then C1 and C4 | Capacitor's own copy is gone: Android no `Capacitor/Console` line and no `To native ...` or `callback: ...` payload lines (A13); iOS no `⚡️  [level] - ` line and no `⚡️  To Native -> ` or `⚡️  TO JS` lines. The wrapper's `console` line is there and redacted. On iOS note SEPARATELY whether the session still has any other native copy of the line (the SDK's own WebView console capture, which `loggingBehavior` does not affect); that is not a C5 failure |
| C6 | Not run yet (#158): launch with `captureLogs: false`, then C1 | No wrapper line and no native copy of any form (Android `Capacitor/Console`, iOS stdout line or SDK WebView console line) |

### Navigation breadcrumbs (Capture tab, needs a launched session and capture.breadcrumbs on)

| # | Action | Expected |
|---|---|---|
| N1 | Turn navigation breadcrumbs on, then Change the page address | One breadcrumb in category navigation, message `/playground/cart`, data from, to and method `pushState`; no query, no fragment |
| N2 | Turn them off, then Change the page address to another path (`/playground/orders`) | No new breadcrumb |
| N3 | After N2, turn them on again, then press Go back in the page history (`history.back()`, in a real WebView) | A breadcrumb with method `popstate`, from `/playground/orders`, to `/playground/cart` (a different path than the current one is needed: the same path is skipped) |

### Network capture (wrapper, A53; Capture tab, needs a launched session)

The wrapper records the page's `fetch`, `XMLHttpRequest` and WebSocket connections itself, on by default. Run the rows twice: with the stock build (CapacitorHttp off) and with `PLAYGROUND_CAPACITOR_HTTP=1` set at `cap sync` (CapacitorHttp on, `plugins.CapacitorHttp.enabled`). Read the events in a report bundle's network list (Reports tab, "Upload a report now"). A `webview` record next to a wrapper record for the same request is the known duplicate with the native SDK's own WebView capture (documented, not a failure; the wrapper's records have a mechanism starting `webview-`).

| # | Action | Expected |
|---|---|---|
| W1 | Network capture: fetch | One request: a `before` and a `complete` event with mechanism `webview-fetch`, status 200, and on Android `timings.duration` (iOS has no timings slot); the URL has `token=<redacted>`, `q=1`, no fragment, no credentials |
| W2 | Network capture: XMLHttpRequest | One request, mechanism `webview-xhr`, status 200 |
| W3 | Network capture: WebSocket | Events for the open and the close (on Android `code 1000` in the status text; iOS has no close code), mechanism `webview-websocket`; no message text, no frame size |
| W4 | Network capture: CapacitorHttp.get (native) | One record by the native layer, a mechanism that is not `webview-*`; none from the wrapper |
| W5 | CapacitorHttp ON: W1 and W2 | One wrapper-side record at most per request, and none from the wrapper when Capacitor routes the request natively (an absolute GET, HEAD or OPTIONS goes through Capacitor's interceptor and is native on both platforms, seen on both devices); no wrapper record (a mechanism `webview-*`) whose URL contains `_capacitor_http_interceptor_` (#157); the SDK's own in-page `webview` record of the interceptor request may still be there (known limit) |
| W6 | Network capture: a denied URL (data:) | Nothing recorded |
| W7 | Turn the wrapper network capture off, then W1 | No wrapper record; on again, W1 records |
| W8 | Setup: untick Network capture (`captureNetwork: false`), Stop, Launch, then W1, W2, W3 | No wrapper record of any kind, and no `webview` record of the SDK's own in-page capture either (this is the real off switch); also check whether the same launch still records the native layer's own requests (W4) and whether `addNetworkEvent` (row 28) still shows its event |
| W9 | Setup: untick Web view network only, Stop, Launch, then W1 and W3 | No `webview-fetch` or `webview-xhr` record from the wrapper (native records and the SDK's own in-page `webview` records are not controlled by this key); the `webview-websocket` record is there. With Web view WebSocket unticked instead: the reverse. (The facade logs one `launch.options ... false wrapperOnly` diagnostic on Android for this case; the Playground registers no diagnostic sink, so it is covered by a unit test, not a row) |
| W10 | Turn capture on after a launch with Web view network unticked | Still no `webview-fetch` or `webview-xhr` record (the launch key wins over the runtime switch) |
| W11 | Record bodies of one URL (use the stock build: with CapacitorHttp on, an absolute GET is native and the wrapper records none) | The `anything` response body is in the `complete` event (text, bounded); a W1 request after it has no body |
| W12 | Stop, Launch, then W1 to W3; Relaunch (Lifecycle tab), then W1 to W3; reload the page (`location.reload()`), Launch, then W1 to W3 | Records every time, cross-origin included (#156 was the native capture; the wrapper's is not tied to the page's launch) |
| W13 | Open a long-running download or let a request finish after Stop | No record after the stop |

**Run record for W1 to W13 (2026-12-24).** Playground debug build from this branch, dummy token, debug endpoint override `http://127.0.0.1:9` (reports stay on the device; read from the report bundles). HONOR, Android 14, Bugsee Android SDK 7.7.0, `@capacitor/android` 8.x; iPhone XS, Bugsee iOS SDK 7.2.0, `@capacitor/ios` 8.x. Each device ran the stock build (CapacitorHttp off) and a build with `PLAYGROUND_CAPACITOR_HTTP=1`.

| Row | Android (HONOR) | iPhone XS |
|---|---|---|
| W1 fetch | pass: `before` and `complete`, `webview-fetch`, 200, `token=<redacted>`, `custom.timings.duration` in milliseconds (1079.8 in one report: the key and unit reach the report as sent) | pass: same events; no `timings` and no status text (iOS has no slot) |
| W2 XMLHttpRequest | pass | pass |
| W3 WebSocket | pass: `open`, `close` with `code 1000`, `timings.duration`; the SDK's own `webview` record of the same socket (create, send, message) is also there (known duplicate) | pass: `open`, `close`; no close code (no slot) |
| W4 CapacitorHttp.get | pass: one native `URLConnection` record, none from the wrapper | pass: one native `URLSession` record |
| W5 CapacitorHttp ON | pass: absolute GET and POST `fetch` and `XMLHttpRequest`: only the native `URLConnection` record, none from the wrapper, none with the interceptor URL from the wrapper; a relative `fetch`: one wrapper record. The SDK's own `webview` copy of the interceptor request is still there (known limit) | pass, and it settled the iOS GET question: an absolute GET `fetch`, a `fetch` with a `URL` object and a GET `XMLHttpRequest` each have one native `URLSession` record with the real URL, so the wrapper skips them (first build recorded them as well, and each was twice); a relative `fetch` has one wrapper record; POST is native only. `CapacitorNativeConfig.httpEnabled` was `true` |
| W6 denied URL | pass: nothing | not read |
| W7 switch off, on | pass: the `fetch` made while off is missing, the `XMLHttpRequest` made after on is there | not run |
| W8 `captureNetwork: false` | pass: no wrapper record, no `webview` record, no native record, and the report has no network list at all; `addNetworkEvent` added nothing either (it is dropped with the rest) | not run |
| W9 Web view network off | pass: only the WebSocket records | not run |
| W10 on after a false key | pass: still no `fetch` record | not run |
| W11 bodies | pass: the `anything` response body is in the `complete` event, the other request has none | not run |
| W12 stop and launch, relaunch, reload | pass: records after each (cross-origin `fetch`, `XMLHttpRequest` and WebSocket); after the reload the page's new id prefix appears, with the SDK's own `webview` duplicates next to them | not run |
| W13 | not run | not run |

Not run, and why: W13 (a request ending after `stop()`: covered by unit tests only); the Capacitor 6 iOS "enabled" guess on a device (the Playground is Capacitor 8; the real Capacitor 6.2.4 bridge scripts, including the iOS prompt path, run in `tests/capacitor-routing-drift.test.ts`); the diagnostic for a false WebView key (the Playground registers no diagnostic sink; unit test).

## Reports tab (needs a launched session, except R14 to R17)

| # | Action | Expected |
|---|---|---|
| R1 | Upload a report now | A report "Playground report" with severity 3 and labels `playground`, `demo`; no UI appears |
| R2 | Upload a report without the video | A report with logs and events and no video |
| R3 | Open the report dialog | The SDK dialog opens on top of the app with empty fields; closing it files nothing |
| R4 | Open the report dialog, pre-filled | Summary, description, severity 4 and label `playground` are filled in |
| R5 | Upload with a bad severity | The row shows `bugsee.upload.invalid`; no report |
| R6 | Create a report, fill it, attach data and upload | A report "Created report" with severity 2 and the attachment `notes.txt` containing `hello` |
| R7 | Create a report and discard it | No report appears; a second tap works at once |
| R8 | Create two reports at once | The row shows `bugsee.createReport.unavailable`; no report appears |
| R9 | Create a report with a bad time to live | The row shows `bugsee.createReport.invalid` |
| R10 | Send a notification (no report) | No report appears; the messaging integration gets "Playground notification" with the body, severity 2 and the rows `screen` and `build` |
| R11 | Send a title-only notification | The integration gets a message with only the title (with the next batch) |
| R12 | Send a notification with a blank title | The row shows `bugsee.notify.invalid`; nothing is sent |
| R13 | Capture the view hierarchy now, then file a report | The report's view hierarchy shows this page's elements (tags, boxes, no text); with the sample box secured first (Privacy tab), it is one `BugseeSecureView` node with nothing below it |
| R14 | Set report dialog colors before Launch (on Android this is what checks that it works before Launch), then Launch and Open the report dialog | The dialog shows a dark blue background, gold text, grey-blue hints, a pink version label and a raspberry action bar (iOS: navigation bar) |
| R15 | Set Android-only report colors | Android: white action bar text and a light blue active severity label. iOS: nothing changes and the row says `done` (the skipped-colors diagnostic needs a sink, which the Playground does not set, so nothing is printed) |
| R16 | Read the report colors | The colors the SDK holds, as `#rrggbbaa`; no Android-only name on iOS |
| R17 | Set a bad report color | The row shows `bugsee.setAppearance.invalid`; no color changes, not even the valid one in the same call |
| R18 | Set report dialog colors, Stop and Launch from Setup, then Open the report dialog | Records whether the colors survive a stop and a launch (the dialog still shows them), or are back to the defaults (then set them again after a relaunch) |

The not-launched and web no-ops (resolve, nothing native, one diagnostic) are covered by `tests/reports-api.test.ts` (`upload` and the dialog) and `tests/created-report-api.test.ts` (`createReport`) and `tests/notify-api.test.ts` (`notify`) and `tests/view-hierarchy.test.ts` (R13) and `tests/appearance-api.test.ts` (R14 to R17 on web and the checks the facade makes; the appearance controls call native before launch, so there is no not-launched no-op for them); the report controls on the Reports tab are only enabled while launched, the appearance controls (R14 to R17) always.

## Perf tab (needs a launched session; performance monitoring must be on for the app)

| # | Action | Expected |
|---|---|---|
| P1 | Run a transaction with a child span | A transaction "Playground checkout" (attribute `cart` = 2) with a child `db.query` (description "select cart", attribute `rows` = 2), both ok; the row shows the trace id |
| P2 | Finish spans with a status | The transaction and its child end with status `error` (the child's earlier `timeout` is replaced); on an iOS SDK build without the status setter the row shows `bugsee.updateSpan.unavailable` and both spans still finish |
| P3 | Rename a span and change its description | The span shows the operation `ui.renamed` and the description "renamed from code"; on an iOS SDK build without the description setter the row shows `bugsee.updateSpan.unavailable`, the operation is still renamed and the span still finishes |
| P4 | Finish a parent before its child | The row shows `bugsee.updateSpan.stale`; the child shows as cancelled |
| P5 | Finish a span twice | The row shows `bugsee.updateSpan.stale` (the second finish itself resolves) |
| P6 | Start a transaction and leave it open, then Stop from Setup (or Relaunch on the Lifecycle tab, or reload the page) | The transaction is cancelled and shows as such; Start again works once the SDK is launched again (after a Launch, or once the Relaunch resolved) |
| P7 | Start a transaction with a blank name | The row shows `bugsee.startTransaction.invalid`; no transaction |
| P8 | With performance monitoring off for the app: Run a transaction with a child span | The row shows an empty trace id `(inert)` (the SDK gave no span); nothing is reported and nothing throws |

The not-launched and web no-ops (resolve, nothing native, one diagnostic) are covered by `tests/apm-api.test.ts`; the Perf tab is only enabled while launched.

## Lifecycle tab (listening works before launch)

| # | Action | Expected |
|---|---|---|
| L1 | On a fresh app start with auto-launch off: Start listening, then Launch from Setup, then Show what was heard | Lines for `status launching`, `event Launching`, `status launched`, `event Launched` (a status line precedes its event line) |
| L2 | Is the SDK launched? | `isLaunched: true (status: launched)` while running |
| L3 | Stop from Setup, Show what was heard, Is the SDK launched? | `status stopped` appears once (`status stopping` usually precedes it); `isLaunched: false` |
| L4 | Launch again | The same listeners still hear the new session (no second Start listening needed) |
| L5 | While launched: Relaunch with the same options, Show what was heard | a `-- relaunch requested` line, `status stopped` (`status stopping` usually precedes it), `status launching`, `status launched` and a `-- relaunch done` line (`-- relaunch failed` instead if the row shows an error; `status launched` can come after the done line). The marks only tell this `stopped` from a Stop in Setup. A Stop pressed during the relaunch runs after it, so its `stopped` can come before the done line. Two relaunches pressed back to back give interleaved marks. Start listening pressed during a relaunch clears the record, so that relaunch's `stopped` shows with no marks. The Setup options are unchanged |
| L6 | Relaunch with only crash signals and logs off, then Show the host options and Show the options in effect | Host options contain the crash-signals key (63) and `capture.logs = false` and no option you did not pass; `capture.logs = false` in effect; no `$$` key; enum options in effect show names |
| L7 | Stop, then Show the options in effect and Show the host options | In effect: `null (not launched)`; host options: iOS still lists them (per the SDK header; seen on an iPhone, see "iOS: device run"); Android: still listed (seen on a device, see "Android device run") |
| L8 | Press Relaunch with the same options before any Launch (fresh start, auto-launch off) | The row shows `bugsee.relaunch.unavailable`; nothing started |
| L9 | Privacy tab: Start blackout while launched; Lifecycle tab: Relaunch with the same options; Read blackout | `on`; the first frames of the new session are black (the facade asks for the blackout again before the new launch) |

The relaunch marks in row L5 (#110) have not been seen on a device yet; the L5 results in the device runs below are from before them.

## Privacy tab (works with or without a launched session)

| # | Action | Expected |
|---|---|---|
| 31 | Start blackout, Read blackout | `on`; the recording of the next seconds shows black frames and no touches, logs still arrive |
| 32 | End blackout, Read blackout | `off`; capture resumes |
| 33 | Before launching: Start blackout, then Launch | Read blackout shows `on` right after launch; the first frames of the session are black |
| 34 | Start blackout while launched, Stop, Read blackout | `off` (stopping ends a blackout); Launch again and Read blackout shows `off` until Start is pressed again |
| 35 | Launch, open Privacy, Secure the sample box | The red element box (shown on every tab) is black in the recording and in a report screenshot; the rest of the page is visible |
| 36 | Release the sample box (twice) | The box shows again right away; the second press does nothing |
| 37 | With the app launched, turn the attribute on, then off | Black while on, visible after off, with no Bugsee call in between |
| 38 | Before launching: Secure the sample box on Privacy, then Launch from Setup | On Android the session does not stay blacked out; the box is black from the first frame |
| 39 | Secure the rectangle box, scroll the page, Clear the rectangles | The black area stays at the screen position it was set at (it does not scroll); after Clear the box shows |
| 40 | Secure the sample box, Stop, Launch again | The box is black in the new session (the request survives stop); Release removes it |

## Android: native crash capture with the Bugsee Gradle plugin (run 2026-12-23)

Row 25 is not this test on Android: `Bugsee.testNativeCrash()` raises a Java exception there. A native crash needs a fatal signal in the process, and the run below delivers one from outside with `kill`. Setup:

1. `node scripts/prepare-native.mjs android`, put `sdk.dir=<your Android SDK>` in `android/local.properties` if `ANDROID_HOME` is not set, then `./gradlew assembleRelease` in `android/` (the plugin is applied, no token). Sign `app-release-unsigned.apk` with the debug key.
2. Install it on an emulator image with a root `adb` (an arm64 API 35 `google_apis` image, not Play) and turn on airplane mode so nothing is sent.
3. In the app the run used a dummy token (`00000000-0000-4000-8000-000000000116`), crash signals 63 and auto-launch. To skip the UI on a fresh install, as root create `shared_prefs/` and write `shared_prefs/CapacitorStorage.xml` with three string keys: `bugsee.playground.token` (the token), `bugsee.playground.auto` (`1`) and `bugsee.playground.options` (the main run used `{"captureCrashSignals":63}`).
4. Give the folder and the file the app's owner and SELinux label and the file mode 660 (`chown`, `chmod`, `restorecon`, then `chcon` to the label of the app's own files, for example the one `ls -Z` shows for its `files/` folder, such as `u:object_r:app_data_file:s0:c211,c256,c512,c768` for the app user `u0_a211`), or the app cannot read it.
5. Start the app and wait for the SDK start line in `adb logcat`.

| # | Action | Expected | Seen (Android 15 emulator, SDK 7.7.0, plugin 4.1.2) |
|---|---|---|---|
| A1 | With the plugin: `adb root`, `adb shell 'kill -SEGV $(pidof com.bugsee.playground)'` | The app dies with `Fatal signal 11` in logcat; a minidump appears under `files/bugsee_data/ndk/<process>/<id>/pending/` | As expected |
| A2 | Start the app again, wait (up to a few minutes on a loaded machine; poll until the file appears), `adb shell ls /data/data/com.bugsee.playground/files/bugsee_data/bundles` | One `<id>.bundle.zip`, next to a small `<id>.bundle.zip.apptoken` file | As expected (about 166 KB) |
| A3 | Pull and unzip it; read `crash.json`, and the merged `AndroidManifest.xml` in the build output | In `crash.json`: `ndkCrash` true, `exception_type` native, signal SIGSEGV with code SI_USER, a crashed thread with frames (system libraries and framework code only for an outside signal) and, with the plugin, no NDK provider in the merged manifest; `tombstone.json` is in the bundle; `crash.json`'s `uuid` equals the merged manifest's `com.bugsee.android.BUILD_UUID` | As expected |
| A4 | The same A1 to A3 on a build without the plugin (delete the Bugsee plugin's lines in `android/build.gradle` and `android/app/build.gradle`, keep the Kotlin Gradle plugin line, build again) | The same files and fields, except that the merged manifest has the NDK provider (`BugseeNdkInitProvider`) and no `BUILD_UUID` (so the `uuid` check of A3 does not apply) | As expected; `crash.json` has a `uuid` that differs from the plugin's, where it comes from was not checked |
| A5 | Fresh install of each build, auto-launch off, wait 40 s, look at `files/` and `no_backup/` | No `bugsee_data` and no unpacked handler (`no_backup/` is absent), with or without the plugin | As expected |
| A6 | Both builds, auto-launch on with the stored options `{"captureCrashSignals":63,"android":{"detectCrashNdk":false}}`, then A1 and A2 | The SDK starts, no handler execution is logged and no `ndk/` state exists; after the crash there is no `ndk/` state and after a restart no bundle (the restart's SDK start line was not checked) | As expected, with and without the plugin |

A debuggable build can use `adb shell run-as com.bugsee.playground` instead of `adb root` to read the files; that variant was run on a physical device (see "Android device run" below). Not covered by this emulator run: an upload of the bundle (the device was offline), symbolication (it needs a real upload with a token and the plugin's native-symbol upload), a physical device (see "Android device run" below), Android versions other than API 35, ABIs other than arm64, crash-signal masks other than 63, a crash before launch, non-default NDK options other than `detectCrashNdk: false`, a build with `ndk { enabled = false }`, and a fault raised inside native code instead of a signal sent from outside.

## Android device run (physical device, 2026-12-23)

Build provenance: every Playground build of this run came from `main` at `c8c1797f` (the merge of #145). Those builds bundled two copies of `@capacitor/core` in the web bundle (6.2.4 through the plugin source and the app's 8.x), issue #155 (fixed later by #166, see the iOS section). Every row reaches the plugin through the JS bridge, so none can be called independent of it; the results most exposed to a registration oddity (rows L1 to L9, the early-registration check, the `popstate` and back button rows, and row 25, which the page triggers through the bridge) are possibly #155 and need a re-check against a build from main at or after c01f46c0 (#166), which was not done for the Android rows (#156 was re-checked on a single-copy build on 2026-12-24 and is confirmed, see the network table below). Only A1 to A6 (a signal sent from outside) never go through the JS side; the other results were read from native or report data.

A physical HONOR phone running Android 14 (MagicOS 8, arm64, Wi-Fi), the Playground built from `main` at the merge of #145 (Capacitor 8, Bugsee Android SDK 7.7.0, Bugsee Gradle plugin 4.1.2 applied, JDK 21 for the Capacitor 8 toolchain). Debug build with the debug endpoint override (#111) pointed at an unreachable address, so every report stayed on the device and was read from the app's data folder (`run-as`); dummy token, crash signals 63; the WebView was driven through the Chrome DevTools protocol for most taps (a few rows used real touches, noted below). A release build was also installed (airplane mode, a dummy token entered in the app, no build-time token): see "Release build". No real token was used, so nothing was uploaded and no dashboard was looked at.

Result key: pass (seen as expected), partial (said what differs), not run, needs token (needs a real upload to a backend). A result can carry a qualifier after a comma (the part that needs a token, or a deviation from the row's wording).

| Row | Result | Notes |
|---|---|---|
| 1, 2 | pass | |
| 3 | not run | Scanning a QR was not run (no camera target). Pasting a valid token works ("Token saved on this device."). |
| 4 | not run | Needs a QR on a screen in front of the camera. |
| 5 | pass | The system camera permission dialog appeared; Deny gave "Camera not available. Paste the token instead." |
| 5a, 5b, 5c | pass | 5a: Launch with no crash signals chosen did nothing and showed "Choose the crash signals in Setup before launching" (superseded by issue 75: launch now needs no mask; 5a not re-run on a device); 5b and 5c: the stored choices survived a force stop of the app. |
| 6 | pass, dashboard part needs token | Status "launched". "The session appears in the dashboard" needs token. |
| 6a | pass | Save, Scan and Launch disabled. |
| 7, 8, 9 | pass | Row 9 also cleared the stored token and the auto-launch flag. |
| 10 | pass | See "Row 10 (physical device)" below. |
| 11 | pass, dashboard part needs token | The user identifier is in the report's `email` field. |
| 12, 13, 14, 15 | pass | |
| 13b | pass | `bugsee.setAttribute.failed`, the list unchanged. |
| 16, 17 | pass | `purchase` with `sku` and `qty`; `cart_value` 42.5. |
| 18 | pass | All 13 buttons disabled with "Bugsee not launched". |
| 19 | pass | `com.bugsee.capacitor.CapacitorWebException`, domain `playground`, a JSON reason with the name, message, 10 frames with columns and a signature; `handled` true. |
| 20 | pass | The string is the `message`, no frames. |
| 21 | pass | `handled` false, same exception class, 10 frames. |
| 22, 23, 23a | pass | The app kept running (same process id); one report each (6 reports for the 6 rows 19 to 23a, no duplicates). |
| 24 | pass | With crash detection off: no new report for 22, 23 and 23a. |
| 25 | pass | The confirm dialog appeared; the app closed; after the next start a report for `java.lang.RuntimeException: Test crash` (12 frames, not handled) appeared. |
| 26, 27, 28 | pass | Four log lines at levels 1 to 4; the breadcrumb "Opened the cart" in category `ui`; the network event with its URL. |
| 29 | partial | A real `fetch` is captured when the SDK was launched at the start of the process or the page was reloaded; after a `stop()` and `launch()` (or a `relaunch()`) in the same page only same-origin requests are, a cross-origin `fetch` / `XMLHttpRequest` and a WebSocket are not (native SDK behaviour, confirmed, A42): #156; with `CapacitorHttp` enabled every request is recorded twice: #157. |
| 30 | pass | The wrapper's line arrived as `card 4111 ******`, and unchanged after the filter was removed. |
| C1 | pass | A line with tag `console` at Info, "Playground console line {cart: {items: 2}}". The native copy exists too: a second line with tag `Capacitor/Console` (`... Msg: Playground console line [object Object]`), so each call is in the session twice. Capacitor's per-call logging in a debug build (`To native (Capacitor plugin): ...` and `callback: ...` lines at Verbose) reaches logcat and the session; the `channelLog` payload lines carry the logged text again. |
| C2 | pass | The Error line with its stack lines (tag `console`, level Error), plus the native copy. |
| C3 | partial | With capture off (the Playground's "Turn console capture off", `setConsoleCapture(false)`; whether `captureLogs: false` silences the native copy was not checked) no `console` line, on again restores it; the native `Capacitor/Console` copy stays while capture is off. |
| C4 | partial | The wrapper line arrived redacted (`card ****** C4`), the native `Capacitor/Console` copy of the same call arrived with `secret` in clear: #158. |
| N1, N2, N3 | pass | `pushState` crumb with `from`, `to`, `method`; none while off; `popstate` crumb for `history.back()` from `/playground/orders` to `/playground/cart`. |
| Extra: hardware back button (#139) | partial | Passes with `@capacitor/app` and real touches. See "Hardware back button". |
| R1, R2 | pass | Summary, description, severity 3, labels; the second report has no video file. |
| R3 | pass | The SDK dialog opened empty (localised to the device language). The system Back key does not close it; the X in its top corner asks for a confirmation ("delete the report"), and after that nothing was filed (the number of pending reports did not change). |
| R4 | partial | Summary and description are filled in; severity 4 and the label are not shown in the dialog unless the launch options `reportingUiPrioritySelectorEnabled` and `reportingUiLabelsEnabled` are on (they are off by default); the report sent from that dialog carries severity 4 and the label `playground`. |
| R5, R8, R9, R12 | pass | `bugsee.upload.invalid`, `bugsee.createReport.unavailable`, `bugsee.createReport.invalid`, `bugsee.notify.invalid`. |
| R6, R7 | pass | "Created report" severity 2 with the attachment `notes.txt` containing `hello`; discarding files nothing and a second tap works at once. |
| R10, R11 | needs token | The notification goes to the app's messaging integration through the backend. The calls resolved `done`. |
| R13 | partial | The tree has the page's elements (tags, boxes, no text); with the sample box secured it is one `BugseeSecureView` node with nothing below it. The root node's box was wrong on the Reports tab: #160. |
| R14 | pass | Colors set before `launch()` took effect: dark blue background, gold text, grey-blue hints, pink version label, raspberry action bar. |
| R15 | partial | Both keys are set and read back, but with the Playground's colors (white, light blue) they could not be told apart from the defaults (the action bar text is white by default, and the severity label color needs the priority selector on, R4). To see each one with a color different from the default the keys were also set once through the bridge directly (green action bar text, magenta active severity label), and the severity label color is only visible with the priority selector on (R4). |
| R16, R17 | pass | Five names after R14, seven after R15, as `#rrggbbaa`; the bad call answered `bugsee.setAppearance.invalid` and left every color as it was. |
| R18 | pass | The colors survive `Stop` and `Launch` (the dialog and `getAppearance` show them). 600 concurrent `setAppearance` / `getAppearance` calls from the page all resolved. |
| P1, P2, P3, P4, P5, P7 | pass | Read from the report's performance data: the checkout transaction and its child `db.query` (attribute `cart` = 2, `rows` = 2, description "select cart") with status OK; error status on both for P2; `ui.renamed` with "renamed from code"; the child cancelled when the parent finished first; the stale answers. P2 is Android only here (the iOS description setter ran on an iPhone and the status setter is not shown to take effect, see "iOS: device run", P1 to P5; the device check of the status setter, #96's first item, is still open). |
| P6 | partial | After Stop and Launch a new transaction works. The cancelled status of the transaction left open belongs to the earlier session and was not seen. |
| P8 | pass, with a deviation | Performance monitoring was switched off with the launch option `performanceEnabled: false`, not in the app's settings on the backend; the row showed `trace (inert)`. |
| L1 to L9 | pass | L3: `status stopping`, `event Stopping`, `status stopped` heard (no `event Stopped`: the facade delivers `stopped` itself when the native event is lost to the teardown, as documented), `isLaunched: false`, `getStatus()` undefined afterwards. L6: host options `capture.crash-signals = 63` and `capture.logs = false` only, 82 options in effect with enum names. L7: after a stop on Android the host options are still listed (like iOS). L8 `bugsee.relaunch.unavailable`. L9: blackout stays on across the relaunch, all frames of the new session black. |
| 31, 32 | pass | Blackout on: the report screenshot and every video frame after the call are black, logs still arrive, no view hierarchy in the bundle. Off: the video and screenshot are visible again. |
| 33, 34 | pass | A blackout started before launch is on after launch (all frames black); Stop ends it (`off` after Stop and after the next Launch). |
| 35, 36, 37 | pass | See "Secure boxes"; the second Release press changed nothing. |
| 38, 40 | pass | A box secured before launch is black in the first frames after the first (always black) frame; the session is not blacked out. A box secured, then Stop and Launch, is black in the new session; Release shows it. |
| 39 | pass | After `setSecureRectangles` and a page scroll of 150 CSS px, the black area stays at the screen position it was set at (the box moved up; the report screenshot has black at the old place); Clear shows it again. |

### Row 10 (physical device)

An auto-launch cold start (debug build): the report's internal log has `wrapper ready; startup hold released`, the screenshot is not black, and the video frames after the first are not black (mean luma about 105 of 255). The first video frame is black, as on the emulator. A manual launch after the 15 s warning (auto-launch off, release build, Launch pressed about 47 s after the process start): the warning "The wrapper startup hold ... has not been released" was logged once, about 15 s after the start, and no second warning followed; the page was usable the whole time. As on the emulator, the warning is printed whether or not JS is about to launch.

### Secure boxes (rows 35 to 40, accuracy)

With the element box secured the report screenshot had a black area of 397 by 70 pixels in a 457 by 1024 screenshot (the box's rectangle is 397 by 68 there), within 2 pixels of the box on every side; the area below and above the box was the page (mean luma 222 and 242), and the box itself was 0. After release, and after the attribute was turned off, the same area was 227. A video frame showed the same black box. The rectangle box (35 CSS px high) was black at the position it was set at (a black area of 397 by 46 pixels; the screenshot is 457 pixels wide for 360 CSS pixels, about 1.27 pixels per CSS pixel) and not at the position it had after the scroll.

### Hardware back button (#139) and `popstate`

- The `popstate` crumb for an in-page `history.back()` is recorded on a real WebView (N3).
- Capacitor 8 core does not handle the Android back key itself. A Playground without `@capacitor/app` sent to the home screen with the first Back press (the Activity was finished and recreated on the next start, with the SDK still running in the process). With `@capacitor/app` added to a test copy of the Playground (not part of the repository): a Back press with no `backButton` listener went back in the page history and the report had one `popstate` crumb for each press (`/playground/orders` to `/playground/cart`, then to `/`); with a listener registered, the plugin only notified it (`canGoBack: true`).
- `pushState` entries made without a user touch (a click made from script) are not counted by `WebView.canGoBack()`: the listener reported `canGoBack: false` and a Back press did nothing. With real touches on the two buttons it reported `true` and went back. That is the browser's history manipulation intervention, not a Bugsee behaviour, but a test that drives the buttons from script will not see the back navigation.

### Network capture from the WebView (#56)

In the debug build, with the SDK launched at the start of the process (cold auto-launch) or after a page reload, the report's network events had, for each request, a `before` and a `complete` event. The last four rows are the cases after a `stop()` and `launch()` or a `relaunch()` in the same page, and after a reload (#156):

| Request | Captured | Mechanism |
|---|---|---|
| `fetch` GET and POST (JSON body) | yes, with the status and the response size | `webview` |
| `XMLHttpRequest` GET and POST | yes, with a timing event | `webview` |
| Same-origin request to `https://localhost/...` (a 404 too) | yes, `complete` with 404 and an `error` event | `webview` |
| `CapacitorHttp.get` / `post` (the plugin called directly) | yes | `URLConnection` |
| WebSocket `wss://` (open, a message each way, close) | yes, events for the open, each message (sizes 7 and 32) and the close | `webview` |
| `fetch` / `XMLHttpRequest` with `CapacitorHttp` enabled in the Capacitor config | yes, but twice (one `webview`, one `URLConnection` entry per request) and with Capacitor's internal interceptor URL as an extra request, #157 | |
| cross-origin `fetch`, cross-origin `XMLHttpRequest` and WebSocket after `stop()` and `launch()` or `relaunch()` in the same page | no (cross-origin `fetch`: three consecutive cycles and a relaunch; cross-origin `XMLHttpRequest` and WebSocket: one relaunch and one stop and launch; single-copy `@capacitor/core`, see the run record below; #156, confirmed: native SDK behaviour, not the wrapper, A42) | |
| Same-origin `fetch` after `stop()` and `launch()` or `relaunch()` in the same page | yes (every cycle) | `webview` |
| Same-origin `XMLHttpRequest` after `stop()` and `launch()` in the same page | yes (seen once, in a separate earlier run on the same build; not tried in the cycle runs) | `webview` |
| A page reload with the SDK still launched, with or without a `launch()` after it, then a cross-origin `fetch` | yes | `webview` |

**Run record for the #156 rows (2026-12-24).** HONOR, Android 14, Bugsee Android SDK 7.7.0, Playground debug build from `main` at `c01f46c0` (one `@capacitor/core`, #166), dummy token, debug endpoint override `http://127.0.0.1:9`. Each phase ran about 2.5 s after the launch: a cross-origin `fetch` (`https://httpbin.org/get?via=...`), a same-origin `fetch` (`/index.html?via=...`), then a report ("Upload a report now"), and the next stop or launch came 12 s after it (in an earlier run a stop 3 s after an upload left screenshot-only reports). Cycle run on the stock build: P0 (first launch) both requests in `network.json`; P1, P2, P3 (stop then launch) only the same-origin one. A second run added a cross-origin `XMLHttpRequest` and a WebSocket (`wss://ws.postman-echo.com/raw`, one message echoed) to each phase, with a `relaunch()` (Lifecycle tab) after P0 and a stop then launch after that: P0 had all four, the relaunch phase and the stop-and-launch phase only the same-origin `fetch`. A cycle run on a build with the wrapper's replacement of Capacitor's WebView client switched off in `BugseeWrapperBridge.load()` (a local, uncommitted change) gave the same result as the stock build. Reload runs: after `location.reload()` with the SDK still launched, a cross-origin `fetch` and a same-origin `fetch` were in the next report; with a `launch()` from the reloaded page first, the same. The same-origin `XMLHttpRequest` row comes from an earlier run on the stock build (stop, launch, `XMLHttpRequest` to `/index.html`, recorded). An earlier cycle run that stopped 3 s after an upload produced screenshot-only reports for the first cycles; its results were discarded.

The page's own resource loads (`https://localhost/assets/...`, the favicon) are captured too, and also as `http` breadcrumbs, but only when the page loads after the SDK launched (a launch from JS comes after the first page load, so the first page's own loads are not in the session).

### Reports, files and the device

- With the endpoint unreachable the number of pending bundle files never went above 30 (the option `config.max-pending-reports` defaults to 30) and fell when new reports came in: older bundles are removed, so pull them from the device soon.
- A report's log carries the device's SELinux audit lines (`avc: denied` for a read of `/proc/version`), picked up by the SDK's log capture, at Warning level.
- Attributes (#123): `getAttribute` returns a written `Double` as a `Double` (1.5, -0.25, 1e20, 3.4e38 all kept; 4e38 rejected `failed` as documented), so no double below the 32-bit float limit is rejected by the read-back. The report and `getAllAttributes` hold doubles at single precision (an SDK property, documented in contract A45): #159.
- Early registration: in logcat at page load the wrapper's calls come in the order `setWrapperInfo`, `addListener` for `lifecycle`, `pageChanged` and `dataRequest`, `getStatus`, and only then `launch`; after the system finished the Activity (Back key) and recreated it while the process lived on, the new page's first calls were the same and the SDK was still launched. Nothing else about early registration was checked.
- Many attributes on one transaction (#96): 2000 attributes set on one open transaction were all kept in the report, the app kept running.
- Concurrency (#141): 120 handled and 30 unhandled exception calls fired from the page at once with 240 attribute writes and reads: no crash, all attribute calls resolved (the answers of the exception calls were not tallied), the number of reports stayed at the SDK's pending limit. The queue limits were not measured, and the lane behaviour of a stop in the middle of calls was not run.
- Process behaviour of the device (MagicOS 8): the app process was still alive after 170 s in the background and the report after returning had the `background`, `started` and `foreground` lifecycle crumbs. No battery-management kill was seen in these runs.

### Native crash (Android section, rows A1 to A6, on the device)

| Row | Result | Notes |
|---|---|---|
| A1 | pass | `kill -SEGV` from `adb shell run-as` (debuggable build, no root): `Fatal signal 11 (SIGSEGV), code 0 (SI_USER ...)` in logcat; a minidump, its `.meta` and `.jtd` files in `files/bugsee_data/ndk/<process>/<id>/pending/`. |
| A2, A3 | pass | After the next start one bundle with `ndkCrash` true, `exception_type` native, signal SIGSEGV with code SI_USER, a crashed thread with three frames (`libc.so`, `libutils.so`, `libandroid_runtime.so`), `tombstone.json` in the bundle, and `crash.json`'s `uuid` equal to the merged manifest's `com.bugsee.android.BUILD_UUID`. |
| A4 | not run | The build without the Gradle plugin was not run on the device. |
| A5 | pass, plugin build only | A fresh install with auto-launch off, 40 s: no `bugsee_data` and nothing in `no_backup` that belongs to the SDK. The build without the plugin was not run (A4). |
| A6 | pass, plugin build only | The build without the plugin was not run (A4). `android: { detectCrashNdk: false }` in the launch options: the SDK started, a SIGSEGV left no `ndk/` folder and, after a restart, no bundle. |

A SIGSEGV sent from outside is not a fault raised inside native code; that is still not covered.

### Release build

The release build (not minified, signed with the debug key, Gradle plugin applied, no build-time token; a dummy token entered in the app) installed over the debug build and launched the SDK: the startup-hold warning at about 15 s with auto-launch off, a manual Launch at about 47 s, the SDK's start line, no second warning, the page usable. Its report bundles cannot be read without a debuggable app, so nothing else from the release build was checked (no crash, report or upload checks).

### Not run, or needs a real token

- Needs token: the session in the dashboard (row 6) and the user in it (row 11), notifications (R10, R11), a symbolicated native crash and the mapping and native-symbol upload (#117), the Capacitor JS exception document processed by the worker, source-map symbolication on a device (#103).
- Not run: scanning a QR (rows 3 and 4), Capacitor 7, and Capacitor 8 versions other than the Playground's, a build without the Gradle plugin (A4), a native fault raised inside native code, the `stop()` race of the exception lanes (#141), the long-lived transaction cancelled by a stop (P6, the cancelled status), anything on the release build beyond its launch (its bundles cannot be read), other devices and API levels.

## iOS: device run (2026-12-23)

Run on a physical iPhone XS, iOS 18.7.9, with the Playground debug build (Capacitor 8.6.3 as resolved by the Playground's lockfile at that commit, before #152 raised the dependency range to 8.7; Bugsee iOS SDK 7.2.0, built with Xcode 27.3 for the iPhone's arm64, development-signed). Dummy token (`00000000-0000-4000-8000-000000000068`) and the debug endpoint override (`BUGSEE_DEBUG_ENDPOINT`) pointed at an unreachable address, so nothing reached the real API and there is no dashboard side to any row. The crash-signal mask was 63 (all six signals). Breadcrumbs were off in the first runs (rows 16, 17, 19 and 20, the Playground-row capture run and the mixed error run among them) and on from the first driver capture run (the one with `M-C1` to `M-C4` strings) on, except the launch of row L6 (crash signals and `capture.logs = false` only) and the later re-checks of row 29 (after a reinstall, after a page reload and on the c01f46c0 build: auto-launch, crash signals only). The Playground was built from main at c8c1797f. That web bundle holds two copies of `@capacitor/core` (6.2.4 through the plugin's workspace source and the app's 8.6.3, issue #155); no row showed a plugin-registration or bridge oddity (no plugin not found, no unanswered call, no duplicate listener), so no result is marked "possibly #155". #155 has since been fixed (#166); row 29 was re-checked on the iPhone on 2026-12-24 with the Playground built from main at c01f46c0, which bundles one `@capacitor/core` (Capacitor 8.7.2) (auto-launch at start, `fetch` and `XMLHttpRequest` 200): the report bundle again held no network record of them (#161 stands; since closed, see row 29). The other rows were not re-run on that build. Android rows (10 and A1 to A6) are n/a here; Android rows were run in the "Android device run" section above.

How the rows were driven: nobody touched the phone. A throwaway driver (not committed: a native timer in the generated app evaluates script files in the web view, and the scripts press the Playground's own buttons by their labels or call the same action list the screen renders) did what a person would (mostly the Playground's own buttons by label, as the rows say; some rows by direct calls from the page with the driver's own strings (`Bugsee` calls, `console` calls, plain `fetch`, `XMLHttpRequest` and `CapacitorHttp` requests): R14's set before Launch (the same colors as the Playground's sample; the Playground's own button was not pressed), 26, 27, 30, C1 to C4, N1 to N3 (C1 and C2 also ran from the Playground's own rows in an earlier run, before breadcrumbs were switched on), the attribute type checks of #123, the network requests of 29, and row 24 by restarting with crash detection stored off instead of the Setup checkbox), and the results were read from the app's report bundles pulled out of the app container (`request.json`, `crash.json`, the session log, breadcrumbs, network and performance files, the report screenshot and the view hierarchy). Screenshots are the SDK's own report screenshots; the report dialog was checked with a dump of the views it puts on screen (colors and texts), not by eye. Consequences: no row that needs a human hand (camera permission, QR scan, the system dialogs) was run, and the first frames of a video were not looked at.

Reports are kept in the app's own folder while the endpoint is unreachable. The SDK holds at most 30 pending reports (`config.max-pending-reports`); with 30 bundles in the folder, the kept pulls show the oldest bundle dropped as a newer one came (the bundles of rows 19 and 20 were lost that way before the end of the run); whether a report was also sometimes not stored at the cap was seen once at the time and not kept, so it is not established. Keep that in mind for any long offline run. A bundle for a handled report appeared some seconds to about a minute after the call that filed it (the exact delays were not recorded); the bundle of a native crash or of an unhandled JS report (a crash-type report, rows 21 to 23a on this build, which predates #151) appeared only after the next launch.

| Row | Result | What was seen |
|---|---|---|
| 1, 2, 5b, 6a, 7, 8, 9 | pass | Texts and states as expected, the stored choices (signals, log level, auto-launch) survive a restart, auto-launch launches without a tap, Forget token clears the token and auto-launch. Row 6's "appears in the dashboard" needed a real token (seen against staging on 2026-12-27, see "iOS: staging run") |
| 5a | superseded (#153), old behaviour seen | On this build, launching without choosing signals stayed unlaunched ("Choose the crash signals in Setup before launching"); main has since changed 5a (launch without a mask), which was not re-run on the iPhone then (run against staging on 2026-12-27: pass, see "iOS: staging run") |
| 5c | partial | Choosing Warning persisted across a restart; "SDK default" clearing it was not run |
| 6 | partial (dashboard part needs a token; seen against staging on 2026-12-27, see "iOS: staging run") | Launch (always with the signal mask 63 chosen; main has since made the mask optional, #153) gives `launched`; the session in the dashboard was not checked |
| 3, 4, 5 | not run | Need the camera and its permission prompt (a hand on the phone). Pasting a token (the part of row 3 that does not need the camera) passed: "Token saved on this device." and the last four characters |
| 10 | n/a | Android only |
| 11 to 15 | pass (dashboard part of row 11 not run then; seen against staging on 2026-12-27, see "iOS: staging run") | User identifier, string/number/boolean attributes with the right types, read, clear one, clear all. The report's email field carries the user identifier (the run set `u1` itself). Only the oversize result and the read-all result were kept in the driver notes; the outputs of the row 11 read-back, 12, 14 and 15 were not kept |
| 13b | pass | `bugsee.setAttribute.failed` for an oversized value; the earlier value is unchanged and the name is not in the list |
| 16, 17 | pass | The report holds the `purchase` event with `sku` and `qty`, and the trace `cart_value` = 42.5 |
| 18 | not run | Not tried |
| 19, 20 | pass | A `CapacitorWebException` whose reason is the JSON document (name, message, frames with line and column, signature); domain `playground` for 19; a thrown string has the string as message and no frames |
| 21, 22, 23 | partial (#162); row 21 is also superseded by #193 (the call is now an error report, not a crash report); old behaviour seen (#151 not in this build): 21 and 22 pass run alone against the old rule; 23 seen in the mixed run only, where it was the one kept | This build predates #151, so rows 22, 23 and 23a gave a crash-type report where main now expects an ERROR report (not a crash); that split was not re-run then (rows 22, 23 and 23a were run against staging on 2026-12-27, 23b partly, 23c not). Each run alone (a restart in between): a crash-type report "Unhandled demo error" (21) and "Uncaught demo error" (22), the app keeps running; the rejection (23) produced "Unhandled rejection demo" in the mixed run. When several unhandled reports are made in one run the SDK keeps only the LAST (#162): in the first mixed run (21, 22, 23a, 23 in screen order) 21, 22 and 23a left no report |
| 23a | partial (#162); old behaviour seen (#151 not in this build): passes run alone against the old rule, lost in the mixed run | One crash-type report "Bugsee test JS crash", app kept running. The error is also in the session log a second time as native console lines (Capacitor prints an `[error] - {}` line and a block of five Debug lines: `STARTUP JS ERROR` header, `Error: <message>`, a URL line, a file:line:column line and a `See above` line), as row C1's note predicts: the wrapper's console Error line (level Error, source 5, with the stack) and, in addition, Capacitor's native lines (level Debug, source 1; the `Error: <message>` line in that block has no `[level] - ` part, unlike the `console.*` copies) |
| 24 | pass (variant) | With crash detection off (stored off and the app restarted, instead of the Setup checkbox, Stop and Launch), 22, 23 and 23a left no report after a restart |
| 25 | pass (a later build fails against staging, 2026-12-27: see "iOS: staging run") | `testNativeCrash` ends the app with an uncaught `NSException` (SIGABRT); after the next launch a crash bundle with the exception name and reason, the crashed thread's frames (not symbolicated here), the session log, breadcrumbs and a video |
| Signals (not a row) | pass | Raised by the driver inside the app: SEGV (null write, `EXC_BAD_ACCESS`), ABRT (`abort()`), BUS, ILL and FPE (raised in software, `EXC_CRASH` in the device's crash log, not hardware faults), TRAP (`fatalError`, `EXC_BREAKPOINT`), a SEGV on a background thread and an uncaught `NSException`. Each produced one crash bundle after the next launch whose signal matches the system crash log of the device, with video and log. Symbolication needs a real upload |
| 26, 27, 28, 30 | pass | Four log lines at the four levels (Error 1 to Debug 4); breadcrumb "Opened the cart" in category ui; the network event GET `api.example.test/cart`; `Bugsee.log` with the filter arrives `******`, and unchanged after Remove |
| 29 | FAIL (#161, since closed; the wrapper's own capture recorded `fetch` and `XMLHttpRequest` in the W rows of 2026-12-24 and the records reached staging on 2026-12-27; row 29 itself not re-run) | Seen with Launch pressed in Setup in an already loaded page, and again with auto-launch at app start and after a page reload (a `fetch` and an `XMLHttpRequest` both returned 200, the report bundle held no network record and no trace of the request). A `fetch` GET and POST, an `XMLHttpRequest` and a `fetch` of a `capacitor://localhost/` URL all returned 200 and none is in the network record. Only a request through the `CapacitorHttp` plugin (a native URLSession call) is, with headers and body. The WebSocket attempt errored (the cause was not established), so WebSocket is not verified |
| C1, C2, C3 | C1 and C3 partial (no tag on iOS; native copy stays with capture off), C2 pass | The session log entries carry no tag (only time, level, source and message), so row C1's "tag console" could only be read as source 5, the wrapper's console capture; the iOS SDK 7.2.0 does not keep the tag the plugin sends. The wrapper's line `Playground console line {cart: {items: 2}}` at Info (source 5, the wrapper's console capture); the Error with its stack at Error (Safari-style frames). The native console mirror adds a native copy of every `console.log` and `console.error` line printed (the other console methods were not tried) (the native mirror also copied the lines the wrapper did not capture while capture was off) (source 1, `⚡️  [log] - ...` for `console.log` and `[error] - ...` for `console.error`; the `console.error` copy prints the Error as `{}`): the duplicate is real on a device. In a debug build the session log also holds Capacitor's own per-call lines (`To Native ->  BugseeWrapperBridge ...`, `TO JS ...` with the payload) for every bridge call. Capture off drops only the wrapper line, as documented |
| C4 | partial (#163) | In the first driver capture run a `console.log` printed in the same tick right before `setLogFilter(null)` left no wrapper copy at all (neither redacted nor plain; the native copy was there), a one-off that a later run (two lines, filter removed a second later) did not repeat; its cause was not established. The wrapper's copy is redacted (`C4A card ****** one`); the native mirror's copy of the same line is not (`⚡️  [log] - C4A card secret one`) |
| C5, C6 | not run | Not tried on the iPhone (they need a rebuild with Capacitor's `loggingBehavior` set, and a launch with `captureLogs: false`) |
| N1, N2, N3 | pass (variant) | `pushState` gives one breadcrumb with from, to, method `pushState` and no query or fragment; off gives none; `history.back()` in the real WKWebView gives a breadcrumb with method `popstate` (from the path left to the one returned to). The run used its own path sequence (`/` to `/playground/cart` to `/playground/orders`, then `/playground/off-1` with capture off, then back): the popstate breadcrumb is from `/playground/off-1` to `/playground/orders`, not the exact paths of N3 |
| R1, R2, R5, R6, R7, R8, R9, R12 | pass | A report "Playground report" severity 3, labels playground and demo; the no-video report has no video file; "Created report" severity 2 with `notes.txt` containing `hello`; discard left no report and a second tap worked; two at once `bugsee.createReport.unavailable`; bad time to live `bugsee.createReport.invalid`; bad severity `bugsee.upload.invalid`; blank notification title `bugsee.notify.invalid` |
| R3, R4 | partial | The SDK dialog opens over the app (own window) with empty summary, description and labels (the e-mail field already holds the user identifier set earlier); pre-filled it holds the summary, the description and the label. Severity 4 and "closing files nothing" were not read |
| R10, R11 | not run | Need the messaging integration on a real backend |
| R13 | pass | With the sample box secured the view hierarchy has one `BugseeSecureView` node of the box's bounds and the page's other elements with tags and boxes |
| R14 | pass (the Playground sets five of the six iOS colors; `editTextBackgroundColor` was not set by the Playground; its read-back was `#ffffffff` before the set, `#1c1c1eff` after the dialog had been shown and Stop (R18), a change the run did not investigate; the unset dialog also shows `#1c1c1eff`, so it may be the dark-mode default) | Colors set before Launch: the dialog's table is `#1a1a2e`, text `#ffd700`, hints `#8888aa`, the version label `#ff6699`, the navigation bar `#aa3355` |
| R15, R16, R17 | pass | Android-only colors resolve and change nothing; the SDK holds six `#rrggbbaa` colors and no Android-only name; a bad color is `bugsee.setAppearance.invalid` and sets nothing |
| R18 | pass | After Stop and Launch the read-back and the dialog still show the colors |
| P1 to P5, P7 | pass | (P7: a blank name is `bugsee.startTransaction.invalid` and no transaction.) A real trace id; the transaction and child end `ERROR` after the status row (the child's earlier `timeout` replaced) and the child has its description (set when the child is started, not through a setter). Separately the description setter (reached by key-value coding) is applied on a real transaction (P3: "renamed from code"; this build predates #147, so it could not answer `unavailable` and rows P2 and P3 on current main expect that answer where the SDK has no setters, not re-run); the end status `ERROR` comes from the public finish call, so the key-value-coded status setter is not shown to take effect (the device check of the status setter, #96's first item, moved to #68 and is still open); rename and description change shown; a parent finished first leaves the child `CANCELLED` and answers `bugsee.updateSpan.stale`; a second finish is `stale` |
| P6 | partial | Stop with a transaction open is accepted and a new transaction runs after the next Launch. The cancelled state is not in any report (the session it belonged to is gone). After a page reload the facade is not launched until Launch is pressed and a transaction started before that is inert (`trace (inert)`), while the native SDK keeps running |
| P8 | not run | Not tried: the launch option `performance.enabled` false (as the Android run did) was not set |
| A40 follow-up | pass | One transaction with 600 attributes: all 600 kept in the report (the SDK showed no cap); a 100 000-character value was refused by the wrapper (seen in the driver's console output, which was not kept) (`bugsee.updateSpan.invalid`) |
| L1 to L8 | partial (L2's running state, L5's unchanged Setup options and the absence of a `$$` key in L6 were not written down; the rest pass) | The order `status launching`, `event Launching`, `status launched`, `event Launched` (with `RelaunchedAfterCrash` before `launched` when a crash was pending); stop gives `stopping`, `stopped`, and `isLaunched` false afterwards (`getStatus()` undefined, which the Playground prints as `unknown`); the listeners hear the next session; Relaunch gives stopping, stopped, launching, launched; the host options are the two passed (63 and `capture.logs = false`), 69 options in effect with enum names; after Stop `null (not launched)` and the host options are still listed; `bugsee.relaunch.unavailable` before any launch |
| L9 | partial (screenshot only; first frames not looked at) | Blackout on, Relaunch: `on` after, and the report screenshot is black |
| 31, 32 | partial (screenshot only, the video was not looked at) | The report screenshot (not the video) is black during a blackout and normal after End |
| 33 | partial (read-back; first frames not looked at) | Read shows `on` right after Launch; the first frames of the new session were not looked at |
| 34 | pass (read-back) | Stop ends the blackout (`off`), and it stays `off` after Launch |
| 35, 36, 37, 40 | partial (screenshot only, the video was not looked at) | The red box is black in the report screenshot and the rest is visible; Release shows it again (the second press does nothing); the attribute on and off; after Stop and Launch it is black again |
| 38 | partial (screenshot; first frames not looked at) | Secured before Launch the box is black in the report screenshot |
| 39 | partial | A secured rectangle stays at its screen position when the page is scrolled (the distance was not recorded). Clear was not looked at on its own |
| Background | pass | The app sent to the background and back: the page goes hidden and visible, the SDK stays launched |

### Follow-up checks

- #123 (attribute read-back), iOS part: rows 13, 13b and 14 pass; a double (2.5, 0.1), a negative integer and 2^53-1 and a boolean `false` read back with their types, so the strict comparison accepts valid writes. The Android getter was checked in the Android device run, not in this pass; the non-atomic write against a native write was not run.
- #139 (navigation), iOS part: N3's real `popstate` passes. The Android back button was checked in the Android device run, not in this pass.
- #91 item 4 (iOS teardown release): the plugin instance does go away. With a created report outstanding, the root view controller was replaced (by a new Capacitor view controller, and in a second run by a plain one); weak references to the `BugseeWrapperBridge` instance and to the bridge view controller were both released within a second. In the first case the new page's `createReport` worked (the page start released the held report). With no new page nothing was left to ask, so whether the handle stays held until its time to live was not observed; by the design (A37) it does. So the A37 note stays and a `deinit` release is a follow-up (#164).
- #56 (network from the WebView; later `fetch`, `XMLHttpRequest` and WebSocket were recorded on the iPhone against staging, see "iOS: staging run"): in this pass `CapacitorHttp` (URLSession) was captured; `fetch`, `XMLHttpRequest` and the `capacitor://` scheme were not (#161, since closed); WebSocket was not verified (the attempt errored, cause not established). Superseded by the W rows (2026-12-24, W1 to W4 pass from the report bundles) and the staging run (the records reached the backend; W1 and W3 are partial there because some backend-side details were not read, see "iOS: staging run"); #56 stays open for the interceptor decision.
- #103 (source maps) and #126 (dSYM symbolication): not run in this pass (run later against staging: see "iOS: staging run"), they need a real upload (staging token). Seen: the exception document's frames carry `capacitor://localhost/assets/index-<hash>.js` file names with line and column, which is the key shape a registration must match.
- #140 (A49) rows R14 to R18: see the table; the Android thread-safety item is not iOS.

Not covered by this pass (the staging run below covered upload, dashboard side and symbolication, and row 23b partly): rows 23b and 23c (crash opt-in for global errors, the 10 per 60 s limit), any upload, dashboard side, symbolication, the messaging integration, the camera rows, `wss` capture, other iOS versions, other devices, a Release build (the native console mirror and Capacitor's per-call log lines are debug-build behavior per Capacitor's sources; no Release build was run, not checked on a device), the first frames of a video, and iPad or multi-window.

## iOS: staging run (2026-12-27)

Run on the same iPhone XS (iOS 18.7.9) against a real Bugsee backend (staging): Playground debug build from main at `6b4f5e32` (no debugger attached; Xcode 27.3, iOS SDK 7.2.0, Capacitor 8.7), the build-time dSYM and source-map uploads and the development endpoint pointed at staging, the token pasted into Setup. Driven by a local helper that runs scripts in the web view (not committed), plus a local XCUITest project for real touches, plus a native-crash helper in the generated app (not committed); the native crash rows ran on a second debug build with `ENABLE_DEBUG_DYLIB=NO`. Results are what the backend showed afterwards, except row 3, row 25, the dialog part of R3, the `launched` result of 5a and row 16's sending and the build-token row, which were judged on the device or in the built app.

| Row | Result | What was seen |
|---|---|---|
| 3 | not run (QR scan); pasting passes | Token saved on this device. Not the camera or QR part |
| 5a, 6 | pass | Launch without a signal choice gives `launched`, reports with their session data arrive |
| 11, 17 | pass | The user and the trace `cart_value` with 42.5 are in the report |
| 13 | partial | Attributes (`plan`, `seats`, `beta`) with the right values on the report; the value types were not read |
| 12, 13b, 14, 15 | not run | Not re-run against staging |
| 16 | partial | The event was sent; the `purchase` event was not read on the backend |
| R1, R2 | pass | Reports with severity, labels, logs, network, breadcrumbs, screenshot, video, device performance metrics and view hierarchy; one without video |
| R6 | partial | A created report arrived (severity 2) with the attachment `notes.txt`; its content (`hello`) was not read |
| R3 | partial | The native dialog opened and its controls were tapped with real touches; a report arrived with empty text. R4, severity and closing without a report were not run |
| R10, R11 | not run | No messaging integration |
| R13 | partial | Native view tree and the DOM tree of the page were read; the secured-element node part was not tried |
| C1 | partial | iOS keeps no console tag, as before; the wrapper line is there |
| C2, W2 | pass | Wrapper console error line with its stack; network record for `XMLHttpRequest` (mechanism `webview-xhr`, status 200) and http breadcrumbs. Capacitor's native copy of console lines is also present (known) |
| W4 | partial | One native `URLSession` record for `CapacitorHttp`; the breadcrumbs had no wrapper record for it; the network records were not checked for a wrapper copy |
| N1 | partial | The navigation breadcrumb is there as paths without a query; a fragment was not tried |
| W1, W3 | partial | W1: `before` and `complete` events for `fetch`, status 200, mechanism `webview-fetch`, `token=<redacted>` and `q=1` in the URL; whether a fragment or credentials would be dropped was not tried. W3: the WebSocket events were recorded; the absence of message text and frame size was not read |
| 23a | partial | One error report for "Bugsee test JS crash", symbolicated; the second tap within 30 s was not tried |
| 19, 20, 23 | pass | Error reports; stacks symbolicated to TypeScript file and line (#103: the debug ids in the bundles in the installed app match the uploaded maps, and no map ships in the app); a thrown string has a message and no frames. Function names are mostly unknown |
| 21, 22 | partial | Error reports arrived with symbolicated stacks as for row 19; not read: row 21's unhandled signature and row 22's crash-free statistic |
| 23b | partial (the one-stored-crash limit behind #162, which is closed; the limit still applies to the crash opt-in) | Crash reports for global errors, but only the last unhandled one per run |
| 25 | fail | `testNativeCrash` produced no crash report in three runs (the app stays alive, the page stops answering). It passed on 2026-12-23 on a build from `c8c1797f`; the builds differ, so a regression is not ruled out |
| Native crash kinds (#126) | pass | `NSException`, `fatalError`, force unwrap, SIGSEGV, `abort()` from app code: one crash report each after the next launch, symbolicated with function and file:line from the uploaded dSYM |
| Build registration | pass | A separate Release archive of the same commit, Archive post-action: the build appears with commit and branch |
| Touches | pass | Taps, swipes, a double tap and a long press on the web view and taps in the native report dialog arrive as an input record; a session driven only by script clicks has none |
| P1 to P5 | not verified (blocked) | `startTransaction` returned `sampled: false`; no spans arrived (performance monitoring probably off for that application, not checked) |
| Build-token warning | not run | The Playground registers no diagnostic sink; the fingerprint is in the built debug app's `Info.plist` |

Notes: `bugsee-cli xcode upload-dsyms` skipped the Debug build's dSYM bundle because the app's own DWARF file in it was already known, although the debug dylib's DWARF file had changed (frames stayed unsymbolicated until the bundle was uploaded with `debug-files upload --type dsym`); upload the bundle that way for a debug device run (building with `ENABLE_DEBUG_DYLIB=NO` was used for the native crash rows, which then have one DWARF file per bundle).

Rows not named above (for example 24, 26 to 30, the privacy rows and the lifecycle rows) were not re-run against staging.
