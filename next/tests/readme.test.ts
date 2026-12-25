// Drift guard for the root README.md: the versions it states equal versions.json and the pinned build files, every `Bugsee.<name>(` of its
// API overview exists on the facade, and every relative link points at a file that exists.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Bugsee } from 'bugsee-capacitor';

const root = resolve(__dirname, '..');
const repo = resolve(root, '..');
const pins = JSON.parse(readFileSync(join(root, 'versions.json'), 'utf8'));
const plugin = join(root, 'packages/plugin');
const readme = readFileSync(join(repo, 'README.md'), 'utf8');
const row = (label: string): string => {
  const line = readme.split('\n').find((l) => l.startsWith('| ') && l.includes(label));
  if (!line) throw new Error(`README table row not found: ${label}`);
  return line;
};

describe('README.md matches the pinned files', () => {
  it('iOS SDK and SPM tag', () => {
    const r = row('Bugsee iOS SDK');
    expect(r).toContain(`| ${pins.ios.sdk} (`);
    expect(r).toContain(pins.ios.spmUrl);
    expect(r).toContain(`tag ${pins.ios.spmTag}`);
    expect(readme).toContain(`exact: "${pins.ios.spmTag}"`);
    expect(readFileSync(join(plugin, 'Package.swift'), 'utf8')).toContain(`exact: "${pins.ios.spmTag}"`);
  });
  it('Android SDK and NDK artifact, as declared in android/build.gradle', () => {
    const gradle = readFileSync(join(plugin, 'android/build.gradle'), 'utf8');
    expect(row('Bugsee Android SDK')).toMatch(new RegExp(`\\| ${pins.android.sdk.replace(/\./g, '\\.')} \\*?\\|?$`));
    expect(pins.android.ndk).toBe(pins.android.sdk);
    expect(gradle).toContain(`"com.bugsee:bugsee-android:${pins.android.sdk}"`);
    expect(gradle).toContain(`"com.bugsee:bugsee-android-ndk:${pins.android.ndk}"`);
    expect(readme).toContain(`both ${pins.android.sdk}`);
  });
  it('Gradle plugin, in the table and wherever the text names it', () => {
    expect(row('Gradle plugin')).toContain(`| ${pins.android.gradlePlugin} |`);
    expect([...readme.matchAll(/com\.bugsee\.android\.gradle`? ([0-9]+\.[0-9]+\.[0-9]+[^\s,)]*)/g)].map((m) => m[1])).toEqual([pins.android.gradlePlugin]);
  });
  it('iOS deployment target, minSdk floor, peer range and Node range', () => {
    expect(row('iOS deployment target')).toContain(`| ${pins.ios.deploymentTarget} |`);
    expect(readme).toContain(`Deployment target ${pins.ios.deploymentTarget}:`);
    expect(row('Android `minSdk`')).toContain(`floor is ${pins.android.minSdkFloor};`);
    expect(row('@capacitor/core')).toContain(`| ${pins.hosts.capacitorCore} |`);
    expect(row('Node')).toContain(`| ${pins.hosts.node} |`);
    const pkg = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
    expect(pkg.peerDependencies['@capacitor/core']).toBe(pins.hosts.capacitorCore);
    expect(pkg.engines.node).toBe(pins.hosts.node);
  });
  it('the Gradle plugin minimums it states are the ones the setup command enforces', () => {
    const pinsFile = readFileSync(join(plugin, 'setup/pins.mjs'), 'utf8');
    expect(pinsFile).toContain('MIN_AGP = [8, 6, 0]');
    expect(pinsFile).toContain('MIN_GRADLE = [8, 7, 0]');
    expect(readme).toContain('8.6.0 or later and Gradle 8.7 or later');
  });
  it('the legacy package it points to is the root one and is not published by this package', () => {
    expect(existsSync(join(repo, 'version.txt'))).toBe(true);
    expect(JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8')).private).toBe(true);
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
  it('every relative link and code-formatted next/ path exists', () => {
    const links = [...readme.matchAll(/\]\((?!https?:|#)([^)#\s]+)/g)].map((m) => m[1]!);
    expect(links.length).toBeGreaterThan(10);
    for (const l of links) expect(existsSync(resolve(dirname(join(repo, 'README.md')), l)), l).toBe(true);
    for (const m of readme.matchAll(/`(next\/[A-Za-z0-9_./-]+)`/g)) expect(existsSync(join(repo, m[1]!)), m[1]).toBe(true);
  });
});
