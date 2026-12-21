// Cross-package checks that no single work package owns. Each compares two or more independently
// written copies of one fact. A missing copy is a FAILURE, never a skip.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BODY_ABSENCE_REASONS, LOG_LEVEL, LOG_SOURCE, NETWORK_EVENT_FIELDS, WRAPPER_TYPE, WRAPPER_VERSION } from '../packages/plugin/src/core/index';
import { SEVERITY_MAX, SEVERITY_MIN } from '../packages/plugin/src/privacy/report-values';
import { MAX_RECTS_PER_PUBLISH } from '../packages/plugin/src/privacy/secure-regions';
import enums from '../packages/plugin/src/privacy/generated/enums.json';

const root = resolve(__dirname, '..');
const plugin = join(root, 'packages/plugin');
const read = (p: string): string => readFileSync(join(plugin, p), 'utf8');
const javaDir = 'android/src/main/java/com/bugsee/capacitor';
const contract = readFileSync(join(root, 'docs/bridge-contract.md'), 'utf8');

function one(text: string, re: RegExp, what: string): string {
  const m = re.exec(text);
  if (!m || m[1] === undefined) throw new Error(`copy not found: ${what}`);
  return m[1];
}

function javaStringSet(text: string, declaration: RegExp, what: string): string[] {
  const body = one(text, declaration, what);
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string).sort();
}

const swiftDir = 'ios/Sources/BugseePlugin';

describe('wrapper type string agrees everywhere', () => {
  it('TS equals Android', () => {
    expect(one(read(`${javaDir}/WrapperIdentity.java`), /WRAPPER_TYPE\s*=\s*"([^"]+)"/, 'android type')).toBe(WRAPPER_TYPE);
  });
  it('TS equals iOS (the type also keys the iOS crash-signal defaults)', () => {
    expect(one(read(`${swiftDir}/Constants.swift`), /wrapperType\s*=\s*"([^"]+)"/, 'ios type')).toBe(WRAPPER_TYPE);
  });
});

