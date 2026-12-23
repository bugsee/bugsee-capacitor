import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OPTION_PREFIX,
  SDK_VERSIONS,
  compareEnums,
  defaultDivergences,
  enumTable,
  gate,
  isAcceptedKey,
  isInternalKey,
  isKnownKey,
  optionEntry,
  optionKey,
  optionKeys,
  OptionValueError,
  CodeOnlyError,
  platformOnlyKeys,
  toNativeOptions,
  validateOptionValues,
} from '../../src/privacy';
import { enumsData, optionsData } from '../../src/privacy/generated/data';

const NEXT = resolve(__dirname, '../../../..');
const TABLES = join(NEXT, 'packages/plugin/src/privacy/generated');
// patterns that must never appear in the committed tables (source file kinds, commit-like hashes)
const PROVENANCE = new RegExp(['\\.java', '\\.m\\b', '[0-9a-f]{40}'].join('|'), 'i');
const read = (f: string): Buffer => readFileSync(join(TABLES, f));
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

describe('the committed option tables (committed data; this pins their shape)', () => {
  it('are byte-for-byte the tables this suite was written against (a hand edit fails here)', () => {
    expect(sha(read('options.json'))).toBe('a6d716058b3a6d0a0f232394edd757fd6be41ac7dc02505e2146dfe4ebf63386');
    expect(sha(read('enums.json'))).toBe('cfbc459378318cfd153b91feb30767a65eae837cd176cfbf8bb7c63203c1c112');
  });
  it('carry only the generic generated-by comment (no tool path, repo name or source tree)', () => {
    const header = 'Generated from the option manifests the pinned SDKs publish; do not edit by hand.';
    expect((JSON.parse(read('options.json').toString()) as { $comment: string }).$comment).toBe(header);
    expect((JSON.parse(read('enums.json').toString()) as { $comment: string }).$comment).toBe(header);
    expect(readFileSync(join(TABLES, 'data.ts'), 'utf8').split('\n')[0]).toBe(`// ${header}`);
  });
  it('contain NO internal keys, no hidden flag and no provenance (modules, files, repos, hashes)', () => {
    for (const f of ['options.json', 'enums.json', 'data.ts']) {
      const text = read(f).toString();
      expect(text, f).not.toContain('$$');
      expect(text, f).not.toMatch(/"hidden"|readonly hidden|"module"|readonly module/);
      expect(text, f).not.toMatch(PROVENANCE);
    }
    for (const p of ['android', 'ios'] as const) for (const k of optionKeys(p)) expect(k.includes('$$')).toBe(false);
  });
  it('SDK versions equal versions.json', () => {
    const pins = JSON.parse(readFileSync(join(NEXT, 'versions.json'), 'utf8')) as { android: { sdk: string }; ios: { sdk: string } };
    expect(SDK_VERSIONS).toEqual({ android: pins.android.sdk, ios: pins.ios.sdk });
    const e = JSON.parse(read('enums.json').toString()) as { sdkVersions: unknown };
    expect(e.sdkVersions).toEqual(SDK_VERSIONS);
  });
  it('data.ts mirrors the JSON files exactly', () => {
    expect(optionsData).toEqual(JSON.parse(read('options.json').toString()));
    expect(enumsData).toEqual(JSON.parse(read('enums.json').toString()));
  });
  it('have a stable shape: sorted keys, no duplicates, valid types, an enum table for every enum option', () => {
    for (const platform of ['android', 'ios'] as const) {
      const keys = optionKeys(platform);
      expect(keys).toEqual([...keys].sort());
      expect(new Set(keys).size).toBe(keys.length);
      for (const k of keys) {
        expect(k.startsWith(OPTION_PREFIX)).toBe(true);
        const o = optionEntry(platform, k)!;
        expect(['boolean', 'int', 'float', 'string', 'enum', 'map', 'list']).toContain(o.type);
        expect(Object.keys(o).filter((x) => !['key', 'type', 'default', 'enum', 'deprecated', 'nativeUnsupported'].includes(x))).toEqual([]);
        if (o.type === 'enum') expect(Object.keys(o.enum!.values).length).toBeGreaterThan(0);
      }
    }
  });
  it('hold the public surface counted at the pinned versions (86 Android keys, 71 iOS keys)', () => {
    expect(optionKeys('android')).toHaveLength(86);
    expect(optionKeys('ios')).toHaveLength(71);
  });
});

