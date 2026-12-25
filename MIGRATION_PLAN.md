# Bugsee Cordova → Capacitor Migration Plan

> **Historical.** This is the original plan for the legacy plugin at the repository root, written for migrating the Cordova plugin v7.0.1 (iOS SDK 6.1.2, Android SDK 6.0.2);
> the versions below are those of that moment, not current ones. The versions recorded for the legacy plugin today are in [`version.txt`](version.txt) (for iOS the legacy manifests use ranges that start at that version). The current
> SDK, its versions and its setup are in the [README](README.md) and under [`next/docs`](next/docs).

> Branch: `capacitor` (from `release` @ 741031b — wrapper v7.0.1, iOS SDK 6.1.2, Android SDK 6.0.2)

## 1. Analysis summary

### What exists (Cordova plugin, v7.0.1)
- **TS bridge** (`src/code/`, bundled by rollup → `dist/www/bugsee.js`)
  - Public class `Bugsee` (`bugsee.ts`) with ~30 methods
  - `common/communication.ts` calls `cordova.exec(...)` with positional `params: any[]`
  - Console patcher (`console.ts`), exception handler (`exceptions/`), network patchers (`network/{xhr,ws,utils}.ts`) — all platform-agnostic, only the `execWrap` calls touch Cordova
  - `version.ts` — pulls native app version via `getVersions` action; uses `device.platform` (cordova-plugin-device) for OS detection
  - `options.ts` — `BugseeLaunchOptions` / `IOSLaunchOptions` / `AndroidLaunchOptions`; serializes wrapper_info with `type: "cordova"`
- **iOS native** (`src/plugin/src/ios/BugseePlugin.{h,m}`) — `CDVPlugin` subclass, 28 action methods, depends on `pod 'Bugsee' ~> 6.1.2`
- **Android native** (`src/plugin/src/android/BugseePlugin.java`) — `CordovaPlugin` subclass with `execute(action, args, ctx)` switch, depends on `com.bugsee:bugsee-android:6.0.2`
- **Templates** (`src/plugin/templates/{plugin.xml, package.json, README.md}`) — sed-substituted into `dist/` by `scripts/build.sh`
- **Build**: rollup → CJS bundle, `dts-bundle-generator` for typings, sed inject `@@VERSION` / `@@BUILD`

### Bridge action inventory (28 actions to preserve verbatim)
`launch · relaunch · stop · upload · showReportDialog · event · trace · pause · resume · log · logNetworkEvent · showFeedbackUI · setDefaultFeedbackGreeting · setAttribute · getAttribute · clearAttribute · clearAllAttributes · setEmail · getEmail · clearEmail · logException · getVersions · addSecureRect · removeSecureRect · getAllSecureRects · removeAllSecureRects · hideKeyboard · captureViewHierarchy`

### Capacitor target architecture (V8)
- Plugin = npm package with `package.json` `capacitor` block + `BugseeCapacitor.podspec` + `android/build.gradle`
- JS side: `registerPlugin('Bugsee', { web: () => import('./web').then(m => new m.BugseeWeb()) })` returns proxy whose method calls auto-route to native via `Capacitor.bridge`
- iOS: `BugseePlugin.h/.m` (Obj-C) extends `CAPPlugin`; methods take `CAPPluginCall*` (object args, not positional array); registered via `CAP_PLUGIN(BugseePlugin, "Bugsee", CAP_PLUGIN_METHOD(launch, CAPPluginReturnPromise); ...)` macro at file scope
- Android: `BugseePlugin.java` extends `com.getcapacitor.Plugin` annotated `@CapacitorPlugin(name = "Bugsee")`; methods annotated `@PluginMethod` receiving `PluginCall` (object args)
- Web: `BugseeWeb extends WebPlugin implements BugseePlugin` — no-op stubs

## 2. Key migration deltas

