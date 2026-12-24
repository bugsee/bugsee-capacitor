// The wrapper names a few option keys by hand (everything else is generated from the manifests). This checks those hand-written names, and the
// defaults the wrapper's code and docs state, against the published option manifests of the pinned SDK versions (the committed copies under
// tools/options/fixtures). Offline: nothing is fetched. A missing copy is a failure, never a skip.
//
// Per the manifest contract: keys and types are strict per platform; defaults are compared against the manifest of the platform the statement is
// about, and a difference between the two platforms is information (`defaultDivergences()` in the option registry lists it), not a failure.
//
// Scope: the production sources of packages/plugin (the TypeScript facade, the Android plugin, the iOS plugin) minus the generated tables. A key is
// found when it is written in full (`com.bugsee.option.x.y`, in code or in a comment) or built from the option prefix with a literal suffix
// (`KEY_PREFIX + "x.y"`); the internal debug-endpoint key is found by its `$$` marker. A suffix named alone in a comment is not a key and is not
// scanned. The Playground and the docs prose are outside the scan (the docs' default statements are checked below).
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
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

const ROOTS = { src: 'src', android: 'android/src/main', ios: 'ios/Sources' } as const;

/** Production sources that may name an option key by hand: the facade, the Android plugin and the iOS plugin, minus the generated tables. */
function handWrittenSources(): string[] {
  const filter: Record<keyof typeof ROOTS, (f: string) => boolean> = {
    src: (f) => f.endsWith('.ts') && !f.includes(join('src', 'privacy', 'generated')),
    android: (f) => f.endsWith('.java') && !f.endsWith('GeneratedOptions.java'),
    ios: (f) => f.endsWith('.swift') && !f.endsWith('GeneratedOptions.swift'),
  };
  const files: string[] = [];
  for (const [name, dir] of Object.entries(ROOTS) as Array<[keyof typeof ROOTS, string]>) {
    const found = walk(join(plugin, dir)).filter(filter[name]);
    if (found.length < 10) throw new Error(`only ${found.length} sources under ${dir}: the scan root moved`); // a vacuous scan must not pass
    files.push(...found);
  }
  return files;
}

/** The platforms a source file runs on: the facade runs on both. */
function platformsOf(file: string): Platform[] {
  const rel = relative(plugin, file);
  if (rel.startsWith(`android${sep}`)) return ['android'];
  if (rel.startsWith(`ios${sep}`)) return ['ios'];
  return ['android', 'ios'];
}