describe('registry API (b)', () => {
  const crash = (p: 'android' | 'ios'): string => optionKey(p, 'capture.crash-signals')!;

  it('optionKey resolves suffixes against the registry and is undefined for anything unregistered', () => {
    expect(crash('android')).toBe('com.bugsee.option.capture.crash-signals');
    expect(crash('ios')).toBe('com.bugsee.option.capture.crash-signals');
    expect(optionKey('ios', 'capture.nope')).toBeUndefined();
    expect(optionKey('ios', 'detect.exit.low_memory')).toBeUndefined(); // Android only
    expect(optionKey('android', 'detect.exit.low_memory')).toBeDefined();
  });

  it('isKnownKey is per platform', () => {
    expect(isKnownKey('android', 'com.bugsee.option.capture.video.mode')).toBe(true);
    expect(isKnownKey('ios', 'com.bugsee.option.capture.video.mode')).toBe(false);
    expect(isKnownKey('ios', 'com.bugsee.option.reporting.ui.style')).toBe(true);
    expect(isKnownKey('android', 'com.bugsee.option.reporting.ui.style')).toBe(false);
    expect(isKnownKey('android', 'capture.video')).toBe(false); // no prefix
    expect(isKnownKey('android', '')).toBe(false);
    expect(isKnownKey('android', undefined as never)).toBe(false);
  });

  it('every registered key of each platform passes the gate, every foreign key does not', () => {
    for (const p of ['android', 'ios'] as const) {
      const other = p === 'android' ? 'ios' : 'android';
      const own = Object.fromEntries(optionKeys(p).filter((k) => !isInternalKey(k)).map((k) => [k, 1]));
      const r = gate(p, own);
      expect(Object.keys(r.accepted).sort()).toEqual(Object.keys(own).sort());
      expect(r.dropped).toEqual({ unknown: 0, internal: 0 });
      const foreign = Object.fromEntries(platformOnlyKeys()[other].filter((k) => !isInternalKey(k)).map((k) => [k, 1]));
      const g = gate(p, foreign);
      expect(g.accepted).toEqual({});
      expect(g.dropped.unknown).toBe(Object.keys(foreign).length);
    }
  });

  it('unknown keys are dropped and COUNTED; values pass through untouched', () => {
    const value = { nested: [1, 2] };
    const r = gate('ios', {
      'com.bugsee.option.capture.video': false,
      'com.bugsee.option.config.duration': value,
      'com.bugsee.option.not-a-real-key': 1,
      'com.bugsee.option.detect.exit.low_memory': true, // Android-only key: not registered on iOS
      someFlatKey: 1, // a flat, non-prefixed key
      someLaunchBlob: { a: 'x' },
      random: 1,
    });
    expect(r.accepted).toEqual({ 'com.bugsee.option.capture.video': false, 'com.bugsee.option.config.duration': value });
    expect(r.accepted['com.bugsee.option.config.duration']).toBe(value);
    expect(r.dropped).toEqual({ unknown: 5, internal: 0 });
    expect(r.droppedKeys).toContain('someFlatKey');
  });

  it('internal keys are NEVER accepted from customer input, on either platform (a generic `$$` rule, synthetic example keys)', () => {
    const internal = [`${OPTION_PREFIX}$$internal-example`, `${OPTION_PREFIX}$$other`, `${OPTION_PREFIX}capture.$$nested`, '$$bare', `x${OPTION_PREFIX}$$`];
    for (const p of ['android', 'ios'] as const) {
      for (const k of internal) {
        expect(isInternalKey(k)).toBe(true);
        expect(isAcceptedKey(p, k)).toBe(false);
      }
      const r = gate(p, Object.fromEntries(internal.map((k) => [k, 'x'])));
      expect(r.accepted).toEqual({});
      expect(r.dropped.internal).toBe(internal.length);
      expect(r.dropped.unknown).toBe(0);
    }
  });
  it('ordinary keys are not internal, and the committed tables hold no internal key at all', () => {
    expect(isInternalKey(`${OPTION_PREFIX}capture.video`)).toBe(false);
    expect(isInternalKey(undefined as never)).toBe(false);
    for (const p of ['android', 'ios'] as const) for (const k of optionKeys(p)) expect(isInternalKey(k)).toBe(false);
  });
  it('hostile inputs: __proto__, non-objects, arrays, null, symbols', () => {
    expect(gate('ios', JSON.parse('{"__proto__": {"polluted": 1}}')).accepted).toEqual({});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(gate('ios', null).accepted).toEqual({});
    expect(gate('ios', 'str').dropped.unknown).toBe(1);
    expect(gate('ios', [1]).dropped.unknown).toBe(1);
    expect(gate('ios', undefined).dropped).toEqual({ unknown: 0, internal: 0 });
    expect(gate('ios', { [Symbol('s')]: 1 }).accepted).toEqual({});
  });

  it('droppedKeys are sanitised, capped and name keys only', () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`bad${i}`, `SECRET${i}`]));
    const r = gate('android', { ...many, 'x\ud83d\n': 1 });
    expect(r.dropped.unknown).toBe(51);
    expect(r.droppedKeys).toHaveLength(20);
    expect(JSON.stringify(r.droppedKeys)).not.toContain('SECRET');
    const weird = gate('android', { 'x\ud83d\n': 1 }).droppedKeys[0]!;
    expect(weird).toBe('x��');
  });

  it('the crash-signals key the launch contract requires exists on both platforms (and is an int)', () => {
    for (const p of ['android', 'ios'] as const) {
      expect(optionEntry(p, crash(p))!.type).toBe('int');
      expect(isAcceptedKey(p, crash(p))).toBe(true);
    }
  });
});

