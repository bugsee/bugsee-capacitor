# Warn when the build's token is not the launch token

Native symbols (Android native libraries, iOS dSYMs) and build records are uploaded for the app of the token the **build** has. Reports go to the app of the token you pass to `Bugsee.launch()`. If the two are different apps, crashes reach one app and their symbols sit in the other, and nothing says so. (JavaScript source maps are looked up by debug id across all apps of one organization, so they are not affected inside an organization.)

The build integrations therefore record a short one-way fingerprint of their token in the app, and `launch()` compares it with its own token. On a difference it sends one line to your diagnostic sink (the `sink` option of `createBugsee`):

```
bugsee: launch.token differs from the build token (native symbols and build records go to another app)
```

The token itself is never added to the app, the bridge or a log by this check, and the line holds neither the token nor a fingerprint. The fingerprint is the first 16 hex characters of the SHA-256 of the token.

Nothing happens (no line, no error) when the build recorded nothing, when the tokens match, or when the read fails. It never delays or fails a launch.

## When a fingerprint is recorded

| Platform | Recorded by | When | Not seen |
|---|---|---|---|
| Android | the Gradle script of this plugin (`android/build.gradle`), as the asset `bugsee_build_token_fingerprint.txt` of **release** builds | the build applies the Bugsee Gradle plugin (`com.bugsee.android.gradle`) and `android/bugsee.properties` has `app_token` (see [`android-gradle-plugin.md`](android-gradle-plugin.md)) | a build without the Bugsee Gradle plugin (it uploads nothing); a token that is only in the environment (`BUGSEE_APP_TOKEN` reaches the plugin only through your `bugsee { }` block, which this script cannot read, and the variable often holds the iOS token), so CI that uses the variable gets no check unless it also writes `bugsee.properties`; a token set only in the `bugsee { }` block; a token only in the `com.bugsee.android.APP_TOKEN` meta-data of the merged manifest (the plugin's last fallback); per-variant tokens (`variant.<name>.app_token`); a `bugsee.properties` token while `BUGSEE_APP_TOKEN` holds a different one (your block may use it) |
| iOS | the dSYM Run Script helper ([`ios-dsym-upload.md`](ios-dsym-upload.md)), into the built app's `Info.plist` as `BugseeBuildTokenFingerprint` | the build has `BUGSEE_APP_TOKEN` and produces dSYMs (`DEBUG_INFORMATION_FORMAT = dwarf-with-dsym`). An archive that leaves the upload to the post-action still records it, as long as the phase is in the target | a project with only the Archive post-action and no Run Script phase: the post-action runs after the archive is written, so it cannot change the app |

Set `BUGSEE_NO_TOKEN_CHECK` (to any value) in the build environment to record nothing. When a build records nothing, a fingerprint left by an earlier build is removed (iOS, with a warning in the build log if the removal fails) or not written (Android), so an old value does not linger as long as the helper phase still runs.

## Limits and what was not run

- The iOS check needs the dSYM Run Script phase. `bugsee-capacitor setup --ios` installs it only with `--ios-mode dsym-phase` or `both`; the default mode installs just the Archive post-action, which records nothing (it runs after the archive is written, and nothing in the app can change then), and the command says so. The Android lookup of `bugsee-capacitor setup --android` likewise says that only `bugsee.properties` is seen.
- Taking the phase away (`--ios-mode post-action`, `--undo`, deleting it) does not take the entry out of an app already built: Xcode rebuilds `Info.plist` only when its inputs changed, so the old `BugseeBuildTokenFingerprint` stays in that build folder until a clean build (Product > Clean Build Folder), and the launch check keeps comparing with it. The command says so when it removes the phase. The same holds for a phase you delete by hand.

- The Android rule is an approximation of the Gradle plugin's own token lookup, not the lookup itself. If your `bugsee { }` block sets another token than `bugsee.properties` (the block wins over the file) and the variable is not set, the recorded fingerprint is the file's, and the app then warns although the upload used the block's token. Use `BUGSEE_NO_TOKEN_CHECK` in that case, or keep one source.
- The Android gate is build-wide: in a Gradle build with several app projects, of which only one applies the Bugsee Gradle plugin, every app that consumes the release library gets the fingerprint. A Capacitor project has one app; for anything else use `BUGSEE_NO_TOKEN_CHECK`. The same goes for a custom build type that your app maps to `release` with `matchingFallbacks`: it gets the fingerprint whether or not the plugin uploads for it.
- The warning is for release builds on Android (debug builds are not uploaded) and for builds with dSYMs on iOS.
- Checked by committed tests: the JS comparison and the diagnostic (match, mismatch, nothing recorded, no token text), the Android and iOS reads, a string check of the Gradle script, Gradle TestKit tests that run the script in real builds (`android/harness/token-fingerprint`; a stand-in registers the Bugsee Gradle plugin's ID, which is all the script looks at: plugin applied or not, token from `bugsee.properties`, per-variant tokens, a differing environment token, `BUGSEE_NO_TOKEN_CHECK`, a token that goes away, and the asset reaching the library assets that are packaged into the release AAR), and the shell helper with a stand-in and with the real `PlistBuddy` (XML and binary plists).
- Checked once by hand, not by a committed test: Gradle builds of the Playground's plugin library (the asset is in the release AAR when the real Bugsee Gradle plugin is applied and `app_token` is in the file; the TestKit tests above use a stand-in plugin and stop at the packaged library assets; it holds only the fingerprint), and an unsigned Release `xcodebuild build` of the Playground (the entry is in the built `Info.plist`, also after the Info.plist source changed, and is removed by a build without a token).
- Gradle configuration cache: a release build of the Playground's plugin library with `--configuration-cache` was run twice (the second reused the cache) and a changed `bugsee.properties` invalidated it and changed the asset.
- Not run: an `xcodebuild archive` with the fingerprint (only `build` was run by hand; the archive path is covered by the shell tests of the skip ordering), a signed iOS archive (the helper edits the built `Info.plist` in a phase that runs before Xcode signs the app, as build-number scripts do, but no signed build was made here), and a device run of the warning.
