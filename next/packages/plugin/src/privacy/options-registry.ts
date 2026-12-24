// Launch-option registry: which keys each platform accepts at the pinned SDK versions, gated before launch.
//
// Everything here is read from `generated/` (the public option tables of the pinned SDK versions). No key, type, default or enum value
// is written by hand in this file.
//
// Why the wrapper gates: an unknown key must never be forwarded; the wrapper allow-list is the gate. Three kinds of key are told apart,
// identically on both platforms (A32):
//  - a key of the OTHER platform (registered on one platform only) is dropped and counted: one options object is meant to serve both;
//  - a key no platform registers (a typo, a removed option, a key outside `com.bugsee.option.*`) or an internal `$$` key is a mistake:
//    `validateOptionValues` rejects the launch `bugsee.launch.invalid`, naming the key only;
//  - a key the registry lists for this platform but the plugin's native allow-list lacks (`nativeUnsupported`) is checked and not forwarded.
// Native applies the same rule to what it receives (any key outside its own allow-list rejects the launch), so it never differs from JS.
//
// Internal keys are never accepted from customers: any key containing `$$` is internal surface, whatever platform lists it, and is refused
// before it can be looked up. Keys outside `com.bugsee.option.*` are unknown (the wrapper sets its own identity natively).
//
// Defaults are per platform and are NOT equated. `defaultDivergences()` lists the shared keys whose default or type differs at the
// pinned versions (today only `capture.video.adaptive`: Android false, iOS true). Enum NAMES may differ for equal values (severity value 1
// is VeryLow on Android and Low on iOS) and the value sets may differ (Android FrameRate has Raw=4, iOS has none); see `compareEnums()`.

import { enumsData, optionsData } from './generated/data.js';
import type { OptionEntry } from './generated/data.js';
import { CodeOnlyError, printableIdentifier } from './safety.js';
import type { Platform } from './report-values.js';

export type { Platform } from './report-values.js';
export type { OptionEntry } from './generated/data.js';

export const OPTION_PREFIX = 'com.bugsee.option.';
/** Marker of internal keys: a key containing it is never accepted from customers. */
export const INTERNAL_MARK = '$$';

const tables: Record<Platform, ReadonlyMap<string, OptionEntry>> = {
  android: new Map(optionsData.android.options.map((o) => [o.key, o])),
  ios: new Map(optionsData.ios.options.map((o) => [o.key, o])),
};

export const SDK_VERSIONS = optionsData.sdkVersions;

export function optionEntry(platform: Platform, key: string): OptionEntry | undefined {
  return tables[platform].get(key);
}

export function optionKeys(platform: Platform): string[] {
  return [...tables[platform].keys()];
}

/** True if `key` is registered on `platform` at the pinned version (see `isAcceptedKey`). */
export function isKnownKey(platform: Platform, key: string): boolean {
  return typeof key === 'string' && tables[platform].has(key);
}

/** True for any key a customer may not set: internal keys are never accepted from customers (a generic `$$` rule, no list of names). */
export function isInternalKey(key: string): boolean {
  return typeof key === 'string' && key.includes(INTERNAL_MARK);
}

/** Registered on `platform` and not internal. The only keys `gate` lets through. */
export function isAcceptedKey(platform: Platform, key: string): boolean {
  return isKnownKey(platform, key) && !isInternalKey(key);
}

/**
 * The full key for a suffix such as `capture.crash-signals`, checked against the registry (so a typo or a key an SDK dropped
 * fails loudly instead of being forwarded). Returns undefined when the platform does not register it.
 */
export function optionKey(platform: Platform, suffix: string): string | undefined {
  const key = OPTION_PREFIX + suffix;
  return tables[platform].has(key) ? key : undefined;
}

export interface GateResult {
  /** The options that may be forwarded, values untouched. */
  readonly accepted: Record<string, unknown>;
  readonly dropped: {
    /** Not registered on this platform (typo, other platform's key, removed option, not under the prefix). */
    readonly unknown: number;
    /** Internal (`$$`) keys, which a customer may never set. */
    readonly internal: number;
  };
  /** Accepted keys the SDK marks deprecated (still honoured): counted and named so a wrapper can warn. */
  readonly deprecated: { readonly count: number; readonly keys: readonly string[] };
  /** Keys that are mistakes (internal, or registered on no platform): `validateOptionValues` rejects the launch for the first of them. Sanitised and capped like `droppedKeys`. */
  readonly rejectedKeys: readonly string[];
  /** Accepted keys the registry lists but the plugin's native allow-list lacks: value-checked, then not forwarded (see `toNativeOptions`). */
  readonly unsupportedKeys: readonly string[];
  /** Dropped keys (developer-chosen identifiers, sanitised and capped at 20) for a diagnostic naming keys, never values. */
  readonly droppedKeys: readonly string[];
}

