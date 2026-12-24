// The wrapper names a few option keys by hand (everything else is generated from the manifests). This checks those hand-written names, and the
// defaults the wrapper's code and docs state, against the published option manifests of the pinned SDK versions (the committed copies under
// tools/options/fixtures). Offline: nothing is fetched. A missing copy is a failure, never a skip.
//
// Per the manifest contract: keys and types are strict per platform; defaults are compared against the manifest of the platform the statement is
// about, and a difference between the two platforms is information (listed by `defaultDivergences()`), not a failure.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { LOG_LEVEL } from '../packages/plugin/src/core/index';
// @ts-expect-error plain ES module without declarations
import { loadManifest } from '../tools/options/generate.mjs';

type Platform = 'android' | 'ios';
interface ManifestOption {
  key: string;
  type: string;
  default: unknown;
  hidden: boolean;
  enum?: { name: string; values: Record<string, unknown> };
}

const root = resolve(__dirname, '..');
const plugin = join(root, 'packages/plugin');
const pins = JSON.parse(readFileSync(join(root, 'versions.json'), 'utf8')) as { android: { sdk: string }; ios: { sdk: string } };
const PLATFORMS: Platform[] = ['android', 'ios'];
const manifest = (p: Platform): Map<string, ManifestOption> =>
  new Map(((loadManifest(p, pins[p].sdk) as { options: ManifestOption[] }).options).map((o) => [o.key, o]));
const manifests: Record<Platform, Map<string, ManifestOption>> = { android: manifest('android'), ios: manifest('ios') };
const PREFIX = 'com.bugsee.option.';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Production sources that may name an option key by hand: the facade, the Android plugin and the iOS plugin, minus the generated tables. */
function handWrittenSources(): string[] {
  const files = [
    ...walk(join(plugin, 'src')).filter((f) => f.endsWith('.ts') && !f.includes(`${join('src', 'privacy', 'generated')}`)),
    ...walk(join(plugin, 'android/src/main')).filter((f) => f.endsWith('.java') && !f.endsWith('GeneratedOptions.java')),
    ...walk(join(plugin, 'ios/Sources')).filter((f) => f.endsWith('.swift') && !f.endsWith('GeneratedOptions.swift')),
  ];
  expect(files.length, 'sources found').toBeGreaterThan(40);
  return files;
}

/** Every full option key named in `text` (code or comment). The key ends at the last letter, digit or underscore, so trailing punctuation is not part of it. */
function namedKeys(text: string): string[] {
  return [...text.matchAll(/com\.bugsee\.option\.[a-z][a-z0-9_]*(?:[.-][a-z0-9_]+)*/g)].map((m) => m[0]);
}

/** The keys the wrapper names by hand, with what it relies on: the platforms it emits or reads them on and the option's type. */
const HAND_WRITTEN: Record<string, { platforms: Platform[]; type: string }> = {
  [`${PREFIX}capture.crash-signals`]: { platforms: ['android', 'ios'], type: 'int' },
  [`${PREFIX}capture.logs`]: { platforms: ['android', 'ios'], type: 'boolean' },
  [`${PREFIX}capture.logs.level`]: { platforms: ['android', 'ios'], type: 'enum' },
  [`${PREFIX}config.report-handler-callback-timeout`]: { platforms: ['android'], type: 'int' },
  [`${PREFIX}detect.crash`]: { platforms: ['android', 'ios'], type: 'boolean' },
};