describe('per-platform defaults are information, not equated', () => {
  it('lists the shared keys whose default differs at the pinned versions', () => {
    const d = defaultDivergences();
    expect(d.map((x) => x.key)).toEqual(['com.bugsee.option.capture.video.adaptive']);
    expect(d[0]!.android.default).toBe(false);
    expect(d[0]!.ios.default).toBe(true);
  });
  it('max-data-size is 150 on BOTH at these versions (an older iOS default of 50 no longer applies)', () => {
    const k = 'com.bugsee.option.config.max-data-size';
    expect(optionEntry('android', k)!.default).toBe(150);
    expect(optionEntry('ios', k)!.default).toBe(150);
  });
  it('the pending-report limits exist on both with equal defaults', () => {
    for (const s of ['config.max-pending-reports', 'config.max-pending-report-age']) {
      expect(optionEntry('ios', optionKey('ios', s)!)!.default).toBe(optionEntry('android', optionKey('android', s)!)!.default);
    }
  });
  it('platform-only keys are never equated: iOS-only and Android-only sets are disjoint and non-empty', () => {
    const { android, ios } = platformOnlyKeys();
    expect(android.length).toBeGreaterThan(0);
    expect(ios.length).toBeGreaterThan(0);
    expect(android.filter((k) => ios.includes(k))).toEqual([]);
    expect(ios).toContain('com.bugsee.option.capture.crash-handler-type');
    expect(android).toContain('com.bugsee.option.detect.crash-ndk');
  });
  it('a key with the same name but different types would be listed (type divergence is reported too)', () => {
    for (const x of defaultDivergences()) expect(typeof x.android.type).toBe('string');
  });
});

