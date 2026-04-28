# bugsee-capacitor

Bugsee SDK plugin for Capacitor. Crash and bug reporting with video, network and logs.
Sign up at [https://www.bugsee.com](https://www.bugsee.com).

## SDK versions

- iOS: 6.1.2
- Android: **7.0.0-beta7** (paired with `com.bugsee.android.gradle` plugin **4.0.0-beta5**)

## Install

```bash
npm install bugsee-capacitor
npx cap sync
```

## Android — apply the Bugsee Gradle plugin (required)

Bugsee Android SDK 7.x relies on bytecode and Kotlin-compiler instrumentation
provided by the `com.bugsee.android.gradle` plugin. **The plugin is mandatory
even when you only use the core artifact** — without it, log capture, OkHttp
interception, APM operation dispatch, and main-thread misuse detection do not
fire.

The plugin must be applied to your **application** module (`com.android.application`).
Library modules — including this Capacitor plugin — are intentionally not
instrumented.

### Plugin DSL (recommended)

```groovy
// settings.gradle (or settings.gradle.kts)
pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
        google()
    }
}
```

```groovy
// android/app/build.gradle (or .kts)
plugins {
    id 'com.android.application'
    id 'com.bugsee.android.gradle' version '4.0.0-beta5'
}

bugsee {
    appToken '<your-app-token>'
    // ndk true                       // upload NDK debug symbols
    // instrumentation { /* ... */ } // per-feature toggles
}
```

### Legacy buildscript classpath

```groovy
// android/build.gradle (root)
buildscript {
    dependencies {
        classpath 'com.bugsee:bugsee-android-gradle-plugin:4.0.0-beta5'
    }
}
```

```groovy
// android/app/build.gradle
plugins {
    id 'com.android.application'
    id 'com.bugsee.android.gradle'
}
```

> ⚠️ **Plugin/SDK pairing:** Plugin 4.x is paired with SDK 7.x; plugin 3.x is
> paired with SDK 6.x. The two lines are not interchangeable.

## Android — optional extensions

The 7.x SDK is modular. This Capacitor plugin declares only `bugsee-android`
(the core); your host app should add the extensions it needs:

| Capability | Extension to add to `app/build.gradle` |
|---|---|
| Feedback UI (`Bugsee.showFeedbackUI`, `setDefaultFeedbackGreeting`) | `implementation 'com.bugsee:bugsee-android-feedback:7.0.0-beta7'` |
| Native (NDK) crash capture | `implementation 'com.bugsee:bugsee-android-ndk:7.0.0-beta7'` |
| OkHttp 3 / 4 capture | `implementation 'com.bugsee:bugsee-android-okhttp:7.0.0-beta7'` *(or let the Gradle plugin auto-add it)* |
| Ktor 2.x / 3.x capture | `bugsee-android-ktor-2` / `-ktor-3` *(auto-added when the Gradle plugin sees Ktor)* |
| Cronet capture | `bugsee-android-cronet` *(auto-added when the Gradle plugin sees Cronet)* |

When the feedback extension is **not** on the classpath, calling
`Bugsee.showFeedbackUI()` or `Bugsee.setDefaultFeedbackGreeting(...)` from
JavaScript logs a warning and resolves without surfacing the UI — apps that
never use feedback can drop it entirely.

## Android — manifest auto-launch

Bugsee 7.x can auto-launch via `BugseeInitProvider` if a `com.bugsee.app-token`
`<meta-data>` entry is present in `AndroidManifest.xml`. **Do not add that
entry** if you are calling `Bugsee.launch(...)` from JavaScript — let the JS
side own the launch lifecycle to avoid double-launch.

## Initialization

```ts
import { Bugsee, IOSLaunchOptions, AndroidLaunchOptions } from 'bugsee-capacitor';

const options = new IOSLaunchOptions(); // or AndroidLaunchOptions / GenericLaunchOptions
options.shakeToReport = true;

await Bugsee.launch('YOUR_APP_TOKEN', options);
```

The TypeScript public API and option-setter shapes are unchanged across the
6.x → 7.x Android upgrade. Internally, the Android bridge translates 6.x-style
option keys (`MaxRecordingTime`, `MonitorNetwork`, `ShakeToReport`, …) into
their 7.x `Options.*` equivalents (`Duration`, `CaptureNetwork`,
`ReportingTriggerByShake`, …). A handful of options that no longer exist in
7.x — `MaxDataSize`, `MinFrameRate`, `MaxFrameRate`,
`CaptureDeviceAndNetworkNames`, `ServiceMode`, `FallbackVideoMode` — are
silently dropped on Android only.

See `MIGRATION_PLAN.md` for the full Cordova → Capacitor migration notes and
the public API reference (mirrors the Cordova plugin 1:1).
