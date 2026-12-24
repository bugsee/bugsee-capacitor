// The wrapper names a few option keys by hand (everything else is generated from the manifests). This checks those hand-written names, and the
// defaults the wrapper's code and docs state, against the published option manifests of the pinned SDK versions (the committed copies under
// tools/options/fixtures). Offline: nothing is fetched. A missing copy is a failure, never a skip.
//
// Per the manifest contract: keys and types are strict per platform; defaults are compared against the manifest of the platform the statement is
// about, and a difference between the two platforms is information (`defaultDivergences()` in the option registry lists it), not a failure.
//
// Scope: the production sources of packages/plugin (the TypeScript facade, the Android plugin, the iOS plugin and the customer-facing setup, bin and scripts)
// minus the generated tables. A key is found when it is written in full (`com.bugsee.option.x.y`, in code or in a comment), built from the option prefix with
// a literal suffix (`KEY_PREFIX + "x.y"`), interpolated with the prefix, or named through an SDK constant listed in SDK_CONSTANTS; the internal debug-endpoint key is found by its `$$` marker. A suffix named alone in a comment, or a wildcard such as `capture.webview.*`, is not a key and is not
// scanned. The Playground and the docs prose are outside the scan (the docs' default statements are checked below).
import { describe, expect, it } from 'vitest';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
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
  deprecated?: unknown;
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
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Scan roots with the fewest files each must hold (a vacuous scan must not pass). The customer-facing CLI and scripts are scanned as well. */
const ROOTS: Record<string, number> = { src: 10, 'android/src/main': 10, 'ios/Sources': 10, setup: 3, bin: 1, scripts: 1 };

/** Every file of the production sources that may name an option key by hand (any extension): the facade, the Android plugin, the iOS plugin and the setup, bin and scripts, minus the generated tables. */
function handWrittenSources(): string[] {
  const generated = (f: string): boolean => f.includes(join('src', 'privacy', 'generated')) || /GeneratedOptions\.(java|swift)$/.test(f);
  const files: string[] = [];
  for (const [dir, least] of Object.entries(ROOTS)) {
    const found = walk(join(plugin, dir)).filter((f) => !generated(f));
    if (found.length < least) throw new Error(`only ${found.length} files under ${dir}: the scan root moved`);
    files.push(...found);
  }
  return files;
}

/** The text without comments (`//` to the end of the line, and block comments), so a key mentioned in a comment does not count as used by the code. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'\\])\/\/[^\n]*/g, '$1');
}

/** The platforms a source file runs on: the facade runs on both. */
function platformsOf(file: string): Platform[] {
  const rel = relative(plugin, file);
  if (rel.startsWith(`android${sep}`)) return ['android'];
  if (rel.startsWith(`ios${sep}`)) return ['ios'];
  return ['android', 'ios'];
}

const PREFIX_NAMES = '(?:KEY_PREFIX|optionPrefix|OPTION_PREFIX)';
const SUFFIX = '[A-Za-z][A-Za-z0-9_]*(?:[.-][A-Za-z0-9_]+)*';

/**
 * The iOS SDK's own constants for option keys, by the suffix of the key each names. The plugin reads the key through the constant, so the
 * constant is a hand-written name of that key. A constant not listed here fails the scan: add it with its suffix.
 */
const SDK_CONSTANTS: Record<string, string> = {
  BugseeOptionReportingDefaultBugPriority: 'reporting.defaults.bug-priority',
};

/**
 * Every option key named in `text`: written in full (code or comment), built from the option prefix with a literal suffix (`PREFIX + "x.y"`,
 * `${PREFIX}x.y`, `\(optionPrefix)x.y`), or named through an SDK constant. A key ends at its last letter, digit or underscore.
 */
