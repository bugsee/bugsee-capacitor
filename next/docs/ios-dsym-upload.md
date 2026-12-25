# iOS: upload dSYMs from the Xcode build

Native iOS crashes are symbolicated on the Bugsee server with the dSYMs of the exact build that crashed. A Capacitor iOS app does not upload them on its own, so you add one Run Script build phase to the app target. It runs the shipped helper script, which calls `bugsee-cli xcode upload-dsyms` from the public [`@bugsee/cli`](https://www.npmjs.com/package/@bugsee/cli) package. Without a token nothing is uploaded (the phase only removes a token fingerprint an earlier build left in the app, see [`build-token-check.md`](build-token-check.md)), and an upload problem never fails the build.

The same steps apply whether the app uses Swift Package Manager (the default of the Capacitor 8 template, available from Capacitor 7) or CocoaPods (Capacitor 6, and a project that chooses it on a later version). They were run on a Capacitor 8 SPM project and a Capacitor 6 CocoaPods project; a Capacitor 7 project was not run. The Playground sample app gets the phase automatically (see the end of this page).

## Quick setup: `npx bugsee-capacitor setup --ios-mode dsym-phase`

From the root of your app, with `bugsee-capacitor` installed (it is not on the npm registry yet: see "Install" in the [README](../../README.md)):

```sh
npx bugsee-capacitor setup --ios --ios-mode dsym-phase --dry-run   # prints a diff, writes nothing
npx bugsee-capacitor setup --ios --ios-mode dsym-phase             # does steps 3 and 4 below
npx bugsee-capacitor setup --ios --undo                            # removes exactly what the setup added
```

It adds the "Bugsee: Upload dSYMs" phase as the last phase of the app target, turns user script sandboxing off for the target and makes sure Release produces dSYMs. It works on a Swift Package Manager and a CocoaPods project and is safe to run again. It records the build settings it added (and any scheme file it created, with `--ios-mode both`) in `ios/App/.bugsee-capacitor-setup.json`, so that `--undo` removes those and nothing the project had before; commit that file with the project. The phase serves one application target (a second target is refused: use the post-action, which works for each). The path to the script follows where `bugsee-capacitor` is installed (a hoisted monorepo install works). It never writes your token (step 5 is yours), and `npm install --save-dev @bugsee/cli` (step 1) is still yours too.

Without `--ios-mode` the command installs the Archive post-action instead, which is what [`ios-build-registration.md`](ios-build-registration.md) recommends for archives; use `--ios-mode both` to have both (the phase then leaves archives to the post-action). If the project has several application targets, pass `--ios-target <name>`; if no configuration has "Release" in its name, pass `--ios-configuration <name>` for the one you archive. It refuses, with the reason and without changing any file, when the project file is not in the layout Xcode writes, or when the target already sets `ENABLE_USER_SCRIPT_SANDBOXING` or `DEBUG_INFORMATION_FORMAT` to a value that conflicts (change it by hand). The manual steps follow.

## Set it up

1. **Install the CLI** as a development dependency of the app:

   ```sh
   npm install --save-dev @bugsee/cli
   ```

   The helper script finds it in `node_modules` by itself, searching upwards from `ios/App`, so a hoisted monorepo install works. If you would rather not add the dependency, a `bugsee-cli` on the `PATH` of the build is used instead.

2. **Produce dSYMs in Release.** In the app target's build settings, `Debug Information Format` must be `DWARF with dSYM File` for Release (`DEBUG_INFORMATION_FORMAT = dwarf-with-dsym`). This is the default of the Capacitor template; check it if your project changed it. A Debug build usually has no dSYMs, and the helper uploads nothing for such a build (it prints a note).

3. **Turn off user script sandboxing for the app target:** `User Script Sandboxing` = `No` (`ENABLE_USER_SCRIPT_SANDBOXING = NO`). Xcode 15 and later enable it in new projects, and a sandboxed Run Script phase can read only the files it declares as inputs, so the dSYM folder and what the CLI needs are out of its reach. With the sandbox on, the CLI logs many `skipping an unreadable path while scanning` warnings and cannot read the dSYM bundles that the phase does not declare as inputs (the frameworks' ones), so the upload is incomplete or fails, with a warning at the end. The CLI's own help mentions declaring input files instead; that would have to list the phase script, the CLI binary and every dSYM bundle of the build, and the set of dSYMs and the place of the CLI vary, so this setup does not use it. (The two input files in step 4 only order the phase after the dSYM step; they do not make a sandboxed phase work.)

4. **Add the Run Script phase** to the app target (**Build Phases** > **+** > **New Run Script Phase**). Drag it to the end of the list, after any "Embed Frameworks" phase (a CocoaPods project has "[CP] Embed Pods Frameworks"; the Swift Package Manager template has no embed phase, and the new phase is simply last). Name it `Bugsee: Upload dSYMs`, leave the shell as `/bin/sh`, untick **Based on dependency analysis** and **Show environment variables in build log** (the second keeps a token out of the build log), and add these two **Input Files** (they make Xcode finish writing the app's dSYM before the phase runs; a Debug build has no such file, and that is fine):

   ```
   ${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${EXECUTABLE_NAME}
   ${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Info.plist
   ```

   Then paste the script:

   <!-- keep in step with DSYM_PHASE_SCRIPT in packages/plugin/setup/ios.mjs (a test compares them) -->
   ```sh
   script="${SRCROOT}/../../node_modules/bugsee-capacitor/scripts/bugsee-upload-dsyms.sh"
   if [ -f "$script" ]; then
     /bin/sh "$script" || true
   else
     echo "warning: Bugsee: $script was not found, so the dSYMs were not uploaded."
   fi
   ```

   `SRCROOT` is `ios/App`, so the path is the usual `node_modules/bugsee-capacitor` of the app. Change it if your `node_modules` is elsewhere (a monorepo root, for example).

5. **Give the build your app token** in the environment variable `BUGSEE_APP_TOKEN`. Use the token of the application for the iOS platform, from the Bugsee dashboard. Do not commit it.

   - From a terminal or CI: `BUGSEE_APP_TOKEN=... xcodebuild archive ...` (this is the path that was run; a CocoaPods project is built with `-workspace App.xcworkspace` instead of `-project App.xcodeproj`). `npx cap build ios` runs the same `xcodebuild` and should pass the variable on, but it was not run.
   - From the Xcode app: Xcode does not see your shell's variables unless you start it from that shell (`BUGSEE_APP_TOKEN=... open -a Xcode ios/App/App.xcodeproj`, or `ios/App/App.xcworkspace` in a CocoaPods project, with Xcode not already running). An Xcode started from the Dock has no token, and nothing is uploaded; archive from the terminal instead.

The phase also records a fingerprint of the token (never the token) in the built app's `Info.plist`, so that `launch()` can warn when it is given another token: see [`build-token-check.md`](build-token-check.md). `BUGSEE_NO_TOKEN_CHECK` in the build environment turns it off.

Archive the app (archiving in the Xcode app's Organizer flow was not run either; the phase itself is the same). The phase runs, and uploads, on every build whose configuration produces dSYMs and has a token, not only on archives. The build log shows the result of the phase, for example `note: Bugsee: uploading the dSYMs with .../bugsee-cli` followed by the CLI's own lines.

## What the phase does

- **No token (the variable is unset, empty or blank, or holds the template placeholder token `00000000-0000-4000-8000-000000000000`, which counts as no token):** prints `note: Bugsee: BUGSEE_APP_TOKEN is not set; skipping the dSYM upload.` and succeeds. Nothing is uploaded and the build is not affected (apart from removing a token fingerprint an earlier build left in the app's `Info.plist`, with a warning if that fails), so the phase can stay in the project for developers who have no token.
- **No dSYMs in this build** (`DEBUG_INFORMATION_FORMAT` is not `dwarf-with-dsym`): prints a note and succeeds; nothing is uploaded, and a token fingerprint an earlier build left in the app is removed.
- **A token and dSYMs:** before the upload, and before the archive skip below, it records a fingerprint of the token in the built app's `Info.plist` (`BugseeBuildTokenFingerprint`, see [`build-token-check.md`](build-token-check.md)) and prints `note: Bugsee: recorded a fingerprint of BUGSEE_APP_TOKEN ...`.
- **Otherwise** it runs `bugsee-cli xcode upload-dsyms --fail --no-background` with the token in the environment (never on a command line, never printed), and turns a non-zero exit into a warning. The CLI uploads every `.dSYM` bundle in the build's dSYM folder (`DWARF_DSYM_FOLDER_PATH`). That includes the dSYM of the Bugsee framework and of the other frameworks the app embeds, such as Capacitor's. `--no-background` makes the build wait for the upload, so the result is in the build log and an archive cannot finish before the symbols are sent.
- **A copy of the script:** `bugsee-upload-dsyms.sh` loads `bugsee-find-cli.sh` from its own folder. If you keep a copy outside the `bugsee-capacitor` package, copy that file next to it too; without it the script warns that the file was not found and uploads nothing.
- **No CLI found:** the script prints `warning: Bugsee: bugsee-cli was not found ...` and the build still succeeds.
- **The upload fails** (a rejected token, no network, a server error, a sandboxed phase): the script prints a `warning:` line with the CLI's exit status, shows the CLI's own output (its `error:` lines are rewritten to `warning:`, so Xcode does not count them as build errors), and the build still succeeds. A rejected token, for example, shows up as a warning with the CLI's reason and exit status, not as a failed archive. If you want a failed upload to fail the build instead, call `bugsee-cli xcode upload-dsyms` yourself: by default it exits non-zero when the upload fails; see `bugsee-cli xcode upload-dsyms --help`.
- To upload the dSYMs to another Bugsee endpoint, set `BUGSEE_ENDPOINT` in the build environment (the CLI reads it; the Android Gradle plugin does not, see [`android-gradle-plugin.md`](android-gradle-plugin.md#testing-against-another-backend)). It does not change where the app sends its reports.

The CLI is looked up in this order, searching `node_modules` from `ios/App` upwards at each step (the order holds across folders): the native binary of `@bugsee/cli` (`node_modules/@bugsee/cli-darwin-*`, which needs no Node.js), then `node_modules/.bin/bugsee-cli` (which needs `node` on the build's `PATH`; Xcode's default `PATH` is short, and the script adds the Homebrew directories), then a `bugsee-cli` on `PATH`.

## Troubleshooting

| What the log says | Why, and what to do |
|---|---|
| `BUGSEE_APP_TOKEN is not set` | The build did not get the variable. See step 5. |
| `there are no dSYMs to upload for this build` | The configuration has `DEBUG_INFORMATION_FORMAT` other than `dwarf-with-dsym`. Archive in Release, or set it. |
| `bugsee-cli was not found` | Run `npm install --save-dev @bugsee/cli`, or put `bugsee-cli` on the `PATH` of the build. |
| `bugsee-capacitor/scripts/bugsee-upload-dsyms.sh was not found` | The path in the phase does not match where `bugsee-capacitor` is installed (step 4). |
| the CLI logs `skipping an unreadable path while scanning` | User script sandboxing is on (step 3). |
| a warning with `exit status 10` or `11` | A dSYM bundle or the dSYM folder could not be read. Check user script sandboxing (step 3) and the disk. |
| a warning with `exit status 20` or `21` | The token is missing or rejected. Check that it is the token of this application and platform. |
| a warning with `exit status 30` or `31` | The Bugsee server or the network could not be reached. Set `SSL_CERT_FILE` if a corporate proxy re-signs TLS. The exit codes are listed in `bugsee-cli xcode upload-dsyms --help`. |

## Build registration is separate

Apart from the token fingerprint it records in the app, this phase uploads dSYMs only. It does not register the build with Bugsee (commit, branch, Xcode version, dependency graph). For that, add the scheme's Archive post-action, which registers the build and uploads its dSYMs in one step: see [`ios-build-registration.md`](ios-build-registration.md), which also says which of the two to use (the post-action is recommended for archives). Use one or the other for the dSYMs of an archive, not both: with both, set the build setting `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE` to `YES` and the phase leaves archives to the post-action (it records the token fingerprint, then prints a note and uploads nothing when Xcode is archiving (`ACTION` is `install` and `INSTALL_ROOT` is Xcode's archive staging folder, under `ArchiveIntermediates`), and still uploads in other builds).

## The Playground

`node scripts/prepare-native.mjs ios` in `next/examples/playground` adds this phase to the generated project (with the code of the setup command, `--ios-mode both`), sets `ENABLE_USER_SCRIPT_SANDBOXING = NO` on both configurations of the app target and `DEBUG_INFORMATION_FORMAT = dwarf-with-dsym` on its Release configuration, and the Playground lists `@bugsee/cli` as a development dependency. It also adds the Archive post-action and sets `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES` for Release, so an archive uploads its dSYMs from the post-action rather than from this phase (see the page above; other builds that produce dSYMs still use the phase). It writes no token anywhere: archive with `BUGSEE_APP_TOKEN` in the environment to upload.

```sh
cd next/examples/playground
node scripts/prepare-native.mjs ios
cd ios/App
BUGSEE_APP_TOKEN=... xcodebuild archive -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/App.xcarchive CODE_SIGNING_ALLOWED=NO
```
