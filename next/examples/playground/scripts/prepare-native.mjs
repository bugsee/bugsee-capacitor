#!/usr/bin/env node
// Builds the web app, adds the Android and iOS projects when missing, syncs, and applies the camera permissions.
// The native projects are generated, never committed. Usage: node scripts/prepare-native.mjs [android] [ios]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDebugEndpoint, patchAndroidDebugEndpoint, patchAndroidManifest, patchInfoPlist, patchIosDebugEndpoint } from './native-patch.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wanted = process.argv.slice(2).filter((a) => a === 'android' || a === 'ios');
const platforms = wanted.length > 0 ? wanted : ['android', 'ios'];
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
const patch = (file, fn) => writeFileSync(file, fn(readFileSync(file, 'utf8')));

// Optional development endpoint (see the README): read from the environment, written only into the generated native projects.
const endpoint = checkDebugEndpoint(process.env.BUGSEE_DEBUG_ENDPOINT);

run('npx', ['vite', 'build']);
for (const platform of platforms) {
  if (!existsSync(join(root, platform))) run('npx', ['cap', 'add', platform]);
  run('npx', ['cap', 'sync', platform]);
  if (platform === 'android') {
    patch(join(root, 'android/app/src/main/AndroidManifest.xml'), (t) => patchAndroidDebugEndpoint(patchAndroidManifest(t), endpoint));
  } else {
    patch(join(root, 'ios/App/App/Info.plist'), (t) => patchIosDebugEndpoint(patchInfoPlist(t), endpoint));
  }
}
