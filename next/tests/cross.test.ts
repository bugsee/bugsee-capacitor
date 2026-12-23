// Cross-package checks that no single work package owns. Each compares two or more independently
// written copies of one fact. A missing copy is a FAILURE, never a skip.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_MAX_PENDING_REQUESTS } from '../packages/plugin/src/core/index';
import { BODY_ABSENCE_REASONS, LOG_LEVEL, LOG_SOURCE, NETWORK_EVENT_FIELDS, WRAPPER_TYPE, WRAPPER_VERSION } from '../packages/plugin/src/core/index';
import { REPORT_COLOR_NAMES } from '../packages/plugin/src/appearance';
import { SPAN_STATUS_CODES, SPAN_TEXT_MAX_UNITS } from '../packages/plugin/src/apm';
import { CREATED_REPORT_TTL_MAX_MS, CREATED_REPORT_TTL_MIN_MS } from '../packages/plugin/src/created-report';
import { ATTACHMENT_NAME_MAX_UNITS, ATTACHMENT_PATH_MAX_UNITS, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, SEVERITY_MAX, SEVERITY_MIN } from '../packages/plugin/src/privacy/report-values';
import { INTERNAL_MARK, WRAPPER_INFO_KEY } from '../packages/plugin/src/privacy/options-registry';
import { buildPayload, EXCEPTION_MARKER, MAX_CAUSE_DEPTH, MAX_DOCUMENT, MAX_FRAMES } from '../packages/plugin/src/errors';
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