describe('enum divergence across BOTH platforms (c)', () => {
  const ios = (n: string) => enumTable('ios', n)!;
  const android = (n: string) => enumTable('android', n)!;

  it('severity: same values 1..5, the NAME differs at 1 (VeryLow vs Low)', () => {
    expect(android('IssueSeverity')).toEqual({ VeryLow: 1, Medium: 2, High: 3, Critical: 4, Blocker: 5 });
    expect(ios('BugseeSeverityLevel')).toEqual({
      BugseeSeverityLow: 1, BugseeSeverityMedium: 2, BugseeSeverityHigh: 3, BugseeSeverityCritical: 4, BugseeSeverityBlocker: 5,
    });
    const d = compareEnums(android('IssueSeverity'), ios('BugseeSeverityLevel'), { ios: 'BugseeSeverity' });
    expect(d).toEqual({ renamed: [{ value: 1, android: 'VeryLow', ios: 'Low' }], androidOnly: [], iosOnly: [] });
  });
  it('the option-level severity tables (what an option value means) show the same divergence', () => {
    const a = optionEntry('android', optionKey('android', 'reporting.defaults.bug-priority')!)!.enum!;
    const i = optionEntry('ios', optionKey('ios', 'reporting.defaults.bug-priority')!)!.enum!;
    expect(a.name).toBe('IssueSeverity');
    expect(i.name).toBe('BugseeSeverityLevel');
    expect(compareEnums(a.values, i.values).renamed).toEqual([{ value: 1, android: 'VeryLow', ios: 'Low' }]);
  });
  it('log level: Error=1..Verbose=5 on both, plus iOS-only Invalid=0', () => {
    const d = compareEnums(android('LogLevel'), ios('BugseeLogLevel'), { ios: 'BugseeLogLevel' });
    expect(d.renamed).toEqual([]);
    expect(d.androidOnly).toEqual([]);
    expect(d.iosOnly).toEqual([{ name: 'Invalid', value: 0 }]);
    expect(android('LogLevel')).toEqual({ Debug: 4, Error: 1, Info: 3, Verbose: 5, Warning: 2 });
  });
  it('log source: value 3 is LogCat on Android and OSLog on iOS', () => {
    const d = compareEnums(android('LogSource'), ios('BGSLogEventSource'), { ios: 'BGSLogEventSource' });
    expect(d.renamed).toEqual([{ value: 3, android: 'LogCat', ios: 'OSLog' }]);
    expect(d.androidOnly).toEqual([]);
    expect(d.iosOnly).toEqual([]);
    expect(android('LogSource').Custom).toBe(98);
    expect(ios('BGSLogEventSource').BGSLogEventSourceCustom).toBe(98);
  });
  it('breadcrumb level is INVERTED against the iOS log ladder the iOS breadcrumbs share: by name, never by number', () => {
    const bc = android('BreadcrumbLevel');
    expect(bc).toEqual({ DEBUG: 1, ERROR: 4, FATAL: 5, INFO: 2, WARNING: 3 });
    const log = ios('BugseeLogLevel');
    expect(bc.DEBUG).toBe(1);
    expect(log.BugseeLogLevelDebug).toBe(4);
    expect(bc.ERROR).toBe(4);
    expect(log.BugseeLogLevelError).toBe(1);
    // every level name exists on both, none at the same value except INFO/Warning crossing: prove no name has equal values
    const names = ['Debug', 'Info', 'Warning', 'Error'] as const;
    const same = names.filter((n) => bc[n.toUpperCase()] === log[`BugseeLogLevel${n}`]);
    expect(same).toEqual([]); // the values are all different; a by-value mapping between the two would be wrong
    // iOS has no FATAL: the wrapper has to map it explicitly
    expect(Object.keys(log).some((k) => /fatal/i.test(k))).toBe(false);
  });
  it('frame rate: Android has Raw=4, iOS stops at High=3', () => {
    const d = compareEnums(android('FrameRate'), ios('BugseeFrameRate'), { ios: 'BugseeFrameRate' });
    expect(d.renamed).toEqual([]);
    expect(d.androidOnly).toEqual([{ name: 'Raw', value: 4 }]);
    expect(d.iosOnly).toEqual([]);
  });
  it('video quality agrees (Default 0, Medium 1, High 2)', () => {
    expect(compareEnums(android('VideoQuality'), ios('BugseeVideoQuality'), { ios: 'BugseeVideoQuality' })).toEqual({ renamed: [], androidOnly: [], iosOnly: [] });
  });
  it('crash signals: identical bit values; iOS also has Default = 128 and Android DEFAULT = 128', () => {
    expect(android('CrashSignals')).toEqual({ ABRT: 1, SEGV: 2, BUS: 4, ILL: 8, FPE: 16, TRAP: 32, ALL: 63, DEFAULT: 128, NONE: 0 });
    const d = compareEnums(android('CrashSignals'), ios('BugseeCrashSignals'), {});
    // iOS names are BugseeCrashSignalABRT; compare by value only
    expect(d.androidOnly).toEqual([]);
    expect(d.iosOnly).toEqual([]);
    expect(ios('BugseeCrashSignals').BugseeCrashSignalsDefault).toBe(android('CrashSignals').DEFAULT);
    expect(ios('BugseeCrashSignals').BugseeCrashSignalsAll).toBe(android('CrashSignals').ALL);
  });
  it('video mode (Android) is not a shared enum: iOS has no capture.video.mode key at all', () => {
    expect(android('VideoMode')).toEqual({ None: 0, V1: 1, V2: 2, Fullscreen: 20, DirectBuffers: 21 });
    expect(optionKey('ios', 'capture.video.mode')).toBeUndefined();
  });
  it('compareEnums by value: a rename is reported, an equal value with an equal name is not, and a missing value is one-sided', () => {
    const d = compareEnums({ A: 1, B: 2, C: 3 }, { P_A: 1, P_X: 2, P_D: 4 }, { ios: 'P_' });
    expect(d.renamed).toEqual([{ value: 2, android: 'B', ios: 'X' }]);
    expect(d.androidOnly).toEqual([{ name: 'C', value: 3 }]);
    expect(d.iosOnly).toEqual([{ name: 'D', value: 4 }]);
  });
  it('string-valued enums never agree with number-valued ones: MemoryLeakMode is Android-only strings', () => {
    expect(android('MemoryLeakMode')).toEqual({ DEEP_DEBUG_ONLY: 'DeepDebugOnly', DEEP_EVERYWHERE: 'DeepEverywhere', FAST: 'Fast' });
  });
});