const MAX_DROPPED_KEYS = 20;

/** True when some other platform registers `key` (a key meant for the other platform, not a mistake). */
function otherPlatformKnows(platform: Platform, key: string): boolean {
  return tables[platform === 'android' ? 'ios' : 'android'].has(key);
}

/**
 * Filter customer options for `platform`. Keys of the other platform are dropped and COUNTED; internal keys are counted separately.
 * Keys no platform registers and internal keys are also listed in `rejectedKeys` (`validateOptionValues` turns them into a rejection).
 * Values are not inspected or changed. A non-object input yields an empty result with one unknown drop (nothing is thrown).
 */
export function gate(platform: Platform, options: unknown): GateResult {
  const accepted: Record<string, unknown> = {};
  let unknown = 0;
  let internal = 0;
  const droppedKeys: string[] = [];
  const rejectedKeys: string[] = [];
  const unsupportedKeys: string[] = [];
  const deprecatedKeys: string[] = [];
  const note = (k: string): void => {
    if (droppedKeys.length < MAX_DROPPED_KEYS) droppedKeys.push(printableIdentifier(k, 96));
  };
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    return { accepted, dropped: { unknown: options === undefined ? 0 : 1, internal: 0 }, deprecated: { count: 0, keys: [] }, rejectedKeys, unsupportedKeys, droppedKeys };
  }
  let keys: string[];
  try {
    keys = Object.keys(options);
  } catch {
    throw new CodeOnlyError('bugsee.options.invalid'); // a Proxy trap threw: its text is dropped
  }
  for (const key of keys) {
    if (isInternalKey(key)) {
      internal++;
      note(key);
      if (rejectedKeys.length < MAX_DROPPED_KEYS) rejectedKeys.push(printableIdentifier(key, 96));
    } else if (isKnownKey(platform, key)) {
      // Own-property copy: a customer key named __proto__ is not registered, so it never reaches here.
      try {
        accepted[key] = (options as Record<string, unknown>)[key];
      } catch {
        throw new CodeOnlyError('bugsee.options.invalid'); // a throwing getter: its message is never read
      }
      const entry = tables[platform].get(key);
      if (entry?.deprecated) deprecatedKeys.push(printableIdentifier(key, 96));
      if (entry?.nativeUnsupported) unsupportedKeys.push(printableIdentifier(key, 96));
    } else {
      unknown++;
      note(key);
      if (!otherPlatformKnows(platform, key)) if (rejectedKeys.length < MAX_DROPPED_KEYS) rejectedKeys.push(printableIdentifier(key, 96));
    }
  }
  return { accepted, dropped: { unknown, internal }, deprecated: { count: deprecatedKeys.length, keys: deprecatedKeys }, rejectedKeys, unsupportedKeys, droppedKeys };
}

export interface DefaultDivergence {
  readonly key: string;
  readonly android: { readonly type: string; readonly default: unknown };
  readonly ios: { readonly type: string; readonly default: unknown };
}

/** Shared keys whose type or default differs between the platforms at the pinned versions. Information, not an error. */
export function defaultDivergences(): DefaultDivergence[] {
  const out: DefaultDivergence[] = [];
  for (const [key, a] of tables.android) {
    const i = tables.ios.get(key);
    if (!i) continue;
    if (a.type !== i.type || JSON.stringify(a.default) !== JSON.stringify(i.default)) {
      out.push({ key, android: { type: a.type, default: a.default }, ios: { type: i.type, default: i.default } });
    }
  }
  return out.sort((x, y) => (x.key < y.key ? -1 : 1));
}

/** Keys present on exactly one platform. */
export function platformOnlyKeys(): { android: string[]; ios: string[] } {
  return {
    android: optionKeys('android').filter((k) => !tables.ios.has(k)),
    ios: optionKeys('ios').filter((k) => !tables.android.has(k)),
  };
}

export type EnumTable = Readonly<Record<string, number | string>>;

export function enumTable(platform: Platform, name: string): EnumTable | undefined {
  return (platform === 'android' ? enumsData.android : enumsData.ios)[name];
}

