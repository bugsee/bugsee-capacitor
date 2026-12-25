# Android: apply the Bugsee Gradle plugin in your app

The Capacitor plugin does not apply `com.bugsee.android.gradle` for you: a Gradle plugin has to be declared by the app. Without it the app still
records and sends reports, but nothing is uploaded at build time, so Java and native crash stacks stay unsymbolicated and the build is not
registered. With it, a release build:

- uploads the R8 `mapping.txt` when the build is minified (task `uploadBugsee<Variant>Mapping`),
- uploads the native libraries' symbols when `ndk { enabled = true }` is set (task `uploadBugsee<Variant>Native`, non-debuggable builds),
- registers the build with its version control, machine and dependency information (task `uploadBugsee<Variant>Apk` or `...Bundle`), and
- writes `assets/bugsee_build_id.properties` into the app, so a crash report and the uploaded files carry the same build id.

Version: **4.1.2** (the version this repository is tested with; `next/versions.json`). The plugin is published on **Maven Central**, not on the Gradle
Plugin Portal.

## Quick setup: `npx bugsee-capacitor setup`

From the root of your app (the folder that holds `android/`), with `bugsee-capacitor` installed (it is not on the npm registry yet: see "Install" in the [README](../../README.md)):

```sh
npx bugsee-capacitor setup --android --dry-run   # prints a diff of what would change, writes nothing
npx bugsee-capacitor setup --android             # makes the edits of steps 1 and 2 below
npx bugsee-capacitor setup --android --undo      # removes exactly what the setup added
```

A custom `android.path` (and `ios.path`) in the Capacitor config is followed when it is in `capacitor.config.json` or a plain string literal in a `capacitor.config.ts`/`.js`; a path the setup cannot read (a variable, a spread after the key, an export that is a call with no object literal, when a top-level `ios`/`android` block in the file names a `path` or is not an object literal) is refused, and you edit by hand. A path that only an imported or spread object sets, or that is set inside a function body (the setup reads the top level of the config file only; a spread of an object that names the path in the same file is not followed either) is not seen: the default folders are used, so pass `--root` for a folder whose default layout is the project, or edit by hand. The setup works in the folder the config names now: run `--undo` before you change `ios.path` or `android.path`, or select the old folder again to undo there. (Without `--android` the command also sets up the iOS project, `ios/App` or `<ios.path>/App`; see [`ios-build-registration.md`](ios-build-registration.md).) It is safe to run again: a second run changes nothing. The lines it adds to `android/build.gradle` end in `// added by bugsee-capacitor setup`, and the block in `android/app/build.gradle` sits between two `bugsee gradle plugin` comments, so `--undo` takes out only those. A Kotlin Gradle plugin that the project already declares (a `classpath` line for `org.jetbrains.kotlin:kotlin-gradle-plugin` in the string, `classpath("...")` or `group: ..., name: ...` form, or an `id 'org.jetbrains.kotlin...'` line in a `plugins { }` block) is kept and none is added (`kotlinx` and other artifacts of the group do not count, nor does a `classpath` split over several lines, in which case the setup adds its own line, which Gradle resolves to the higher version), and a Bugsee plugin line you wrote yourself is left alone, also by `--undo`.

