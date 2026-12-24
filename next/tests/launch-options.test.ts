// Typed launch options: the generated names cover exactly the option tables, the compile-time shape, and how a typed object reaches native.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { OPTION_PREFIX, optionEntry, optionKeys } from '../packages/plugin/src/privacy/options-registry';
import { expandLaunchOptions } from '../packages/plugin/src/privacy/typed-options';
// @ts-expect-error plain ES module without declarations
import { renderLaunch } from '../tools/options/generate.mjs';
import { sharedEnumNames, typedOptionNames } from '../packages/plugin/src/privacy/generated/launch-options';
import { MockBridge } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';
const CRASH = 'com.bugsee.option.capture.crash-signals';
const win = { devicePixelRatio: 3, visualViewport: { scale: 1 } };

function setup(platform: 'android' | 'ios') {
  const mock = new MockBridge();
  const lines: string[] = [];
  const bugsee = createBugsee({ bridge: mock.bridge, platform, window: win, sink: (l) => lines.push(l) });
  const sent = (): Record<string, unknown> => JSON.parse((mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson) as Record<string, unknown>;
  return { mock, bugsee, lines, sent };
}

const camel = (suffix: string): string =>
  suffix
    .split(/[.\-_]+/)
    .filter(Boolean)
    .map((p, i) => (i === 0 ? p : p[0]!.toUpperCase() + p.slice(1)))
    .join('');

describe('the generated typed names match the option tables', () => {
  const sections = { shared: typedOptionNames.shared, ios: typedOptionNames.ios, android: typedOptionNames.android } as Record<string, Record<string, string>>;
  const typedKeys = Object.values(sections).flatMap((s) => Object.values(s));
  it('name every registered key once, except the Android keys the plugin does not forward', () => {
    const registered = new Set([...optionKeys('android'), ...optionKeys('ios')].filter((k) => !optionEntry('android', k)?.nativeUnsupported));
    expect(new Set(typedKeys)).toEqual(registered);
    expect(typedKeys).toHaveLength(registered.size);
  });
  it('put a key in `shared` exactly when both platforms register it', () => {
    for (const [section, names] of Object.entries(sections)) {
      for (const key of Object.values(names)) {
        const a = optionEntry('android', key) !== undefined;
        const i = optionEntry('ios', key) !== undefined;
        expect(section === 'shared' ? a && i : section === 'ios' ? i && !a : a && !i, `${section} ${key}`).toBe(true);
      }
    }
  });
  it('derive each name from its key', () => {
    for (const names of Object.values(sections)) {
      for (const [name, key] of Object.entries(names)) expect(name, key).toBe(camel(key.slice(OPTION_PREFIX.length)));
    }
  });
  it('map every shared enum name to a constant the platform table has, with equal values', () => {
    for (const [key, byPlatform] of Object.entries(sharedEnumNames)) {
      const a = optionEntry('android', key)!.enum!.values;
      const i = optionEntry('ios', key)!.enum!.values;
      for (const [name, own] of Object.entries(byPlatform.android)) expect(a[own], `${key} ${name}`).toBeDefined();
      for (const [name, own] of Object.entries(byPlatform.ios)) expect(i[own], `${key} ${name}`).toBeDefined();
      for (const name of Object.keys(byPlatform.android)) if (name in byPlatform.ios) expect(a[byPlatform.android[name]!]).toBe(i[byPlatform.ios[name]!]);
    }
    const shared = Object.values(typedOptionNames.shared).filter((k) => optionEntry('android', k)!.type === 'enum');
    expect(Object.keys(sharedEnumNames).sort()).toEqual(shared.sort());
  });
});

describe('the generated field types match the table types', () => {
  const text = readFileSync(resolve(__dirname, '../packages/plugin/src/privacy/generated/launch-options.ts'), 'utf8');
  const fields = (title: string): Map<string, string> => {
    const body = text.match(new RegExp(`export interface ${title} \\{\\n([\\s\\S]*?)\\n\\}\\n`))![1]!;
    return new Map([...body.matchAll(/^ {2}(\w+)\?: (.+);$/gm)].map((m) => [m[1]!, m[2]!]));
  };
  const expected = (key: string, group: 'shared' | 'ios' | 'android'): string => {
    const a = optionEntry('android', key);
    const i = optionEntry('ios', key);
    const e = (a ?? i)!;
    let ts: string;
    if (e.type === 'enum') {
      const names = group === 'shared' ? Object.keys(sharedEnumNames[key]!.android).concat(Object.keys(sharedEnumNames[key]!.ios)) : Object.keys(e.enum!.values);
      ts = [...new Set(names)].sort().map((n) => `'${n}'`).join(' | ');
    } else {
      ts = { boolean: 'boolean', int: 'number', float: 'number', string: 'string', map: 'Readonly<Record<string, unknown>>', list: 'readonly unknown[]' }[e.type]!;
    }
    const nullable = group === 'shared' ? a!.default === null && i!.default === null : e.default === null;
    return nullable ? `${ts} | null` : ts;
  };
  for (const [group, title] of [['shared', 'SharedLaunchOptions'], ['ios', 'IosLaunchOptions'], ['android', 'AndroidLaunchOptions']] as const) {
    it(`${title} has one field per ${group} name, typed from the table`, () => {
      const f = fields(title);
      const names = typedOptionNames[group] as Record<string, string>;
      expect([...f.keys()].sort()).toEqual(Object.keys(names).sort());
      for (const [name, key] of Object.entries(names)) expect(f.get(name), name).toBe(expected(key, group));
    });
  }
});

describe('deprecated options carry a @deprecated tag the compiler reads', () => {
  it('exactly the options the tables mark deprecated on every platform that registers them', () => {
    const file = resolve(__dirname, '../packages/plugin/src/privacy/generated/launch-options.ts');
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2020, true);
    const tagged: string[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isPropertySignature(n) && ts.getJSDocDeprecatedTag(n)) tagged.push((n.name as ts.Identifier).text);
      ts.forEachChild(n, visit);
    };
    visit(source);
    const names = { ...typedOptionNames.shared, ...typedOptionNames.ios, ...typedOptionNames.android } as Record<string, string>;
    const expected = Object.entries(names)
      .filter(([, key]) => [optionEntry('android', key), optionEntry('ios', key)].filter((e) => e !== undefined).every((e) => e!.deprecated !== undefined))
      .map(([name]) => name);
    expect(expected.length).toBeGreaterThan(0);
    expect(tagged.sort()).toEqual(expected.sort());
  });
});