function namedKeys(text: string): string[] {
  const full = [...text.matchAll(new RegExp(`com\\.bugsee\\.option\\.${SUFFIX}(?![A-Za-z0-9_]|[.-][A-Za-z0-9_]|\\.\\*)`, 'g'))].map((m) => m[0]);
  const joined = [...text.matchAll(new RegExp(`\\b${PREFIX_NAMES}\\s*\\+\\s*(["'\`])(${SUFFIX})\\1`, 'g'))].map((m) => PREFIX + (m[2] as string));
  const interpolated = [...text.matchAll(new RegExp(`(?:\\$\\{(?:\\w+\\.)?${PREFIX_NAMES}\\}|\\\\\\((?:\\w+\\.)?${PREFIX_NAMES}\\))(${SUFFIX})`, 'g'))].map((m) => PREFIX + (m[1] as string));
  const constants = [...text.matchAll(/\bBugseeOption[A-Z]\w*\b|\bBugsee\w+Key\b/g)].map((m) => {
    const suffix = SDK_CONSTANTS[m[0]];
    if (suffix === undefined) throw new Error(`SDK option constant ${m[0]} is not in SDK_CONSTANTS`);
    return PREFIX + suffix;
  });
  // An Android SDK option constant (`Bugsee.Option.X`, `Options.X`) would name a key invisibly: none is used today, so any use must be added to the scan.
  const androidConstants = [...text.matchAll(/\b(?:Bugsee\.Option|Options|NdkOptions)\.[A-Z]\w*\b|import com\.bugsee\.library\.contracts\.options\.(?:Options|NdkOptions|LeakOptions);/g)].map((m) => m[0]);
  if (androidConstants.length > 0) throw new Error(`Android SDK option constant ${androidConstants[0]}: map it to its key in the scan first`);
  return [...full, ...joined, ...interpolated, ...constants];
}

