// Drift guard for the root README.md. It checks: the rows of its version table and the version texts of its install section against
// versions.json and the pinned build files; the minimums it states for the Gradle plugin against the setup command; the package state it states
// (private, 0.0.0); that every `Bugsee.<name>(` of its API overview is a function of the facade; and that every relative link and every
// code-formatted `next/` path exists; the Node version CI runs, the Capacitor 6 minSdk and template target it states; that the overview lists every facade function; that the docs which point at its Install section have resolvable links; and that version.txt (which example/README.md and MIGRATION_PLAN.md point to) still names the legacy Gradle plugin pin. Other prose is not checked.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { Bugsee } from 'bugsee-capacitor';

const root = resolve(__dirname, '..');
const repo = resolve(root, '..');
const pins = JSON.parse(readFileSync(join(root, 'versions.json'), 'utf8'));
const plugin = join(root, 'packages/plugin');
const readme = readFileSync(join(repo, 'README.md'), 'utf8');
// Exact case: a case-insensitive file system (macOS) would accept a link that breaks on GitHub.
const exists = (rel: string): boolean => {
  let dir = repo;
  for (const part of rel.split('/').filter((x) => x && x !== '.')) {
    if (!readdirSync(dir).includes(part)) return false;
    dir = join(dir, part);
  }
  return existsSync(dir);
};
/** The table row whose first cell starts with `label`. */
const row = (label: string): string => {
  const line = readme.split('\n').find((l) => l.startsWith(`| ${label}`));
  if (!line) throw new Error(`README table row not found: ${label}`);
  return line;
};

describe('README.md matches the pinned files', () => {
  it('iOS SDK and SPM tag', () => {
    const r = row('Bugsee iOS SDK |');
    expect(r).toContain(`| ${pins.ios.sdk} (`);
    expect(r).toContain(pins.ios.spmUrl);
    expect(r).toContain(`tag ${pins.ios.spmTag}`);
    expect(readme).toContain(`exact: "${pins.ios.spmTag}"`);
    expect(readFileSync(join(plugin, 'Package.swift'), 'utf8')).toContain(`exact: "${pins.ios.spmTag}"`);
  });
  it('Android SDK and NDK artifact, as declared in android/build.gradle', () => {
    const gradle = readFileSync(join(plugin, 'android/build.gradle'), 'utf8');
    expect(row('Bugsee Android SDK (')).toContain(`| ${pins.android.sdk} |`);
    expect(pins.android.ndk).toBe(pins.android.sdk);
    expect(gradle).toContain(`"com.bugsee:bugsee-android:${pins.android.sdk}"`);
    expect(gradle).toContain(`"com.bugsee:bugsee-android-ndk:${pins.android.ndk}"`);
    expect(readme).toContain(`both ${pins.android.sdk}`);
  });
  it('Gradle plugin, in the table and wherever the text names it', () => {
    expect(row('Bugsee Gradle plugin for Android (')).toContain(`| ${pins.android.gradlePlugin} |`);
    // Every dotted version number on a line that names the plugin (`com.bugsee.android.gradle`, "Gradle plugin") must be the pin; the
    // minimums on those lines (AGP 8.6.0, Gradle 8.7) are the setup command's and are checked in the next test.
    const lines = readme.split('\n').filter((l) => /com\.bugsee\.android\.gradle|Gradle plugin/i.test(l.replace(/Kotlin Gradle plugin/gi, '')));
    const withoutMinimums = (l: string): string => l.replace(/(?:older than|AGP) 8\.6\.0|Gradle 8\.7(?![\d.])/g, '');
    const versions = lines.flatMap((l) => [...withoutMinimums(l).matchAll(/(?<![\d.])\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.]*[0-9A-Za-z])?(?!\.?\d)(?![\w-])/g)].map((m) => m[0]));
    expect(versions.length).toBeGreaterThan(1);
    for (const v of versions) expect(v).toBe(pins.android.gradlePlugin);
  });
  it('iOS deployment target, minSdk floor, peer range and Node range', () => {
    expect(row('iOS deployment target |')).toContain(`| ${pins.ios.deploymentTarget} |`);
    expect(readme).toContain(`Deployment target ${pins.ios.deploymentTarget}:`);
    expect(row('Android `minSdk` |')).toContain(`floor is ${pins.android.minSdkFloor};`);
    expect(row('`@capacitor/core` (peer)')).toContain(`| ${pins.hosts.capacitorCore} (`);
    expect(row('Node |')).toContain(`| ${pins.hosts.node} (`);
    const pkg = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
    expect(pkg.peerDependencies['@capacitor/core']).toBe(pins.hosts.capacitorCore);
    expect(pkg.engines.node).toBe(pins.hosts.node);
  });
  it('the Gradle plugin minimums it states are the ones the setup command enforces', () => {
    const pinsFile = readFileSync(join(plugin, 'setup/pins.mjs'), 'utf8');
    expect(pinsFile).toMatch(/MIN_AGP\s*=\s*\[\s*8,\s*6,\s*0\s*\]/);
    expect(pinsFile).toMatch(/MIN_GRADLE\s*=\s*\[\s*8,\s*7,\s*0\s*\]/);
    expect(readme).toContain('AGP 8.6.0 or later and Gradle 8.7 or later');
    expect(readme).toContain('older than 8.6.0');
  });
  it('the Node version CI runs, the Capacitor 6 minSdk and the Capacitor 6 template target', () => {
    const ci = readFileSync(join(repo, '.github/workflows/next-ci.yml'), 'utf8');
    const nodes = new Set([...ci.matchAll(/node-version:\s*"([^"]+)"/g)].map((m) => m[1]));
    expect([...nodes]).toEqual(['22.12']);
    expect(row('Node |')).toContain('CI runs Node 22.12');
    const gradle = readFileSync(join(plugin, 'android/build.gradle'), 'utf8');
    expect(gradle).toMatch(/Capacitor 6 raises it to 22/);
    expect(gradle).toMatch(/minSdkVersion[^\n]*: 22\b/);
    expect(row('Android `minSdk` |')).toContain('Capacitor 6 raises it to 22');
    const pbx = readFileSync(join(root, 'tests/fixtures/capacitor-projects/capacitor6/ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
    expect([...new Set([...pbx.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([0-9.]+);/g)].map((m) => m[1]))]).toEqual(['13.0']);
    expect(readme).toContain('Capacitor 6 template defaults to 13.0');
  });
  it('the install section: SDK zip version, swift-pm range, Node for the workspace, package state and tarball name', () => {
    const pod = readFileSync(join(plugin, 'BugseeCapacitor.podspec'), 'utf8');
    expect(pod).toContain(`Bugsee-${pins.ios.sdk}.zip`);
    expect(readme).toContain(`xcframework zip for ${pins.ios.sdk}`);
    expect(readFileSync(join(plugin, 'Package.swift'), 'utf8')).toContain('"6.0.0"..<"9.0.0"');
    expect(readme).toContain('(6.0.0 up to, not including, 9.0.0)');
    const workspaceNode = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines.node as string;
    expect(workspaceNode).toBe('>=22.12.0');
    expect(readme).toContain('Node 22.12 or later');
    const pkg = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
    expect(pkg.private).toBe(true);
    expect(readme).toContain('`"private": true`');
    expect(readme).toContain(`version \`${pkg.version}\``);
    expect(readme.match(/bugsee-capacitor-([0-9.]+)\.tgz/g)).toEqual([`bugsee-capacitor-${pkg.version}.tgz`, `bugsee-capacitor-${pkg.version}.tgz`]);
    expect(readFileSync(join(repo, 'version.txt'), 'utf8')).toContain('ANDROID_GRADLE_PLUGIN_VERSION');
  });
});