describe('option keys the wrapper names by hand exist in the manifest of the platform they are used on', () => {
  const found = new Map<string, string[]>();
  for (const file of handWrittenSources()) {
    for (const key of namedKeys(readFileSync(file, 'utf8'))) found.set(key, [...(found.get(key) ?? []), relative(root, file)]);
  }

  it('the scan finds the keys (so an empty scan cannot pass)', () => expect(found.size).toBeGreaterThanOrEqual(4));

  it('every key found in the production sources is declared in HAND_WRITTEN (a new hand-written key needs a platform and a type here)', () => {
    expect([...found.keys()].filter((k) => !(k in HAND_WRITTEN)).sort()).toEqual([]);
  });

  it('every declared key is still named in the sources (a stale entry is removed)', () => {
    expect(Object.keys(HAND_WRITTEN).filter((k) => !found.has(k)).sort()).toEqual([]);
  });

  for (const [key, expected] of Object.entries(HAND_WRITTEN)) {
    for (const platform of expected.platforms) {
      it(`${key} is a public ${expected.type} option on ${platform} ${pins[platform].sdk}`, () => {
        const entry = manifests[platform].get(key);
        expect(entry, 'listed in the manifest').toBeDefined();
        expect(entry!.hidden, 'public').toBe(false);
        expect(entry!.type).toBe(expected.type);
      });
    }
  }

  it('no hand-written key is an internal option', () => {
    expect([...found.keys()].filter((k) => k.includes('$$'))).toEqual([]);
  });

  it('the wrapper log levels are the manifest enum values on both platforms (the facade compares them as numbers)', () => {
    for (const platform of PLATFORMS) {
      const e = manifests[platform].get(`${PREFIX}capture.logs.level`)?.enum;
      expect(e, platform).toBeDefined();
      expect(e!.values, platform).toEqual(LOG_LEVEL);
    }
  });
});

describe('defaults the wrapper states agree with the manifest of the platform they are about', () => {
  const def = (p: Platform, suffix: string): unknown => {
    const e = manifests[p].get(PREFIX + suffix);
    if (!e) throw new Error(`${p} manifest has no ${suffix}`);
    return e.default;
  };
  const text = (p: string): string => readFileSync(join(root, p), 'utf8');
  const claim = (file: string, re: RegExp): string => {
    const m = re.exec(text(file));
    if (!m || m[1] === undefined) throw new Error(`statement not found in ${file}: ${re.source}`);
    return m[1];
  };

  it('crash-signals: the docs say 128, the default of both SDKs', () => {
    const said = Number(claim('docs/bridge-contract.md', /both published option manifests list (\d+) as the default/));
    const said2 = Number(claim('docs/design.md', /applies its own default \((\d+) at the pinned versions/));
    for (const p of PLATFORMS) {
      expect(def(p, 'capture.crash-signals'), p).toBe(said);
      expect(def(p, 'capture.crash-signals'), p).toBe(said2);
    }
  });

  it('report handler timeout: the docs say 30 s, the Android default (iOS has no such option)', () => {
    const said = Number(claim('docs/bridge-contract.md', /`config\.report-handler-callback-timeout` seconds \(Android option, default (\d+)/));
    expect(def('android', 'config.report-handler-callback-timeout')).toBe(said);
    expect(manifests.ios.has(`${PREFIX}config.report-handler-callback-timeout`)).toBe(false);
  });

  it('log level: the facade starts at the manifest default on both platforms', () => {
    const name = claim('packages/plugin/src/bugsee.ts', /let consoleMaxLevelValue: number = LOG_LEVEL\.(\w+);/);
    for (const p of PLATFORMS) expect(def(p, 'capture.logs.level'), p).toBe(name);
  });

  it('an option the facade reads with `!== false` (unset means on) is on by default on both platforms', () => {
    const source = text('packages/plugin/src/bugsee.ts');
    for (const suffix of ['detect.crash', 'capture.logs']) {
      expect(source, suffix).toContain(`['${PREFIX}${suffix}'] !== false`);
      for (const p of PLATFORMS) expect(def(p, suffix), `${p} ${suffix}`).toBe(true);
    }
  });

  it('native network capture is on by default on both platforms (the typed option documents the manifest default)', () => {
    for (const p of PLATFORMS) expect(def(p, 'capture.network'), p).toBe(true);
    expect(text('packages/plugin/src/privacy/generated/launch-options.ts')).toContain('/** Option `com.bugsee.option.capture.network`. Default: true. */');
  });
});