describe('options added at the 7.7.0 / 7.2.0 pins', () => {
  it('Android gains detect.exit.memory_limit (boolean, default true)', () => {
    expect(optionEntry('android', 'com.bugsee.option.detect.exit.memory_limit')).toEqual({ key: 'com.bugsee.option.detect.exit.memory_limit', type: 'boolean', default: true });
    expect(optionEntry('ios', 'com.bugsee.option.detect.exit.memory_limit')).toBeUndefined();
  });
  it('iOS gains config.data-encryption (enum None / OnDevice / EndToEnd), and the wrapper sends the iOS number', () => {
    const key = 'com.bugsee.option.config.data-encryption';
    expect(optionEntry('ios', key)!.enum!.values).toEqual({ EndToEnd: 2, None: 0, OnDevice: 1 });
    expect(optionEntry('android', key)).toBeUndefined();
    expect(toNativeOptions('ios', { [key]: 'OnDevice' })).toEqual({ [key]: 1 });
    expect(() => toNativeOptions('ios', { [key]: 'Everything' })).toThrow();
  });
});

describe('deprecated keys (carried in the committed tables)', () => {
  const DEP = 'com.bugsee.option.capture.webview.domain-allowlist';
  it('the deprecation reaches options.json and data.ts', () => {
    expect(optionEntry('android', DEP)!.deprecated).toEqual({ since: '7.1.2' });
    const raw = JSON.parse(read('options.json').toString()) as { android: { options: { key: string; deprecated?: unknown }[] } };
    expect(raw.android.options.find((o) => o.key === DEP)!.deprecated).toEqual({ since: '7.1.2' });
    expect(optionEntry('ios', DEP)).toBeUndefined();
  });
  it('only these keys are deprecated at the pinned versions', () => {
    const ALL_SOURCES = 'com.bugsee.option.capture.logs.allsources';
    expect(optionKeys('android').filter((k) => optionEntry('android', k)!.deprecated).sort()).toEqual([ALL_SOURCES, DEP].sort());
    expect(optionEntry('android', ALL_SOURCES)!.deprecated).toEqual({ since: '7.7.0' });
    expect(optionKeys('ios').filter((k) => optionEntry('ios', k)!.deprecated)).toEqual([]);
  });
  it('gate still accepts a deprecated key (the SDK honours it) but counts and names it', () => {
    const r = gate('android', { [DEP]: 'a.com', 'com.bugsee.option.capture.video': true });
    expect(Object.keys(r.accepted).sort()).toEqual(['com.bugsee.option.capture.video', DEP].sort());
    expect(r.deprecated).toEqual({ count: 1, keys: [DEP] });
    expect(gate('android', { 'com.bugsee.option.capture.video': true }).deprecated).toEqual({ count: 0, keys: [] });
    expect(gate('ios', { [DEP]: 'a.com' }).deprecated.count).toBe(0); // unknown on iOS: dropped, not deprecated
    expect(gate('ios', null).deprecated).toEqual({ count: 0, keys: [] });
  });
});

describe('hostile getters (code-only)', () => {
  it('gate: a throwing getter or Proxy yields a code-only error whose text never escapes', () => {
    const k = 'com.bugsee.option.capture.video';
    const hostile = [
      { get [k](): never { throw new Error('SECRET-getter'); } },
      new Proxy({}, { ownKeys: () => { throw new Error('SECRET-proxy'); } }),
    ];
    for (const h of hostile) {
      let caught: unknown;
      try {
        gate('android', h);
      } catch (thrown) {
        caught = thrown;
      }
      expect(caught).toBeInstanceOf(CodeOnlyError);
      expect((caught as CodeOnlyError).message).toBe('bugsee.options.invalid');
    }
  });
});