/** Every full option key named in `text` (code or comment), and every key built from the option prefix with a literal suffix. A key ends at its last letter, digit or underscore. */
function namedKeys(text: string): string[] {
  const full = [...text.matchAll(/com\.bugsee\.option\.[a-z][a-z0-9_]*(?:[.-][a-z0-9_]+)*/g)].map((m) => m[0]);
  const built = [...text.matchAll(/\b(?:KEY_PREFIX|optionPrefix|OPTION_PREFIX)\s*\+\s*(["'`])([a-z][a-z0-9_]*(?:[.-][a-z0-9_]+)*)\1/g)].map((m) => PREFIX + (m[2] as string));
  return [...full, ...built];
}

/** Internal (`$$`) key suffixes written by hand: `"$$ENDPOINT"` or `HIDDEN_MARKER + "ENDPOINT"`. */
function internalSuffixes(text: string): string[] {
  return [...text.matchAll(/(?:"\$\$|HIDDEN_MARKER\s*\+\s*")([A-Z][A-Za-z_]*)"/g)].map((m) => m[1] as string);
}

/** The keys the wrapper names by hand, with what it relies on: the platforms it emits or reads them on and the option's type. */
const HAND_WRITTEN: Record<string, { platforms: Platform[]; type: string }> = {
  [`${PREFIX}capture.crash-signals`]: { platforms: ['android', 'ios'], type: 'int' },
  [`${PREFIX}capture.logs`]: { platforms: ['android', 'ios'], type: 'boolean' },
  [`${PREFIX}capture.logs.level`]: { platforms: ['android', 'ios'], type: 'enum' },
  [`${PREFIX}config.report-handler-callback-timeout`]: { platforms: ['android'], type: 'int' },
  [`${PREFIX}detect.crash`]: { platforms: ['android', 'ios'], type: 'boolean' },
};

/** Internal options the wrapper sets by hand (the debug endpoint override), by suffix after `$$`: the platforms and the type it relies on. */
const INTERNAL_HAND_WRITTEN: Record<string, { platforms: Platform[]; type: string }> = {
  ENDPOINT: { platforms: ['android', 'ios'], type: 'string' },
};

describe('option keys the wrapper names by hand exist in the manifest of the platform they are used on', () => {
  const found = new Map<string, { files: string[]; platforms: Set<Platform> }>();
  const internal = new Map<string, Set<Platform>>();
  for (const file of handWrittenSources()) {
    const text = readFileSync(file, 'utf8');
    for (const key of namedKeys(text)) {
      const e = found.get(key) ?? { files: [], platforms: new Set<Platform>() };
      e.files.push(relative(root, file));
      for (const p of platformsOf(file)) e.platforms.add(p);
      found.set(key, e);
    }
    for (const suffix of internalSuffixes(text)) {
      const set = internal.get(suffix) ?? new Set<Platform>();
      for (const p of platformsOf(file)) set.add(p);
      internal.set(suffix, set);
    }
  }

  it('the scan finds every declared key', () => expect([...found.keys()].sort()).toEqual(Object.keys(HAND_WRITTEN).sort()));

  it('every key found in the production sources is declared in HAND_WRITTEN (a new hand-written key needs its platforms and type here)', () => {
    expect([...found.keys()].filter((k) => !(k in HAND_WRITTEN)).sort()).toEqual([]);
  });

  it('every declared key is still named in the sources (a stale entry is removed)', () => {
    expect(Object.keys(HAND_WRITTEN).filter((k) => !found.has(k)).sort()).toEqual([]);
  });

  it('a key is only used on platforms its declaration lists (a key in an Android file is Android only, a key in the facade is both)', () => {
    for (const [key, where] of found) {
      const declared = HAND_WRITTEN[key]?.platforms ?? [];
      expect([...where.platforms].filter((p) => !declared.includes(p)), `${key} in ${where.files.join(', ')}`).toEqual([]);
    }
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

  it('the only internal ($$) keys named by hand are the declared ones, used on the declared platforms', () => {
    expect([...internal.keys()].sort()).toEqual(Object.keys(INTERNAL_HAND_WRITTEN).sort());
    for (const [suffix, platforms] of internal) {
      expect([...platforms].filter((p) => !INTERNAL_HAND_WRITTEN[suffix]!.platforms.includes(p)), suffix).toEqual([]);
    }
  });

  for (const [suffix, expected] of Object.entries(INTERNAL_HAND_WRITTEN)) {
    for (const platform of expected.platforms) {
      it(`${PREFIX}$$${suffix} is a hidden ${expected.type} option on ${platform} ${pins[platform].sdk} (the wrapper may set it; customers may not)`, () => {
        const entry = manifests[platform].get(`${PREFIX}$$${suffix}`);
        expect(entry, 'listed in the manifest').toBeDefined();
        expect(entry!.hidden).toBe(true);
        expect(entry!.type).toBe(expected.type);
      });
    }
  }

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

  it('log level: the facade starts at, and falls back to, the manifest default on both platforms', () => {
    const source = 'packages/plugin/src/bugsee.ts';
    const start = claim(source, /let consoleMaxLevelValue: number = LOG_LEVEL\.(\w+);/);
    const fallback = claim(source, /function consoleMaxLevel\([^)]*\): number \{[\s\S]*?\n  return LOG_LEVEL\.(\w+);\n\}/);
    for (const p of PLATFORMS) {
      expect(def(p, 'capture.logs.level'), p).toBe(start);
      expect(def(p, 'capture.logs.level'), p).toBe(fallback);
    }
  });

  it('the documented defaults of the crash-signals mask and the log level are the manifest defaults', () => {
    const mask = Number(claim('packages/plugin/src/bugsee.ts', /each native SDK applies its own default mask \((\d+) on both platforms at the pinned versions\)/));
    const level = claim('packages/plugin/src/bugsee.ts', /`capture\.logs\.level`: [^)]*?default (\w+) = all\)/);
    const levelDoc = claim('docs/bridge-contract.md', /`captureLogsLevel` \(the lowest severity the SDK's log capture keeps; default (\w+)\)/);
    for (const p of PLATFORMS) {
      expect(def(p, 'capture.crash-signals'), p).toBe(mask);
      expect(def(p, 'capture.logs.level'), p).toBe(level);
      expect(def(p, 'capture.logs.level'), p).toBe(levelDoc);
    }
  });

  it('an option the facade reads with `!== false` (unset means on) is on by default on both platforms', () => {
    const source = text('packages/plugin/src/bugsee.ts');
    for (const suffix of ['detect.crash', 'capture.logs']) {
      expect(source, suffix).toContain(`['${PREFIX}${suffix}'] !== false`);
      for (const p of PLATFORMS) expect(def(p, suffix), `${p} ${suffix}`).toBe(true);
    }
  });
});