describe('the cap on data requests waiting for JS is the same number in JS, Android and iOS', () => {
  it('32 on all three sides', () => {
    const android = Number(one(read(`${javaDir}/DataRequestBroker.java`), /MAX_PENDING\s*=\s*(\d+)\s*;/, 'android cap'));
    const ios = Number(one(read(`${swiftDir}/DataRequestBroker.swift`), /maxPending\s*=\s*(\d+)/, 'ios cap'));
    expect(android).toBe(DEFAULT_MAX_PENDING_REQUESTS);
    expect(ios).toBe(DEFAULT_MAX_PENDING_REQUESTS);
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

describe('the span limits and fields (A40) are the same on TypeScript, Android and iOS', () => {
  const java = (): string => read(`${javaDir}/SpanBridge.java`);
  const swift = (): string => read(`${swiftDir}/SpanOps.swift`);
  const num = (t: string, re: RegExp, what: string): number => Number(one(t, re, what).replace(/_/g, ''));
  it('text length limit', () => {
    expect(num(java(), /TEXT_MAX_UNITS = (\d+);/, 'Android text limit')).toBe(SPAN_TEXT_MAX_UNITS);
    expect(num(swift(), /textMaxUnits = (\d+)/, 'iOS text limit')).toBe(SPAN_TEXT_MAX_UNITS);
  });
  it('the limit of open spans, and the documented one', () => {
    const android = num(read(`${javaDir}/SpanHandles.java`), /MAX_LIVE = (\d+);/, 'Android span limit');
    expect(num(read(`${swiftDir}/SpanHandles.swift`), /maxLive = (\d+)/, 'iOS span limit')).toBe(android);
    const a40 = contract.slice(contract.indexOf('## A40.'));
    expect(a40).toContain(`At most ${android} spans are open at a time`);
    expect(read('src/apm.ts')).toContain(`keeps at most ${android} open spans`);
    expect(read('src/core/bridge.ts')).toContain(`limit of ${android} open spans`);
  });
  it('the status integers are the same order on TypeScript, Android and the contract', () => {
    const ts = Object.entries(SPAN_STATUS_CODES).sort((a, b) => a[1] - b[1]).map(([name]) => name);
    expect(Object.values(SPAN_STATUS_CODES).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    const upper = (name: string): string => name.replace(/([A-Z])/g, '_$1').toUpperCase();
    const body = one(java(), /STATUSES = \{([\s\S]*?)\};/, 'Android status order');
    expect([...body.matchAll(/SpanStatus\.([A-Z_]+)/g)].map((m) => m[1])).toEqual(ts.map(upper));
    expect(contract).toContain(ts.map(upper).map((n, i) => `${i} ${n}`).join(', '));
    // iOS passes the integer to the SDK's own enum, whose published order is the same (OK, Error, Timeout, Cancelled, DeadlineExceeded, Unknown);
    // no test can read the order back from the SDK without a launched session, so this checks the range the plugin accepts.
    expect(swift()).toMatch(/n\.doubleValue >= 0, n\.doubleValue <= 5/);
  });
  it('the update patch keys are the same on TypeScript, Android and iOS', () => {
    const android = javaStringSet(java(), /PATCH_FIELDS = new java\.util\.HashSet<>\(java\.util\.Arrays\.asList\(([\s\S]*?)\)\);/, 'Android patch keys');
    const ios = javaStringSet(swift(), /patchFields: Set<String> = \[([\s\S]*?)\]/, 'iOS patch keys');
    const ts = new Set<string>();
    for (const call of read('src/apm.ts').matchAll(/patch\(\{([^}]*)\}\)/g)) {
      for (const key of (call[1] as string).matchAll(/(\w+):/g)) ts.add(key[1] as string);
    }
    expect(android).toEqual(ios);
    expect([...ts].sort()).toEqual(android);
  });
  it('the iOS plugin and the Android glue read the contract field names of the span and appearance methods', () => {
    const fields: Record<string, string[]> = {
      startTransaction: ['name', 'operation', 'attributesJson'],
      startChildSpan: ['handle', 'operation', 'description'],
      updateSpan: ['handle', 'json'],
      finishSpan: ['handle', 'status'],
      setAppearance: ['json'],
    };
    const plugin = read(`${swiftDir}/BugseeWrapperBridge.swift`);
    const glue = read(`${javaDir}/BridgeGlue.java`);
    const bridge = read('src/core/bridge.ts');
    for (const [method, names] of Object.entries(fields)) {
      const start = plugin.indexOf(`@objc func ${method}(`);
      expect(start, `iOS ${method}`).toBeGreaterThan(-1);
      const next = plugin.indexOf('@objc func', start + 1);
      const body = plugin.slice(start, next < 0 ? undefined : next);
      expect([...new Set([...body.matchAll(/getValue\("(\w+)"\)/g)].map((m) => m[1] as string))].sort(), `iOS ${method}`).toEqual([...names].sort());
      const g = glue.indexOf(`void ${method}(final Call call)`);
      expect(g, `Android ${method}`).toBeGreaterThan(-1);
      const gnext = glue.indexOf('\n    void ', g + 1);
      const gbody = glue.slice(g, gnext < 0 ? undefined : gnext);
      expect([...new Set([...gbody.matchAll(/call\.opt\("(\w+)"\)/g)].map((m) => m[1] as string))].sort(), `Android ${method}`).toEqual([...names].sort());
      const sig = one(bridge, new RegExp(`\\b${method}\\(options: \\{([^}]*)\\}\\)`), `bridge.ts ${method}`);
      expect([...sig.matchAll(/(\w+):/g)].map((m) => m[1] as string).sort(), `bridge.ts ${method}`).toEqual([...names].sort());
    }
  });
  it('the bridge methods exist on all three sides', () => {
    for (const m of ['startTransaction', 'startChildSpan', 'updateSpan', 'finishSpan']) {
      expect(read('src/core/bridge.ts')).toMatch(new RegExp(`\\b${m}\\(`));
      expect(read('src/core/native.ts')).toContain(m);
      expect(read(`${javaDir}/BugseeWrapperBridge.java`)).toMatch(new RegExp(`@PluginMethod\\s*\\n\\s*public void ${m}\\(final PluginCall call\\)`));
      expect(read(`${swiftDir}/BugseeWrapperBridge.swift`)).toContain(`CAPPluginMethod(name: "${m}"`);
    }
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
  it('matches the iOS plugin methods', () => {
    const swift = read('ios/Sources/BugseePlugin/BugseeWrapperBridge.swift');
    const found = [...swift.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1] as string).sort();
    // `addListener` is Capacitor's own on iOS (the base plugin class), declared by the plugin on Android.
    expect(found).toEqual(methods.filter((m) => m !== 'addListener'));
  });
});

describe('the dataRequest event carries the same fields on all three sides (A41)', () => {
  const ts = [...one(read('src/core/bridge.ts'), /export interface DataRequestPayload \{([\s\S]*?)\n\}/, 'DataRequestPayload').matchAll(/^\s+([A-Za-z]+)\??:/gm)].map((m) => m[1] as string).sort();
  it('Android writes them', () => {
    const java = one(read(`${javaDir}/BridgeGlue.java`), /public void emitDataRequest\([^)]*\) \{([\s\S]*?)\n    \}/, 'emitDataRequest');
    expect([...java.matchAll(/payload\.put\("(\w+)"/g)].map((m) => m[1] as string).sort()).toEqual(ts);
  });
  it('iOS writes them', () => {
    const swift = one(read('ios/Sources/BugseePlugin/DataRequestBroker.swift'), /var fields: \[String: Any\] \{([\s\S]*?)\n    \}/, 'fields');
    expect([...swift.matchAll(/"(\w+)":/g)].map((m) => m[1] as string).sort()).toEqual(ts);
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

describe('the created-report limits (A37) are the same on TypeScript, Android and iOS', () => {
  const java = (): string => read(`${javaDir}/CreatedReportBridge.java`);
  const swift = (): string => read(`${swiftDir}/CreatedReportOps.swift`);
  it('time to live range', () => {
    expect(Number(one(java(), /TTL_MIN_MS = ([\d_]+)L;/, 'Android ttl min').replace(/_/g, ''))).toBe(CREATED_REPORT_TTL_MIN_MS);
    expect(Number(one(java(), /TTL_MAX_MS = ([\d_]+)L;/, 'Android ttl max').replace(/_/g, ''))).toBe(CREATED_REPORT_TTL_MAX_MS);
    expect(Number(one(swift(), /ttlMinMs: Int64 = ([\d_]+)/, 'iOS ttl min').replace(/_/g, ''))).toBe(CREATED_REPORT_TTL_MIN_MS);
    expect(Number(one(swift(), /ttlMaxMs: Int64 = ([\d_]+)/, 'iOS ttl max').replace(/_/g, ''))).toBe(CREATED_REPORT_TTL_MAX_MS);
  });
  it('attachment count, bytes and name length', () => {
    expect(Number(one(java(), /MAX_ATTACHMENTS = (\d+);/, 'Android count'))).toBe(MAX_ATTACHMENTS);
    expect(Number(one(swift(), /maxAttachments = (\d+)/, 'iOS count'))).toBe(MAX_ATTACHMENTS);
    expect(MAX_ATTACHMENT_BYTES).toBe(3 * 1024 * 1024);
    expect(java()).toMatch(/MAX_ATTACHMENT_BYTES = 3L \* 1024L \* 1024L;/);
    expect(swift()).toMatch(/maxAttachmentBytes = 3 \* 1024 \* 1024/);
    expect(Number(one(java(), /ATTACHMENT_NAME_MAX_UNITS = (\d+);/, 'Android name'))).toBe(ATTACHMENT_NAME_MAX_UNITS);
    expect(Number(one(swift(), /attachmentNameMaxUnits = (\d+)/, 'iOS name'))).toBe(ATTACHMENT_NAME_MAX_UNITS);
  });
  it('the path length limit', () => {
    expect(Number(one(java(), /MAX_PATH_UNITS = (\d+);/, 'Android path limit'))).toBe(ATTACHMENT_PATH_MAX_UNITS);
    expect(Number(one(swift(), /maxPathUnits = (\d+)/, 'iOS path limit'))).toBe(ATTACHMENT_PATH_MAX_UNITS);
  });
  it('the start rate limit and the create and upload deadlines agree between Android and iOS', () => {
    const num = (t: string, re: RegExp, what: string): number => Number(one(t, re, what).replace(/_/g, ''));
    const registry = read(`${javaDir}/CreatedReports.java`);
    const iosRegistry = read(`${swiftDir}/CreatedReports.swift`);
    expect(num(registry, /RATE_LIMIT = (\d+);/, 'Android rate limit')).toBe(num(iosRegistry, /rateLimit = (\d+)/, 'iOS rate limit'));
    expect(num(registry, /RATE_WINDOW_MS = ([\d_]+)L;/, 'Android window')).toBe(num(iosRegistry, /rateWindowMs: Int64 = ([\d_]+)/, 'iOS window'));
    expect(num(java(), /CREATE_TIMEOUT_MS = ([\d_]+)L;/, 'Android create timeout') / 1000).toBe(num(swift(), /createTimeout: TimeInterval = (\d+)/, 'iOS create timeout'));
    expect(num(java(), /UPLOAD_TIMEOUT_MS = ([\d_]+)L;/, 'Android upload timeout') / 1000).toBe(num(swift(), /uploadTimeout: TimeInterval = (\d+)/, 'iOS upload timeout'));
  });
  it('the documented limits are the ones the code has', () => {
    const num = (t: string, re: RegExp, what: string): number => Number(one(t, re, what).replace(/_/g, ''));
    const rate = num(read(`${javaDir}/CreatedReports.java`), /RATE_LIMIT = (\d+);/, 'rate limit');
    const windowSeconds = num(read(`${javaDir}/CreatedReports.java`), /RATE_WINDOW_MS = ([\d_]+)L;/, 'window') / 1000;
    const deadline = num(java(), /CREATE_TIMEOUT_MS = ([\d_]+)L;/, 'create timeout') / 1000;
    expect(num(java(), /UPLOAD_TIMEOUT_MS = ([\d_]+)L;/, 'upload timeout') / 1000).toBe(deadline);
    const a37 = contract.slice(contract.indexOf('## A37.'));
    expect(a37).toContain(`when ${rate} were already started within the last ${windowSeconds} s`);
    expect(a37).toContain(`within ${deadline} s`);
    expect(read('src/created-report.ts')).toContain(`within ${deadline} s`);
    expect(windowSeconds).toBe(60); // the facade doc says "within a minute"
  });
  it('the open-failure split is the same on Android and iOS and is the one A37 names', () => {
    const named = ['EPERM', 'ENOENT', 'ENXIO', 'EACCES', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG', 'ELOOP'];
    const linux: Record<string, number> = { EPERM: 1, ENOENT: 2, ENXIO: 6, EACCES: 13, ENOTDIR: 20, EISDIR: 21, ENAMETOOLONG: 36, ELOOP: 40 };
    const jvm = [...java().matchAll(/case (\d+):\s*\/\/ (E[A-Z]+)/g)].map((m) => [m[2] as string, Number(m[1])] as const);
    expect(jvm.map(([name]) => name).sort()).toEqual([...named].sort());
    for (const [name, number] of jvm) expect(number, name).toBe(linux[name]);
    const ios = one(swift(), /case ((?:E[A-Z]+(?:, )?)+): return \.invalid/, 'iOS invalid errnos').split(', ');
    expect([...ios].sort()).toEqual([...named].sort());
    const listed = [...((/\(EPERM[^)]*\)/.exec(contract) ?? [''])[0].matchAll(/E[A-Z]+/g))].map((m) => m[0]);
    expect([...listed].sort()).toEqual([...named].sort());
  });
  it('the patch severity range is the shared one', () => {
    expect(Number(one(swift(), /level >= (\d+), level <= \d+/, 'iOS patch severity lower'))).toBe(SEVERITY_MIN);
    expect(Number(one(swift(), /level >= \d+, level <= (\d+)/, 'iOS patch severity upper'))).toBe(SEVERITY_MAX);
    expect(java()).toContain('BridgeOps.SEVERITY_MIN');
    expect(java()).toContain('BridgeOps.SEVERITY_MAX');
  });
  it('the update patch keys are the same on TypeScript, Android and iOS', () => {
    const android = javaStringSet(java(), /PATCH_FIELDS = new java\.util\.HashSet<>\(java\.util\.Arrays\.asList\(([\s\S]*?)\)\);/, 'Android patch keys');
    const ios = javaStringSet(swift(), /patchFields: Set<String> = \[([\s\S]*?)\]/, 'iOS patch keys');
    const ts = new Set<string>();
    for (const call of read('src/created-report.ts').matchAll(/patch\(\{([^}]*)\}\)/g)) {
      for (const key of (call[1] as string).matchAll(/(\w+):/g)) ts.add(key[1] as string);
    }
    expect(android).toEqual(ios);
    expect([...ts].sort()).toEqual(android);
  });
  it('the snapshot keys readReport returns are the same on TypeScript, Android and iOS', () => {
    const javaText = read(`${javaDir}/CreatedReportBridge.java`);
    const body = javaText.slice(javaText.indexOf('String snapshotJson('));
    const android = [...body.matchAll(/\\"(\w+)\\":/g)].map((m) => m[1] as string);
    const swiftText = read(`${swiftDir}/CreatedReportOps.swift`);
    const literal = one(swiftText, /let object: \[String: Any\] = \[([\s\S]*?)\n        \]/, 'iOS snapshot literal');
    const ios = [...literal.matchAll(/"(\w+)":/g)].map((m) => m[1] as string);
    const tsText = read('src/created-report.ts');
    const parse = tsText.slice(tsText.indexOf('export function parseSnapshot('), tsText.indexOf('/** The last path segment'));
    const ts = [...parse.matchAll(/\bo\['(\w+)'\]/g)].map((m) => m[1] as string);
    expect(android.length).toBeGreaterThan(5);
    expect([...new Set(android)].sort()).toEqual([...new Set(ts)].sort());
    expect([...new Set(ios)].sort()).toEqual([...new Set(ts)].sort());
  });
  it('notify reads the same contract field names on TypeScript, the iOS plugin and the Android glue', () => {
    const names = ['title', 'body', 'severity', 'fieldsJson', 'urgent'];
    const plugin = read(`${swiftDir}/BugseeWrapperBridge.swift`);
    const start = plugin.indexOf('@objc func notify(');
    expect(start).toBeGreaterThan(-1);
    const body = plugin.slice(start, plugin.indexOf('@objc func', start + 1));
    expect([...new Set([...body.matchAll(/getValue\("(\w+)"\)/g)].map((m) => m[1] as string))].sort()).toEqual([...names].sort());
    const glue = read(`${javaDir}/BridgeGlue.java`);
    const g = glue.slice(glue.indexOf('void notify('), glue.indexOf('// ---- created reports'));
    expect([...new Set([...g.matchAll(/call\.opt\("(\w+)"\)/g)].map((m) => m[1] as string))].sort()).toEqual([...names].sort());
    expect(read('src/core/bridge.ts')).toMatch(/notify\(options: \{ title: string; body: string \| null; severity: number \| null; fieldsJson: string \| null; urgent: boolean \}\)/);
  });
  it('the iOS plugin and the Android glue read the contract field names of the created-report methods', () => {
    const plugin = read(`${swiftDir}/BugseeWrapperBridge.swift`);
    const fields: Record<string, string[]> = {
      createReport: ['timeToLiveMs'],
      readReport: ['handle'],
      updateReport: ['handle', 'json'],
      addAttachment: ['handle', 'name', 'data', 'path'],
      uploadReport: ['handle'],
      discardReport: ['handle'],
    };
    for (const [method, names] of Object.entries(fields)) {
      const start = plugin.indexOf(`@objc func ${method}(`);
      expect(start).toBeGreaterThan(-1);
      const next = plugin.indexOf('@objc func', start + 1);
      const body = plugin.slice(start, next < 0 ? undefined : next);
      const read = [...body.matchAll(/getValue\("(\w+)"\)/g)].map((m) => m[1] as string);
      expect([...new Set(read)].sort()).toEqual([...names].sort());
    }
    expect(read('src/core/bridge.ts')).toMatch(/createReport\(options: \{ timeToLiveMs: number \}\)/);
    // Android: the glue reads the same names with call.opt(...)
    const glue = read(`${javaDir}/BridgeGlue.java`);
    for (const [method, names] of Object.entries(fields)) {
      const start = glue.indexOf(`void ${method}(final Call call)`);
      expect(start).toBeGreaterThan(-1);
      const next = glue.indexOf('\n    void ', start + 1);
      const body = glue.slice(start, next < 0 ? undefined : next);
      const readNames = [...body.matchAll(/call\.opt\("(\w+)"\)/g)].map((m) => m[1] as string);
      expect([...new Set(readNames)].sort()).toEqual([...names].sort());
    }
  });
  it('the bridge methods exist on all three sides', () => {
    const methods = ['createReport', 'readReport', 'updateReport', 'addAttachment', 'uploadReport', 'discardReport'];
    for (const m of methods) {
      expect(read('src/core/bridge.ts')).toMatch(new RegExp(`\\b${m}\\(`));
      expect(read('src/core/native.ts')).toContain(m);
    }
    for (const m of ['createReport', 'readReport', 'updateReport', 'addAttachment', 'uploadReport', 'discardReport']) {
      expect(read(`${javaDir}/BugseeWrapperBridge.java`)).toMatch(new RegExp(`@PluginMethod\\s*\\n\\s*public void ${m}\\(final PluginCall call\\)`));
      expect(read(`${swiftDir}/BugseeWrapperBridge.swift`)).toContain(`CAPPluginMethod(name: "${m}"`);
    }
  });
});

describe('the reported launch options (A42) hide the same keys on TypeScript, Android and iOS', () => {
  it('Android constants', () => {
    const java = read(`${javaDir}/ReportedOptions.java`);
    expect(one(java, /HIDDEN_MARKER = "([^"]+)";/, 'Android hidden marker')).toBe(INTERNAL_MARK);
    expect(one(java, /WRAPPER_INFO_KEY = "([^"]+)";/, 'Android wrapper key')).toBe(WRAPPER_INFO_KEY);
  });
  it('iOS constants', () => {
    const swift = read(`${swiftDir}/ReportedOptions.swift`);
    expect(one(swift, /hiddenMarker = "([^"]+)"/, 'iOS hidden marker')).toBe(INTERNAL_MARK);
    expect(one(swift, /wrapperInfoKey = WrapperConstants\.(\w+)/, 'iOS wrapper key constant')).toBe('launchWrapperInfoKey');
    expect(one(read(`${swiftDir}/Constants.swift`), /launchWrapperInfoKey = "([^"]+)"/, 'iOS wrapper key')).toBe(WRAPPER_INFO_KEY);
  });
  it('the Android launch gate uses the same hidden-key marker', () => {
    expect(one(read(`${javaDir}/LaunchOptions.java`), /HIDDEN_MARKER = "([^"]+)";/, 'Android launch marker')).toBe(INTERNAL_MARK);
  });
  it('the crash-signals key relaunch requires in JS is the one iOS requires', () => {
    expect(one(read(`${swiftDir}/Constants.swift`), /crashSignalsOption = "([^"]+)"/, 'iOS crash-signals key')).toBe('com.bugsee.option.capture.crash-signals');
    // Android: the key is the SDK constant, pinned to the same string by BridgeOpsTest.theRequiredKeyIsTheCrashSignalsOptionString.
    expect(read('src/bugsee.ts')).toContain("const CRASH_SIGNALS_KEY = 'com.bugsee.option.capture.crash-signals';");
  });
  it('both platforms cut nesting at the same depth', () => {
    const android = Number(one(read(`${javaDir}/ReportedOptions.java`), /MAX_DEPTH = (\d+);/, 'Android depth'));
    const ios = Number(one(read(`${swiftDir}/ReportedOptions.swift`), /maxDepth = (\d+)/, 'iOS depth'));
    expect(ios).toBe(android);
  });
});

describe('the JavaScript exception document (A43) is the same on TypeScript, Android and iOS', () => {
  const fixture = (name: string): unknown => JSON.parse(readFileSync(join(root, 'tests/fixtures', name), 'utf8'));
  const input = fixture('capacitor-web-exception.input.json') as {
    name: string; message: string; stack: string; cause: { name: string; message: string; stack: string };
    debugIds: Record<string, string>; options: { domain: string; skipFrames: number };
  };
  const expected = fixture('capacitor-web-exception.expected.json') as Record<'handled' | 'unhandled', { payload: string; document: string }>;
  const java = (): string => read(`${javaDir}/BridgeOps.java`);
  const swift = (): string => read(`${swiftDir}/BridgeCore.swift`);

  it('the JavaScript layer builds exactly the document and payload the native harnesses are given', () => {
    const make = (n: { name: string; message: string; stack: string }): Error => Object.assign(new Error(n.message), { name: n.name, stack: n.stack });
    const thrown = Object.assign(make(input), { cause: make(input.cause) });
    (globalThis as { _bugseeDebugIds?: unknown })._bugseeDebugIds = input.debugIds;
    try {
      for (const handled of [true, false]) {
        const p = buildPayload(thrown, handled, handled ? input.options : undefined);
        const e = expected[handled ? 'handled' : 'unhandled'];
        expect(p.document).toBe(e.document);
        expect(JSON.stringify(p)).toBe(e.payload);
      }
    } finally {
      delete (globalThis as { _bugseeDebugIds?: unknown })._bugseeDebugIds;
    }
    expect(JSON.parse(expected.handled.document).signature).not.toBe(JSON.parse(expected.unhandled.document).signature);
  });
  it('the marker the backend routes on is the same name everywhere', () => {
    expect(EXCEPTION_MARKER).toBe('CapacitorWebException');
    expect(one(swift(), /exceptionMarker = "([^"]+)"/, 'iOS marker')).toBe(EXCEPTION_MARKER);
    expect(read(`${javaDir}/CapacitorWebException.java`)).toMatch(new RegExp(`final class ${EXCEPTION_MARKER} extends Throwable`));
    expect(contract).toContain(`\`${EXCEPTION_MARKER}\``);
  });
  it('a consumer R8 rule keeps the Android class name, and ships with the package', () => {
    expect(read('android/consumer-rules.pro')).toMatch(/^-keepnames class com\.bugsee\.capacitor\.CapacitorWebException$/m);
    expect(read('android/build.gradle')).toContain("consumerProguardFiles 'consumer-rules.pro'");
    expect((JSON.parse(read('package.json')) as { files: string[] }).files).toContain('android/consumer-rules.pro');
  });
  it('the size bounds agree, and the JavaScript document limit is inside the native one', () => {
    expect(Number(one(java(), /MAX_FRAMES = (\d+);/, 'Android frames'))).toBe(MAX_FRAMES);
    expect(Number(one(swift(), /maxFrames = (\d+)/, 'iOS frames'))).toBe(MAX_FRAMES);
    expect(Number(one(java(), /MAX_CAUSE_DEPTH = (\d+);/, 'Android causes'))).toBe(MAX_CAUSE_DEPTH);
    expect(Number(one(swift(), /maxCauseDepth = (\d+)/, 'iOS causes'))).toBe(MAX_CAUSE_DEPTH);
    expect(java()).toMatch(/MAX_DOCUMENT = 256 \* 1024;/);
    expect(swift()).toMatch(/maxDocument = 256 \* 1024/);
    expect(MAX_DOCUMENT).toBeLessThanOrEqual(256 * 1024);
  });
});

describe('the report color names agree on all three sides (A49)', () => {
  const ts = [...REPORT_COLOR_NAMES];
  it('Android lists the same names in the same order, one SDK key each', () => {
    const java = read(`${javaDir}/ReportColors.java`);
    const names = [...one(java, /NAMES\s*=\s*\{([\s\S]*?)\};/, 'android names').matchAll(/"([^"]+)"/g)].map((m) => m[1] as string);
    expect(names).toEqual(ts);
    const keys = [...one(java, /KEYS\s*=\s*\{([\s\S]*?)\};/, 'android keys').matchAll(/ReportAppearance\.(\w+)/g)].map((m) => m[1] as string);
    expect(keys).toHaveLength(ts.length);
    expect(new Set(keys).size).toBe(ts.length);
    // The wrapper name is the SDK constant with a lower-case first letter.
    expect(keys.map((k) => k.charAt(0).toLowerCase() + k.slice(1))).toEqual(ts);
  });
  it('iOS lists the same names in the same order', () => {
    const swift = read(`${swiftDir}/ReportColors.swift`);
    const cases = [...one(swift, /enum ReportColorName[^{]*\{([\s\S]*?)var isAndroidOnly/, 'ios names').matchAll(/case (\w+)/g)].map((m) => m[1] as string);
    expect(cases).toEqual(ts);
  });
  it('iOS maps exactly the names that are not Android-only onto BugseeTheme properties', () => {
    const swift = read(`${swiftDir}/ReportColors.swift`);
    const androidOnly = [...one(swift, /var isAndroidOnly[\s\S]*?case ([^:]*): return true/, 'android only').matchAll(/\.(\w+)/g)].map((m) => m[1] as string);
    const seams = read(`${swiftDir}/SDKSeams.swift`);
    const table = one(seams, /static func themeKey[\s\S]*?switch name \{([\s\S]*?)\n        \}/, 'theme keys');
    const mapped = [...table.matchAll(/case \.(\w+): return \\\.(\w+)/g)].map((m) => m[1] as string);
    expect([...mapped, ...androidOnly].sort()).toEqual([...ts].sort());
    // Each name goes to its own BugseeTheme property (the pairing of A49's contract table), and no two share one.
    const pairs = Object.fromEntries([...table.matchAll(/case \.(\w+): return \\\.(\w+)/g)].map((m) => [m[1], m[2]]));
    expect(pairs).toEqual({
      actionBarColor: 'reportNavigationBarColor',
      editTextBackgroundColor: 'reportCellBackgroundColor',
      versionColor: 'reportVersionColor',
      textColor: 'reportTextColor',
      hintColor: 'reportPlaceholderColor',
      backgroundColor: 'reportBackgroundColor',
    });
    expect(androidOnly.sort()).toEqual(['actionBarButtonBackgroundClickedColor', 'actionBarTextColor', 'severityLabelActiveColor']);
  });
  it('the contract table lists every name', () => {
    const rows: Record<string, [string, string]> = {
      actionBarColor: ['Report::ActionBarColor', 'reportNavigationBarColor'],
      editTextBackgroundColor: ['Report::EditTextBackgroundColor', 'reportCellBackgroundColor'],
      versionColor: ['Report::VersionColor', 'reportVersionColor'],
      textColor: ['Report::TextColor', 'reportTextColor'],
      hintColor: ['Report::HintColor', 'reportPlaceholderColor'],
      backgroundColor: ['Report::BackgroundColor', 'reportBackgroundColor'],
      actionBarTextColor: ['Report::ActionBarTextColor', 'none'],
      actionBarButtonBackgroundClickedColor: ['Report::ActionBarButtonBackgroundClickedColor', 'none'],
      severityLabelActiveColor: ['Report::SeverityLabelActiveColor', 'none'],
    };
    expect(Object.keys(rows)).toEqual(ts);
    for (const name of ts) expect(contract, name).toContain(`| \`${name}\` | \`${rows[name]![0]}\` | ${rows[name]![1] === 'none' ? 'none' : `\`${rows[name]![1]}\``} |`);
  });
});
