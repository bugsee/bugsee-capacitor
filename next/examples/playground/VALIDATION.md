# Validation checklist

Run on a real device or emulator with a real token entered at run time. Record the date, platform, OS version and SDK versions with each pass. Nothing in the tables above the Android section at the end has been run yet; that section records the runs of 2026-12-23 (dummy token, emulator).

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
| 10 | Android only | Launch, then watch the screen | Not blacked out after launch (the startup hold is released) |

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
