#!/usr/bin/env node
// Builds the web app, adds the Android and iOS projects when missing, syncs, applies the camera permissions, (Android) the Bugsee Gradle plugin, (iOS) the dSYM upload phase and the Archive post-action that registers the build.
// The native projects are generated, never committed. Usage: node scripts/prepare-native.mjs [android] [ios]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNoMaps } from './check-sourcemaps.mjs';
import { checkDebugEndpoint, patchAndroidDebugEndpoint, patchAndroidManifest, patchAppGradle, patchRootGradle, patchInfoPlist, patchIosDebugEndpoint, patchIosDsymUpload, patchIosPostActionSettings, iosSchemeWithPostAction } from './native-patch.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wanted = process.argv.slice(2).filter((a) => a === 'android' || a === 'ios');
const platforms = wanted.length > 0 ? wanted : ['android', 'ios'];
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
// The Gradle plugin version is the one pin in next/versions.json (tests/pins.test.ts compares it with the plugin's own copy).
const pins = JSON.parse(readFileSync(join(root, '../../versions.json'), 'utf8'));
// The Bugsee Gradle plugin needs the Kotlin Gradle plugin on the classpath; any release that works with the template's AGP will do.
const KOTLIN_VERSION = '2.2.20';
const patch = (file, fn) => writeFileSync(file, fn(readFileSync(file, 'utf8')));

// Optional development endpoint (see the README): read from the environment, written only into the generated native projects.
const endpoint = checkDebugEndpoint(process.env.BUGSEE_DEBUG_ENDPOINT);

run('npx', ['vite', 'build']);
// No source map may ship in the app: the upload (the Vite plugin, with BUGSEE_APP_TOKEN) deletes them. A map left in dist (an upload that failed)
// stops the script before anything is copied into a native project.
const left = checkNoMaps(join(root, 'dist'));
if (left.length > 0) throw new Error(`${left.join('\n')}\nThe upload did not remove them: fix it (see the output above) or build without BUGSEE_APP_TOKEN, then run this script again.`);
for (const platform of platforms) {
  if (!existsSync(join(root, platform))) run('npx', ['cap', 'add', platform]);
  run('npx', ['cap', 'sync', platform]);
  // Backstop: what the sync copied (a native project's web assets) holds no map either.
  const webAssets = join(root, platform === 'android' ? 'android/app/src/main/assets/public' : 'ios/App/App/public');
  const shipped = checkNoMaps(webAssets);
  if (shipped.length > 0) throw new Error(shipped.join('\n'));
  if (platform === 'android') {
    patch(join(root, 'android/build.gradle'), (t) => patchRootGradle(t, pins.android.gradlePlugin, KOTLIN_VERSION));
    patch(join(root, 'android/app/build.gradle'), patchAppGradle);
    patch(join(root, 'android/app/src/main/AndroidManifest.xml'), (t) => patchAndroidDebugEndpoint(patchAndroidManifest(t), endpoint));
  } else {
    patch(join(root, 'ios/App/App/Info.plist'), (t) => patchIosDebugEndpoint(patchInfoPlist(t), endpoint));
    // The dSYM upload phase (#99): inert without BUGSEE_APP_TOKEN in the build's environment; no token is written to the project.
    patch(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), patchIosDsymUpload);
    // The Archive post-action (#100): a shared scheme that runs `bugsee-cli xcode post-action`, and then the setting that makes the dSYM phase leave
    // archives to it (written last, so that an interrupted run never leaves the phase switched off without the post-action). Also inert without a token.
    const pbx = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    const schemes = join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes');
    mkdirSync(schemes, { recursive: true });
    // Through a temporary file and a rename, so that a failed write never leaves a damaged scheme next to the skip setting of an earlier run.
    const scheme = join(schemes, 'App.xcscheme');
    writeFileSync(`${scheme}.tmp`, iosSchemeWithPostAction(readFileSync(pbx, 'utf8')));
    renameSync(`${scheme}.tmp`, scheme);
    patch(pbx, patchIosPostActionSettings);
  }
}