describe('README.md API overview and links', () => {
  it('every Bugsee.<name>( in the overview is a function of the facade', () => {
    const block = /### API at a glance[\s\S]*?```ts\n([\s\S]*?)```/.exec(readme)?.[1];
    expect(block).toBeTruthy();
    const names = new Set([...block!.matchAll(/Bugsee\.([A-Za-z]+)\(/g)].map((m) => m[1]!));
    expect(names.size).toBeGreaterThan(40);
    for (const n of names) expect(typeof (Bugsee as unknown as Record<string, unknown>)[n], n).toBe('function');
  });
  it('every Bugsee function is in the overview', () => {
    const block = /### API at a glance[\s\S]*?```ts\n([\s\S]*?)```/.exec(readme)![1]!;
    const listed = new Set([...block.matchAll(/Bugsee\.([A-Za-z]+)\(/g)].map((m) => m[1]!));
    const functions = Object.keys(Bugsee).filter((k) => typeof (Bugsee as unknown as Record<string, unknown>)[k] === 'function');
    expect(functions.filter((f) => !listed.has(f))).toEqual([]);
  });
  it('the docs and notes that point at the README: relative links resolve and the README has the Install heading they name', () => {
    expect(readme).toMatch(/^## Install$/m);
    for (const f of ['example/README.md', 'MIGRATION_PLAN.md', 'next/docs/ios-dsym-upload.md', 'next/docs/ios-build-registration.md', 'next/docs/android-gradle-plugin.md']) {
      const text = readFileSync(join(repo, f), 'utf8');
      for (const m of text.matchAll(/\]\((?!https?:|#)([^)#\s]+)/g)) expect(exists(relative(repo, resolve(dirname(join(repo, f)), m[1]!)).split(sep).join('/')), `${f}: ${m[1]}`).toBe(true);
    }
    for (const f of ['next/docs/ios-dsym-upload.md', 'next/docs/ios-build-registration.md', 'next/docs/android-gradle-plugin.md'])
      expect(readFileSync(join(repo, f), 'utf8')).toContain('"Install" in the [README](../../README.md)');
  });
  it('every relative link and code-formatted next/ path exists', () => {
    const links = [...readme.matchAll(/\]\((?!https?:|#)([^)#\s]+)/g)].map((m) => m[1]!);
    expect(links.length).toBeGreaterThan(10);
    for (const l of links) expect(exists(l), l).toBe(true);
    for (const m of readme.matchAll(/`(next\/[A-Za-z0-9_./-]+)`/g)) expect(exists(m[1]!), m[1]).toBe(true);
  });
});