describe('the typed shape (compiled with the TypeScript compiler)', () => {
  it('accepts the documented forms and refuses typos, wrong values and wrong sections', () => {
    const file = resolve(__dirname, 'fixtures/typed-launch-options.ts');
    const program = ts.createProgram([file], {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
    });
    const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => `${d.file ? join(d.file.fileName.split('/').slice(-2).join('/')) : ''}:${d.file ? d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1 : 0} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    expect(diagnostics).toEqual([]);
    expect(readFileSync(file, 'utf8').match(/^\/\/ @ts-expect-error/gm)!.length).toBe(6);
  });
});

describe('typed options at launch', () => {
  it('a typed object reaches native as the raw map', async () => {
    const { bugsee, sent } = setup('android');
    await bugsee.launch(TOKEN, { captureCrashSignals: 63, captureLogs: false, captureLogsLevel: 'Warning', android: { captureVideoMode: 'V2' }, ios: { captureBluetoothStatus: true } });
    expect(sent()).toEqual({ [CRASH]: 63, 'com.bugsee.option.capture.logs': false, 'com.bugsee.option.capture.logs.level': 'Warning', 'com.bugsee.option.capture.video.mode': 'V2' });
  });

  it('the section of the other platform is ignored and named in the diagnostic, so one object serves both', async () => {
    const options = { captureCrashSignals: 63, ios: { reportingUiStyle: 'Dusk' as const, captureBluetoothStatus: true }, android: { captureVideoMode: 'V2' as const } };
    const ios = setup('ios');
    await ios.bugsee.launch(TOKEN, options);
    expect(ios.sent()).toEqual({ [CRASH]: 63, 'com.bugsee.option.reporting.ui.style': 1, 'com.bugsee.option.capture.bluetooth-status': true });
    expect(ios.lines.some((l) => l.includes('dropped') && l.includes('com.bugsee.option.capture.video.mode'))).toBe(true);
    const android = setup('android');
    await android.bugsee.launch(TOKEN, options);
    expect(android.sent()).toEqual({ [CRASH]: 63, 'com.bugsee.option.capture.video.mode': 'V2' });
    expect(android.lines.some((l) => l.includes('dropped') && l.includes('com.bugsee.option.reporting.ui.style'))).toBe(true);
  });

  it('a shared enum name means the platform own constant (the same name, or the declared alias)', async () => {
    const options = { captureCrashSignals: 0, reportingDefaultsBugPriority: 'VeryLow' as const, reportingDefaultsCrashPriority: 'Low' as const };
    const android = setup('android');
    await android.bugsee.launch(TOKEN, options);
    expect(android.sent()).toMatchObject({ 'com.bugsee.option.reporting.defaults.bug-priority': 'VeryLow', 'com.bugsee.option.reporting.defaults.crash-priority': 'VeryLow' });
    const ios = setup('ios');
    await ios.bugsee.launch(TOKEN, options);
    expect(ios.sent()).toMatchObject({ 'com.bugsee.option.reporting.defaults.bug-priority': 1, 'com.bugsee.option.reporting.defaults.crash-priority': 1 });
  });

  it('a name the platform lacks is refused on it only (Raw frame rate is Android only)', async () => {
    const android = setup('android');
    await android.bugsee.launch(TOKEN, { captureCrashSignals: 0, captureVideoFrameRate: 'Raw' });
    expect(android.sent()['com.bugsee.option.capture.video.frame-rate']).toBe('Raw');
    const ios = setup('ios');
    await expect(ios.bugsee.launch(TOKEN, { captureCrashSignals: 0, captureVideoFrameRate: 'Raw' })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(ios.mock.named('launch')).toHaveLength(0);
    expect(ios.lines).toEqual(['bugsee: launch.options rejected com.bugsee.option.capture.video.frame-rate']);
  });

  it('several bad names at once: the launch is refused and only one rejection is named', async () => {
    const { bugsee, lines } = setup('android');
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogz: 1, ios: { alsoWrong: 2 } } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    // Expansion rejects before the gate sees the unknown top-level name, so the section name is the one named.
    expect(lines).toEqual(['bugsee: launch.options rejected ios.alsoWrong']);
  });

  it('typed and raw forms mix; the same value twice is fine, different values reject', async () => {
    const ok = setup('android');
    await ok.bugsee.launch(TOKEN, { captureCrashSignals: 63, captureLogs: false, 'com.bugsee.option.capture.logs': false, 'com.bugsee.option.capture.network': false });
    expect(ok.sent()).toEqual({ [CRASH]: 63, 'com.bugsee.option.capture.logs': false, 'com.bugsee.option.capture.network': false });
    for (const platform of ['android', 'ios'] as const) {
      const bad = setup(platform);
      await expect(bad.bugsee.launch(TOKEN, { captureCrashSignals: 63, captureLogs: false, 'com.bugsee.option.capture.logs': true })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
      expect(bad.mock.named('launch')).toHaveLength(0);
      expect(bad.lines.some((l) => l.includes('launch.options rejected com.bugsee.option.capture.logs'))).toBe(true);
    }
    const rawVersusTyped = setup('ios');
    await expect(rawVersusTyped.bugsee.launch(TOKEN, { [CRASH]: 1, captureCrashSignals: 2 })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    const sectionVersusRaw = setup('android');
    await expect(sectionVersusRaw.bugsee.launch(TOKEN, { [CRASH]: 0, android: { captureVideoMode: 'V2' }, 'com.bugsee.option.capture.video.mode': 'V1' } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    // The conflict check also covers the section of the other platform: both platforms refuse this object.
    const otherPlatform = setup('ios');
    await expect(otherPlatform.bugsee.launch(TOKEN, { [CRASH]: 0, android: { captureVideoMode: 'V2' }, 'com.bugsee.option.capture.video.mode': 'V1' } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(otherPlatform.mock.named('launch')).toHaveLength(0);
    // A raw key set to undefined was never accepted; typed undefined is only "not set".
    const rawUndefined = setup('android');
    await expect(rawUndefined.bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogs: false, 'com.bugsee.option.capture.logs': undefined } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
  });

  it('values in the other platform section are not checked, only dropped and named', async () => {
    const ios = setup('ios');
    await ios.bugsee.launch(TOKEN, { captureCrashSignals: 0, android: { captureVideoMode: 'V9' as never, detectExitLowMemory: 'x' as never } });
    expect(ios.sent()).toEqual({ [CRASH]: 0 });
    expect(ios.lines.some((l) => l.includes('dropped') && l.includes('com.bugsee.option.capture.video.mode'))).toBe(true);
    expect(ios.lines.join('\n')).not.toContain('V9');
  });

  it('a typed value is still checked by the gate', async () => {
    for (const platform of ['android', 'ios'] as const) {
      const own = platform === 'android' ? { android: { captureVideoMode: 'V9' } } : { ios: { reportingUiStyle: 'Neon' } };
      for (const bad of [{ captureLogs: 'yes' }, { captureLogsLevel: 'Loud' }, { captureLogsLevel: 4 }, { configDuration: 1.5 }, own]) {
        const { bugsee, mock } = setup(platform);
        await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, ...bad } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
        expect(mock.named('launch')).toHaveLength(0);
      }
    }
  });

  it('an unknown typed name, an unknown name in a section and a malformed section reject, naming the key and never the value', async () => {
    for (const bad of [{ captureLogz: 'secret-value' }, { ios: { captureLogz: 'secret-value' } }, { android: { captureLogs: 'secret-value' } }, { ios: 'secret-value' }, { android: [1] }, { ios: null }, { android: new Map([['captureVideoMode', 'V2']]) }, { ios: new Date() }, { ios: new (class S { captureBluetoothStatus = true })() }]) {
      const { bugsee, mock, lines } = setup('ios');
      await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, ...bad } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
      expect(mock.named('launch')).toHaveLength(0);
      expect(lines.join('\n')).not.toContain('secret-value');
      const named = 'captureLogz' in bad ? 'captureLogz' : 'ios' in bad && typeof (bad as { ios: unknown }).ios === 'object' && (bad as { ios: object | null }).ios !== null && 'captureLogz' in (bad as { ios: object }).ios ? 'ios.captureLogz' : 'android' in bad && !Array.isArray(bad.android) && !(bad.android instanceof Map) ? 'android.captureLogs' : 'ios' in bad ? 'ios' : 'android';
      expect(lines, JSON.stringify(Object.keys(bad))).toEqual([`bugsee: launch.options rejected ${named}`]);
    }
    const { bugsee, lines } = setup('android');
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, ios: { captureLogz: 1 } } as never)).rejects.toBeDefined();
    expect(lines.some((l) => l.includes('launch.options rejected ios.captureLogz'))).toBe(true);
  });

  it('a Proxy that throws from getPrototypeOf, or a revoked one, as a section or as the options, rejects with the code only', async () => {
    const proto = new Proxy({}, { getPrototypeOf() { throw new Error('native-looking text'); } });
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    for (const options of [{ captureCrashSignals: 0, ios: proto }, revoked]) {
      const t = setup('ios');
      await expect(t.bugsee.launch(TOKEN, options as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid', message: 'bugsee.launch.invalid' });
      expect(t.mock.named('launch')).toHaveLength(0);
      expect(t.lines.join('\n')).not.toContain('native-looking');
    }
  });

  it('a typed value of undefined means not set; a throwing getter rejects with the code only', async () => {
    const { bugsee, sent } = setup('android');
    await bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogs: undefined, ios: undefined, android: { captureVideoMode: undefined } });
    expect(sent()).toEqual({ [CRASH]: 0 });
    const getter = { captureCrashSignals: 0, get captureLogs(): boolean { throw new Error('native-looking text'); } };
    const other = setup('android');
    await expect(other.bugsee.launch(TOKEN, getter)).rejects.toMatchObject({ code: 'bugsee.launch.invalid', message: 'bugsee.launch.invalid' });
    const nested = { captureCrashSignals: 0, android: { get captureVideoMode(): string { throw new Error('native-looking text'); } } };
    const inSection = setup('android');
    await expect(inSection.bugsee.launch(TOKEN, nested as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid', message: 'bugsee.launch.invalid' });
    expect(inSection.lines).toEqual(['bugsee: launch.options rejected android.captureVideoMode']);
    // A Proxy whose traps throw, as the options object or as a section: the code only, no diagnostic text.
    const trap = new Proxy({}, { ownKeys() { throw new Error('native-looking text'); } });
    for (const options of [trap, { captureCrashSignals: 0, ios: trap }]) {
      const t = setup('ios');
      await expect(t.bugsee.launch(TOKEN, options as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid', message: 'bugsee.launch.invalid' });
      expect(t.mock.named('launch')).toHaveLength(0);
      expect(t.lines.join('\n')).not.toContain('native-looking');
    }
  });

  it('typed detectCrash: false turns the JS crash capture off like the raw key', async () => {
    const target = { listeners: [] as string[], addEventListener(t: string) { this.listeners.push(t); }, removeEventListener() {} };
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, eventTarget: target as never });
    await bugsee.launch(TOKEN, { captureCrashSignals: 0, detectCrash: false });
    expect(target.listeners).toEqual([]);
  });

  it('the web platform does nothing for typed options too (one diagnostic, as for raw options), after checking them', async () => {
    const mock = new MockBridge();
    const lines: string[] = [];
    const web = createBugsee({ bridge: mock.bridge, platform: 'web', sink: (l) => lines.push(l) });
    await web.launch(TOKEN, { captureCrashSignals: 0, captureLogs: false, ios: { captureAvplayer: true }, android: { detectThreadLeaks: true } } as never);
    expect(mock.calls).toHaveLength(0);
    expect(lines).toEqual(['bugsee: launch unsupported on web']);
  });

  it('the web platform refuses options neither platform accepts, naming the key and never calling native', async () => {
    const mock = new MockBridge();
    const lines: string[] = [];
    const web = createBugsee({ bridge: mock.bridge, platform: 'web', sink: (l) => lines.push(l) });
    for (const bad of [{ captureLogz: 1 }, { 'com.bugsee.option.capture.logz': true }, { captureLogs: 'secret-value' }, { 'com.bugsee.option.$$internal-example': 1 }]) {
      await expect(web.launch(TOKEN, bad as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    }
    expect(mock.calls).toHaveLength(0);
    expect(lines.filter((l) => l.includes('launch.options rejected'))).toHaveLength(4);
    expect(lines.join('\n')).not.toContain('secret-value');
    // a wrong value for a key only one platform has is caught on web too (the answer does not depend on the order of the keys)
    const raw = { 'com.bugsee.option.capture.video.frame-rate': 'Raw', 'com.bugsee.option.capture.avplayer': 'yes' };
    await expect(web.launch(TOKEN, raw)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(web.launch(TOKEN, Object.fromEntries(Object.entries(raw).reverse()))).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(web.launch(TOKEN, { 'com.bugsee.option.detect.thread_leaks': 'yes' })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(web.launch(TOKEN, { android: { detectThreadLeaks: 'yes' } } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(web.launch(TOKEN, { ios: { captureAvplayer: 'yes' } } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(web.launch(TOKEN, { android: { detectThreadLeaks: true }, ios: { captureAvplayer: true } })).resolves.toBeUndefined();
    // each platform refuses a different key: no launch on either, though every key suits one of them
    await expect(web.launch(TOKEN, { 'com.bugsee.option.capture.video.frame-rate': 'Raw', 'com.bugsee.option.reporting.defaults.bug-priority': 'Low' })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    // a typed shared enum name iOS lacks (right for Android) does not stop the iOS-only key beside it from being judged
    await expect(web.launch(TOKEN, { captureVideoFrameRate: 'Raw', ios: { captureAvplayer: 'yes' } } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(web.launch(TOKEN, { captureVideoFrameRate: 'Raw', ios: { captureAvplayer: true } } as never)).resolves.toBeUndefined();
    // right for one platform only: accepted
    await expect(web.launch(TOKEN, { 'com.bugsee.option.capture.video.frame-rate': 'Raw' })).resolves.toBeUndefined();
    await expect(web.launch(TOKEN)).resolves.toBeUndefined();
  });
});

describe('conflicts and equal meanings', () => {
  it('a shared enum name is matched exactly; a section value goes to the same check as a raw value', async () => {
    for (const platform of ['android', 'ios'] as const) {
      const wrongCase = setup(platform);
      await expect(wrongCase.bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogsLevel: 'warning' } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    }
    const section = setup('android');
    await section.bugsee.launch(TOKEN, { captureCrashSignals: 0, android: { captureVideoMode: 'v2' } } as never);
    const raw = setup('android');
    await raw.bugsee.launch(TOKEN, { captureCrashSignals: 0, 'com.bugsee.option.capture.video.mode': 'v2' });
    expect(section.sent()).toEqual(raw.sent());
  });
  it('a getter that throws names its key in the diagnostic and nothing else', async () => {
    const { bugsee, lines } = setup('android');
    const internal = { captureCrashSignals: 0, get 'com.bugsee.option.$$internal-example'(): boolean { throw new Error('native-looking text'); } };
    await expect(bugsee.launch(TOKEN, internal as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid', message: 'bugsee.launch.invalid' });
    expect(lines).toEqual(['bugsee: launch.options rejected com.bugsee.option.$$internal-example']);
  });
  it('typed and raw spellings that differ only in case conflict (the comparison is exact)', async () => {
    const { bugsee, mock } = setup('android');
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogsLevel: 'Warning', 'com.bugsee.option.capture.logs.level': 'warning' })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(mock.named('launch')).toHaveLength(0);
  });
  it('the same meaning under two names is accepted: typed VeryLow with raw Low on iOS', async () => {
    const { bugsee, sent } = setup('ios');
    await bugsee.launch(TOKEN, { captureCrashSignals: 0, reportingDefaultsBugPriority: 'VeryLow', 'com.bugsee.option.reporting.defaults.bug-priority': 'Low' });
    expect(sent()['com.bugsee.option.reporting.defaults.bug-priority']).toBe(1);
  });
  it('the alias works from either side, and a typed null reaches native for an option whose default is null', async () => {
    const android = setup('android');
    await android.bugsee.launch(TOKEN, { captureCrashSignals: 0, reportingDefaultsBugPriority: 'Low', 'com.bugsee.option.reporting.defaults.bug-priority': 'VeryLow' });
    expect(android.sent()['com.bugsee.option.reporting.defaults.bug-priority']).toBe('VeryLow');
    const ios = setup('ios');
    await ios.bugsee.launch(TOKEN, { captureCrashSignals: 0, ios: { configBuildTarget: null } });
    expect(ios.sent()['com.bugsee.option.config.build-target']).toBeNull();
    const refused = setup('ios');
    await expect(refused.bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogs: null } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
  });
  it('a raw other-platform key set to undefined conflicts with a typed value of that option', async () => {
    const { bugsee, mock } = setup('android');
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, ios: { captureBluetoothStatus: true }, 'com.bugsee.option.capture.bluetooth-status': undefined } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(mock.named('launch')).toHaveLength(0);
  });
  it('a conflict names the key and never a value', async () => {
    const { bugsee, lines } = setup('android');
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogsLevel: 'Warning', 'com.bugsee.option.capture.logs.level': 'secret-value' })).rejects.toBeDefined();
    expect(lines.some((l) => l.includes('launch.options rejected com.bugsee.option.capture.logs.level'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/secret-value|Warning/);
  });
  it('every key of the object is read, so a throwing getter rejects even on a key meant for the other platform', async () => {
    const { bugsee, mock } = setup('android');
    const other = { captureCrashSignals: 0, get 'com.bugsee.option.capture.bluetooth-status'(): boolean { throw new Error('native-looking text'); } };
    await expect(bugsee.launch(TOKEN, other as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid', message: 'bugsee.launch.invalid' });
    expect(mock.named('launch')).toHaveLength(0);
  });
});

describe('a refused typed launch and the lifecycle listeners', () => {
  it('after a stop, a rejected typed launch calls nothing native and tells no listener; a valid one then works', async () => {
    const { bugsee, mock } = setup('ios');
    const statuses: string[] = [];
    const events: unknown[] = [];
    bugsee.onStatusChange((s) => statuses.push(s));
    bugsee.onLifecycleEvent((e) => events.push(e));
    await bugsee.launch(TOKEN, { captureCrashSignals: 63 });
    await bugsee.stop();
    const before = [statuses.length, events.length, mock.named('launch').length];
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 63, [CRASH]: 0 })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 63, android: { captureVideoMode: 'Nope' as never }, ios: 5 as never })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect([statuses.length, events.length, mock.named('launch').length]).toEqual(before);
    expect(bugsee.isLaunched()).toBe(false);
    expect(bugsee.getStatus()).toBeUndefined();
    await bugsee.launch(TOKEN, { captureCrashSignals: 63, captureLogsLevel: 'Info' });
    expect(mock.named('launch')).toHaveLength(before[2]! + 1);
  });
});

describe('names that are also prototype members', () => {
  it('are not typed names, section names or enum names', async () => {
    for (const bad of [{ constructor: 1 }, { toString: 1 }, { ios: { constructor: 1 } }, { android: { toString: 1 } }, { captureLogsLevel: 'constructor' }, { captureLogsLevel: 'toString' }]) {
      for (const platform of ['android', 'ios'] as const) {
        const t = setup(platform);
        await expect(t.bugsee.launch(TOKEN, { captureCrashSignals: 0, ...bad } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
        expect(t.mock.named('launch')).toHaveLength(0);
      }
    }
    const proto = setup('ios');
    await expect(proto.bugsee.launch(TOKEN, JSON.parse('{"captureCrashSignals":0,"__proto__":1,"ios":{"__proto__":2}}'))).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    const inSection = setup('ios');
    await expect(inSection.bugsee.launch(TOKEN, JSON.parse('{"captureCrashSignals":0,"ios":{"__proto__":2}}'))).rejects.toBeDefined();
    expect(inSection.lines).toEqual(['bugsee: launch.options rejected ios.__proto__']);
  });
  it('a section without a prototype is accepted, and a Proxy get trap that throws names its key only', async () => {
    const t = setup('ios');
    await t.bugsee.launch(TOKEN, { captureCrashSignals: 0, ios: Object.assign(Object.create(null) as object, { captureBluetoothStatus: true }) } as never);
    expect(t.sent()['com.bugsee.option.capture.bluetooth-status']).toBe(true);
    const trap = new Proxy({ captureLogs: true }, { get() { throw new Error('native-looking text'); } });
    const u = setup('ios');
    await expect(u.bugsee.launch(TOKEN, trap as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(u.lines.join('\n')).not.toContain('native-looking');
    expect(u.lines).toEqual(['bugsee: launch.options rejected captureLogs']);
  });
});

describe('a refused typed launch and a blackout asked for before launch', () => {
  it('a rejected launch asks native for nothing and leaves the blackout alone; the next valid launch goes through without a second start', async () => {
    const { bugsee, mock } = setup('android');
    await bugsee.startBlackout();
    mock.calls.length = 0;
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogz: true } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogs: true, 'com.bugsee.option.capture.logs': false })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(mock.calls).toEqual([]);
    await bugsee.launch(TOKEN, { captureCrashSignals: 0, captureLogs: true });
    const methods = mock.calls.map((c) => c.method);
    expect(methods).toContain('launch');
    expect(methods).not.toContain('startBlackout'); // native already holds the blackout asked for before launch
    expect(mock.calls.map((c) => c.method)).not.toContain('endBlackout');
  });
});

describe('expandLaunchOptions', () => {
  it('leaves a non-object for the gate to judge, and does not touch the caller object', () => {
    for (const v of [undefined, null, 5, 'x', [1]]) expect(expandLaunchOptions('android', v)).toBe(v);
    const input = { captureLogs: true, ios: { captureBluetoothStatus: true } };
    const copy = JSON.parse(JSON.stringify(input));
    expandLaunchOptions('ios', input);
    expect(input).toEqual(copy);
  });
  it('expands a non-plain top-level object from its own enumerable keys; a Map or a Date gives an empty map', () => {
    class Holder {
      captureLogs = false;
      ios = { captureBluetoothStatus: true };
    }
    expect(expandLaunchOptions('ios', new Holder())).toEqual({ 'com.bugsee.option.capture.logs': false, 'com.bugsee.option.capture.bluetooth-status': true });
    expect(expandLaunchOptions('ios', new Map([['captureLogs', true]]))).toEqual({});
    expect(expandLaunchOptions('ios', new Date())).toEqual({});
  });
  it('passes an unrecognised name through unchanged, so the gate decides', () => {
    expect(expandLaunchOptions('ios', { whatever: 1, 'com.bugsee.option.nope': 2 })).toEqual({ whatever: 1, 'com.bugsee.option.nope': 2 });
  });
});

describe('the generator refuses what it cannot type', () => {
  const entry = (key: string, type = 'boolean', extra: object = {}) => ({ key, type, default: false, ...extra });
  const tables = (android: object[], ios: object[]) => ({ android: { options: android }, ios: { options: ios } });
  const crash = entry('com.bugsee.option.capture.crash-signals', 'int');
  it('two keys that give one typed name', () => {
    expect(() => renderLaunch(tables([crash, entry('com.bugsee.option.a.b-c'), entry('com.bugsee.option.a.b.c')], []))).toThrow(/typed name aBC/);
  });
  it('a shared key whose type differs between the platforms', () => {
    expect(() => renderLaunch(tables([crash, entry('com.bugsee.option.x.y')], [entry('com.bugsee.option.x.y', 'int')]))).toThrow(/type boolean on Android and int on iOS/);
  });
  it('a key outside the common prefix', () => {
    expect(() => renderLaunch(tables([crash, entry('other.x')], []))).toThrow(/outside com\.bugsee\.option\./);
  });
  it('a shared key flagged nativeUnsupported on Android', () => {
    expect(() => renderLaunch(tables([crash, entry('com.bugsee.option.x.y', 'boolean', { nativeUnsupported: true })], [entry('com.bugsee.option.x.y')]))).toThrow(/nativeUnsupported on Android and registered on iOS/);
  });
  it('an iOS key flagged nativeUnsupported', () => {
    expect(() => renderLaunch(tables([crash], [entry('com.bugsee.option.x.y', 'boolean', { nativeUnsupported: true })]))).toThrow(/nativeUnsupported on iOS/);
  });
  it('a shared enum name with different values on the platforms', () => {
    const e = (v: number) => ({ name: 'E', values: { A: v } });
    expect(() => renderLaunch(tables([crash, entry('com.bugsee.option.x.e', 'enum', { enum: e(1), default: 'A' })], [entry('com.bugsee.option.x.e', 'enum', { enum: e(2), default: 'A' })]))).toThrow(/different values/);
  });
  it('a name that only shares its number with a name on the other platform is not an alias', () => {
    const e = (values: object) => ({ name: 'E', values });
    const t = tables(
      [crash, entry('com.bugsee.option.x.e', 'enum', { enum: e({ Raw: 4, Low: 1 }), default: 'Low' }), entry('com.bugsee.option.x.s', 'enum', { enum: e({ VeryLow: 1 }), default: 'VeryLow' })],
      [entry('com.bugsee.option.x.e', 'enum', { enum: e({ Ultra: 4, Low: 1 }), default: 'Low' }), entry('com.bugsee.option.x.s', 'enum', { enum: e({ Low: 1 }), default: 'Low' })],
    );
    const text = renderLaunch(t) as string;
    expect(text).toMatch(/android: \{[^}]*'Raw': 'Raw'/);
    expect(text).not.toMatch(/ios: \{[^}]*'Raw'/);
    expect(text).not.toMatch(/android: \{[^}]*'Ultra'/);
    expect(text).toMatch(/'VeryLow': 'Low'/);
  });
  it('an alias whose two names have different values', () => {
    const e = (values: object) => ({ name: 'E', values });
    expect(() =>
      renderLaunch(tables([crash, entry('com.bugsee.option.x.s', 'enum', { enum: e({ VeryLow: 1 }), default: 'VeryLow' })], [entry('com.bugsee.option.x.s', 'enum', { enum: e({ Low: 2 }), default: 'Low' })])),
    ).toThrow(/alias VeryLow\/Low has different values/);
  });
  it('an alias no option uses', () => {
    expect(() => renderLaunch(tables([crash], []))).toThrow(/ENUM_ALIASES/);
  });
});