| Concern | Cordova | Capacitor |
|---|---|---|
| JS → native call | `cordova.exec(success, fail, "Bugsee", action, [a,b,c])` | `Bugsee.<action>({a,b,c})` returns Promise |
| Argument shape | **positional array** | **named object** (forces TS+native rewrite of every action's arg parsing) |
| Plugin manifest | `plugin.xml` | `package.json#capacitor` + `*.podspec` + `android/build.gradle` |
| iOS class | `CDVPlugin` (Obj-C `.h/.m`) | `CAPPlugin` (Obj-C `.h/.m`, `CAP_PLUGIN_METHOD` macros) |
| Android class | `CordovaPlugin.execute(...)` switch | `Plugin` + `@PluginMethod` per action |
| Result | `CDVPluginResult` / `ctx.success(...)` | `call.resolve([:])` / `call.reject(...)` |
| Web fallback | none | required `WebPlugin` stub |
| Platform detect | `device.platform` (extra plugin) | `Capacitor.getPlatform()` |
| Wrapper id | `wrapper_info.type = "CORDOVA"` | `"CAPACITOR"` (verify with backend!) |

## 3. Locked decisions (confirmed 2026-04-27)

| # | Decision | Choice |
|---|---|---|
| 1 | Branch strategy | **Replace** Cordova on `capacitor` branch (no legacy folder) |
| 2 | NPM package name | `bugsee-capacitor` |
| 3 | Capacitor major version | **V6** — broadest tooling compat + cleanest Obj-C macro path (`CAP_PLUGIN` / `CAP_PLUGIN_METHOD`) |
| 4 | iOS language | **Objective-C** — consistency with Flutter/.NET/RN/Unity wrappers; Swift is escape hatch only if blocked |
| 5 | Android language | Java |
| 6 | Wrapper version | reset to **1.0.0** |
| 7 | `wrapper_info.type` | `"capacitor"` (lowercase, matches existing wrapper_info convention) |
| 8 | `cordova-plugin-device` | **dropped**; use `Capacitor.getPlatform()` |

## 4. Execution plan (gated by reviews)

Each step ends with a multi-agent review gate (parity reviewer, security reviewer, API-regression reviewer) running in parallel before proceeding.

### Step 0 — Branch + scaffold
- `git checkout -b capacitor`
- New layout:
  ```
  src/
    definitions.ts         # BugseePlugin TS interface (declares native methods)
    index.ts               # registerPlugin + public Bugsee class export
    web.ts                 # BugseeWeb no-op
    bugsee.ts              # public-facing Bugsee class (moved/adapted)
    options.ts, console.ts, exceptions/, network/, common/, version.ts (adapted)
  ios/Plugin/
    BugseePlugin.h
    BugseePlugin.m
    BugseePluginVersion.h     # generated by build script
  android/src/main/java/com/bugsee/capacitor/
    BugseePlugin.java
    BugseePluginVersion.java
  android/build.gradle, android/src/main/AndroidManifest.xml
  BugseeCapacitor.podspec
  package.json, tsconfig.json, rollup.config.mjs
  ```

### Step 1 — TS bridge rewrite
- Replace `common/communication.ts` with `registerPlugin('Bugsee', { web: () => ... })` → exported `BugseeNative` proxy
- Convert every `execWrap("action", [a,b,c])` call to `BugseeNative.action({a, b, c})` with named keys
- Build a comprehensive arg-name table (kept in `MIGRATION_ARGS.md`) — every native side must read the same keys

| action | new arg object |
|---|---|
| launch | `{ token, options }` |
| relaunch | `{ options }` |
| log | `{ message, level, timestamp? }` |
| trace | `{ name, value }` |
| event | `{ name, params? }` |
| upload | `{ summary?, description?, severity? }` |
| showReportDialog | same |
| logNetworkEvent | `{ event }` (JSON object, not stringified) |
| setAttribute | `{ name, value }` |
| getAttribute | `{ name }` → `{ value }` |
| clearAttribute | `{ name }` |
| setEmail | `{ email }` |
| getEmail | → `{ email }` |
| logException | `{ exception, isHandled, options? }` |
| getVersions | → `{ version, build }` (not JSON-stringified anymore) |
| addSecureRect/removeSecureRect | `{ x, y, width, height }` |
| getAllSecureRects | → `{ rects: [{x,y,width,height}, ...] }` |
| hideKeyboard | `{ hidden }` |
| pause/resume/stop/clearAllAttributes/clearEmail/showFeedbackUI/captureViewHierarchy/removeAllSecureRects | no args |
| setDefaultFeedbackGreeting | `{ message }` |

- `version.ts`: `getVersions` returns object now (drop JSON.parse path)
- `options.ts`: `wrapper_info.type` becomes `"capacitor"`
- Delete `device` global usage; replace with `import { Capacitor } from '@capacitor/core'; Capacitor.getPlatform()`
- **Review gate 1**: parity reviewer diffs TS API against legacy; regression reviewer verifies every public method signature unchanged

### Step 2 — iOS Obj-C port
- `BugseePlugin.h`: `@interface BugseePlugin : CAPPlugin` declaring all 28 methods with signature `- (void)<action>:(CAPPluginCall*)call`
- `BugseePlugin.m`: implements each method; replace `command.arguments` indexing with `[call getString:@"key"]` / `[call getObject:@"key"]` / `[call getInt:@"key"]`; replace `CDVPluginResult` with `[call resolve]` / `[call resolve:@{...}]` / `[call reject:@"msg"]`
- File-scope `CAP_PLUGIN(BugseePlugin, "Bugsee", CAP_PLUGIN_METHOD(launch, CAPPluginReturnPromise); ...)` block registers the 28 methods
- Reuse Bugsee SDK calls 1:1 from legacy `.m` (`[Bugsee launchWithToken:andOptions:]`, etc.) — no SDK API change
- `parseOptions:` helper kept verbatim; injects `wrapper_info` with `type = @"capacitor"` (was `@"CORDOVA"`)
- `addSecureRect` rect math identical; `getAllSecureRects` returns `@{ @"rects": @[@[x,y,w,h], ...] }` via `[call resolve:...]`
- Auto-generated `BugseePluginVersion.h` (same as legacy)
- Podspec: `s.dependency 'Capacitor'`, `s.dependency 'Bugsee', '~> 6.1.2'`, frameworks copied from `plugin.xml`
- **Review gate 2**: parity reviewer side-by-side legacy `.m` vs new `.m` (action-by-action); security reviewer flags any missing nil checks introduced by named-key migration

### Step 3 — Android port
- `BugseePlugin.java` extends `com.getcapacitor.Plugin`, annotated `@CapacitorPlugin(name="Bugsee")`
- One `@PluginMethod` per action; replace `args.optString(0)` with `call.getString("token")`, `args.optJSONObject(1)` with `call.getObject("options")` → convert to `HashMap` via existing `toMap` helper (kept)
- `BugseeInternalAdapter.launch(getActivity(), token, options)` (unchanged Bugsee SDK call) — `cordova.getActivity()` becomes `getActivity()`
- `wrapper_info.type = "CAPACITOR"`
- `android/build.gradle` adds `implementation 'com.bugsee:bugsee-android:6.0.2'`
- AndroidManifest permissions copied from `plugin.xml`
- **Review gate 3**: parity reviewer diffs `.java` old vs new; security reviewer

### Step 4 — Web shim
- `BugseeWeb extends WebPlugin implements BugseePlugin` — every method `console.warn('Bugsee: native only')` and resolves a sensible default

### Step 5 — Build + package
- New `rollup.config.mjs` outputs ESM + CJS + `.d.ts` (dts-bundle-generator)
- `package.json#capacitor` block, `files`, `main`, `module`, `types`, `exports`
- Update `scripts/build.sh` to:
  - sed `@@VERSION`/`@@BUILD` into `BugseePluginVersion.swift` and `.java`
  - drop `plugin.xml` templating
- `scripts/release.sh` continues to work (just bumps `version.txt`)
- **Review gate 4**: build reviewer dry-runs `npm run build`; verifies generated package layout

### Step 6 — Verification
- `npm pack` to inspect tarball contents
- Spawn final review team in parallel:
  - **API parity reviewer** — verifies every public TS method/signature/enum is preserved
  - **Bridge contract reviewer** — verifies argument keys match between TS, iOS, Android for all 28 actions
  - **Native SDK call reviewer** — verifies underlying `Bugsee.*` calls are identical to legacy
  - **Security reviewer** — input validation, type casts
  - **Packaging reviewer** — podspec, gradle, package.json correctness

## 5. Risks / known gotchas

- **Argument-shape drift**: easiest place to introduce silent bugs. Mitigation: single source-of-truth table in `MIGRATION_ARGS.md`, enforced by review gate.
- **`logNetworkEvent`** currently passes a stringified JSON. Capacitor allows native objects directly; switching shape changes both ends. Will keep as **string** initially to minimize blast radius, then optimize later.
- **`getVersions`** currently returns a JSON-encoded string. New API returns object. The TS `version.ts` parses the string — must update parser when switching shape.
- **`hideKeyboard`** Android impl is `// TBD` (pre-existing). Keep behavior identical (no-op success).
- **`handleRejections` local option** — JS-side only; not sent to native. Preserved.
- **Console/network/exception patching** — entirely platform-agnostic JS; only the `execWrap` call inside `sendNetworkEvent` changes signature.
- **Bugsee SDK versions** stay pinned to 6.1.2 (iOS) / 6.0.2 (Android) — no SDK upgrade as part of this migration.
- **No tests exist** in repo (`scripts/test.sh` is a stub) — verification is manual + review-driven.

## 6. Out of scope

- Bugsee SDK upgrades
- New features
- Sample/demo app (separate repo)
- React/Angular/Vue wrapper packages
