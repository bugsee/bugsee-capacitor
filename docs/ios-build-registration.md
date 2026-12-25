# iOS: register the build (dependencies, version control, build environment)

A Capacitor iOS app does not tell Bugsee about the build it came from. To get that, add one post-action to the app scheme's **Archive** action. It runs the shipped helper script, which calls `bugsee-cli xcode post-action` from the public [`@bugsee/cli`](https://www.npmjs.com/package/@bugsee/cli) package. For an archive it registers the build with Bugsee, collects the dependency graph (CocoaPods, Swift Package Manager, Carthage) and uploads the build's dSYMs. Without a token it does nothing, and a problem never fails the archive.

The public Bugsee iOS documentation describes the build record as holding the bundle identifier, version and build number, the executable's Mach-O UUID, version control context (commit, branch), the Xcode version, build timings and the dependency graph; no IPA bytes are sent by default. By default the CLI registers Archive actions of Release configurations only: as observed with `@bugsee/cli` 0.10.0, a configuration whose name contains "Release" in any case (`Release`, `Release-Prod`) qualifies, and one that does not (`Staging`, `AppStore`, `Debug`) is skipped unless `BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1` is set.

## Quick setup: `npx @bugsee/capacitor setup`

From the root of your app, with `@bugsee/capacitor` installed (it is not on the npm registry yet: see "Install" in the [README](../README.md)):

```sh
npx @bugsee/capacitor setup --ios --dry-run   # prints a diff of what would change, writes nothing
npx @bugsee/capacitor setup --ios             # adds the post-action (this page's default; the Android project too without --ios)
npx @bugsee/capacitor setup --ios --undo      # removes exactly what the setup added
```

The default is the post-action recommended below. It does step 3 of "Set it up": it adds the "Bugsee: Register the build" action to the Archive action of every shared scheme that builds the app target (with the path to the script following where `@bugsee/capacitor` is installed), or, when the project has no shared scheme for it (the Capacitor template has none), writes a shared scheme named after the target. It touches no build setting and writes no token; steps 1 and 4 (the CLI, the token in the environment) are yours. It is safe to run again. `--undo` removes the action; it deletes a scheme file only when the setup created that file (it records those in `ios/App/.bugsee-capacitor-setup.json`, which you commit with the project) and nothing else was added to it, so a scheme you had stays.

Options: `--ios-mode post-action|dsym-phase|both` (`dsym-phase` is [`ios-dsym-upload.md`](ios-dsym-upload.md); `both` also sets `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES` on the configurations with "Release" in their name, as the Playground does (a configuration without it is not registered by the CLI, so the phase keeps uploading for it), and a later run with another mode takes back what the previous one added), `--ios-target <name>` (needed when the project has several application targets), `--ios-configuration <name>` (needed when no configuration has "Release" in its name; the CLI then registers that archive only with `BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1`), `--root <dir>`. The command leaves a scheme that already runs `bugsee-post-action.sh` from an action of your own as it is, and refuses (writing nothing) when a scheme has an empty `PostActions` element, or the project file is not in the layout Xcode writes. The shared schemes of the project (`App.xcodeproj/xcshareddata/xcschemes`) and of the workspace (`App.xcworkspace/xcshareddata/xcschemes`, the one a CocoaPods app is archived from) are edited; a scheme under `xcuserdata` is personal and never edited, but the command names one that builds the app, because archiving from it does not get the post-action. A scheme file that the setup created and that Xcode has rewritten since (when you saved the scheme) is no longer the setup's: `--undo` removes the post-action from it and keeps the file, and says so. With only the post-action the command also says that the launch-time token check needs the dSYM phase ([`build-token-check.md`](build-token-check.md)), or, when the app target has a phase of its own that runs `bugsee-upload-dsyms.sh`, that an archive then uploads its dSYMs from both and how to stop that (it says nothing once the Release configurations already set `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES`). A custom `ios.path` in the Capacitor config is followed (see [`android-gradle-plugin.md`](android-gradle-plugin.md)).

## Phase or post-action: pick one

Two things upload dSYMs, and `bugsee-cli xcode post-action` has no switch to leave the dSYMs out of what it does. Use one of them for a given build:

