# Bugsee Playground

A sample app and the device-verification tool for the Bugsee Capacitor SDK. It runs against the workspace source, never a registry copy.

## Run it

```sh
cd next && npm ci
cd examples/playground && npm ci
node scripts/prepare-native.mjs android   # or ios; builds the web app, adds and syncs the project, adds the camera permissions
```

Then open `android/` in Android Studio or `ios/App/App.xcodeproj` in Xcode and run. The native projects are generated and git-ignored.
Android needs JDK 21 and Capacitor 8's Android toolchain; iOS needs a current Xcode.

## Set it up with a QR code

1. In the Bugsee dashboard, open your application and choose **Show as QR code** for the platform you are running.
2. In the app, **Setup** > **Scan QR**. Only the dashboard's own payload (`BGSAPT:<uuid>`) is accepted; anything else shows "Not a Bugsee app token".
3. Or paste the token. The token is stored on the device only (never in the repo, the web bundle or CI).
4. Under **Launch options**, choose the **Crash signals** mask (or press **Use all six signals**). The SDK has no default mask yet, so
   Launch stays blocked until you choose one. Crash detection, breadcrumbs and the log level can be set there too (they use the typed launch options, for example `captureLogsLevel`); changes apply at the next launch.
5. Tick **Launch automatically on the next start** if you want crash reports to be sent after a restart.

Without a token the app still runs and says "Bugsee not launched". If the camera is unavailable, paste the token instead.

## Layout

- `src/lib/token.ts`: the token and QR payload parser. `session.ts`: what is remembered. `scan.ts`: frame decoding. Each has unit tests (`npm test`).
- `scripts/prepare-native.mjs`: generates and patches the native projects.
- `VALIDATION.md`: the manual checks, one row per behaviour, with the expected result.

## Not covered yet

Symbol upload for native crashes (crashes are unsymbolicated), and the capability tabs that are not built yet (Perf), which arrive with the matching SDK features. Capture, Data, Errors, Reports, Lifecycle and Privacy tabs exist.
