# bugsee-capacitor — example app

> This is the example app of the **legacy** plugin at the repository root (it calls the legacy API: `addSecureRect`, `BugseeLaunchOptions` and so on).
> For the current SDK and its sample app see the root [README](../README.md) and [`next/examples/playground`](../next/examples/playground).
> The native versions recorded for the legacy plugin are in [`version.txt`](../version.txt) (for iOS the legacy manifests use ranges that start at that version).

A Capacitor app that exercises **every** Bugsee Capacitor API as a button in a
scrollable list. Use it as a smoke-test harness for both iOS and Android.

## What's included

- **Lifecycle** — `launch`, `relaunch`, `stop`, `startBlackout`, `endBlackout`
- **Logs** — `Bugsee.log` at every level + auto-captured `console.*` calls
- **Events & traces** — `event`, `trace` (string / number / object), `registerTopView`
- **Reporting** — `upload`, `showReportDialog`, `showFeedbackUI`, `setDefaultFeedbackGreeting`
- **Attributes** — `setAttribute` (string / number / object), `getAttribute`, `clearAttribute`, `clearAllAttributes`
- **User identifier** — `setUserIdentifier`, `getUserIdentifier`, `clearUserIdentifier`
- **Exceptions** — handled, uncaught (delayed), unhandled promise rejection, TypeError
- **Network** — fetch (200 / 404 / network error / POST), XHR, WebSocket, install/clear filter
- **Secure areas + VH** — `addSecureRect`, `removeSecureRect`, `getAllSecureRects`, `removeAllSecureRects`, `captureViewHierarchy`
- **Camera & Map** — `@capacitor/camera` Take Photo, Leaflet OpenStreetMap render
- **Payment (secure-fields test)** — realistic CC checkout form with helpers that
  measure the live card-number / expiry / CVC input rects and register them as
  Bugsee secure rectangles, so you can verify the captured video properly
  obscures sensitive areas
- **Misc** — `setKeyboardVisibility`, log filter

## First-time setup

```bash
# 1. From the repo root, build the plugin so dist/ is populated.
cd ..
npm install
npm run build

# 2. Install the example's dependencies.
cd example
npm install

# 3. Open example/src/config.ts and paste your iOS / Android Bugsee tokens.
#    The app picks the right one at startup based on Capacitor.getPlatform().

# 4. Add the native projects (one-time per host machine).
npx cap add ios
npx cap add android
```

The example's `.gitignore` excludes the generated `ios/` and `android/`
directories — running `npx cap add` regenerates them locally.

## Running

```bash
# Build the web bundle, then sync into the native projects.
npm run sync

# Open in Xcode / Android Studio and run on a device.
npm run ios      # opens Xcode workspace
npm run android  # opens Android Studio project

# Or run directly from CLI.
npx cap run ios
npx cap run android
```

**Bugsee launches automatically** during JS startup (`example/src/main.ts`),
before any UI renders. The header's status line reflects the launch state —
`Bugsee launched ✓` (green), `placeholder token still bundled` (yellow), or
the failure message (red). All other actions assume the SDK is already up;
*Lifecycle → Re-launch (full options)* re-runs `Bugsee.launch` if you want to
test it explicitly.

> ⚠️ **After editing `example/src/config.ts`** (where the per-platform tokens
> live), you **must rebuild and re-sync** before the native app picks up the
> change. `npx cap run android` / `npx cap run ios` do **not** rebuild the JS
> bundle on their own; they just launch whatever is currently in
> `android/app/src/main/assets/public/` or `ios/App/App/public/`. Use one of:
>
> ```bash
> npm run sync      # rebuild JS + cap sync (no native open)
> npm run android   # rebuild JS + cap sync + open Android Studio
> npm run ios       # rebuild JS + cap sync + open Xcode
> ```
>
> The status line shows a truncated preview of the token actually bundled
> (e.g. `ecb066…6f1f`) so you can spot a stale bundle at a glance.

## Configuration notes

### iOS

- The Camera action requires `NSCameraUsageDescription` (and
  `NSPhotoLibraryUsageDescription` if you keep `CameraSource.Prompt`'s
  "From Gallery" branch) in `ios/App/App/Info.plist`. Capacitor doesn't
  auto-fill these — add them after `npx cap add ios`:

  ```xml
  <key>NSCameraUsageDescription</key>
  <string>Used by the Bugsee example app to take a test photo.</string>
  <key>NSPhotoLibraryUsageDescription</key>
  <string>Used by the Bugsee example app to pick a test photo.</string>
  ```

### Android

- Add the Bugsee Gradle plugin to your generated `android/app/build.gradle`.
  (The earlier README of the legacy plugin (see git history) said that without it log capture / OkHttp interception /
  APM instrumentation do not fire on Android; that was not re-checked here, and
  for the current SDK see the doc below.) The plugin version recorded for the legacy plugin is
  `ANDROID_GRADLE_PLUGIN_VERSION` in [`version.txt`](../version.txt); the
  steps for the current SDK are in
  [`next/docs/android-gradle-plugin.md`](../next/docs/android-gradle-plugin.md).

  ```groovy
  plugins {
      id 'com.android.application'
      id 'com.bugsee.android.gradle' version '<ANDROID_GRADLE_PLUGIN_VERSION from version.txt>'
  }

  bugsee {
      // appToken can stay empty — the example launches programmatically
      // from the JS layer, so the manifest meta-data path is not used.
  }
  ```

- Camera permission is handled by `@capacitor/camera` via the runtime
  request flow — no manifest edits needed.

## Testing the secure-fields obscuring

1. Tap **Lifecycle → Launch**.
2. Scroll to **Payment (secure-fields test) → Show payment form**.
3. Fill in the card-number / expiry / CVC fields with realistic-looking
   data (`4242 4242 4242 4242`, `12/29`, `123` — anything works; nothing
   is submitted).
4. Tap **Secure all sensitive fields**. The wrapper measures each input's
   live viewport rect and calls `Bugsee.addSecureRect` for it.
5. Trigger a report (shake, screenshot key, or
   **Reporting → Show report dialog**). The captured video should show
   the secured fields blacked out while the rest of the UI stays visible.
6. Tap **Remove all secure rects** to reset.

## Tearing down a Capacitor project

```bash
# Drop generated native projects (forces a fresh `npx cap add` next time).
rm -rf ios android node_modules dist
```