/** Internal (`$$`) key suffixes written by hand: `"$$ENDPOINT"` or `HIDDEN_MARKER + "ENDPOINT"`. */
function internalSuffixes(text: string): string[] {
  return [...text.matchAll(/(?:["']\$\$|HIDDEN_MARKER\s*\+\s*["'])([A-Z][A-Za-z_]*)["']/g)].map((m) => m[1] as string);
}

/**
 * Keys the scan cannot read: the option prefix joined or interpolated with something that is not a literal suffix. The registry's own
 * `OPTION_PREFIX + suffix` lookup (that file only) is skipped: it returns only a key its generated tables hold. The type
 * `com.bugsee.option.${string}` of the facade is a template type, not a key.
 */
function unreadableJoins(text: string, file: string): string[] {
  const found = [
    ...text.matchAll(new RegExp(`\\b${PREFIX_NAMES}\\s*\\+\\s*(?!["'\`]|(?:\\w+\\.)?HIDDEN_MARKER\\s*\\+\\s*["'])\\S+`, 'g')),
    ...text.matchAll(/com\.bugsee\.option\.["'`]?\s*\+\s*\S+/g),
    ...text.matchAll(/com\.bugsee\.option\.[^"'`\s]*["'`]\s*\+[^\n]*/g),
    ...text.matchAll(new RegExp(`\\b${PREFIX_NAMES}\\s*\\+\\s*(?:(?:\\w+\\.)?HIDDEN_MARKER\\s*\\+\\s*)?(["'\`])[^"'\`\\n]*\\1\\s*\\+[^\\n]*`, 'g')),
    ...text.matchAll(/com\.bugsee\.option\.(?:\$\{(?!string\})|\\\()[^\n]*/g),
    // A literal-suffix interpolation closed and then concatenated with a variable: `${PREFIX}capture.logs` + suffix.
    ...text.matchAll(new RegExp(`(?:\\$\\{(?:\\w+\\.)?${PREFIX_NAMES}\\}|\\\\\\((?:\\w+\\.)?${PREFIX_NAMES}\\))${SUFFIX}[.-]?["'\`]\\s*\\+[^\\n]*`, 'g')),
    // A variable after a literal suffix: `${PREFIX}capture.logs${suffix}`, `\(optionPrefix)capture.logs\(suffix)`.
    ...text.matchAll(new RegExp(`(?:\\$\\{(?:\\w+\\.)?${PREFIX_NAMES}\\}|\\\\\\((?:\\w+\\.)?${PREFIX_NAMES}\\))${SUFFIX}[.-]?(?:\\$\\{|\\\\\\()[^\\n]*`, 'g')),
    ...text.matchAll(new RegExp(`(?:\\$\\{|\\\\\\()(?:\\w+\\.)?${PREFIX_NAMES}\\}?\\)?(?:\\$\\{|\\\\\\()[^\\n]*`, 'g')),
  ].map((m) => m[0]);
  return file.endsWith(join('src', 'privacy', 'options-registry.ts')) ? found.filter((j) => j !== 'OPTION_PREFIX + suffix;' || !text.includes('const key = OPTION_PREFIX + suffix;')) : found;
}

/** The keys the wrapper names by hand, with what it relies on: the platforms it emits or reads them on and the option's type. */
const HAND_WRITTEN: Record<string, { platforms: Platform[]; type: string }> = {
  // Named in code by the iOS plugin only; the typed name on both platforms comes from the generated tables.
  [`${PREFIX}capture.crash-signals`]: { platforms: ['ios'], type: 'int' },
  [`${PREFIX}capture.logs`]: { platforms: ['android', 'ios'], type: 'boolean' },
  [`${PREFIX}capture.logs.level`]: { platforms: ['android', 'ios'], type: 'enum' },
  [`${PREFIX}config.report-handler-callback-timeout`]: { platforms: ['android'], type: 'int' },
  [`${PREFIX}detect.crash`]: { platforms: ['android', 'ios'], type: 'boolean' },
  [`${PREFIX}reporting.defaults.bug-priority`]: { platforms: ['ios'], type: 'enum' },
  // Wrapper-only WebView capture keys (contract A53), named by the facade on both platforms; pending native support (see PENDING_NATIVE).
  ...Object.fromEntries(
    ['network', 'websocket', 'logs', 'breadcrumbs', 'view-hierarchy', 'errors'].map((n) => [`${PREFIX}capture.webview.${n}`, { platforms: ['android', 'ios'] as Platform[], type: 'boolean' }]),
  ),
};

/**
 * Wrapper-known keys that are pending native support: the SDKs do not list them in their manifests yet. They are the ONE exception to the
 * strict key check, kept here and nowhere else. While a manifest lacks one, nothing is checked for it on that platform; as soon as a manifest lists it, the
 * type, the default and the public flag are enforced like any other key (no edit needed), so the exception cannot outlive the native support. An entry stays
 * (and stays enforced) after both manifests list it; delete it only if the wrapper stops knowing the key. A source that names the key must also declare it in HAND_WRITTEN (a test
 * insists; its manifest checks are skipped while the key is pending); the type and default are enforced from this entry.
 */
const PENDING_NATIVE: Record<string, { platforms: Platform[]; type: string; default: unknown }> = Object.fromEntries(
  ['network', 'websocket', 'logs', 'breadcrumbs', 'view-hierarchy', 'errors'].map((n) => [
    `${PREFIX}capture.webview.${n}`,
    { platforms: ['android', 'ios'] as Platform[], type: 'boolean', default: true },
  ]),
);

/** Internal options the wrapper sets by hand (the debug endpoint override), by suffix after `$$`: the platforms and the type it relies on. */
const INTERNAL_HAND_WRITTEN: Record<string, { platforms: Platform[]; type: string }> = {
  ENDPOINT: { platforms: ['android', 'ios'], type: 'string' },
};

/** What is wrong with a manifest entry of a pending key (nothing is wrong with an absent one: it is pending). */
function pendingProblems(entry: ManifestOption | undefined, want: { type: string; default: unknown }): string[] {
  if (!entry) return [];
  const problems: string[] = [];
  if (entry.hidden) problems.push('hidden');
  if (entry.deprecated !== undefined) problems.push('deprecated');
  if (entry.type !== want.type) problems.push(`type ${entry.type}, expected ${want.type}`);
  if (entry.default !== want.default) problems.push(`default ${String(entry.default)}, expected ${String(want.default)}`);
  return problems;
}

describe('option keys the wrapper names by hand exist in the manifest of the platform they are used on', () => {
  const found = new Map<string, { files: string[]; platforms: Set<Platform> }>(); // keys named anywhere, comments included
  const inCode = new Map<string, { files: string[]; platforms: Set<Platform> }>(); // keys the code itself names
  const internal = new Map<string, Set<Platform>>();
  for (const file of handWrittenSources()) {
    const text = readFileSync(file, 'utf8');
    for (const key of namedKeys(text)) {
      const e = found.get(key) ?? { files: [], platforms: new Set<Platform>() };
      e.files.push(relative(root, file));
      for (const p of platformsOf(file)) e.platforms.add(p);
      found.set(key, e);
    }
    for (const key of namedKeys(withoutComments(text))) {
      const e = inCode.get(key) ?? { files: [], platforms: new Set<Platform>() };
      e.files.push(relative(root, file));
      for (const p of platformsOf(file)) e.platforms.add(p);
      inCode.set(key, e);
    }
    for (const suffix of internalSuffixes(text)) {
      const set = internal.get(suffix) ?? new Set<Platform>();
      for (const p of platformsOf(file)) set.add(p);
      internal.set(suffix, set);
    }
  }

  it('every key the code names is declared in HAND_WRITTEN (a new hand-written key needs its platforms and type here)', () => {
    expect([...inCode.keys()].filter((k) => !(k in HAND_WRITTEN) && !(k in PENDING_NATIVE)).sort()).toEqual([]);
  });

  it('a key only a comment names needs no declaration, but must be a public option of every platform the commented file runs on', () => {
    for (const [key, where] of found) {
      if (inCode.has(key) || key in HAND_WRITTEN || key in PENDING_NATIVE) continue;
      for (const platform of where.platforms) {
        const entry = manifests[platform].get(key);
        expect(entry, `${key} (mentioned in ${where.files.join(', ')}) is listed on ${platform}`).toBeDefined();
        expect(entry!.hidden, `${key} is public on ${platform}`).toBe(false);
      }
    }
  });

  it('every declared key is still named in the sources (a stale entry is removed)', () => {
    expect(Object.keys(HAND_WRITTEN).filter((k) => !inCode.has(k)).sort(), 'a key only a comment names is not used').toEqual([]);
  });

  it('a pending-native key that the code names is also declared in HAND_WRITTEN (its platforms and type are then checked; its default comes from PENDING_NATIVE)', () => {
    expect([...inCode.keys()].filter((k) => k in PENDING_NATIVE && !(k in HAND_WRITTEN))).toEqual([]);
  });

  it('a key is only used on platforms its declaration lists (a key in an Android file is Android only, a key in the facade is both)', () => {
    for (const [key, where] of inCode) {
      const declared = (HAND_WRITTEN[key] ?? PENDING_NATIVE[key])?.platforms ?? [];
      expect([...where.platforms].filter((p) => !declared.includes(p)), `${key} in ${where.files.join(', ')}`).toEqual([]);
    }
    for (const [key, declared] of Object.entries(HAND_WRITTEN)) {
      expect(declared.platforms.filter((p) => !inCode.get(key)?.platforms.has(p)), `${key} is declared for a platform whose sources do not name it`).toEqual([]);
    }
  });

  it('no source builds a key from the option prefix with a variable (the scan could not read it; the registry\'s own `OPTION_PREFIX + suffix` lookup is validated against the tables)', () => {
    const unreadable: string[] = [];
    for (const file of handWrittenSources()) {
      for (const j of unreadableJoins(readFileSync(file, 'utf8'), file)) unreadable.push(`${relative(root, file)}: ${j}`);
    }
    expect(unreadable).toEqual([]);
  });

  for (const [key, expected] of Object.entries(HAND_WRITTEN)) {
    for (const platform of expected.platforms) {
      it.skipIf(key in PENDING_NATIVE && !manifests[platform].has(key))(`${key} is a public ${expected.type} option on ${platform} ${pins[platform].sdk}`, () => {
        const entry = manifests[platform].get(key);
        expect(entry, 'listed in the manifest').toBeDefined();
        expect(entry!.hidden, 'public').toBe(false);
        expect(entry!.deprecated, 'not deprecated').toBeUndefined();
        expect(entry!.type).toBe(expected.type);
      });
    }
  }

  for (const [key, expected] of Object.entries(PENDING_NATIVE)) {
    for (const platform of expected.platforms) {
      // Skipped (not passed) while the manifest does not list the key; enforced the moment it does.
      it.skipIf(!manifests[platform].has(key))(`${key} (pending native support) is enforced on ${platform}: its manifest lists it`, () => {
        expect(pendingProblems(manifests[platform].get(key), expected)).toEqual([]);
      });
    }
  }

  it('the pending-key check enforces type, default, visibility and deprecation once an entry exists, and passes while there is none', () => {
    const want = { platforms: ['android'] as Platform[], type: 'boolean', default: true };
    const entry: ManifestOption = { key: 'k', type: 'boolean', default: true, hidden: false };
    expect(pendingProblems(undefined, want)).toEqual([]);
    expect(pendingProblems(entry, want)).toEqual([]);
    expect(pendingProblems({ ...entry, hidden: true }, want)).toHaveLength(1);
    expect(pendingProblems({ ...entry, type: 'int' }, want)).toHaveLength(1);
    expect(pendingProblems({ ...entry, default: false }, want)).toHaveLength(1);
    expect(pendingProblems({ ...entry, deprecated: '7.8.0' }, want)).toHaveLength(1);
  });

  it('namedKeys reads keys written in full (also at the end of a sentence or in backticks), built with the prefix, or interpolated', () => {
    expect(namedKeys('see com.bugsee.option.detect.crash. Then `com.bugsee.option.capture.logs`, and com.bugsee.option.capture.logs-')).toEqual([
      `${PREFIX}detect.crash`,
      `${PREFIX}capture.logs`,
      `${PREFIX}capture.logs`,
    ]);
    expect(namedKeys('KEY_PREFIX + "x.y" optionPrefix + "a-b" `${OPTION_PREFIX}q.r` "\\(optionPrefix)s.t"')).toEqual([`${PREFIX}x.y`, `${PREFIX}a-b`, `${PREFIX}q.r`, `${PREFIX}s.t`]);
    expect(namedKeys('com.bugsee.option.capture.webview.*')).toEqual([]);
  });

  it('namedKeys refuses an SDK constant the scan does not know (Android classes, iOS constants), and reads a key of the wrong case as an undeclared key', () => {
    for (const t of ['Options.ReportHandlerCallbackTimeout', 'NdkOptions.CrashSignals', 'import com.bugsee.library.contracts.options.Options;', 'BugseeOptionCaptureLogs', 'BugseeDefaultBugPriorityKey']) {
      expect(() => namedKeys(t), t).toThrow();
    }
    expect(namedKeys('"com.bugsee.option.Capture.Logs"')).toEqual([`${PREFIX}Capture.Logs`]);
    expect(namedKeys('"com.bugsee.option.capture.logsX"')).toEqual([`${PREFIX}capture.logsX`]);
    expect(namedKeys('${OPTION_PREFIX)x')).toEqual([]);
  });

  it('every SDK constant the scan maps to a key is asserted equal to that key in the iOS harness', () => {
    const swiftTests = readFileSync(join(plugin, 'ios/harness/Tests/BugseePluginTests/LaunchTests.swift'), 'utf8');
    for (const [name, suffix] of Object.entries(SDK_CONSTANTS)) {
      expect(swiftTests, name).toContain(`XCTAssertEqual(${name}, "${PREFIX}${suffix}")`);
    }
  });

  it('withoutComments drops the comments but keeps a URL in a string', () => {
    expect(withoutComments('a // com.bugsee.option.capture.logs\nb /* com.bugsee.option.detect.crash */ c "https://x.y"')).toBe('a \nb  c "https://x.y"');
  });

  it('unreadableJoins flags a variable after the prefix or after the hidden marker', () => {
    expect(unreadableJoins('KEY_PREFIX + name', 'x.java')).toHaveLength(1);
    for (const t of ['`${OPTION_PREFIX}capture.logs` + suffix', '"\\(optionPrefix)capture.logs" + suffix', '`${OPTION_PREFIX}capture.logs.${x}`', '"\\(optionPrefix)capture.logs-\\(x)"', '`${OPTION_PREFIX}capture.logs${suffix}`', '"\\(WrapperConstants.optionPrefix)capture.logs\\(suffix)"']) {
      expect(unreadableJoins(t, 'x.ts'), t).not.toEqual([]);
    }
    expect(unreadableJoins('`${OPTION_PREFIX}capture.logs`', 'x.ts')).toEqual([]);
    for (const t of ['KEY_PREFIX + "capture." + name', 'optionPrefix + "capture.webview." + n', 'KEY_PREFIX + "capture.logs" + suffix', 'KEY_PREFIX + HIDDEN_MARKER + "A" + b', '"com.bugsee.option.capture.logs" + x', '"com.bugsee.option." + x']) {
      expect(unreadableJoins(t, 'x.java'), t).not.toEqual([]);
    }
    expect(unreadableJoins('KEY_PREFIX + HIDDEN_MARKER + name', 'x.java')).toHaveLength(1);
    expect(unreadableJoins('KEY_PREFIX + HIDDEN_MARKER + "ENDPOINT"', 'x.java')).toEqual([]);
    expect(unreadableJoins('const key = OPTION_PREFIX + suffix;', 'x.ts')).toHaveLength(1);
    expect(unreadableJoins('const key = OPTION_PREFIX + suffix;', join('a', 'src', 'privacy', 'options-registry.ts'))).toEqual([]);
  });

  it('the bare option prefix is only ever the value of one of the three prefix constants the scan knows, and no format string builds a key', () => {
    const stray: string[] = [];
    for (const file of handWrittenSources()) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (/["'`]com\.bugsee\.option\.["'`]/.test(line) && !/\b(?:KEY_PREFIX|optionPrefix|OPTION_PREFIX)\b[^=\n]*=\s*["'`]com\.bugsee\.option\.["'`]/.test(line)) stray.push(`${relative(root, file)}: ${line.trim()}`);
        if (/com\.bugsee\.option\.%/.test(line)) stray.push(`${relative(root, file)}: ${line.trim()}`);
      }
    }
    expect(stray).toEqual([]);
  });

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
  /** The captured value of EVERY occurrence of the statement (it must occur at least once); all of them must be the same. */
  const claim = (file: string, re: RegExp): string => {
    const all = [...text(file).matchAll(new RegExp(re.source, 'g'))].map((m) => m[1]);
    if (all.length === 0 || all.some((v) => v === undefined)) throw new Error(`statement not found in ${file}: ${re.source}`);
    expect(new Set(all).size, `${file} states different values: ${all.join(', ')}`).toBe(1);
    return all[0] as string;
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
    const code = Number(claim('packages/plugin/android/src/main/java/com/bugsee/capacitor/ReportHandlerPipeline.java', /SDK_DEFAULT_TIMEOUT_MS = (\d+)_000L;/));
    const doc = Number(claim('packages/plugin/src/report-handler.ts', /\(20 s of the default (\d+) s;/));
    expect(def('android', 'config.report-handler-callback-timeout')).toBe(said);
    expect(def('android', 'config.report-handler-callback-timeout')).toBe(code);
    expect(def('android', 'config.report-handler-callback-timeout')).toBe(doc);
    expect(manifests.ios.has(`${PREFIX}config.report-handler-callback-timeout`)).toBe(false);
  });

  it('log level: the facade starts at, and falls back to, the manifest default on both platforms', () => {
    const source = 'packages/plugin/src/bugsee.ts';
    const start = claim(source, /let consoleMaxLevelValue: number = LOG_LEVEL\.(\w+);/);
    const fallback = claim(source, /function consoleMaxLevel\([^)]*\): number \{(?:(?!\n\}\n)[\s\S])*?\n  return LOG_LEVEL\.(\w+);\n\}/);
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
      expect(source, suffix).toMatch(new RegExp(`\\[['"]${PREFIX.replace(/\./g, '\\.')}${suffix.replace(/\./g, '\\.')}['"]\\] !== false`));
      for (const p of PLATFORMS) expect(def(p, suffix), `${p} ${suffix}`).toBe(true);
    }
  });

  it('default bug priority (iOS): the values 1 to 5 and the High default the plugin states are the iOS manifest enum', () => {
    const entry = manifests.ios.get(`${PREFIX}reporting.defaults.bug-priority`)!;
    const values = Object.values(entry.enum!.values) as number[];
    expect([...values].sort((a, b) => a - b), 'iOS severity values').toEqual([1, 2, 3, 4, 5]);
    const android = Object.values(manifests.android.get(`${PREFIX}reporting.defaults.bug-priority`)!.enum!.values) as number[];
    expect([...android].sort((a, b) => a - b), 'Android severity values').toEqual([1, 2, 3, 4, 5]);
    expect(claim('docs/bridge-contract.md', /or an integer from (\d+ to \d+), the range both SDKs share/)).toBe('1 to 5');
    const code = Number(claim('packages/plugin/ios/Sources/BugseePlugin/SDKSeams.swift', /static let highSeverity: UInt = (\d+)/));
    const doc = Number(claim('docs/bridge-contract.md', /else High \((\d+)\)/));
    expect(entry.default).toBe('High');
    expect(entry.enum!.values[entry.default as string]).toBe(code);
    expect(code).toBe(doc);
  });
});
