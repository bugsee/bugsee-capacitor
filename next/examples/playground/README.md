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

## Send reports to a staging or local backend (debug builds only)

To check a Bugsee backend end to end, point a debug build at it when the native projects are prepared:

```sh
BUGSEE_DEBUG_ENDPOINT=https://<your backend base URL> node scripts/prepare-native.mjs android   # or ios
```

Use the backend's base URL, without an API version. From the Android emulator a backend on your computer is `http://10.0.2.2:<port>`; from the iOS simulator it is `http://localhost:<port>`.
A plain `http` URL also switches on cleartext traffic (Android) or the local-networking exemption (iOS) in the generated project; on iOS that exemption covers local hosts only, so use `https` for a remote staging host. iOS honours the entry in a Debug-type build configuration (the plugin is compiled with `DEBUG`). Then build and run a **debug** build as above, set up the token of an application that exists on that backend, and launch.

- The value is written only into the generated, git-ignored `android/` and `ios/` projects. Nothing is committed, and the web bundle never sees it. Do not put an endpoint or token in the repository.
- Run the script again without the variable to remove it. Both platforms ignore it in a release build (Android: a non-debuggable app; iOS: a build without `DEBUG`), so a release build always uses the default backend. The cleartext and local-networking settings an `http` URL adds are not limited to debug builds of the generated project: use an `https` endpoint, or prepare the project again without the variable, before building anything you intend to keep.
- It is not a launch option: launching with the internal endpoint option from JavaScript is still rejected in every build.
- A value that is not an `http` or `https` base URL fails the script, and a bad one in a project that was prepared by hand refuses the launch (`bugsee.launch.invalid`) instead of falling back to the default backend.

## Symbols and build info for Android (release builds)

`prepare-native.mjs` applies the Bugsee Gradle plugin to the generated Android project (version from `next/versions.json`, the Kotlin Gradle plugin it needs, `ndk { enabled = true }`). Nothing is written about your token. To upload symbols and register the build, give the release build a token:

```sh
BUGSEE_APP_TOKEN=<your token> ./gradlew assembleRelease   # in android/; or put app_token=<your token> in android/bugsee.properties
```

Without a token the plugin uploads nothing and the build passes. The plugin stays applied in an already generated `android/` project; to remove it, delete `android/` and run `prepare-native.mjs` again on the checkout you want. The Playground release is not minified, so no mapping is uploaded. The setup, the options and the Capacitor 6 path are in `next/docs/android-gradle-plugin.md`.

## Symbols for iOS (Release archives)

`prepare-native.mjs ios` adds a Run Script phase, "Bugsee: Upload dSYMs", to the generated app target and turns user script sandboxing off for it (the setup and the reasons are in [`docs/ios-dsym-upload.md`](../../docs/ios-dsym-upload.md)). `@bugsee/cli` is a development dependency of the Playground. Nothing is written about your token. To upload the dSYMs of an archive, give it a token:

```sh
cd ios/App
BUGSEE_APP_TOKEN=<your token> xcodebuild archive -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/App.xcarchive CODE_SIGNING_ALLOWED=NO
```

`CODE_SIGNING_ALLOWED=NO` is there because the generated project has no signing team; the dSYM upload does not need a signed archive. Without a token the phase prints a note and the build passes; an upload failure is a warning, never a failed build. The phase stays in an already generated `ios/` project; to remove it, delete `ios/` and run the script again on the checkout you want.

## Source maps for the JS bundle

The web build uses `@bugsee/vite-plugin` behind a token (steps and the reasons for the order: `next/docs/source-maps.md`):

```sh
BUGSEE_APP_TOKEN=<your token> node scripts/prepare-native.mjs android   # or ios
```

With a token the build emits maps, stamps every bundle with a debug id, uploads the maps and deletes them, and only then syncs, so no map reaches the native projects. Without a token the plugin is not added and no map is built. The script stops before the sync if a `.map` file is left in `dist` (for example after a failed upload), and checks the synced web assets again. The upload records the `version` of `package.json` and, on a CI that sets a commit id variable such as `GITHUB_SHA`, that commit id as the build (otherwise build `0`); `BUGSEE_APP_VERSION` and `BUGSEE_APP_BUILD` override them. `node scripts/check-sourcemaps.mjs stamped dist` and `node scripts/check-sourcemaps.mjs no-maps android/app/src/main/assets/public ios/App/App/public` run the checks by hand.

## Layout

- `src/lib/token.ts`: the token and QR payload parser. `session.ts`: what is remembered. `scan.ts`: frame decoding. Each has unit tests (`npm test`).
- `scripts/prepare-native.mjs`: generates and patches the native projects. `scripts/check-android-integration.mjs`: the merged-manifest and SDK-version checks CI runs on the release build. `scripts/check-sourcemaps.mjs`: the stamping and no-map checks.
- `VALIDATION.md`: the manual checks, one row per behaviour, with the expected result.

## Not covered yet

The capability tabs that are not built yet, which arrive with the matching SDK features. Capture, Data, Errors, Reports, Perf, Lifecycle and Privacy tabs exist.
