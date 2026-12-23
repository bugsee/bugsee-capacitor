# Validation checklist

Run on a real device or emulator with a real token entered at run time. Record the date, platform, OS version and SDK versions with each pass. Nothing in the tables above the Android section at the end has been run yet, except row 10 (its result is the "Row 10 result" section just below the first table); the Android section at the end and that result record the runs of 2026-12-23 (dummy token, emulator).

| # | Screen | Action | Expected |
|---|---|---|---|
| 1 | Setup | Open the app with no token | "No token yet", status "not launched" |
| 2 | Setup | Paste a malformed value, Save | "Not a Bugsee app token"; nothing stored |
| 3 | Setup | Scan the dashboard QR | "Token saved on this device."; last four characters shown |
| 4 | Setup | Scan a QR of anything else | "Not a Bugsee app token" |
| 5 | Setup | Deny the camera permission | Falls back to paste with "Camera not available. Paste the token instead." |
| 5a | Setup | Fresh install: Launch Bugsee without choosing crash signals | Nothing launches; "Choose the crash signals in Setup before launching" |
| 5b | Setup | Choose crash signals ("Use all six signals"), restart the app | The choice is still selected |
| 5c | Setup | Pick a Log level, restart the app | The choice is still selected; "SDK default" clears it |
| 6 | Setup | Launch Bugsee (crash signals chosen) | Status becomes "launched"; the session appears in the dashboard |
| 6a | Setup | While launched | Save, Scan and Launch are disabled ("Stop Bugsee to change the token") |
| 7 | Setup | Stop | Status "not launched" |
| 8 | Setup | Launch automatically, restart the app | Launches without a tap |
| 9 | Setup | Forget token | Token and auto-launch cleared |
| 10 | Android only | Launch, then log a handled exception (Errors tab) and read the report's screenshot and video | Not blacked out after launch (the startup hold is released). The device screen itself is never black (the hold masks the recording only): look at the report's screenshot and video, and at the SDK's internal log in the report bundle for `wrapper ready; startup hold released` (that line was absent in 2 of 8 launched runs while the video was lit, so the video and screenshot decide, not the line). Result below |