export interface EnumDivergence {
  /** Values both platforms define: the same value, a different name. */
  readonly renamed: readonly { value: number | string; android: string; ios: string }[];
  /** Defined on Android only. */
  readonly androidOnly: readonly { name: string; value: number | string }[];
  /** Defined on iOS only. */
  readonly iosOnly: readonly { name: string; value: number | string }[];
}

function invert(t: EnumTable): Map<number | string, string> {
  return new Map(Object.entries(t).map(([n, v]) => [v, n]));
}

/**
 * Compare two enum tables BY VALUE (never by ordinal). `stripIos`/`stripAndroid` remove a constant-name prefix so
 * `BugseeSeverityLow` compares as `Low`. Differences are reported, not thrown: a name difference is for a human to review.
 */
export function compareEnums(android: EnumTable, ios: EnumTable, strip: { android?: string; ios?: string } = {}): EnumDivergence {
  const sa = (n: string): string => (strip.android && n.startsWith(strip.android) ? n.slice(strip.android.length) : n);
  const si = (n: string): string => (strip.ios && n.startsWith(strip.ios) ? n.slice(strip.ios.length) : n);
  const a = invert(android);
  const i = invert(ios);
  const renamed: { value: number | string; android: string; ios: string }[] = [];
  const androidOnly: { name: string; value: number | string }[] = [];
  const iosOnly: { name: string; value: number | string }[] = [];
  for (const [v, n] of a) {
    const other = i.get(v);
    if (other === undefined) androidOnly.push({ name: sa(n), value: v });
    else if (sa(n).toLowerCase() !== si(other).toLowerCase()) renamed.push({ value: v, android: sa(n), ios: si(other) });
  }
  for (const [v, n] of i) if (!a.has(v)) iosOnly.push({ name: si(n), value: v });
  return { renamed, androidOnly, iosOnly };
}

/** A rejected launch option: a wrong-typed value, an internal key or a key no platform registers. The message IS the code; `key` names the developer-chosen option key, never the value. */
export class OptionValueError extends CodeOnlyError {
  readonly key: string;
  constructor(key: string) {
    super('bugsee.launch.invalid');
    this.name = 'OptionValueError';
    this.key = printableIdentifier(key, 96);
  }
}

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const FLOAT32_MAX = 3.4028234663852886e38;

/**
 * Enum acceptance, per what each SDK takes (A16, A20):
 *  - iOS: the wrapper translates a constant NAME to the platform number, so only EXACT names of the platform table pass here.
 *    (iOS takes enum options as numbers, so the wrapper sends the platform number; no display string is accepted.)
 *  - Android takes the constant name or, for MemoryLeakMode, its value string ('Fast', ...). Numbers are never accepted
 *    for an enum on either platform, and no other display value is accepted.
 */
function enumAccepted(platform: Platform, o: OptionEntry, v: unknown): boolean {
  if (typeof v !== 'string' || o.enum === undefined) return false;
  const table = o.enum.values;
  if (Object.prototype.hasOwnProperty.call(table, v)) return true;
  if (platform !== 'android') return false;
  const lower = v.toLowerCase();
  for (const [name, value] of Object.entries(table)) {
    if (name.toLowerCase() === lower) return true;
    if (typeof value === 'string' && value === v) return true;
  }
  return false;
}

function valueMatches(platform: Platform, o: OptionEntry, v: unknown): boolean {
  // `null` means "unset": accepted only for options whose own default is null (A20).
  if (v === null) return o.default === null;
  switch (o.type) {
    case 'boolean':
      return typeof v === 'boolean';
    case 'int':
      return typeof v === 'number' && Number.isInteger(v) && v >= INT32_MIN && v <= INT32_MAX;
    case 'float':
      return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= FLOAT32_MAX;
    case 'string':
      return typeof v === 'string';
    case 'enum':
      return enumAccepted(platform, o, v);
    case 'map':
      return v !== null && typeof v === 'object' && !Array.isArray(v);
    case 'list':
      return Array.isArray(v);
    default:
      return false;
  }
}

/**
 * `gate` plus a rejection of internal and unregistered keys (A32), plus a primitive-type check of every ACCEPTED value against the generated type (A16, A20): boolean, int32 integer, float32-range float,
 * string, enum (see `enumAccepted`), map, list. A wrong type throws `OptionValueError` (code
 * `bugsee.launch.invalid`, naming the key only). JSON number ambiguity for float keys is accepted (1 is a valid float).
 * Android's FrameRate has `Raw`, iOS's does not: a name the platform's table lacks is rejected here, not forwarded.
 */
