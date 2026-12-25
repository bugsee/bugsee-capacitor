# Bugsee Playground

A sample app and the device-verification tool for the Bugsee Capacitor SDK. It runs against the workspace source, never a registry copy. The web bundle carries exactly one `@capacitor/core` (the app's, as in a customer app): `vite.config.ts` dedupes it and fails the build if a second copy is bundled.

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
4. Under **Launch options**, optionally choose the **Crash signals** mask (or press **Use all six signals**); left on
   "SDK default (none sent)" the SDK applies its own mask. Crash detection, breadcrumbs and the log level can be set there too (they use the typed launch options, for example `captureLogsLevel`); changes apply at the next launch.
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
- A value that is not an `http` or `https` base URL fails the script, and a bad one in a project that was prepared by hand refuses the launch (`bugsee.launch.invalid`) instead of falling back to the default backend. So does a debug build whose own configuration cannot be read (`bugsee.launch.unavailable`): it never falls back to the default backend because of a read failure.
- Preparing again removes only the cleartext or local-networking setting this script added (it is marked with a comment); a setting that was already in the project stays. A project prepared with an `http` endpoint before this marker existed keeps its unmarked setting (the script cannot tell it from your own): remove it by hand, or generate the platform folder again. Xcode's plist editor drops comments when it saves `Info.plist`; after that the setting counts as yours.

## Symbols and build info for Android (release builds)

`prepare-native.mjs` applies the Bugsee Gradle plugin to the generated Android project with the code of `npx bugsee-capacitor setup` (`next/packages/plugin/setup`, the command a customer runs; version from `next/versions.json`, the Kotlin Gradle plugin it needs, `ndk { enabled = true }`). Nothing is written about your token. To upload symbols and register the build, give the release build a token:

```sh
BUGSEE_APP_TOKEN=<your token> ./gradlew assembleRelease   # in android/; or put app_token=<your token> in android/bugsee.properties
```

The Gradle plugin uploads to production unless told otherwise: to upload to another backend set `BUGSEE_ENDPOINT=<base URL>` for the build (the generated block passes it on), and for a debuggable build also the `allBuildTypes` switches. See [Testing against another backend](../../docs/android-gradle-plugin.md#testing-against-another-backend).

Without a token the plugin uploads nothing and the build passes. The plugin stays applied in an already generated `android/` project; to remove it, run `node ../../packages/plugin/bin/bugsee-capacitor.mjs setup --android --undo` there (the same as `npx bugsee-capacitor setup --android --undo` in a customer app; it removes what this version of the command added, so an `android/` generated by an older checkout is better deleted: run `prepare-native.mjs` again). The Playground release is not minified, so no mapping is uploaded (CI turns R8 on for one build only). The setup, the options and the Capacitor 6 path are in `next/docs/android-gradle-plugin.md`.

## Symbols and build registration for iOS (Release archives)

`prepare-native.mjs ios` runs the same code as `npx bugsee-capacitor setup --ios-mode both`: it adds a Run Script phase, "Bugsee: Upload dSYMs", to the generated app target and turns user script sandboxing off for it (the setup and the reasons are in [`docs/ios-dsym-upload.md`](../../docs/ios-dsym-upload.md)). `@bugsee/cli` is a development dependency of the Playground. It also writes a shared `App` scheme whose Archive action runs `bugsee-cli xcode post-action` (through the helper shipped in the package; see [`docs/ios-build-registration.md`](../../docs/ios-build-registration.md)), which registers the build with its dependencies and uploads the archive's dSYMs, so the phase leaves archives to it (`BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES` for Release; the phase still serves other builds that produce dSYMs). Nothing is written about your token. To register and upload an archive, give it a token:

```sh
cd ios/App
BUGSEE_APP_TOKEN=<your token> xcodebuild archive -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/App.xcarchive CODE_SIGNING_ALLOWED=NO
```

`CODE_SIGNING_ALLOWED=NO` is there because the generated project has no signing team; the dSYM upload does not need a signed archive. Without a token the phase and the post-action print a note and the build passes; a failure is a warning, never a failed build. The post-action's result is in `bugsee-post-action.log` in the archive's `IntermediateBuildFilesPath/App.build/` folder inside DerivedData (`xcodebuild` does not print it). Set `BUGSEE_BUILD_INFO_ENABLED=0` to switch the post-action off, and add `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE=NO` to the `xcodebuild` command so that the dSYM phase uploads in that archive (otherwise it uploads nothing). The scheme is rewritten on every run of the script (the project is generated). The phase stays in an already generated `ios/` project; to remove it, delete `ios/` and run the script again on the checkout you want.

## Source maps for the JS bundle

The web build uses `@bugsee/vite-plugin` behind a token (steps and the reasons for the order: `next/docs/source-maps.md`):

```sh
BUGSEE_APP_TOKEN=<your token> node scripts/prepare-native.mjs android   # or ios
```

With a token the build emits maps, stamps every bundle with a debug id, uploads the maps and deletes them, and only then syncs, so no map reaches the native projects. Without a token the plugin is not added and no map is built. The script stops before the sync if a `.map` file is left in `dist` (for example after a failed upload), and checks the synced web assets again. The upload records the version and build of the native app: the script reads them from the generated project (`scripts/native-version.mjs`: Android `versionName`/`versionCode`, iOS `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` through the Info.plist), prints them and builds the web app once per platform with `BUGSEE_APP_VERSION` and `BUGSEE_APP_BUILD` set to them (a value you already set in the environment wins, for a CI that computes them and passes them to Gradle or Xcode too; set both to skip reading the native project, for a project the script cannot read) (the two platforms can differ; a value it cannot read as a literal stops the script). `node scripts/native-version.mjs android` (or `ios`, `--format args|json`) prints the version and build by hand. The debug ids come from the content of the build, so two identical per-platform builds share them, and the dashboard keeps the label (version and build) of the first upload within one organization. With no platform argument the script builds and uploads for both platforms under the one token, which is right when the Android and the iOS application are in the same Bugsee organization (symbols are looked up across an organization's applications); when they are in different organizations, run the script once per platform with that platform's token (see [`next/docs/source-maps.md`](../../docs/source-maps.md#android-and-ios-two-bugsee-applications)). `node scripts/check-sourcemaps.mjs stamped dist` and `node scripts/check-sourcemaps.mjs no-maps android/app/src/main/assets/public ios/App/App/public` run the checks by hand.

## Layout

- `src/lib/token.ts`: the token and QR payload parser. `session.ts`: what is remembered. `scan.ts`: frame decoding. Each has unit tests (`npm test`).
- `scripts/prepare-native.mjs`: generates and patches the native projects. `scripts/check-android-integration.mjs`: the merged-manifest and SDK-version checks CI runs on the release build. `scripts/check-sourcemaps.mjs`: the stamping and no-map checks. `scripts/native-version.mjs`: the native app version and build.
- `VALIDATION.md`: the manual checks, one row per behaviour, with the expected result.

## Not covered yet

The capability tabs that are not built yet, which arrive with the matching SDK features. Capture, Data, Errors, Reports, Perf, Lifecycle and Privacy tabs exist.