describe('wrapper version agrees everywhere and equals package.json', () => {
  const pkg = JSON.parse(read('package.json')).version as string;
  it('TS', () => expect(WRAPPER_VERSION).toBe(pkg));
  it('Android', () => expect(one(read(`${javaDir}/WrapperIdentity.java`), /WRAPPER_VERSION\s*=\s*"([^"]+)"/, 'android version')).toBe(pkg));
  it('iOS', () => expect(one(read(`${swiftDir}/Constants.swift`), /wrapperVersion\s*=\s*"([^"]+)"/, 'ios version')).toBe(pkg));
});

describe('enum values: the wrapper-side constants equal the SDK values extracted from both SDKs', () => {
  it('log level: TS equals Android LogLevel and iOS BugseeLogLevel (minus Invalid)', () => {
    const android = enums.android.LogLevel as Record<string, number>;
    const ios = enums.ios.BugseeLogLevel as Record<string, number>;
    for (const [name, value] of Object.entries(LOG_LEVEL)) {
      expect(android[name], `android ${name}`).toBe(value);
      expect(ios[`BugseeLogLevel${name}`], `ios ${name}`).toBe(value);
    }
    expect(Object.keys(LOG_LEVEL).length).toBe(Object.keys(android).length);
  });
  it('log source: every source the wrapper may claim has the same value on both SDKs', () => {
    const android = enums.android.LogSource as Record<string, number>;
    const ios = enums.ios.BGSLogEventSource as Record<string, number>;
    for (const [name, value] of Object.entries(LOG_SOURCE)) {
      expect(android[name], `android ${name}`).toBe(value);
      expect(ios[`BGSLogEventSource${name}`], `ios ${name}`).toBe(value);
    }
    // a source the wrapper must never claim stays unclaimed
    expect(Object.values(LOG_SOURCE)).not.toContain(android['Bugsee']);
    expect(Object.values(LOG_SOURCE)).not.toContain(android['Internal']);
  });
});

describe('network event schema agrees between JS and Android (A2)', () => {
  it('the JS field list equals the Android NETWORK_FIELDS set', () => {
    const java = javaStringSet(read(`${javaDir}/ChannelBridge.java`), /NETWORK_FIELDS\s*=\s*new HashSet<>\(Arrays\.asList\(([\s\S]*?)\)\);/, 'android network fields');
    expect(java).toEqual(Object.keys(NETWORK_EVENT_FIELDS).sort());
  });
  it('the JS field list equals the iOS knownFields set', () => {
    const swift = one(read(`${swiftDir}/NetworkWire.swift`), /knownFields:\s*Set<String>\s*=\s*\[([\s\S]*?)\]/, 'ios network fields');
    const names = [...swift.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string).sort();
    expect(names).toEqual(Object.keys(NETWORK_EVENT_FIELDS).sort());
  });
  it('the iOS stage names equal the seven contract strings (A19)', () => {
    const fromContract = one(contract, /Wire stage spelling for[^:]*:\s*([^.\n]+)\./, 'contract stages');
    const listed = [...fromContract.matchAll(/`([a-z]+)`/g)].map((m) => m[1] as string).sort();
    expect(listed).toHaveLength(7);
    const swift = one(read(`${swiftDir}/NetworkWire.swift`), /static let stages:\s*Set<String>\s*=\s*\[([^\]]+)\]/, 'ios stages');
    expect([...swift.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string).sort()).toEqual(listed);
  });
  it('iOS accepts exactly the five contract body absence reasons', () => {
    const swift = one(read(`${swiftDir}/NetworkWire.swift`), /absenceReasons:\s*\[String:\s*String\]\s*=\s*\[([\s\S]*?)\n    \]/, 'ios reasons');
    const keys = [...swift.matchAll(/^\s*"([a-z_]+)":/gm)].map((m) => m[1] as string).sort();
    expect(keys).toEqual([...BODY_ABSENCE_REASONS].sort());
  });
  it('the body absence reasons are the five contract strings in JS, the contract and Android', () => {
    const fromContract = one(contract, /`bodyAbsenceReason`[^:]*is one of:\s*([^;\n]+)/, 'contract reasons');
    const listed = [...fromContract.matchAll(/`([a-z_]+)`/g)].map((m) => m[1] as string).sort();
    expect(listed).toEqual([...BODY_ABSENCE_REASONS].sort());
    // Android's shipped set is derived from the SDK enum itself (no literals in the shipped source); the enum's values are the five names:
    const bridge = read(`${javaDir}/ChannelBridge.java`);
    expect(bridge).toMatch(/BODY_ABSENCE_REASONS\s*=\s*deriveBodyAbsenceReasons\(\)/);
    expect(bridge).toMatch(/NetworkEvent\.NetworkBodyAbsenceReason\.values\(\)/);
  });
});

describe('the reject reason set is closed and identical in the contract, TS, Android and iOS (contract rules, A21)', () => {
  const documented = (() => {
    const line = one(contract, /where `<reason>` is one of ([^\n]+)/, 'contract reasons');
    return [...new Set([...line.matchAll(/`([a-z]+)`/g)].map((m) => m[1] as string))].sort();
  })();
  it('the contract documents exactly invalid, unavailable, failed, stale', () => {
    expect(documented).toEqual(['failed', 'invalid', 'stale', 'unavailable']);
  });
  it('TS core: the Reason type and the code pattern', () => {
    const errors = read('src/core/errors.ts');
    const type = one(errors, /export type Reason\s*=\s*([^;]+);/, 'ts reason type');
    expect([...type.matchAll(/'([a-z]+)'/g)].map((m) => m[1] as string).sort()).toEqual(documented);
    const pattern = one(errors, /CODE_RE\s*=\s*\/\^bugsee[^(]*\(([a-z|]+)\)\$\//, 'ts code pattern');
    expect(pattern.split('|').sort()).toEqual(documented);
  });
  it('Android Outcome.Reason', () => {
    const body = one(read(`${javaDir}/Outcome.java`), /enum Reason\s*\{([\s\S]*?);/, 'android reasons');
    expect([...body.matchAll(/\("([a-z]+)"\)/g)].map((m) => m[1] as string).sort()).toEqual(documented);
  });
  it('iOS BridgeFailure.Reason', () => {
    const body = one(read(`${swiftDir}/BridgeFailure.swift`), /enum Reason[^{]*\{([\s\S]*?)\n    \}/, 'ios reasons');
    expect([...body.matchAll(/case\s+([a-z]+)/g)].map((m) => m[1] as string).sort()).toEqual(documented);
  });
  it('the privacy package matches the stale code exactly as the contract spells it', async () => {
    const { STALE_CODE } = await import('../packages/plugin/src/privacy/secure-regions');
    expect(STALE_CODE).toBe('bugsee.publishSecureRectangles.stale');
  });
});

describe('the per-publish rectangle cap is the same number in JS, Android and iOS (fail-closed fallback must rarely trigger)', () => {
  it('JS MAX_RECTS_PER_PUBLISH equals the Android and iOS native caps', () => {
    const android = Number(one(read(`${javaDir}/SecureRectangleStore.java`), /MAX_RECTS_PER_PUBLISH\s*=\s*(\d+)\s*;/, 'android cap'));
    const ios = Number(one(read(`${swiftDir}/Constants.swift`), /maxRectanglesPerPublish\s*=\s*(\d+)/, 'ios cap'));
    expect(android).toBe(MAX_RECTS_PER_PUBLISH);
    expect(ios).toBe(MAX_RECTS_PER_PUBLISH);
  });
});

describe('the raw-message scanner passes over the package as integrated', () => {
  it('exits 0 with no findings', () => {
    const out = execFileSync(process.execPath, [join(root, 'tools/privacy/raw-messages.mjs'), 'packages/plugin'], { cwd: root, encoding: 'utf8' });
    expect(out).toMatch(/0 findings/);
  });
});

describe('the phase 2 gap audit lists exactly the bridge methods that exist today', () => {
  const audit = readFileSync(join(root, 'docs/gap-audit.md'), 'utf8');
  const bridged = [...one(audit, /<!-- bridged:start -->([\s\S]*?)<!-- bridged:end -->/, 'audit bridged list').matchAll(/`([A-Za-z]+)`/g)]
    .map((m) => m[1] as string)
    .sort();
  const iface = one(read('src/core/bridge.ts'), /export interface BugseeWrapperBridge \{([\s\S]*)\n\}/, 'bridge interface');
  const declared = [...iface.matchAll(/^  ([A-Za-z]+)\(/gm)].map((m) => m[1] as string);
  const methods = [...new Set(declared)].sort();
  it('matches the TypeScript bridge interface', () => expect(bridged).toEqual(methods));
  it('matches the Android plugin methods', () => {
    const java = read(`${javaDir}/BugseeWrapperBridge.java`);
    const found = [...java.matchAll(/@PluginMethod[^\n]*\n\s*public void (\w+)\(/g)].map((m) => m[1] as string).sort();
    expect(found).toEqual(methods);
  });
});

describe('Android option allow-list (GeneratedOptions.java) agrees with the option registry (options.json)', () => {
  // Keys the registry knows for Android that are not public constants of the SDK's Options/NdkOptions classes, which is what the
  // Java allow-list holds (OptionsGateTest checks the list against the pinned AAR in both directions). Any other registry key
  // missing from the Java list means GeneratedOptions.java was not regenerated.
  const NOT_OPTION_CONSTANTS = [
    'com.bugsee.option.detect.memory_leaks',
    'com.bugsee.option.detect.memory_leaks.deep_sample_rate',
    'com.bugsee.option.detect.memory_leaks.mode',
    'com.bugsee.option.detect.thread_leaks',
  ];
  const registry = JSON.parse(read('src/privacy/generated/options.json')) as {
    android: { options: Array<{ key: string; type: string; enum?: { values: Record<string, unknown> } }> };
  };
  const entries = [...read(`${javaDir}/GeneratedOptions.java`).matchAll(/\{"([^"]+)", "([^"]+)", "([^"]*)"\}/g)].map((m) => ({
    key: m[1] as string,
    type: m[2] as string,
    names: m[3] as string,
  }));
  const byKey = new Map(registry.android.options.map((o) => [o.key, o]));

  it('the Java list is found', () => expect(entries.length).toBeGreaterThan(50));
  it('every Java entry is a registry key with the same type and enum names', () => {
    for (const e of entries) {
      const ts = byKey.get(e.key);
      expect(ts, e.key).toBeDefined();
      expect(e.type, e.key).toBe(ts!.type);
      if (e.type === 'enum') expect(e.names.split('|').sort(), e.key).toEqual(Object.keys(ts!.enum!.values).sort());
    }
  });
  it('every registry key is in the Java list, except the named non-constants', () => {
    const java = new Set(entries.map((e) => e.key));
    const missing = registry.android.options.map((o) => o.key).filter((k) => !java.has(k));
    expect(missing.sort()).toEqual([...NOT_OPTION_CONSTANTS].sort());
    // and the generator flags exactly those as nativeUnsupported, so JS never forwards them
    const flagged = (registry.android.options as Array<{ key: string; nativeUnsupported?: boolean }>).filter((o) => o.nativeUnsupported).map((o) => o.key);
    expect(flagged.sort()).toEqual([...NOT_OPTION_CONSTANTS].sort());
  });
});

describe('iOS option allow-list (GeneratedOptions.swift) agrees with the option registry (options.json)', () => {
  const registry = JSON.parse(read('src/privacy/generated/options.json')) as { ios: { options: Array<{ key: string }> } };
  const swiftKeys = [...read('ios/Sources/BugseePlugin/GeneratedOptions.swift').matchAll(/^\s+"([a-z][^"]+)",$/gm)].map((m) => `com.bugsee.option.${m[1] as string}`);
  it('lists exactly the registry keys of iOS', () => {
    expect(swiftKeys.length).toBeGreaterThan(50);
    expect([...swiftKeys].sort()).toEqual(registry.ios.options.map((o) => o.key).sort());
  });
});

describe('bridge-contract.md amendment numbers', () => {
  // An amendment is a paragraph starting "**A<n>." or a heading "## A<n>."; addenda ("**A14 addendum") and the
  // parenthesised clarification headers ("**A17 (", "**A19 (") are not new numbers.
  const numbers = [...contract.matchAll(/^(?:\*\*|## )A(\d+)\./gm)].map((m) => Number(m[1]));
  it('each number is used once', () => {
    const dup = numbers.filter((n, i) => numbers.indexOf(n) !== i);
    expect(dup).toEqual([]);
  });
  it('the summary names the full range', () => {
    const max = Math.max(...numbers, 17, 19, 24);
    expect(contract).toContain(`(A1-A${max})`);
  });
});

describe('the report severity range (A31) is the same on TypeScript, Android and iOS', () => {
  it('Android constants', () => {
    const java = read(`${javaDir}/BridgeOps.java`);
    expect(Number(one(java, /static final int SEVERITY_MIN = (\d+);/, 'Android SEVERITY_MIN'))).toBe(SEVERITY_MIN);
    expect(Number(one(java, /static final int SEVERITY_MAX = (\d+);/, 'Android SEVERITY_MAX'))).toBe(SEVERITY_MAX);
  });
  it('iOS range check and default-priority range', () => {
    const core = read(`${swiftDir}/BridgeCore.swift`);
    expect(Number(one(core, /d >= (\d+), d <= \d+ else \{ return nil \}/, 'iOS severity lower bound'))).toBe(SEVERITY_MIN);
    expect(Number(one(core, /d >= \d+, d <= (\d+) else \{ return nil \}/, 'iOS severity upper bound'))).toBe(SEVERITY_MAX);
    const seams = read(`${swiftDir}/SDKSeams.swift`);
    expect(Number(one(seams, /raw\.intValue >= (\d+), raw\.intValue <= \d+/, 'iOS default lower'))).toBe(SEVERITY_MIN);
    expect(Number(one(seams, /raw\.intValue >= \d+, raw\.intValue <= (\d+)/, 'iOS default upper'))).toBe(SEVERITY_MAX);
  });
});