### Row 10 result (Android, run 2026-12-23)
Playground release build, SDK 7.7.0, Android 15 arm64 `google_apis` emulator, airplane mode, dummy token (nothing reached the real API). Built with and without the Bugsee Gradle plugin (4.1.2), `captureCrashSignals` 63. Times are from one emulator, a cold start of the process in each run used for timing.
- **Auto-launch at start:** the hold is released after the launch. In 5 of 6 auto-launch runs (both builds) the report bundle's internal log has `wrapper ready; startup hold released`, between 0.1 s before and 0.3 s after the screen-capture start entry in the report's internal log; the sixth run (plugin build) has no such line (why is not known; its log window starts 0.08 s after the SDK's launch banner, so the release may have come before the log began recording), and its not-black frames and screenshot show the release; the missing 15 s warning in its logcat is consistent with it, but that warning was never seen with a launched SDK, so it is not proof. A further plugin-build run (a warm start, no logcat kept) also lacks the line, with not-black frames. From the process start to that line: 0.8 and 1.6 s (build without the plugin), about 0.9 to 1.1 s (plugin build, estimated from the report's cold-start span, not from a process-start line), 2.4 and 4.1 s (plugin build). No "has not been released" warning was logged in the 3 runs whose logcat covers the 15 s point (both builds, including the plugin run that has no release line); the other logcats were taken earlier than that (about 10 s after the start, judged from when each logcat was dumped, about 2 s before the taps that log the handled exception) or not kept; the 3 were taken about 30 s after the start. A handled exception logged from the Errors tab about 8 to 31 s after the release (67 s in one run) produced a report whose screenshot is not black (mean luma about 220 in the screenshots of all eight launched runs) and whose video frames, apart from the first ones (next bullet), are not black (mean luma 108 to 110 of 255).
- **Launch only after the 15 s warning (auto-launch off, Launch pressed by hand, plugin build):** the SDK logged the warning "The wrapper startup hold ... has not been released" once, 15.2 s after the process started, because JS had not launched yet. The SDK launched 25.6 s after the start: the release line came 0.09 s after the SDK's launch banner and no second warning followed (logcat kept). A report taken afterwards has a screenshot and video frames (apart from the first one) that are not black.
- **JS never calls launch (plugin build, same run, watched from the start to 24 s; the warning came at 15.2 s; an earlier run for #116 watched 40 s with the same single warning):** one warning, nothing else, and the SDK's data folder was not created: the SDK was not launched, so nothing is recorded and there is nothing to black out. That warning is a notice the SDK prints once while the hold is still in force about 15 s after the start, whether or not JS is about to launch; it is not evidence of a stuck hold. An auto-launch run on a loaded emulator in the #116 checks printed it 1.0 s before the SDK's launch banner (JS launched about 16 s after the start; inferred, that log has no process-start line, and it assumes the warning fires at 15 s as in the one run that measured it), so a slow JS start can outlast the warning; that is input for #69.
- In the runs whose video starts at the session start, the first one to four frames are black (the last black frame is at 0.0 to 0.31 s, and the first frame after it comes 0.15 to 0.69 s into the video). In the five runs whose video starts at the session start and whose log has the release line (the two runs without the plugin, two of the plugin auto-launch runs, and the late-launch run with a logcat), the release is logged 0.09 to 0.15 s before the video's start (its first aux event, the black first frame), so the hold is probably not the cause (that does not prove the capture side had applied the release by then); a build without the hold was not run to compare.
- Not run: a comparison with the hold kept on (what a held recording looks like with a launched SDK: the reading "not black means released" rests on the contract that the hold blacks out every display and on the log line in 6 of 8 runs); an element secured before launch masked from the first frame after the release (no element was secured in these runs, so the `main` set was empty when the hold was released); JS that launches the SDK and then never reaches `wrapperReady` (native has no release timer, so the recording would stay black; status.md, owner decision 5, and #69); an event or report raised in the short window between the SDK's launch banner and the release (0.06 to 0.43 s in the 5 runs that kept a logcat and have the line) (nothing else was seen delayed, but it was not probed); a physical device; other API levels.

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
| 21 | Log an unhandled exception | A crash-type report |
| 22 | Throw an uncaught JavaScript error | App keeps running; a report for `Uncaught demo error` |
| 23 | Reject a promise nobody handles | App keeps running; a report for `Unhandled rejection demo` |
| 23a | Test the JavaScript crash path (tap once) | App keeps running; exactly one report for `Bugsee test JS crash` |
| 24 | Untick Crash detection in Setup, Stop, Launch, repeat 22, 23 and 23a | No report |
| 25 | Crash the app (a native crash on iOS; confirm dialog first) | App closes; after the next launch (auto-launch on) a crash report appears: a native one on iOS, a Java-exception one on Android (see the Android section at the end for a real native crash) |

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
| C1 | Print with console.log | The session log has "Playground console line {cart: {items: 2}}" at Info, tag `console`. Note whether the native console mirror adds a second copy (Android logcat reader, iOS stdout/WebView capture): the duplicate behaviour is unverified on a device. In a debug build an uncaught error is also printed by Capacitor with `console.error`, so it can appear once as an exception report and once as a console Error line. In a debug build also check whether Capacitor's per-call logging (its `console.dir` lines for the two plugin calls per forwarded line) reaches logcat and the session |
| C2 | Print an Error with console.error | "Playground console error Error: boom" plus up to 8 stack lines at Error |
| C3 | Turn console capture off, print with console.log | No wrapper line (the browser console still shows it); Turn on restores it |
| C4 | Redact "secret", then print `console.log('card secret')` from a debugger | The captured line arrives redacted |

### Navigation breadcrumbs (Capture tab, needs a launched session and capture.breadcrumbs on)

| # | Action | Expected |
|---|---|---|
| N1 | Turn navigation breadcrumbs on, then Change the page address | One breadcrumb in category navigation, message `/playground/cart`, data from, to and method `pushState`; no query, no fragment |
| N2 | Turn them off, then Change the page address to another path (`/playground/orders`) | No new breadcrumb |
| N3 | After N2, turn them on again, then press Go back in the page history (`history.back()`, in a real WebView) | A breadcrumb with method `popstate`, from `/playground/orders`, to `/playground/cart` (a different path than the current one is needed: the same path is skipped) |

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
| P2 | Finish spans with a status | The transaction and its child end with status `error` (the child's earlier `timeout` is replaced) |
| P3 | Rename a span and change its description | The span shows the operation `ui.renamed` and the description "renamed from code" |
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
| L5 | While launched: Relaunch with the same options, Show what was heard | `status stopped` (`status stopping` usually precedes it), `status launching`, `status launched`; the Setup options are unchanged |
| L6 | Relaunch with only crash signals and logs off, then Show the host options and Show the options in effect | Host options contain the crash-signals key (63) and `capture.logs = false` and no option you did not pass; `capture.logs = false` in effect; no `$$` key; enum options in effect show names |
| L7 | Stop, then Show the options in effect and Show the host options | In effect: `null (not launched)`; host options: iOS still lists them (per the SDK header); on Android record what is seen (unverified) |
| L8 | Press Relaunch with the same options before any Launch (fresh start, auto-launch off) | The row shows `bugsee.relaunch.unavailable`; nothing started |
| L9 | Privacy tab: Start blackout while launched; Lifecycle tab: Relaunch with the same options; Read blackout | `on`; the first frames of the new session are black (the facade asks for the blackout again before the new launch) |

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

A debuggable build can use `adb shell run-as com.bugsee.playground` instead of `adb root` to read the files; that variant was not run. Not covered: an upload of the bundle (the device was offline), symbolication (it needs a real upload with a token and the plugin's native-symbol upload), a physical device, Android versions other than API 35, ABIs other than arm64, crash-signal masks other than 63, a crash before launch, non-default NDK options other than `detectCrashNdk: false`, a build with `ndk { enabled = false }`, and a fault raised inside native code instead of a signal sent from outside.