export function validateOptionValues(platform: Platform, options: unknown): GateResult {
  const result = gate(platform, options);
  // A mistake (internal key, or a key no platform registers) rejects the launch the same way on both platforms; a key of the other
  // platform was only dropped by `gate`.
  if (result.rejectedKeys.length > 0) throw new OptionValueError(result.rejectedKeys[0]!);
  for (const [key, value] of Object.entries(result.accepted)) {
    const entry = tables[platform].get(key);
    if (!entry || !valueMatches(platform, entry, value)) throw new OptionValueError(key);
  }
  return result;
}

/**
 * For a caller with no platform to check against (web): for each key `platform` registers, whether its value is acceptable there (the type check of
 * `validateOptionValues`, key by key, without throwing for a wrong value). Throws `OptionValueError` for an internal key or one no platform registers, like `validateOptionValues`.
 */
export function valueVerdicts(platform: Platform, options: unknown): Map<string, boolean> {
  const result = gate(platform, options);
  if (result.rejectedKeys.length > 0) throw new OptionValueError(result.rejectedKeys[0]!);
  const verdicts = new Map<string, boolean>();
  for (const [key, value] of Object.entries(result.accepted)) {
    const entry = tables[platform].get(key);
    verdicts.set(key, entry !== undefined && valueMatches(platform, entry, value));
  }
  return verdicts;
}

/** An Android enum name the gate accepted in another case, as the constant's own name (the native Android check is exact). */
function canonicalAndroidEnumName(entry: OptionEntry, value: string): string {
  const table = entry.enum!.values;
  if (Object.prototype.hasOwnProperty.call(table, value)) return value;
  const lower = value.toLowerCase();
  for (const name of Object.keys(table)) {
    if (name.toLowerCase() === lower) return name;
  }
  // A value string the gate accepted ('DeepEverywhere' for DEEP_EVERYWHERE): native compares the constant name exactly.
  for (const [name, v] of Object.entries(table)) {
    if (typeof v === 'string' && v === value) return name;
  }
  return value;
}

/**
 * The options exactly as they cross to native (A20): `validateOptionValues`, then each ENUM option's constant NAME is translated to the
 * platform's own number for iOS (iOS takes enum options as numbers); Android sends the name (an Android name the
 * gate accepted in another case is sent as the constant's own name: the native Android check is exact).
 * Values come from the generated per-platform tables, never from this file. Everything else is forwarded untouched.
 */
export function toNativeOptions(platform: Platform, options: unknown): Record<string, unknown> {
  const { accepted } = validateOptionValues(platform, options);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(accepted)) {
    const entry = tables[platform].get(key)!;
    if (entry.nativeUnsupported) continue;
    if (entry.type === 'enum' && typeof value === 'string') {
      // iOS takes the platform number; Android takes the exact constant name, so a name the gate accepted in another case is sent as the constant's own name.
      out[key] = platform === 'ios' ? entry.enum!.values[value] : canonicalAndroidEnumName(entry, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** The map iOS adds to describe the wrapper; never part of what a customer reads (A42). */
export const WRAPPER_INFO_KEY = 'wrapper_info';

/** An enum option's reported value as the constant NAME a customer passes (A42). Any other value, and a number or text no constant has, is returned as it is. */
function reportedEnumValue(platform: Platform, entry: OptionEntry, value: unknown): unknown {
  if (entry.type !== 'enum' || entry.enum === undefined) return value;
  if (typeof value !== 'string' && typeof value !== 'number') return value;
  const table = entry.enum.values;
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(table, value)) return value;
  for (const [name, constant] of Object.entries(table)) if (constant === value) return name;
  if (platform === 'android' && typeof value === 'string') {
    const lower = value.toLowerCase();
    for (const name of Object.keys(table)) if (name.toLowerCase() === lower) return name;
  }
  return value;
}

/**
 * The options as a customer reads them (A42): internal keys (any key containing `$$`) and the iOS wrapper identification map are left
 * out, and an enum option reads as its constant NAME on both platforms (iOS reports the number, Android the constant; a number is mapped back on either platform), the same name
 * `launch` accepts. Keys are the platform's own: they are not renamed between platforms.
 */
export function reportedLaunchOptions(platform: Platform, raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isInternalKey(key) || key === WRAPPER_INFO_KEY) continue;
    const entry = tables[platform].get(key);
    Object.defineProperty(out, key, { value: entry ? reportedEnumValue(platform, entry, value) : value, enumerable: true, writable: true, configurable: true });
  }
  return out;
}