describe('A16: option VALUE types (validateOptionValues)', () => {
  const K = (suffix: string): string => OPTION_PREFIX + suffix;
  const bad = (platform: 'android' | 'ios', options: Record<string, unknown>): OptionValueError => {
    try {
      validateOptionValues(platform, options);
    } catch (thrown) {
      expect(thrown).toBeInstanceOf(OptionValueError);
      return thrown as OptionValueError;
    }
    throw new Error('expected an OptionValueError');
  };

  it('accepts a correctly typed set on each platform and returns the gate result', () => {
    const r = validateOptionValues('android', {
      [K('capture.video')]: true, [K('config.duration')]: 60, [K('capture.video.scale')]: 0.5, [K('performance.upload-mode')]: 'batched',
      [K('capture.logs.level')]: 'Verbose', [K('capture.crash-signals')]: 63,
    });
    expect(Object.keys(r.accepted)).toHaveLength(6);
    expect(validateOptionValues('ios', { [K('capture.video.privacy-blur')]: false, [K('reporting.ui.style')]: 'Dusk' }).dropped).toEqual({ unknown: 0, internal: 0 });
  });
  it('A32: internal keys and keys no platform registers reject with the launch code, naming the key only; the other platform\'s keys are dropped', () => {
    const ANDROID_ONLY = K('detect.exit.low_memory');
    const IOS_ONLY = K('capture.video.privacy-blur');
    for (const platform of ['android', 'ios'] as const) {
      for (const bad of ['nope', K('not-a-real-key'), K('$$internal-example'), 'wrapper_info', 'ShakeToReport']) {
        let thrown: unknown;
        try {
          validateOptionValues(platform, { [K('capture.logs')]: true, [bad]: 'SECRET-VALUE' });
        } catch (e) {
          thrown = e;
        }
        expect(thrown, `${platform} ${bad}`).toBeInstanceOf(OptionValueError);
        expect((thrown as OptionValueError).message).toBe('bugsee.launch.invalid');
        expect((thrown as OptionValueError).key).toBe(bad);
        expect(JSON.stringify(thrown)).not.toContain('SECRET-VALUE');
        expect(() => toNativeOptions(platform, { [bad]: 1 })).toThrow(OptionValueError);
      }
    }
    // a key of the other platform is dropped and counted, never an error
    expect(validateOptionValues('ios', { [ANDROID_ONLY]: true }).dropped).toEqual({ unknown: 1, internal: 0 });
    expect(validateOptionValues('android', { [IOS_ONLY]: true }).dropped).toEqual({ unknown: 1, internal: 0 });
    expect(toNativeOptions('ios', { [ANDROID_ONLY]: true, [K('capture.video')]: true })).toEqual({ [K('capture.video')]: true });
    // gate alone never throws for these
    expect(gate('ios', { nope: 1 }).rejectedKeys).toEqual(['nope']);
    expect(gate('ios', { [ANDROID_ONLY]: 1 }).rejectedKeys).toEqual([]);
  });
  it('A32: rejectedKeys is capped', () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`bad${i}`, 1]));
    expect(gate('ios', many).rejectedKeys).toHaveLength(20);
  });
  it('A32: the four Android leak-detection options are registered and forwarded (not flagged nativeUnsupported)', () => {
    const keys = ['detect.memory_leaks', 'detect.memory_leaks.deep_sample_rate', 'detect.memory_leaks.mode', 'detect.thread_leaks'].map(K);
    for (const k of keys) expect(optionEntry('android', k)?.nativeUnsupported, k).toBeUndefined();
    const given = { [K('detect.memory_leaks')]: true, [K('detect.memory_leaks.deep_sample_rate')]: 0.5, [K('detect.memory_leaks.mode')]: 'DEEP_EVERYWHERE', [K('detect.thread_leaks')]: true };
    expect(validateOptionValues('android', given).unsupportedKeys).toEqual([]);
    expect(toNativeOptions('android', given)).toEqual(given);
    expect(() => validateOptionValues('android', { [K('detect.thread_leaks')]: 'yes' })).toThrow(OptionValueError);
    // iOS has none of them: dropped there, as every Android-only key is.
    expect(validateOptionValues('ios', given).unsupportedKeys).toEqual([]);
    expect(toNativeOptions('ios', given)).toEqual({});
  });
  it('A32: a registered Android key the native allow-list lacks is value-checked, reported and not forwarded (no option is flagged today: the entry is flagged for the test)', () => {
    const key = K('detect.thread_leaks');
    const entry = optionEntry('android', key) as { nativeUnsupported?: true } | undefined;
    expect(entry).toBeDefined();
    entry!.nativeUnsupported = true;
    try {
      expect(validateOptionValues('android', { [key]: true }).unsupportedKeys).toEqual([key]);
      expect(() => validateOptionValues('android', { [key]: 'yes' })).toThrow(OptionValueError);
      expect(toNativeOptions('android', { [key]: true, [K('capture.logs')]: false })).toEqual({ [K('capture.logs')]: false });
      expect(validateOptionValues('ios', { [key]: true }).unsupportedKeys).toEqual([]);
    } finally {
      delete entry!.nativeUnsupported;
    }
  });
  it.each([
    ['boolean given a string', 'capture.video', 'true'],
    ['boolean given a number', 'capture.video', 1],
    ['int given a float', 'config.duration', 60.5],
    ['int given a string', 'config.duration', '60'],
    ['int given NaN', 'config.duration', NaN],
    ['int beyond the safe range', 'config.duration', 2 ** 60],
    ['int just above int32', 'config.duration', 2 ** 31],
    ['int just below int32', 'config.duration', -(2 ** 31) - 1],
    ['float above the float32 range', 'capture.video.scale', 3.5e38],
    ['float below the float32 range', 'capture.video.scale', -3.5e38],
    ['null for a boolean (its default is not null)', 'capture.video', null],
    ['null for an int whose default is not null', 'config.duration', null],
    ['float given a string', 'capture.video.scale', '1.0'],
    ['float given Infinity', 'capture.video.scale', Infinity],
    ['string given a number', 'performance.upload-mode', 5],
    ['enum given a NUMBER (enums cross by name, A16)', 'capture.logs.level', 5],
    ['enum given an unknown name', 'capture.logs.level', 'Loud'],
    ['enum given an inherited property name', 'capture.logs.level', 'constructor'],
    ['null for a boolean', 'capture.video', null],
    ['undefined for an int', 'config.duration', undefined],
  ])('rejects %s', (_n, suffix, value) => {
    const e = bad('android', { [K(suffix)]: value });
    expect(e.message).toBe('bugsee.launch.invalid');
    expect((e as CodeOnlyError).code).toBe('bugsee.launch.invalid');
    expect(e.key).toBe(K(suffix));
  });
  it('the error names the key and NEVER the value', () => {
    const e2 = bad('android', { [K('config.duration')]: 'SECRET-VALUE' });
    expect(e2.message).not.toContain('SECRET');
    expect(JSON.stringify(e2)).not.toContain('SECRET');
  });
  it("enum acceptance is the wrapper rule: Android takes the name (or the value of a string-valued enum); iOS takes exact names only", () => {
    const K2 = (x: string): string => OPTION_PREFIX + x;
    expect(() => validateOptionValues('android', { [K2('capture.logs.level')]: 'verbose' })).not.toThrow();
    expect(() => validateOptionValues('android', { [K2('capture.logs.level')]: 'VERBOSE' })).not.toThrow();
    expect(() => validateOptionValues('android', { [K2('detect.memory_leaks.mode')]: 'DEEP_EVERYWHERE' })).not.toThrow();
    expect(() => validateOptionValues('android', { [K2('detect.memory_leaks.mode')]: 'deep_everywhere' })).not.toThrow(); // name, any case
    expect(() => validateOptionValues('android', { [K2('detect.memory_leaks.mode')]: 'deepeverywhere' })).toThrow(OptionValueError); // not the name, not toString()
    expect(() => validateOptionValues('android', { [K2('detect.memory_leaks.mode')]: 'DeepEverywhere' })).not.toThrow(); // toString() value
    expect(() => validateOptionValues('android', { [K2('detect.memory_leaks.mode')]: 'Deep everywhere' })).toThrow(OptionValueError);
    // a display value of an enum that does NOT override toString is not accepted
    expect(() => validateOptionValues('android', { [K2('capture.video.frame-rate')]: 'high frame rate' })).toThrow(OptionValueError);
    expect(() => validateOptionValues('android', { [K2('capture.logs.level')]: '' })).toThrow(OptionValueError);
    // iOS: exact names (they are translated to numbers); a different case or a display string is not accepted
    expect(() => validateOptionValues('ios', { [K2('capture.logs.level')]: 'verbose' })).toThrow(OptionValueError);
    expect(() => validateOptionValues('ios', { [K2('capture.logs.level')]: 'Verbose' })).not.toThrow();
    expect(toNativeOptions('android', { [K2('capture.logs.level')]: 'verbose' })[K2('capture.logs.level')]).toBe('Verbose'); // sent as the constant's own name: the native Android check is exact
    expect(toNativeOptions('android', { [K2('capture.logs.level')]: 'Verbose' })[K2('capture.logs.level')]).toBe('Verbose');
  });
  it('enum names are checked against THIS platform: Android FrameRate Raw is refused on iOS, accepted on Android', () => {
    expect(() => validateOptionValues('android', { [K('capture.video.frame-rate')]: 'Raw' })).not.toThrow();
    bad('ios', { [K('capture.video.frame-rate')]: 'Raw' });
    expect(() => validateOptionValues('ios', { [K('capture.video.frame-rate')]: 'High' })).not.toThrow();
  });
  it('severity-named enums differ per platform (VeryLow on Android, Low on iOS)', () => {
    expect(() => validateOptionValues('android', { [K('reporting.defaults.bug-priority')]: 'VeryLow' })).not.toThrow();
    bad('ios', { [K('reporting.defaults.bug-priority')]: 'VeryLow' });
    expect(() => validateOptionValues('ios', { [K('reporting.defaults.bug-priority')]: 'Low' })).not.toThrow();
    bad('android', { [K('reporting.defaults.bug-priority')]: 'Low' });
  });
  it('int32 and float32 edges are accepted', () => {
    expect(() => validateOptionValues('android', { [K('config.duration')]: 2 ** 31 - 1 })).not.toThrow();
    expect(() => validateOptionValues('android', { [K('config.duration')]: -(2 ** 31) })).not.toThrow();
    expect(() => validateOptionValues('android', { [K('capture.video.scale')]: 3.4028234663852886e38 })).not.toThrow();
    expect(() => validateOptionValues('android', { [K('capture.video.scale')]: -3.4028234663852886e38 })).not.toThrow();
  });
  it('null is accepted exactly for options whose generated default is null', () => {
    for (const p of ['android', 'ios'] as const) {
      for (const k of optionKeys(p)) {
        const nullDefault = optionEntry(p, k)!.default === null;
        let ok = true;
        try { validateOptionValues(p, { [k]: null }); } catch { ok = false; }
        expect(ok, `${p} ${k}`).toBe(nullDefault);
      }
    }
    expect(optionEntry('ios', K('config.build-target'))!.default).toBeNull(); // so the loop is not vacuous
    expect(() => validateOptionValues('ios', { [K('config.build-target')]: null })).not.toThrow();
  });
  it('whole-number floats are fine (JSON number ambiguity accepted)', () => {
    expect(() => validateOptionValues('ios', { [K('capture.video.scale')]: 1 })).not.toThrow();
  });
  it('every generated key can be given a value of its own type (the type table is total)', () => {
    for (const p of ['android', 'ios'] as const) {
      const sample: Record<string, unknown> = {};
      for (const k of optionKeys(p)) {
        const o = optionEntry(p, k)!;
        sample[k] = o.type === 'boolean' ? true : o.type === 'int' ? 1 : o.type === 'float' ? 0.5 : o.type === 'string' ? 's' : o.type === 'enum' ? Object.keys(o.enum!.values)[0] : o.type === 'map' ? {} : [];
      }
      expect(() => validateOptionValues(p, sample)).not.toThrow();
    }
  });
  it('a throwing getter is code-only', () => {
    expect(() => validateOptionValues('android', { get [K('capture.video')](): never { throw new Error('SECRET'); } })).toThrow(CodeOnlyError);
  });
});