**It never writes your token**, and it does not create `android/bugsee.properties`. Give the release build the token as in step 3 below (the block it adds also reads `BUGSEE_APP_TOKEN` from the environment, and `BUGSEE_ENDPOINT` when you set it, see [Testing against another backend](#testing-against-another-backend)).

It refuses, with the reason and without changing any file, when:

- the Android Gradle plugin is older than 8.6.0 or the Gradle wrapper older than 8.7, which includes the Capacitor 6 template (raise them first, see [Capacitor 6](#capacitor-6));
- a build file is a Kotlin script (`build.gradle.kts`), or `android/build.gradle` declares the Android Gradle plugin in a `plugins { }` block instead of a `buildscript` `classpath` line: add the plugin by hand with the steps below.

The Playground uses this same code (see [The Playground](#the-playground)). The manual steps follow, for projects the command refuses and for reading what it does.

## Requirements

| Host | Android Gradle Plugin | Gradle | Status |
|---|---|---|---|
| Capacitor 8 (template: AGP 8.13, Gradle 8.14) | 8.6.0 or later | 8.7 or later | Works as is. Built and checked with the Playground (below). |
| Capacitor 7 | 8.6.0 or later | 8.7 or later | The template's versions meet the minimum. Not built here. |
| Capacitor 6 (template: AGP 8.2.1, Gradle 8.2.1) | raise to 8.6.0 or later | raise to 8.7 or later | See [Capacitor 6](#capacitor-6). |

Every 4.1.x release of the plugin (4.1.2 is the current one) needs AGP 8.6.0 and Gradle 8.7; on anything older it fails the build at once with a readable message. It also needs
the Kotlin Gradle plugin on the build classpath, **even in a Java-only app**; without it the build fails with
`NoClassDefFoundError: ...KotlinCompilerPluginSupportPlugin`. Use JDK 17 (Capacitor 6 and 7) or JDK 21 (the Capacitor 8 template needs it).

## Steps (Capacitor 7 and later)

1. `android/build.gradle`: add the Kotlin Gradle plugin and the Bugsee Gradle plugin beside the Android Gradle plugin.

   ```groovy
   buildscript {
       repositories {
           google()
           mavenCentral()
       }
       dependencies {
           classpath 'com.android.tools.build:gradle:8.13.0'                  // keep the version your project has
           classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20'      // required by the Bugsee plugin, also for Java-only apps
           classpath 'com.bugsee:bugsee-android-gradle-plugin:4.1.2'
       }
   }
   ```

   If your project already declares a Kotlin Gradle plugin on this classpath, keep it and do not add a second one. The Android and Bugsee plugins must be declared at the same level (both in the root `buildscript`, or both in a `plugins { ... apply false }` block).
   If you use the `plugins` block, add `mavenCentral()` to `pluginManagement { repositories { ... } }` in `settings.gradle`.

2. `android/app/build.gradle`: apply it after the Android application plugin and turn on the native symbol upload.

   ```groovy
   apply plugin: 'com.android.application'
   apply plugin: 'com.bugsee.android.gradle'

   bugsee {
       ndk { enabled = true }        // uploads the symbols of the native libraries in your APK (yours and the SDK's); off by default
       // buildInfo { enabled = false }   // opt out of the build registration (VCS, machine, dependencies)
   }
   ```

   > **Native crash capture with the plugin (run on an emulator, 2026-12-23):** the plugin removes the NDK module's provider (`BugseeNdkInitProvider`) from the merged manifest, and a run on an emulator still captured a signal crash. On a non-debuggable release build of the Playground with the plugin applied (an arm64 Android 15 `google_apis` emulator, offline, dummy token), a SIGSEGV sent to the launched app left a native crash report bundle in `files/bugsee_data/bundles/` once the app was started again (the folder was listed only after that restart): its `crash.json` has `ndkCrash: true`, `exception_type: native`, the signal and the crashed thread's frames (system libraries and framework code only, since the signal came from outside), and its `uuid` is the plugin's `BUILD_UUID`. A build without the plugin gave the same files (and a different `uuid`). In these runs there was no sign of native capture before the SDK's launch, with or without the plugin: in both builds the native crash handler's first execution is logged (an SELinux audit line on this image) within about a second of the SDK's start log line, and with no launch no native state is created in either, so the removed provider was not needed for capture after the launch (a crash before the launch was not tried). An NDK launch option (`android: { detectCrashNdk: false }`) is honoured the same way with and without the plugin (no handler, no `ndk/` state; the restart after the crash was not checked for a second SDK start); the other NDK options were not tried. The device was offline, so the bundle was written but never uploaded; symbolication needs a real upload and was not checked. The steps are in `next/examples/playground/VALIDATION.md`. `ndk { enabled = true }` also makes the plugin add `bugsee-android-ndk` to the app, which this package already declares itself, so leaving it out does not change what the app contains at run time; the manifest change applies either way. Before you ship, still crash a release build of your own app with a real native fault (a signal raised from native code). `Bugsee.testNativeCrash()` is not that test on Android: it only throws a Java exception, which never reaches the native crash module.

3. Give the build your app token (the one you pass to `launch`). Do not commit it.

   - **`android/bugsee.properties`** (next to the root `build.gradle`; add it to `.gitignore`): `app_token=<your token>`. Per build variant:
     `variant.<name>.app_token=<token>`.
   - **Environment**, for CI: the plugin has no environment lookup of its own, so pass it on in `android/app/build.gradle`:

     ```groovy
     bugsee {
         ndk { enabled = true }
         def token = System.getenv('BUGSEE_APP_TOKEN')
         if (token != null && !token.trim().isEmpty()) appToken(token.trim())
     }
     ```

   By default a value set in the `bugsee { }` block wins over `bugsee.properties` (the plugin can be configured to read the settings file first, and then the file wins). The template placeholder token (`00000000-0000-4000-8000-000000000000`) counts as no token, in any source: the plugin moves on to the next one. When neither gives a token, the plugin falls back, at upload time, to a `<meta-data android:name="com.bugsee.android.APP_TOKEN" android:value="..."/>` entry (or a `@string/...` reference, looked up only in the main source set's resources, `src/main/res` by default; flavor, build-type and library resources are not searched) of the merged manifest. This package never writes that entry and the setup command does not either; avoid it for a Capacitor app: it is one more place to keep the token in step with the one `launch()` gets, and the build token check (below) cannot see it (see [`build-token-check.md`](build-token-check.md)). If one is present, the plugin uses it. **With no token the plugin does nothing at upload time and the build passes**
   (the log says it skipped the upload). For debuggable build types the native symbols and the build information are not uploaded unless you set the `allBuildTypes` switches (see [Testing against another backend](#testing-against-another-backend)); the mapping is.

   **Token check.** This package records a fingerprint (never the token) of the token in `bugsee.properties` (`app_token`) in release builds, and `launch()` warns in your diagnostic sink when it is given another token. See [`build-token-check.md`](build-token-check.md) for what it can and cannot see.

4. Build a release: `cd android && ./gradlew assembleRelease` (or `bundleRelease`). A failed upload only warns; set
   `failOnUploadError = true` in the `bugsee { }` block to make it fail the build.

### Testing against another backend

By default the plugin uploads to the production Bugsee API. To send the mapping, native symbols and build information to another backend (a staging
or self-hosted one), set `endpoint` in the `bugsee { }` block to that backend's base URL. Use the token of an application that exists on that backend.

If you wrote the block by hand (steps 2 and 3), put these settings in it. If you used `npx bugsee-capacitor setup`, put them in a `bugsee { }` block of your own, below the closing `bugsee gradle plugin` comment of the generated block (Gradle merges
several blocks for the same extension; a later `endpoint = '...'` beats the generated line, so use either the variable or a fixed `endpoint`, not both): `npx bugsee-capacitor setup --android` replaces everything between its two comments on every run, and `--undo` removes it (remove your own `bugsee { }` block as well when you undo, since the generated block is what applies the plugin).

```groovy
bugsee {
    endpoint = 'https://<backend base URL>'
    ndk {
        enabled = true            // already set by the generated block
        allBuildTypes = true      // native symbols are uploaded only for non-debuggable build types unless this is set
    }
    buildInfo {
        allBuildTypes = true      // build registration is skipped for debuggable build types unless this is set
    }
}
```

- **The plugin does not read `BUGSEE_ENDPOINT` by itself**, unlike the iOS helpers (see [`ios-dsym-upload.md`](ios-dsym-upload.md)). Without a setting in
  the block (or in `android/bugsee.properties`, below) it uploads to the production API, and a token that belongs to another backend is rejected there. The block that
  `npx bugsee-capacitor setup` writes passes `BUGSEE_ENDPOINT` on when the variable is set in the build's environment (empty or blank counts as unset), the same way it passes
  `BUGSEE_APP_TOKEN`: `BUGSEE_ENDPOINT=https://<backend base URL> ./gradlew assembleRelease`. A block written by hand or by an earlier version of the setup has
  no such line: run `npx bugsee-capacitor setup --android` again (it replaces its own block), or add the lines yourself:

  ```groovy
  def bugseeEndpoint = System.getenv('BUGSEE_ENDPOINT')
  if (bugseeEndpoint != null && !bugseeEndpoint.trim().isEmpty()) endpoint = bugseeEndpoint.trim()
  ```

- **Debuggable build types** (build types with `debuggable true`, which includes the default `debug`): the mapping upload is not skipped, but the native symbols
  (`ndk { allBuildTypes = true }`) and the build information (`buildInfo { allBuildTypes = true }`) are, each unless its switch is set. A
  minified build that has to be checked end to end against another backend, and is debuggable so that the app can send runtime reports there, needs both.
- **Without editing the build file:** `android/bugsee.properties` (the file of step 3) accepts `plugin.endpoint=<base URL>`, `plugin.ndk.allBuildTypes=true` and
  `plugin.buildInfo.allBuildTypes=true`. By default a value in the `bugsee { }` block wins over the file, so with `BUGSEE_ENDPOINT` set the generated block's endpoint
  overrides `plugin.endpoint` (unless the plugin is configured to read the file first).
- For a debuggable variant the uploads run with the `assemble<Variant>` / `bundle<Variant>` tasks; a task that only installs a debug build (`installDebug`) does not trigger them.
- `endpoint` changes only where the build uploads. It does not change where the app sends its reports; that is the development endpoint of a debuggable app (manifest meta-data `com.bugsee.capacitor.DEBUG_ENDPOINT`, see [`bridge-contract.md`](bridge-contract.md)); a release build ignores it.
- Do not point a build that carries a real production token at a test backend, or the other way round.

### R8 mapping

Capacitor's templates build release with `minifyEnabled false`, so there is no mapping to upload until you turn R8 on. When you do, the mapping is uploaded
by the same plugin with no further setting. Check your keep rules for the Capacitor bridge and your own plugins before shipping a minified build.

CI builds a minified release of the Playground with a placeholder token and `BUGSEE_ENDPOINT` set to an address nothing listens on: it checks that R8 writes
`mapping.txt`, that the plugin's `uploadBugsee<Variant>Mapping` task runs and reaches for the endpoint (the connection is refused, so nothing is stored).
The native-symbol and build-registration tasks must try the endpoint too, and no Bugsee host other than `download.bugsee.com` (where the CLI comes from) may appear in the log. It does not check that the backend accepts the mapping.

## What the plugin changes in your manifest

The plugin rewrites the merged manifest (it adds a fallback `com.bugsee.android.BUILD_UUID` meta-data and removes the providers of the Bugsee extension
modules, for example the NDK one, which are then absent from the merged manifest; a host without the plugin keeps the NDK provider, and the native payload
is packaged either way). The Capacitor plugin's own early-registration provider
(`com.bugsee.capacitor.WrapperEarlyRegistrationProvider`, `initOrder` 200) and the `com.bugsee.wrapper-hold` meta-data are not touched; the Playground's
CI checks that on every change (`next/examples/playground/scripts/check-android-integration.mjs`).

The plugin also adds `com.bugsee:bugsee-android` (and `bugsee-android-ndk` when `ndk` is on) to the app itself. That is the same version this plugin depends on (7.7.0 at the time of writing;
`./gradlew :app:dependencies --configuration releaseRuntimeClasspath` shows one version, with no `->`). If you pin another version of the SDK
yourself, keep both artefacts, `bugsee-android` and `bugsee-android-ndk`, on the same version.

## Capacitor 6

The Capacitor 6 template ships AGP 8.2.1 and Gradle 8.2.1, which the plugin refuses. **Recommended: raise the host's toolchain** in `android/build.gradle`
and `android/gradle/wrapper/gradle-wrapper.properties`, then follow the steps above:

```groovy
classpath 'com.android.tools.build:gradle:8.6.0'          // or later
```

```
distributionUrl=https\://services.gradle.org/distributions/gradle-8.7-all.zip
```

A bare Capacitor 6.2.1 app with this plugin on JDK 17, AGP 8.6.0 and Gradle 8.7 built a release APK with the plugin applied (no token): the build id asset was
written, the SDK resolved to one version and the upload was skipped. Raising AGP can need other changes in your project (`compileSdk`, other plugins); that is your
project's decision and was not exercised beyond the bare app.

If you cannot raise AGP and Gradle, the plugin cannot be applied, and the build then does none of the above: no build registration, no automatic mapping
(there is no mapping anyway while R8 is off) and no build id asset. The only part you can do by hand is the native symbols, from CI with `@bugsee/cli`:

```sh
bugsee-cli debug-files upload --type elf --version <versionName> --build <versionCode> --uuid <build id> --app-token "$BUGSEE_APP_TOKEN" <android/app/build/intermediates/merged_native_libs/release>
```

The CLI requires `--uuid`, and it has to be the build id the app reports at run time. Without the plugin nothing in the build writes that id for you, so this path is
**not verified** here and a crash can stay unsymbolicated if the ids differ. Prefer raising the toolchain.

## Verifying your setup

- `./gradlew :app:tasks --all | grep -i bugsee` lists the `createBugsee...`, `resolveBugsee...`, `injectBugsee...` and `uploadBugsee...` tasks of every variant.
- After `assembleRelease`, `assets/bugsee_build_id.properties` is in the APK. A build can produce several APKs (ABI or density splits, product flavors), and `unzip -l` takes only one archive, so check each (this works in bash and zsh, with or without flavors):
  `find app/build/outputs/apk -iname '*release*.apk' -o -path '*/release/*.apk' | while read -r apk; do if unzip -l "$apk" | grep bugsee_build_id >/dev/null; then echo "ok       $apk"; else echo "MISSING  $apk"; fi; done`
  (every APK should print `ok`, and no output at all means no APK was found, which is a failure too (wrong folder, or the build made only a bundle); run it after a clean build, or it also lists APKs left by earlier builds; an app bundle is checked the same way with `find app/build/outputs/bundle -ipath '*release*' -name '*.aab'`).
- `./gradlew :app:processReleaseManifest`, then look for `WrapperEarlyRegistrationProvider` in
  `app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml`.
- `./gradlew :app:dependencies --configuration releaseRuntimeClasspath | grep bugsee` shows a single version of each Bugsee artefact.

## The Playground

`next/examples/playground/scripts/prepare-native.mjs` applies the plugin to the generated Android project with the setup command's own code (`next/packages/plugin/setup`), with the version from `versions.json`, the Kotlin
Gradle plugin and `ndk { enabled = true }`. It writes no token or endpoint: set `BUGSEE_APP_TOKEN` (or create `android/bugsee.properties`; `BUGSEE_ENDPOINT` points the uploads at another backend) when you build a release to upload.
Without a token from any source the plugin reads (the generated `bugsee { }` block, which passes on `BUGSEE_APP_TOKEN`; `bugsee.properties`; the manifest meta-data), `./gradlew assembleRelease` builds and uploads nothing. The Playground release build is not minified, so it uploads no mapping (CI turns R8 on for one build, see [R8 mapping](#r8-mapping)).

## Not verified

The generated `endpoint = ...` line (from `BUGSEE_ENDPOINT`) is checked by the setup command's tests and by the CI build of a minified release (above). In a local run of that build (2026-12-25, a dummy token, `BUGSEE_ENDPOINT=http://127.0.0.1:9`) the three upload tasks were refused (the build-registration task names `127.0.0.1:9` in its message; the two that run the CLI print only the refused connection).

Capacitor 7 was not built with the plugin.

A real upload to the Bugsee backend and a symbolicated crash report were not run: the checks above ran with no token, and the token path only against a stand-in
`bugsee-cli` that recorded its arguments. Not run, with or without the plugin: an upload of the crash bundle, a crash that is symbolicated after a real upload, a native crash on a physical device (the run above was on an emulator), a native crash before `Bugsee.launch`, a fault raised inside native code (the run sent a signal to the app from outside), Android versions other than API 35, ABIs other than arm64, crash-signal masks other than 63, a build with `ndk { enabled = false }` (the Playground sets it to true), and non-default NDK launch options other than `detectCrashNdk: false`.