| | Run Script phase ([`ios-dsym-upload.md`](ios-dsym-upload.md)) | Archive post-action (this page) |
|---|---|---|
| Uploads dSYMs | yes | yes |
| Registers the build, dependency graph | no | yes |
| Runs on | any build that produces dSYMs and has a token | Archive of a Release configuration (see above for the names) |
| Result in the log | in the build log (`note:` and `warning:` lines) | in a log file (see below); `xcodebuild` does not print it |

**Recommended: the post-action**, because it does everything the phase does for an archive and registers the build too. Add the phase as well only when you also need symbols from builds that are not archives (`xcodebuild build` of a Release configuration, or a Debug build run on a device; the phase uploads nothing for a build whose `DEBUG_INFORMATION_FORMAT` is not `dwarf-with-dsym`, which is the Debug default, so that needs the setting on that configuration).

If a project has both, tell the phase to leave archives to the post-action, so that the dSYMs are not sent twice: set the build setting `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE` to `YES` (on the app target, for every configuration that you archive and that the CLI registers, which by default means the ones with "Release" in their name, `Release-Prod` as well as `Release`; for a configuration that the CLI skips (`Staging`, say) set the skip setting only together with `BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1`, or that archive uploads no dSYMs at all). The helper script of the phase then records the token fingerprint, prints a note and uploads nothing when Xcode is archiving (`ACTION` is `install` and `INSTALL_ROOT` is Xcode's archive staging folder, under `ArchiveIntermediates`), and still uploads in every other build, `xcodebuild install` included. The setting belongs to the target and configuration, not to a scheme: every scheme that you archive with must carry the post-action, or its archives upload no dSYMs. The Playground has both and sets it.

## Set it up

1. **Install the CLI** as a development dependency of the app, as in [`ios-dsym-upload.md`](ios-dsym-upload.md) (`npm install --save-dev @bugsee/cli`). The helper finds it in `node_modules` by itself, searching upwards from `ios/App`, or uses a `bugsee-cli` on the `PATH` of the build.

2. **Produce dSYMs in Release** (`DEBUG_INFORMATION_FORMAT = dwarf-with-dsym`, the default of the Capacitor template).

3. **Add the post-action** to the scheme that you archive: **Product** > **Scheme** > **Edit Scheme...** > **Archive** > expand it > **Post-actions** > **+** > **New Run Script Action**. Set **Provide build settings from** to the app target (without it the script gets no `SRCROOT` and no `ARCHIVE_PATH`), leave the shell as `/bin/sh` and paste:

   <!-- keep in step with POST_ACTION_SCRIPT in packages/plugin/setup/ios.mjs (a test compares them) -->
   ```sh
   script="${SRCROOT}/../../node_modules/@bugsee/capacitor/scripts/bugsee-post-action.sh"
   if [ -f "$script" ]; then
     /bin/sh "$script" || true
   else
     echo "warning: Bugsee: $script was not found, so the build was not registered." | tee "${PROJECT_TEMP_DIR:-${TMPDIR:-/tmp}}/bugsee-post-action.log"
   fi
   ```

   `SRCROOT` is `ios/App`, so the path is the usual `node_modules/@bugsee/capacitor` of the app. Change it if your `node_modules` is elsewhere. A scheme is a file of the project: make it **Shared** (**Manage Schemes...**) so that it is committed and CI sees it. The Capacitor template has no shared scheme; Xcode creates one implicitly. The post-action holds no token.

4. **Give the build your app token** in the environment variable `BUGSEE_APP_TOKEN` (the token of the application for the iOS platform; do not commit it), exactly as for the phase: `BUGSEE_APP_TOKEN=... xcodebuild archive -project App.xcodeproj -scheme App -configuration Release -destination 'generic/platform=iOS' -archivePath build/App.xcarchive`. Xcode started from the Dock has no token, and the post-action then does nothing; start it from a shell that has the variable, or archive from the terminal. Post-actions are not sandboxed by *User Script Sandboxing*, so unlike the phase this needs no build setting.

## What the post-action does

- **No token** (unset, empty or blank, or the template placeholder token `00000000-0000-4000-8000-000000000000`): writes `note: Bugsee: BUGSEE_APP_TOKEN is not set; skipping the build registration and the dSYM upload.` and succeeds.
- **Otherwise** it runs `bugsee-cli xcode post-action --force-foreground` with the token in the environment (never on a command line, never printed). The CLI decides whether the archive qualifies (an Archive of a Release configuration, by default), finds the `.app` in the archive, registers the build, collects the dependency graph and uploads the dSYMs. `--force-foreground` makes it wait: the CLI's default is a detached process whose output goes to `$PROJECT_TEMP_DIR/bugsee-cli.log`, which a CI job can end before it finishes and which shows no failure. The cost is that the archive step waits for the upload.
- **The result** is written to `$PROJECT_TEMP_DIR/bugsee-post-action.log` (`$TMPDIR` when Xcode does not set it; for an archive that is a folder inside DerivedData, `.../ArchiveIntermediates/<scheme>/IntermediateBuildFilesPath/<name>.build/`), because `xcodebuild` does not print the output of a post-action. The log holds the helper's notes, the CLI's output and, at its end, the CLI's one-line summary, for example `{"build_registered":true,"artifact_uploaded":false,"dsym_uploaded":true,"deps_collected":true,...}`.
- **A time limit:** the CLI is stopped, with the processes it started that are still running under it (best effort), when it runs longer than `BUGSEE_POST_ACTION_TIMEOUT` seconds (default 900; `0` means no limit; a value of more than six digits counts as 999999), so a hung upload cannot hold an archive or a CI job for ever. The helper then writes `warning: Bugsee: bugsee-cli ran longer than BUGSEE_POST_ACTION_TIMEOUT (Ns) and was stopped` and the archive still succeeds; the build may be unregistered and its dSYMs not uploaded (archive again, or see `bugsee-cli xcode upload-dsyms --help` for sending dSYMs alone). Raise the value for a large app or a slow link, or set `0`; a CI job's own timeout should be longer than it. When the script itself receives a hangup, interrupt or terminate signal (a cancelled CI job, probably Xcode's Stop; what Xcode sends to a post-action was not checked, and the scheme action runs the helper through a wrapper shell that does not pass a signal on, so a signal sent only to that wrapper does not reach it) it takes the CLI down with it, writes what the CLI had printed and a warning to the log, and exits 0. A signal that arrives after the CLI has ended is ignored: the run is finished and its record is written whole. The CLI and what it started are frozen and killed at once (after about the 2 seconds of a time-limit stop that is already under way), with no chance to clean up, and a kill signal sent to the script itself cannot be caught: the CLI then runs on until it ends by itself, the time limit no longer applies to it, and the script's temporary folder (`bugsee-post-action.XXXXXX` in `$TMPDIR`, or in `$PROJECT_TEMP_DIR` or `/tmp` when that one cannot hold it; it holds only the CLI's output and a marker file) stays behind, as does the idle watchdog (a `sleep` that ends after the time limit and then does nothing; it never had the token: only the CLI gets it in its environment). If `ps` is missing or does not work, the limit is dropped with a warning. A value that is not a number is replaced by 900 with a warning; surrounding spaces and leading zeros are ignored, a space inside the value is not accepted.
- **Where the log goes:** `BUGSEE_POST_ACTION_LOG=<absolute path>` in the build's environment replaces the log's path (an existing file there is overwritten, the default log then only says where the real one is (unless both paths name the same file, after resolving links), and the scheme action's own "script was not found" warning still goes to the default path; if that file cannot be written, the helper says so and uses the default log; a relative path is resolved against the post-action's working directory, which Xcode does not define), so that a CI job can write it where it collects artifacts. `xcodebuild` itself shows nothing of a post-action's output, and there is no way for a script to change that; check the log (or this path) after an archive when a build is missing in Bugsee.
- **A copy of the scripts:** `bugsee-post-action.sh` (and `bugsee-upload-dsyms.sh` of the phase) load `bugsee-find-cli.sh` from their own folder. Copy that file with them if you keep a copy outside the `@bugsee/capacitor` package; without it they warn and do nothing.
- **Never a failed archive:** a missing CLI, a non-zero exit of the CLI, an unreachable server (which the CLI itself reports with exit status 0 and `"build_registered":false` in its summary) and `"dsym_uploaded":false` all become `warning:` lines in that log, and the helper exits 0. The CLI's `error:` lines are rewritten to `warning:`. The size-growth check (`BUGSEE_SIZE_CHECK_*`, off by default) is meant to fail a build with exit status 40; the helper swallows that on purpose, so to gate a build on it call `bugsee-cli xcode post-action --force-foreground` yourself.
- **The CLI's `BUGSEE_*` switches** are read from the environment of the build (`bugsee-cli xcode post-action --help` lists them, and each has a flag): `BUGSEE_BUILD_INFO_ENABLED=0` turns the whole post-action off, dSYM upload included (the opt-out for a CI job or a developer who does not want it; if the dSYM phase has `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE` at `YES`, that archive then uploads no dSYMs at all, so pass `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE=NO` to `xcodebuild` as well, which overrides the project's setting); `BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1` also registers non-Release archives; `BUGSEE_BUILD_INFO_ALL_ACTIONS=1` lets the CLI accept a plain build too, but it does not run the Archive-only post-action of step 3 on one: registering plain builds needs an invocation of your own (for example a post-action on the scheme's Build action), and the dSYM phase does not stand down for a plain build, so that build's dSYMs would be sent by both; `BUGSEE_DEPENDENCIES_ENABLED=0` skips the dependency graph; `BUGSEE_BUILD_INFO_TIMINGS_ENABLED=0` skips build timings; `BUGSEE_SIZE_ANALYSIS_ENABLED=1` uploads the packaged IPA for size analysis (off by default).
- To register against another Bugsee endpoint, set `BUGSEE_ENDPOINT` (Android: the Gradle plugin itself does not read it; the block that `npx @bugsee/capacitor setup` writes passes it on, see [`android-gradle-plugin.md`](android-gradle-plugin.md#testing-against-another-backend)). It does not change where the app sends its reports.

## Troubleshooting

| What `bugsee-post-action.log` says | Why, and what to do |
|---|---|
| no file at all | The post-action did not run: the scheme is not the one you archive, is not shared, or the action is under Build rather than Archive. (If you also have the dSYM phase with `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE` at `YES`, that archive uploaded no dSYMs either.) |
| `BUGSEE_APP_TOKEN is not set` | The build did not get the variable (step 4). |
| `bugsee-cli was not found` | Run `npm install --save-dev @bugsee/cli`, or put `bugsee-cli` on the `PATH` of the build. |
| `@bugsee/capacitor/scripts/bugsee-post-action.sh was not found` | The path in the post-action does not match where `@bugsee/capacitor` is installed (step 3). |
| `the build was not registered` / `the dSYMs were not uploaded` | Read the CLI's lines above it: a rejected token, no network (set `SSL_CERT_FILE` if a corporate proxy re-signs TLS) or a server error. |
| the note, then a CLI line saying the build-info upload was skipped (for a configuration, for example) and no summary | The CLI gated the run out (a configuration other than Release, a plain build); see the switches above. The dSYMs were not uploaded either. |

## The Playground

`node scripts/prepare-native.mjs ios` in `examples/playground` (through the setup command's code, `--ios-mode both`) writes a shared `App` scheme whose Archive action runs the post-action above, and sets `BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES` on the app target's Release configuration so that the dSYM phase it also adds leaves archives to it. No token is written anywhere.

```sh
cd examples/playground
node scripts/prepare-native.mjs ios
cd ios/App
BUGSEE_APP_TOKEN=... xcodebuild archive -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/App.xcarchive CODE_SIGNING_ALLOWED=NO
```

## Not verified

A real registered build: every run so far used a stand-in CLI or an unreachable endpoint, so that the build appearing in Bugsee with its commit, branch, machine and dependencies has not been seen. Archiving from the Xcode app (and where it shows the post-action's output), `npx cap build ios`, a CocoaPods project and Capacitor 7 were not run either.