describe('A20: enum NAME -> iOS number (toNativeOptions)', () => {
  const K = (suffix: string): string => OPTION_PREFIX + suffix;
  it('iOS: every enum option, every name, resolves to the number in the GENERATED iOS table', () => {
    let checked = 0;
    for (const k of optionKeys('ios')) {
      const o = optionEntry('ios', k)!;
      if (o.type !== 'enum' || isInternalKey(k)) continue;
      for (const [name, value] of Object.entries(o.enum!.values)) {
        expect(toNativeOptions('ios', { [k]: name })[k], `${k} ${name}`).toBe(value);
        expect(typeof value).toBe('number');
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
  it('known values from the SDK headers: iOS Blocker is 5 and Low is 1; Android keeps the NAME', () => {
    const k = K('reporting.defaults.crash-priority');
    expect(toNativeOptions('ios', { [k]: 'Blocker' })[k]).toBe(5);
    expect(toNativeOptions('ios', { [K('reporting.defaults.bug-priority')]: 'Low' })[K('reporting.defaults.bug-priority')]).toBe(1);
    expect(toNativeOptions('android', { [k]: 'Blocker' })[k]).toBe('Blocker');
    expect(toNativeOptions('android', { [K('reporting.defaults.bug-priority')]: 'VeryLow' })[K('reporting.defaults.bug-priority')]).toBe('VeryLow');
  });
  it('the same constant NAME maps to each platform\'s own table: iOS FrameRate Low = 1, High = 3; iOS VideoQuality Default = 0 (a falsy number survives)', () => {
    expect(toNativeOptions('ios', { [K('capture.video.frame-rate')]: 'High' })[K('capture.video.frame-rate')]).toBe(3);
    expect(toNativeOptions('ios', { [K('capture.video.quality')]: 'Default' })[K('capture.video.quality')]).toBe(0);
    expect(toNativeOptions('ios', { [K('reporting.ui.style')]: 'Light' })[K('reporting.ui.style')]).toBe(0);
  });
  it('non-enum values, other-platform keys and nulls pass through / are dropped; wrong values still throw before translation', () => {
    expect(toNativeOptions('ios', { [K('capture.video')]: true, [K('config.duration')]: 30, [K('detect.exit.low_memory')]: 1, [K('config.build-target')]: null })).toEqual({
      [K('capture.video')]: true, [K('config.duration')]: 30, [K('config.build-target')]: null,
    });
    expect(() => toNativeOptions('ios', { [K('capture.logs.level')]: 3 })).toThrow(OptionValueError);
    expect(() => toNativeOptions('ios', { [K('capture.video.frame-rate')]: 'Raw' })).toThrow(OptionValueError);
  });
});
