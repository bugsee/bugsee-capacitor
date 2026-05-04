# bugsee-capacitor

Bugsee SDK plugin for Capacitor. Crash and bug reporting with video, network and logs.
Sign up at [https://www.bugsee.com](https://www.bugsee.com).

## SDK versions

- iOS: 6.1.2 (a temporary 7.x→6.x option-key shim lives in
  `ios/Sources/BugseePlugin/BugseePlugin.m` — to be removed when iOS
  Bugsee 7.x ships)
- Android: **7.0.0-beta9** (paired with `com.bugsee.android.gradle` plugin **4.0.0-beta5**)

## iOS dependency manager — SPM or CocoaPods

The plugin ships both `Package.swift` (Swift Package Manager) and
`BugseeCapacitor.podspec`. CocoaPods is sunsetting in late 2026, so SPM
is the long-term path.

- **SPM** (recommended): nothing to do beyond `npx cap add ios` on a
  Capacitor V6+ host that uses SPM (the default for fresh apps from
  late 2025 onward). The Bugsee iOS SDK is pulled in transitively via
  https://github.com/bugsee/spm — same XCFramework as the pod, just
  delivered through SwiftPM.
- **CocoaPods**: still works against `BugseeCapacitor.podspec` for
  legacy host apps; the pod pulls `Bugsee` directly from CocoaPods
  trunk.

Both build systems compile from the same Obj-C sources at
`ios/Sources/BugseePlugin/`.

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
| Feedback UI (`Bugsee.showFeedbackUI`, `setDefaultFeedbackGreeting`) | `implementation 'com.bugsee:bugsee-android-feedback:7.0.0-beta9'` |
| Native (NDK) crash capture | `implementation 'com.bugsee:bugsee-android-ndk:7.0.0-beta9'` |
| OkHttp 3 / 4 capture | `implementation 'com.bugsee:bugsee-android-okhttp:7.0.0-beta9'` *(or let the Gradle plugin auto-add it)* |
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

## Android — Fullscreen video capture (opt-in)

The default `VideoMode.V2` (PixelCopy) needs no extra permissions and works
out of the box. So do `VideoMode.V1` (legacy ManualDraw) and
`VideoMode.DirectBuffers`.

`VideoMode.Fullscreen` is the only mode that uses MediaProjection. If your
host app opts into it, declare the foreground-service permissions in your
**host app's** `AndroidManifest.xml`:

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />
```

Without these, `PermissionUtils.isForegroundServiceAllowed()` returns false on
Android 9+ / 14+ and the SDK silently disables Fullscreen capture (the system
consent dialog never appears). The wrapper does **not** declare these on
your behalf — apps that don't use Fullscreen capture should not be forced
to ship the permissions.

## Initialization

```ts
import { Bugsee, BugseeLaunchOptions, Severity } from 'bugsee-capacitor';

const options = new BugseeLaunchOptions();
options.reportingTriggerByShake = true;
options.detectAndReportCrash = true;
options.reportingDefaultBugPriority = Severity.Medium;

await Bugsee.launch('YOUR_APP_TOKEN', options);
```

A single `BugseeLaunchOptions` class works on both platforms — every
setter writes one canonical key, shared verbatim across iOS and
Android. Setters whose option only exists on one platform are silent
no-ops on the other.

## Public API at a glance

```ts
// Lifecycle
Bugsee.launch(token, options?)
Bugsee.relaunch(options?)
Bugsee.stop()
Bugsee.startBlackout()    // blank video + drop touches
Bugsee.endBlackout()

// Reporting
Bugsee.upload(summary?, description?, severity?)
Bugsee.showReportDialog(summary?, description?, severity?)
Bugsee.showFeedbackUI()                         // requires bugsee-android-feedback on Android
Bugsee.setDefaultFeedbackGreeting(message)      // ditto

// Events / traces / logs
Bugsee.event(name, params?)
Bugsee.trace(name, value)
Bugsee.log(message, level?, timestamp?)
Bugsee.logException(throwable)

// Attributes
Bugsee.setAttribute(name, value)
Bugsee.getAttribute(name): Promise<any>
Bugsee.clearAttribute(name)
Bugsee.clearAllAttributes()

// User identifier (replaces 6.x setEmail/getEmail/clearEmail)
Bugsee.setUserIdentifier(userIdentifier)
Bugsee.getUserIdentifier(): Promise<string | null>
Bugsee.clearUserIdentifier()

// Privacy
Bugsee.addSecureRect(x, y, w, h)
Bugsee.removeSecureRect(x, y, w, h)
Bugsee.removeAllSecureRects()
Bugsee.captureViewHierarchy()

// Filters
Bugsee.setNetworkFilter(callback)
Bugsee.setLogFilter(callback)
```

## Notes for cross-platform consumers

The TypeScript layer emits the canonical Bugsee Android 7.x option keys
(`com.bugsee.option.*`). Android passes them through unchanged. iOS — still
on Bugsee SDK 6.1.2 until iOS 7.x ships — translates them to its 6.x option
names inside `ios/Plugin/BugseePlugin.m`; that translator is invisible to
JS consumers and will be deleted in a single commit when iOS 7.x lands.

**Android-only options** (silently ignored on iOS):
`captureVideoMode`, `captureVideoQuality`, `captureViewHierarchy`,
`detectAndReportHang`, `reportingTriggerByNotification`.

**iOS-only options** (silently ignored on Android):
`killDetection`, `monitorBluetoothStatus`, `monitorDiskSpace`,
`captureAVPlayer`.

See `MIGRATION_PLAN.md` for the original Cordova → Capacitor migration
notes and `src/options.ts` for the full setter reference.
