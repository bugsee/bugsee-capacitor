# JavaScript source maps for a Capacitor app

A Capacitor app runs your web bundle inside the native app, usually minified. To read a JavaScript error's stack as your original source, Bugsee needs the
source maps of that exact bundle. It finds them through a **debug id**: a UUID that a build step writes into each bundle and into its map. When the app
reports a JavaScript error, every frame whose file has a debug id carries it, and Bugsee picks the uploaded map with the same id. The id, not the file
name or the URL, is the link, so the `https://localhost` (Android) and `capacitor://localhost` (iOS) origins of the WebView do not matter.

Per build, you do three things:

1. Build the web app with source maps.
2. **Stamp** every bundle and map with a debug id, and **upload** the maps with your Bugsee app token.
3. **Delete** the maps, so none of them ships inside the APK or IPA.

> **Order matters: do all three BEFORE `npx cap sync` (or `npx cap copy`).** `cap sync` copies the web build into `android/app/src/main/assets/public`
> and `ios/App/App/public`. The copied files must be the stamped bundles (without the stamp the running code has no debug id and nothing matches), and
> the maps must already be gone, or they ship in the app and anyone can read your original source from the package. Build, stamp, upload, delete, then sync.
> Make that a gate: chain the sync after `test -z "$(find <webDir> -name '*.map')"`, which fails when a map is left (see [Check the result](#check-the-result); the Playground's
> `prepare-native.mjs` does the same), so a failed upload cannot be followed by a sync.

The tools are public npm packages from [bugsee/bugsee-javascript](https://github.com/bugsee/bugsee-javascript) (see its
[`docs/source-maps-usage.md`](https://github.com/bugsee/bugsee-javascript/blob/main/docs/source-maps-usage.md) for every option). They are in beta
(`0.1.0-beta.9` at the time of writing); pin the exact version. The runtime half, reading the ids and sending them with a JavaScript error, is part of
this plugin and needs no setup (contract A43, A46).

## What you need

- The app token of your Bugsee application, in the environment of the build as `BUGSEE_APP_TOKEN`. Keep it out of the repository and out of the web bundle.
  Without a token (the plugins also read it from a `.env.bugsee-build-plugin` file next to your project) the plugins do nothing and the build is the build you had.
- A version and a build number recorded with the maps (`appVersion` and `appBuild` for the plugins, `BUGSEE_APP_VERSION` and `BUGSEE_APP_BUILD` in the
  environment, `--version` and `--build` for the command line). The plugins default to the `version` of `package.json` and to the commit id of your CI; the
  command line has no defaults. Set them to the native app's version and build, see [Same version and build as the native app](#same-version-and-build-as-the-native-app).
- Your web output directory is the `webDir` of `capacitor.config.*`: `dist` for Vite, `www` for Ionic Angular, `build` or `dist` for webpack. The examples
  below call it `<webDir>`.

## Vite (Ionic React, Ionic Vue, plain Vite)

```sh
npm install --save-dev --save-exact @bugsee/vite-plugin@0.1.0-beta.9
```

```ts
// vite.config.ts
import { bugseeVitePlugin } from '@bugsee/vite-plugin';
import { defineConfig } from 'vite';

// Maps are built only when there is a token to upload them with: a build without one must not leave maps behind.
const token = process.env.BUGSEE_APP_TOKEN?.trim();

export default defineConfig({
  build: { sourcemap: Boolean(token) },
  plugins: token ? [bugseeVitePlugin({ appToken: token, failOnError: true })] : [],
});
```

```sh
# stamps inside the build, uploads the maps at its end, deletes them; the sync runs only if the build passed and no map is left
BUGSEE_APP_TOKEN=<your token> npm run build \
  && test -z "$(find <webDir> -name '*.map')" \
  && npx cap sync
```

Keep the token in the environment for this pattern (the plugin could also find it in `.env.bugsee-build-plugin`, but then your config does not see it: use one
place). Without a token the build has no maps and no stamp. By default the plugin deletes the maps after a confirmed upload (`deleteMaps: true`). With its
default `failOnError: false` a failed upload (a network error, a wrong or expired token) only prints a message: the build still succeeds and the maps stay in
`<webDir>`, and a bare `npm run build; npx cap sync` would copy them into the app. That is why the example sets `failOnError: true`, which fails the build
instead (it also fails a build that emitted no source map at all). Keep the chained `test -z` gate before `cap sync` as well: a build that fails must not be followed by a sync.

## webpack

```sh
npm install --save-dev --save-exact @bugsee/webpack-plugin@0.1.0-beta.9
```

```js
// webpack.config.js
const { bugseeWebpackPlugin } = require('@bugsee/webpack-plugin');

// Maps are built only when there is a token to upload them with: a build without one must not leave maps behind.
const token = (process.env.BUGSEE_APP_TOKEN || '').trim();

module.exports = {
  devtool: token ? 'source-map' : false,
  plugins: token ? [bugseeWebpackPlugin({ appToken: token, failOnError: true })] : [],
};
```

Build with `BUGSEE_APP_TOKEN` set in the environment, chained to the same `test -z` gate and `npx cap sync` as above. Same behaviour as the Vite plugin: stamp inside the build, upload at the end, delete the maps; `failOnError: true` fails the build when the upload fails.
Do not set `devtool` to an `eval` or `inline` kind: there is no map file to upload.

## Angular and Ionic Angular

The Angular builders accept no bundler plugin, so run the command line tool on the finished output (the tool is `@bugsee/cli`; pin its version like the plugins'):

```sh
set -euo pipefail                                          # a failed step must stop the run: step 4 deletes the maps
export BUGSEE_APP_TOKEN=<your token>
ng build --configuration production --source-map          # 1. build with maps (the output directory is <webDir>, "www" in an Ionic app)
npx @bugsee/cli@0.10.0 sourcemaps inject <webDir>                 # 2. stamp every bundle and map with a debug id
npx @bugsee/cli@0.10.0 debug-files upload --type sourcemaps \
  --version "<app version>" --build "<build number>" <webDir>   # 3. upload the maps
find <webDir> -name '*.map' -delete                        # 4. delete them
test -z "$(find <webDir> -name '*.map')"      # 5. nothing left to ship
npx cap sync
```

- `inject` is deterministic and running it again is harmless. It appends a registration stub and a `//# debugId=` comment to each `.js` and writes the same
  id into the map. Run `--dry-run` on `inject` or on `debug-files upload` to see what would happen without changing or sending anything.
- `debug-files upload` needs `--version` and `--build`, and the token in `BUGSEE_APP_TOKEN` (or `--app-token`). It uploads nothing and exits with an error if
  a map has no debug id, so a missed `inject` is caught there. Step 4 must run only if the upload succeeded: keep `set -e` (or `&&` between the steps), as in the block above.
- `<app version>` and `<build number>` are the native app's (Android `versionName`/`versionCode`, iOS `CFBundleShortVersionString`/`CFBundleVersion`);
  `node native-version.mjs android --format args` prints the two options for them ([how to use it](#same-version-and-build-as-the-native-app)).
- Do not use `inject` on an Ionic Angular app that has a service worker (`@angular/service-worker`): `ngsw.json` lists the hash of every cached file, and a
  stamped file no longer matches it. Use the upstream `@bugsee/angular` package instead (`ng add @bugsee/angular`, then its `bugsee-angular-upload` step after
  `ng build`), which re-computes those hashes; it is described in the upstream documentation linked above.
- `inject` refuses a build whose `index.html` pins script hashes (Angular's `subresourceIntegrity`), because stamping changes the bytes and the WebView
  would refuse to run the scripts. Leave that option off for a Capacitor app (the files are local to the app), or see the upstream documentation.

Any other build (esbuild, Rollup, a custom pipeline) follows the same four steps; the plugins for Rollup, esbuild and Rspack are in
`@bugsee/bundler-plugin-core`.

## Check the result

Before `cap sync` (and again after it, on the native projects), or at any time on the output directory:

```sh
find <webDir> -name '*.map'                                                       # lists the maps left (no output is good); test -z "$(find <webDir> -name '*.map')" is the same as a gate
npx --package=@bugsee/bundler-plugin-core@0.1.0-beta.9 bugsee-sourcemaps-doctor <webDir>     # offline; add --deployed to turn a leftover .map into a warning
grep -rL 'debugId=' --include='*.js' --include='*.mjs' --include='*.cjs' <webDir>                                     # lists every bundle that is NOT stamped (no output is good)
```

After `cap sync`, no map may be in the native projects:

```sh
find android/app/src/main/assets/public ios/App/App/public -name '*.map'          # no output is good
```

The Playground's own checks are described at the end.

## Same version and build as the native app

A report from the installed app carries the version and build of the native app: Android `versionName` and `versionCode`, iOS `CFBundleShortVersionString`
and `CFBundleVersion`. The maps are found by debug id whatever their version, but the dashboard labels the upload with the version and build it was
recorded with, so record the native ones, not the `package.json` version and the CI commit that the plugins fall back to.

Any of these gives the same result (all three names are the ones the published `@bugsee/vite-plugin`, `@bugsee/webpack-plugin` and `@bugsee/cli` accept):

- the environment of the build: `BUGSEE_APP_VERSION` and `BUGSEE_APP_BUILD` (the plugins also read them from `.env.bugsee-build-plugin`);
- the plugin options `appVersion` and `appBuild` (the option wins over the environment);
- for the command line, `--version` and `--build` on `debug-files upload`.

Their sources are the native project files. A helper reads them for you: [`examples/playground/scripts/native-version.mjs`](../examples/playground/scripts/native-version.mjs),
one file without dependencies (copy it into your project). Run it from the folder that holds `android/` and `ios/` (or pass `--root`), after the platform is added
(`npx cap add`), and before the web build:

```sh
native="$(node native-version.mjs android)"                # a failure stops a script that runs under `set -e`
eval "$native"                                             # exports BUGSEE_APP_VERSION and BUGSEE_APP_BUILD from android/app/build.gradle
BUGSEE_APP_TOKEN=<your token> npm run build && ...         # the plugin records them with the upload

node native-version.mjs ios --format json                  # {"version":"1.4","build":"12"}

native="$(node native-version.mjs ios --format args)"      # --version '1.4' --build '12': quoted, so it needs eval to become two arguments each
eval "npx @bugsee/cli@0.10.0 debug-files upload --type sourcemaps $native dist"   # dist: your <webDir>
```

Assign first and `eval` on its own line, as above: `eval "$(...)"` alone hides the helper's exit status, so a failure would not stop the script and the build would fall back to the `package.json` version. (Outside `set -e`, chain them with `&&`.)

| | Version | Build |
| --- | --- | --- |
| Android | `versionName` in `android/app/build.gradle` (or `.kts`) | `versionCode` |
| iOS | the application target's Info.plist `CFBundleShortVersionString` (a literal, or `$(MARKETING_VERSION)`) | `CFBundleVersion` (a literal, or `$(CURRENT_PROJECT_VERSION)`) |

The helper never guesses. It stops with a message, and a non-zero exit, when a value is not a literal it can read (a Gradle expression or property, a value in
an `.xcconfig` file, which it does not read, also when the target generates its Info.plist but the target's or the project's `.xcconfig` may name another one with `INFOPLIST_FILE`,
or the target uses an `.xcconfig` and `INFOPLIST_FILE` is set only at project level, or the target uses an `.xcconfig` and sets no `GENERATE_INFOPLIST_FILE` itself, since the
`.xcconfig` could turn the generation off); when the installed value may depend on the variant (on Android: a `versionName`/`versionCode` outside
`defaultConfig`, in a product flavor or build type, a `versionNameSuffix` or an output `versionCodeOverride`; on iOS: Debug and Release that differ, use
`--configuration Release`, or a setting conditional on the SDK); or when an iOS project has
several application targets (use `--target`). Then set the two variables by hand.

On Android, string literals are read with their backslash escapes decoded (`\"`, `\\`, `\$`, the usual control escapes). The helper refuses an escape it does not know,
any `\u` escape (not read), a string not closed on its line, any triple-quoted string, and any slashy (`/.../`) or dollar-slashy (`$/.../$`) string: a `/` in code
is accepted only as a division (a value before it on the same line: a name that is not a keyword, a number, `)`, `]` or a string; and whitespace after it when whitespace is before it) (so `x /= 2`, `i++/2` and `}/2` are refused) or as a comment marker, and any other `/`, and any `$/`, is refused (as is a `/*` with no closing `*/`, and a word together with the spaces after it, 80 characters or more, right before a `/`); so is a `/` when the only value before it on its line comes before a block comment that spans lines; so is a lone carriage return (a line break that is not `\r\n` or `\n`); so is a double-quoted string with an interpolation other than a plain `${name}` or a dotted `${a.b.c}` (a closure, a slashy string or a quote inside it is refused). A project whose `build.gradle` uses other interpolations (a method call inside `${...}`, as the Expo and React Native templates do) is refused, so set the two variables by hand there. These rules apply to `build.gradle.kts` too, which has no slashy strings but is read by the same scan. Kotlin block comments nest and the scan does not count depth, so in a `.kts` file a `/*` inside a block comment (`/* a /* b */ c */`) is refused; Groovy block comments do not nest and are read as before. A `versionName` or
`versionCode` that sits inside a string is read only in two forms: a `${...}` that is just a (dotted) name ending in the key, such as `${defaultConfig.versionName}`, which only
reads the value; or a plain string argument of a `buildConfigField` or `resValue` call that is alone on its line (arguments only string literals, and no `;` and no `/` anywhere on the
line, strings included).
Any other `${` before the key, and a quote inside a `${...}` on a line that names a version key, are refused.

A version or build that the app computes at build time (for example a CI
that passes `-PversionCode=...` or `CURRENT_PROJECT_VERSION=...` on the command line) is not in the files: pass the same value to both builds.

The files hold the values before signing. If you export the archive with Xcode's "Manage Version and Build Number" (on by default in the Organizer's App Store
export), Xcode may raise the build number after the web upload; turn that option off, or upload after the export with the final number.

**Two native versions, per-platform builds.** Android and iOS often carry different versions and builds. With a token, the Playground's `prepare-native.mjs` builds the
web app once per platform, each with its own `BUGSEE_APP_VERSION` and `BUGSEE_APP_BUILD`. A debug id is computed from the content of the build, and the version
and build are only labels on the upload: the two builds are normally byte-identical, so they get the same ids. That is fine for symbolication (the id is the link,
not the label). See [Android and iOS: two Bugsee applications](#android-and-ios-two-bugsee-applications) for what it means for the labels and for the tokens.

## Android and iOS: two Bugsee applications

The Android and the iOS app are usually two Bugsee applications, each with its own app token. Symbols are looked up by debug id **across the applications of
one organization**, not per application: a map uploaded with the token of one application resolves a JavaScript error reported by another application of the
same organization. A second upload of a debug id the organization already holds is not stored again. Symbols are never shared between organizations.

**Both applications are in the same organization (the usual case).** One upload per build is enough, with the token of either application. Nothing else to
set up: use the Vite or webpack plugin, or the command line, exactly as above, with one token. Builds with the same content have the same debug ids and are stored once, so
two per-platform builds of the same source are stored once as well, and the dashboard labels that upload with the application, version and build of the first
one (the one uploaded first), whichever app reports the error. Symbolication does not depend on the label. Only builds whose content differs per platform
(for example code that reads the version at build time) have ids of their own.

**The applications are in different organizations.** Upload each stamped build under the token of each organization it ships to (a build used by one platform only needs that platform's token; the loop below is for a build shipped in both apps), then delete the maps. Stamp once, and delete the maps
only after the last upload:

```sh
#!/usr/bin/env bash
# save as a script and run it with `bash upload-maps.sh` (`pipefail` needs bash; `set -e` would close an interactive shell on a failure)
set -euo pipefail                                          # a failed upload must stop the run: the delete below must not follow it
npx @bugsee/cli@0.10.0 sourcemaps inject <webDir>          # stamp once: the same debug ids for every upload
for app in a b; do                                         # one pass per organization, with that organization's app token, version and build
  case "$app" in
    a) token="$BUGSEE_APP_TOKEN_ORG_A"; version="<app version in org A>"; build="<build number in org A>" ;;
    b) token="$BUGSEE_APP_TOKEN_ORG_B"; version="<app version in org B>"; build="<build number in org B>" ;;
  esac
  BUGSEE_APP_TOKEN="$token" npx @bugsee/cli@0.10.0 debug-files upload --type sourcemaps \
    --version "$version" --build "$build" <webDir>
done
find <webDir> -name '*.map' -delete
test -z "$(find <webDir> -name '*.map')"
npx cap sync
```

With a plugin, set `deleteMaps: false` (Vite and webpack) so that the first upload does not delete the maps the second one needs, run the second upload with the
command line as above, and delete the maps yourself afterwards (the chained `test -z` gate fails until you do). `--version` and `--build` are per upload, so each organization's copy carries its own application's values. (Within one organization the map is stored once, so a build shared
by two applications there carries the label of the first upload.)

Whichever way, the rule above does not change: no map may be left in `<webDir>` when `cap sync` runs (the Playground's `prepare-native.mjs` and the checks
in [Check the result](#check-the-result) detect it).

Note: a symbolication of a real error across two applications was not verified end to end for this page.

## Where the ids go at runtime

When the page loads a stamped bundle, its stub registers the id in `globalThis._bugseeDebugIds` (a lazy-loaded chunk registers when it loads). When
`logException`, `logUnhandledException` or the global error capture build the error document, the plugin reads that registry:

- Each frame whose file has an id carries `debug_id`, and the document has a `debug_ids` map from file to id (contract A43). This was already in place.
- The file names in the report carry no query string or fragment (contract A43): `https://localhost/assets/app.js?v=2` is sent as `https://localhost/assets/app.js`. Source maps are found by debug id, never by file name, so uploads and matching are not affected, and the `sources` and `file` fields of a map do not have to agree with the URL the page loaded.
- A frame is matched, before the query is removed, to the registration of its exact file first (query string included), and otherwise to the first registration of the same path without
  query or fragment. So a bundle served as `app.js?v=2` after `app.js?v=1` was loaded keeps its own id (contract A46).
- The parsed registrations are cached, so an error does not parse every registration again. The registry itself is read on every error, so a chunk loaded
  later is seen (contract A46).

Nothing here changes what your app sends when no bundle is stamped: no `debug_id`, no `debug_ids`.

## Playground

`examples/playground` uses `@bugsee/vite-plugin` behind the token:

- `BUGSEE_APP_TOKEN=<token> node scripts/prepare-native.mjs android` (or `ios`) builds with maps, stamps and uploads them, deletes them, then syncs.
  Without a token the plugin is not added and no map is built.
- `prepare-native.mjs` stops before `cap sync` when a `.map` is left in `dist` (a failed upload leaves them there), and checks the synced native web assets again.
- `node scripts/check-sourcemaps.mjs stamped <dir>` and `... no-maps <dir>...` are the two checks CI runs (stamped bundles and maps; no maps in the native
  web assets). CI stamps a build with the plugin against an unreachable endpoint, so nothing is uploaded, and checks that the upload command the plugin prints
  carries the version and build that `native-version.mjs` read from a stand-in Android project.
- With a token, `prepare-native.mjs` reads the version and build from each generated native project (`scripts/native-version.mjs`), prints them, and builds the web
  app once per platform with `BUGSEE_APP_VERSION` and `BUGSEE_APP_BUILD` set to them, so the upload carries the native version and build (see [Android and iOS](#android-and-ios-two-bugsee-applications) for what is stored when the two builds are identical). It uses one token for both
  platforms, which is right when the Android and the iOS application are in the same organization; for different organizations, run it once per platform with that
  platform's token.

## Related

- [#103](https://github.com/bugsee/bugsee-capacitor/issues/103): verifying on a device that the stamp survives `cap sync` and the WebView origins.
