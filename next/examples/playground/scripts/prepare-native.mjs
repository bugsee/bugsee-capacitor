#!/usr/bin/env node
// Builds the web app, adds the Android and iOS projects when missing, syncs, applies the camera permissions, (Android) the Bugsee Gradle plugin and (iOS) the dSYM upload phase.
// The native projects are generated, never committed. Usage: node scripts/prepare-native.mjs [android] [ios]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDebugEndpoint, patchAndroidDebugEndpoint, patchAndroidManifest, patchAppGradle, patchRootGradle, patchInfoPlist, patchIosDebugEndpoint, patchIosDsymUpload } from './native-patch.mjs';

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
for (const platform of platforms) {
  if (!existsSync(join(root, platform))) run('npx', ['cap', 'add', platform]);
  run('npx', ['cap', 'sync', platform]);
  if (platform === 'android') {
    patch(join(root, 'android/build.gradle'), (t) => patchRootGradle(t, pins.android.gradlePlugin, KOTLIN_VERSION));
    patch(join(root, 'android/app/build.gradle'), patchAppGradle);
    patch(join(root, 'android/app/src/main/AndroidManifest.xml'), (t) => patchAndroidDebugEndpoint(patchAndroidManifest(t), endpoint));
  } else {
    patch(join(root, 'ios/App/App/Info.plist'), (t) => patchIosDebugEndpoint(patchInfoPlist(t), endpoint));
    // The dSYM upload phase (#99): inert without BUGSEE_APP_TOKEN in the build's environment; no token is written to the project.
    patch(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), patchIosDsymUpload);
  }
}
