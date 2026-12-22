// The committed option tables (options.json, enums.json, data.ts, launch-options.ts, GeneratedOptions.java, GeneratedOptions.swift) are exactly what the generator produces from the
// committed copies of the published option manifests, and those copies are the versions versions.json pins. Offline: nothing is fetched.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { optionsData } from '../packages/plugin/src/privacy/generated/data';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
// @ts-expect-error plain ES module without declarations
import { FIXTURES, NEXT, generate, loadManifest } from '../tools/options/generate.mjs';

const pins = JSON.parse(readFileSync(join(resolve(__dirname, '..'), 'versions.json'), 'utf8')) as {
  android: { sdk: string };
  ios: { sdk: string };
};

describe('option tables are generated from the published manifests', () => {
  const fresh = generate() as Record<string, string>;
  it('generates the six tables', () => expect(Object.keys(fresh)).toHaveLength(6));
  for (const [path, text] of Object.entries(fresh)) {
    it(`${relative(NEXT as string, path)} equals a fresh generation (run node tools/options/generate.mjs)`, () => {
      expect(readFileSync(path, 'utf8') === text).toBe(true);
    });
  }
});

describe('manifest fixtures', () => {
  it('are exactly the versions pinned in versions.json, one per platform', () => {
    expect(readdirSync(join(FIXTURES as string, 'android'))).toEqual([`${pins.android.sdk}.json`]);
    expect(readdirSync(join(FIXTURES as string, 'ios'))).toEqual([`${pins.ios.sdk}.json`]);
  });
  it('carry the pinned SDK version and platform', () => {
    expect(loadManifest('android', pins.android.sdk)).toMatchObject({ sdk: 'android', sdkVersion: pins.android.sdk });
    expect(loadManifest('ios', pins.ios.sdk)).toMatchObject({ sdk: 'ios', sdkVersion: pins.ios.sdk });
  });
  it('match the SHA-256 recorded in checksums.json, which lists nothing else', () => {
    const sums = JSON.parse(readFileSync(join(FIXTURES as string, 'checksums.json'), 'utf8')) as Record<string, string>;
    expect(Object.keys(sums).sort()).toEqual([`android/${pins.android.sdk}.json`, `ios/${pins.ios.sdk}.json`]);
    for (const [rel, sum] of Object.entries(sums)) {
      expect(createHash('sha256').update(readFileSync(join(FIXTURES as string, rel))).digest('hex'), rel).toBe(sum);
    }
  });
  it('the tables record the pinned versions', () => {
    const o = JSON.parse(readFileSync(join(NEXT as string, 'packages/plugin/src/privacy/generated/options.json'), 'utf8')) as {
      sdkVersions: unknown;
    };
    expect(o.sdkVersions).toEqual({ android: pins.android.sdk, ios: pins.ios.sdk });
  });
});

describe('the generator refuses what it cannot vouch for', () => {
  it('a manifest that is not committed for the version fails', () => {
    expect(() => loadManifest('android', '0.0.0')).toThrow(/no committed manifest fixture/);
  });
});

describe('enum option names are unambiguous (A42 reads a number back to its first constant)', () => {
  it('no enum option has two constants with one value', () => {
    for (const platform of ['android', 'ios'] as const) {
      for (const o of optionsData[platform].options) {
        if (o.type !== 'enum' || !o.enum) continue;
        const values = Object.values(o.enum.values);
        expect(new Set(values).size, `${platform} ${o.key}`).toBe(values.length);
      }
    }
  });
});
