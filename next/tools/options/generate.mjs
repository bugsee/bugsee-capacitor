#!/usr/bin/env node
// Regenerates the launch-option tables from the published option manifests, offline.
//
//   node tools/options/generate.mjs           write the tables
//   node tools/options/generate.mjs --check   fail (exit 1) when a committed table differs from a fresh generation
//
// Inputs (all committed): versions.json (the pinned SDK versions), tools/options/fixtures/<platform>/<version>.json (the manifests
// the SDK publishes at https://download.bugsee.com/sdk/options/<platform>/<version>.json, byte for byte), fixtures/checksums.json
// (their SHA-256) and enum-constants.json (public enum constants the manifests do not carry). Nothing is fetched here; see
// refresh-fixtures.mjs for that.
//
// Outputs: packages/plugin/src/privacy/generated/{options.json,enums.json,data.ts,launch-options.ts} and
// packages/plugin/android/src/main/java/com/bugsee/capacitor/GeneratedOptions.java and
// packages/plugin/ios/Sources/BugseePlugin/GeneratedOptions.swift.
//
// Rules (each one is what the committed tables already follow):
//  - hidden options (internal `$$` keys) are not emitted;
//  - an option entry is {key, type, default, deprecated?, enum?}, sorted by key; enum values sorted by name;
//  - an Android entry of a module in allowListExcludesModules (none today: the leak-detection options are forwarded) carries
//    `nativeUnsupported: true` (the registry validates it, but the plugin's native allow-list does not list it, so the wrapper never forwards it);
//  - Swift allow-list: the emitted iOS keys (names only);
//  - Java allow-list: the emitted keys except those of the modules in allowListExcludesModules, as {key, type, enum names joined by '|'};
//  - launch-options.ts (the typed launch options): a camelCase name per option, derived from the key suffix (`capture.crash-signals` ->
//    `captureCrashSignals`; a clash fails the generation). Keys both platforms register are shared fields (same type required), the rest go
//    to `ios` / `android`; Android options flagged nativeUnsupported are left out (the raw key is still accepted and value-checked, then not forwarded).
//    A shared enum is typed as the union of both platforms' constant names; a name a platform has is its own, and a name it lacks
//    maps only through a declared alias (ENUM_ALIASES: Android `VeryLow` is iOS `Low`); any other name the platform lacks (Android `Raw` frame rate) is not mapped and so is refused at launch.
//    (A future SDK that gives one enum name different values on the two platforms fails the generation: that needs a decision, not a guess.)
//  - enums.json: every enum an option references (Android by its manifest name and constant names; iOS with the SDK's constant
//    prefix from enum-constants.json) plus the extra constant tables of enum-constants.json.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const NEXT = resolve(HERE, '../..');
export const FIXTURES = join(HERE, 'fixtures');
const PLATFORMS = ['android', 'ios'];
const TYPES = new Set(['boolean', 'int', 'float', 'string', 'enum', 'map', 'list']);
const COMMENT = 'Generated from the option manifests the pinned SDKs publish; do not edit by hand.';

export const OUTPUTS = {
  options: join(NEXT, 'packages/plugin/src/privacy/generated/options.json'),
  enums: join(NEXT, 'packages/plugin/src/privacy/generated/enums.json'),
  data: join(NEXT, 'packages/plugin/src/privacy/generated/data.ts'),
  java: join(NEXT, 'packages/plugin/android/src/main/java/com/bugsee/capacitor/GeneratedOptions.java'),
  launch: join(NEXT, 'packages/plugin/src/privacy/generated/launch-options.ts'),
  swift: join(NEXT, 'packages/plugin/ios/Sources/BugseePlugin/GeneratedOptions.swift'),
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortedObject = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => byCodeUnit(a, b)));
const fail = (msg) => {
  throw new Error(`option tables: ${msg}`);
};

export function readPins() {
  const pins = JSON.parse(readFileSync(join(NEXT, 'versions.json'), 'utf8'));
  return { android: pins.android.sdk, ios: pins.ios.sdk };
}

/** The manifest of `platform` at `version`: the committed fixture (checked against its SHA-256), or `bytes` when given (a download not yet committed). */
export function loadManifest(platform, version, bytes) {
  const rel = `${platform}/${version}.json`;
  if (bytes === undefined) {
    try {
      bytes = readFileSync(join(FIXTURES, rel));
    } catch {
      fail(`no committed manifest fixture ${rel} for the pinned version (run tools/options/refresh-fixtures.mjs)`);
    }
    const sums = JSON.parse(readFileSync(join(FIXTURES, 'checksums.json'), 'utf8'));
    if (sums[rel] !== sha256(bytes)) fail(`fixture ${rel} does not match its recorded SHA-256`);
  }
  let m;
  try {
    m = JSON.parse(bytes.toString('utf8'));
  } catch {
    fail(`${rel}: not valid JSON`);
  }
  if (typeof m !== 'object' || m === null) fail(`${rel}: not a JSON object`);
  if (m.manifestVersion !== 1) fail(`${rel}: unsupported manifestVersion ${String(m.manifestVersion)}`);
  if (m.sdk !== platform || m.sdkVersion !== version) fail(`${rel}: manifest says ${String(m.sdk)} ${String(m.sdkVersion)}`);
  if (!Array.isArray(m.options)) fail(`${rel}: no options array`);
  return m;
}

function convertOption(rel, o, nativeUnsupported = false) {
  const known = new Set(['key', 'type', 'default', 'module', 'hidden', 'deprecated', 'enum']);
  for (const f of Object.keys(o)) if (!known.has(f)) fail(`${rel}: option ${o.key} has an unrecognised field "${f}"`);
  if (typeof o.key !== 'string' || !TYPES.has(o.type)) fail(`${rel}: bad option ${JSON.stringify(o.key)} type ${String(o.type)}`);
  if (!/^[A-Za-z0-9._$-]+$/.test(o.key)) fail(`${rel}: key ${JSON.stringify(o.key)} has characters outside [A-Za-z0-9._$-]`);
  if (typeof o.module !== 'string' || typeof o.hidden !== 'boolean') fail(`${rel}: option ${o.key} lacks a module or a boolean hidden flag`);
  if (o.enum !== undefined && (typeof o.enum.name !== 'string' || typeof o.enum.values !== 'object' || o.enum.values === null)) fail(`${rel}: ${o.key} has a malformed enum table`);
  for (const n of Object.keys(o.enum?.values ?? {})) if (!/^[A-Za-z0-9_]+$/.test(n)) fail(`${rel}: enum constant ${JSON.stringify(n)} of ${o.key} has characters outside [A-Za-z0-9_]`);
  const d = o.default;
  const okDefault = {
    boolean: typeof d === 'boolean',
    int: Number.isInteger(d),
    float: typeof d === 'number',
    string: typeof d === 'string',
    enum: typeof d === 'string' && o.enum !== undefined && Object.hasOwn(o.enum.values, d),
  }[o.type];
  if (d !== null && okDefault === false) fail(`${rel}: default of ${o.key} does not fit type ${o.type}`);
  if (o.type === 'enum' !== (o.enum !== undefined)) fail(`${rel}: ${o.key} enum table does not match its type`);
  const e = { key: o.key, type: o.type, default: o.default };
  if (o.deprecated !== undefined) e.deprecated = o.deprecated;
  if (nativeUnsupported) e.nativeUnsupported = true;
  if (o.enum !== undefined) e.enum = { name: o.enum.name, values: sortedObject(o.enum.values) };
  return e;
}

/** Regenerates every table. `manifests` ({android, ios}: bytes) replaces the committed fixtures, so a download is checked by the full rules before it is committed; `constants` replaces the parsed enum-constants.json (for tests). */
export function generate(manifests = {}, constants = undefined) {
  const pins = readPins();
  const cfg = constants ?? JSON.parse(readFileSync(join(HERE, 'enum-constants.json'), 'utf8'));
  if (typeof cfg !== 'object' || cfg === null) fail('enum-constants.json: not an object');
  const allowed = { android: ['allowListExcludesModules', 'omitEnums', 'extraEnumTables'], ios: ['constantPrefix', 'omitEnums', 'extraEnumValues', 'extraEnumTables'] };
  for (const k of Object.keys(cfg)) if (k !== '$comment' && !PLATFORMS.includes(k)) fail(`enum-constants.json: unknown section ${k}`);
  for (const p of PLATFORMS) if (typeof cfg[p] !== 'object' || cfg[p] === null || Array.isArray(cfg[p])) fail(`enum-constants.json: missing or malformed section ${p}`);
  const arrays = new Set(['allowListExcludesModules', 'omitEnums']);
  for (const [p, keys] of Object.entries(allowed)) {
    for (const k of keys) {
      if (cfg[p][k] === undefined) fail(`enum-constants.json: ${p}.${k} is missing`);
      const v = cfg[p][k];
      if (arrays.has(k) ? !Array.isArray(v) || v.some((x) => typeof x !== 'string') : typeof v !== 'object' || v === null || Array.isArray(v)) fail(`enum-constants.json: ${p}.${k} has the wrong type`);
    }
  }
  // Entries inside the tables: a table is an object of constant name -> number or string; a prefix is a string.
  const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const isConst = (v) => typeof v === 'number' || typeof v === 'string';
  for (const p of PLATFORMS) {
    for (const [name, t] of Object.entries(cfg[p].extraEnumTables)) {
      if (!isObj(t) || !Object.values(t).every(isConst)) fail(`enum-constants.json: ${p}.extraEnumTables.${name} is not a table of constants`);
    }
  }
  for (const [name, t] of Object.entries(cfg.ios.extraEnumValues)) {
    if (!isObj(t) || !Object.values(t).every(isConst)) fail(`enum-constants.json: ios.extraEnumValues.${name} is not a table of constants`);
  }
  for (const [name, prefix] of Object.entries(cfg.ios.constantPrefix)) {
    if (typeof prefix !== 'string') fail(`enum-constants.json: ios.constantPrefix.${name} is not a string`);
  }
  for (const p of PLATFORMS) for (const k of Object.keys(cfg[p])) if (!allowed[p].includes(k)) fail(`enum-constants.json: unknown key ${p}.${k}`);
  const options = { $comment: COMMENT, sdkVersions: pins };
  const enums = { $comment: COMMENT, sdkVersions: pins };
  const javaRows = [];
  for (const platform of PLATFORMS) {
    const rel = `${platform}/${pins[platform]}.json`;
    const manifest = loadManifest(platform, pins[platform], manifests[platform]);
    const seen = new Set();
    const list = [];
    const tables = {};
    const modules = new Set();
    const usedOmit = new Set();
    const usedPrefix = new Set();
    const usedExtra = new Set();
    for (const o of manifest.options) {
      if (typeof o !== 'object' || o === null || Array.isArray(o)) fail(`${rel}: an options entry is not an object`);
      if (seen.has(o.key)) fail(`${rel}: duplicate key ${o.key}`);
      seen.add(o.key);
      const entry = convertOption(rel, o, platform === 'android' && cfg.android.allowListExcludesModules.includes(o.module));
      if (o.hidden === true) continue;
      if (o.key.includes('$$')) fail(`${rel}: ${o.key} is internal but not hidden`);
      list.push(entry);
      if (platform === 'android' && !entry.nativeUnsupported) {
        if (o.type === 'map' || o.type === 'list') fail(`${rel}: ${o.key} is a public ${o.type} option; the Android allow-list and launch coercion handle scalar and enum types only`);
        javaRows.push(entry);
      }
      modules.add(o.module);
      if (entry.enum) {
        const { name, values } = entry.enum;
        if (cfg[platform].omitEnums.includes(name)) {
          usedOmit.add(name);
          continue;
        }
        let table = values;
        if (platform === 'ios') {
          const prefix = cfg.ios.constantPrefix[name];
          if (prefix === undefined) fail(`${rel}: enum ${name} has no constantPrefix entry in enum-constants.json`);
          usedPrefix.add(name);
          table = Object.fromEntries(Object.entries(values).map(([k, v]) => [prefix + k, v]));
          for (const [k, v] of Object.entries(cfg.ios.extraEnumValues[name] ?? {})) {
            if (Object.hasOwn(table, k)) fail(`${rel}: ${name}.${k} is in the manifest and in enum-constants.json`);
            table[k] = v;
            usedExtra.add(name);
          }
        }
        const sorted = sortedObject(table);
        if (tables[name] && JSON.stringify(tables[name]) !== JSON.stringify(sorted)) fail(`${rel}: enum ${name} is defined two ways`);
        tables[name] = sorted;
      }
    }
    for (const [name, t] of Object.entries(cfg[platform].extraEnumTables)) {
      if (tables[name]) fail(`${rel}: enum ${name} is in the manifest and in enum-constants.json`);
      tables[name] = sortedObject(t);
    }
    for (const m of cfg.android.allowListExcludesModules) if (platform === 'android' && !modules.has(m)) fail(`${rel}: allowListExcludesModules names ${m}, which no option has`);
    for (const n of cfg[platform].omitEnums) if (!usedOmit.has(n)) fail(`${rel}: omitEnums names ${n}, which no option references`);
    if (platform === 'ios') {
      for (const n of Object.keys(cfg.ios.constantPrefix)) if (!usedPrefix.has(n) && !cfg.ios.omitEnums.includes(n)) fail(`${rel}: constantPrefix names ${n}, which no option references`);
      for (const n of Object.keys(cfg.ios.extraEnumValues)) if (!usedExtra.has(n)) fail(`${rel}: extraEnumValues names ${n}, which no option references`);
    }
    list.sort((a, b) => byCodeUnit(a.key, b.key));
    options[platform] = { options: list };
    enums[platform] = sortedObject(tables);
  }
  javaRows.sort((a, b) => byCodeUnit(a.key, b.key));
  const optionsText = JSON.stringify(options, null, 2) + '\n';
  const enumsText = JSON.stringify(enums, null, 2) + '\n';
  return {
    [OUTPUTS.options]: optionsText,
    [OUTPUTS.enums]: enumsText,
    [OUTPUTS.data]: renderData(options, enums),
    [OUTPUTS.java]: renderJava(javaRows),
    [OUTPUTS.launch]: renderLaunch(options),
    [OUTPUTS.swift]: renderSwift(options.ios.options),
  };
}

function renderData(options, enums) {
  const indent = (o) => JSON.stringify(o, null, 2);
  return `// ${COMMENT}
// Mirror of options.json and enums.json (the JSON files are canonical; this module exists so the package needs no JSON-module support).
export type OptionType = 'boolean' | 'int' | 'float' | 'string' | 'enum' | 'map' | 'list';
export interface OptionEntry {
  readonly key: string;
  readonly type: OptionType;
  readonly default: unknown;
  readonly deprecated?: { readonly since: string; readonly replacement?: string };
  /** Registered (and value-checked) but not in the plugin's native allow-list: never forwarded. */
  readonly nativeUnsupported?: true;
  readonly enum?: { readonly name: string; readonly values: Readonly<Record<string, number | string>> };
}
export interface OptionsData {
  readonly $comment?: string;
  readonly sdkVersions: { readonly android: string; readonly ios: string };
  readonly android: { readonly options: readonly OptionEntry[] };
  readonly ios: { readonly options: readonly OptionEntry[] };
}
export interface EnumsData {
  readonly $comment?: string;
  readonly sdkVersions: { readonly android: string; readonly ios: string };
  readonly android: Readonly<Record<string, Readonly<Record<string, number | string>>>>;
  readonly ios: Readonly<Record<string, Readonly<Record<string, number | string>>>>;
}
export const optionsData: OptionsData = ${indent(options)};
export const enumsData: EnumsData = ${indent(enums)};
`;
}

const KEY_PREFIX = 'com.bugsee.option.';
/** Constant names that mean the same value on the two platforms (the SDKs name the lowest severity differently). Declared, never guessed from equal numbers. */
const ENUM_ALIASES = [{ android: 'VeryLow', ios: 'Low' }];
/** `capture.crash-signals` -> `captureCrashSignals`; `detect.exit.bg_low_memory_as_error` -> `detectExitBgLowMemoryAsError`. */
function camelName(key) {
  if (!key.startsWith(KEY_PREFIX)) fail(`key ${key} is outside ${KEY_PREFIX}`);
  const parts = key.slice(KEY_PREFIX.length).split(/[.\-_]+/).filter((p) => p !== '');
  const name = parts.map((p, i) => (i === 0 ? p : p[0].toUpperCase() + p.slice(1))).join('');
  if (!/^[a-z][A-Za-z0-9]*$/.test(name) || name === 'ios' || name === 'android') fail(`key ${key} gives the unusable typed name ${JSON.stringify(name)}`);
  return name;
}

/** Text inside a block comment of the emitted file. */
const doc = (s) => String(s).replace(/\*\//g, '*\\/');
const lit = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const union = (names) => names.map(lit).join(' | ');
const showDefault = (e) => (e.type === 'enum' && typeof e.default === 'string' ? e.default : JSON.stringify(e.default));

/** The shared enum mapping as a TypeScript object literal (single quotes, trailing commas, like the other emitted tables). */
function enumTableText(enumNames) {
  const row = (t, pad) => Object.entries(t).map(([k, v]) => `${pad}${lit(k)}: ${lit(v)},`).join('\n');
  const body = Object.entries(enumNames)
    .map(([key, by]) => `  ${lit(key)}: {\n    android: {\n${row(by.android, '      ')}\n    },\n    ios: {\n${row(by.ios, '      ')}\n    },\n  },`)
    .join('\n');
  return `{\n${body}\n}`;
}

export function renderLaunch(options) {
  const byKey = {};
  for (const p of PLATFORMS) byKey[p] = new Map(options[p].options.map((e) => [e.key, e]));
  const groups = { shared: [], ios: [], android: [] };
  const enumNames = {};
  const seenNames = new Map();
  const usedAliases = new Set();
  const keys = [...new Set([...byKey.android.keys(), ...byKey.ios.keys()])].sort(byCodeUnit);
  for (const key of keys) {
    const a = byKey.android.get(key);
    const i = byKey.ios.get(key);
    if (i?.nativeUnsupported) fail(`${key} is flagged nativeUnsupported on iOS, which the typed options do not expect`);
    if (a?.nativeUnsupported) {
      if (i) fail(`${key} is nativeUnsupported on Android and registered on iOS`);
      continue;
    }
    const name = camelName(key);
    if (seenNames.has(name)) fail(`typed name ${name} is produced by both ${seenNames.get(name)} and ${key}`);
    seenNames.set(name, key);
    const group = a && i ? 'shared' : i ? 'ios' : 'android';
    if (a && i && a.type !== i.type) fail(`${key} has type ${a.type} on Android and ${i.type} on iOS`);
    const e = a ?? i;
    let ts;
    if (e.type === 'enum') {
      if (group === 'shared') {
        const friendly = { android: {}, ios: {} };
        const names = new Set([...Object.keys(a.enum.values), ...Object.keys(i.enum.values)]);
        for (const n of [...names].sort(byCodeUnit)) {
          if (a.enum.values[n] !== undefined && i.enum.values[n] !== undefined && a.enum.values[n] !== i.enum.values[n]) fail(`${key}: ${n} has different values on the platforms`);
          for (const [p, entry, other] of [['android', a, 'ios'], ['ios', i, 'android']]) {
            if (entry.enum.values[n] !== undefined) {
              friendly[p][n] = n;
              continue;
            }
            // Only a declared alias maps a name the platform lacks to one it has; any other name is unavailable there.
            const alias = ENUM_ALIASES.find((x) => x[other] === n && entry.enum.values[x[p]] !== undefined);
            if (alias) {
              if (entry.enum.values[alias[p]] !== (p === 'android' ? i : a).enum.values[n]) fail(`${key}: alias ${alias.android}/${alias.ios} has different values`);
              friendly[p][n] = alias[p];
              usedAliases.add(alias);
            }
          }
        }
        enumNames[key] = friendly;
        ts = union([...names].sort(byCodeUnit));
      } else {
        ts = union(Object.keys(e.enum.values).sort(byCodeUnit));
      }
    } else {
      ts = { boolean: 'boolean', int: 'number', float: 'number', string: 'string', map: 'Readonly<Record<string, unknown>>', list: 'readonly unknown[]' }[e.type];
    }
    if (group === 'shared' ? a.default === null && i.default === null : e.default === null) ts += ' | null';
    const notes = [`Option \`${key}\`.`];
    if (group === 'shared' && showDefault(a) !== showDefault(i)) notes.push(`Default: Android ${showDefault(a)}, iOS ${showDefault(i)}.`);
    else notes.push(`Default: ${showDefault(e)}.`);
    if (enumNames[key]) {
      for (const [p, label] of [['android', 'Android'], ['ios', 'iOS']]) {
        const lacking = Object.keys(enumNames[key][p === 'android' ? 'ios' : 'android']).filter((n) => enumNames[key][p][n] === undefined);
        if (lacking.length > 0) notes.push(`Not on ${label}: ${lacking.join(', ')} (refused there).`);
      }
    }
    for (const x of ENUM_ALIASES) if (enumNames[key]?.ios[x.android] === x.ios && enumNames[key]?.android[x.ios] === x.android) notes.push(`\`${x.android}\` (Android) and \`${x.ios}\` (iOS) are the same value; either name works on both.`);
    if (group === 'shared' && !a.deprecated !== !i.deprecated) notes.push(`Deprecated on ${a.deprecated ? 'Android' : 'iOS'} since ${(a.deprecated ?? i.deprecated).since}.`);
    const dep = group === 'shared' ? (a.deprecated && i.deprecated ? a.deprecated : undefined) : (a ?? i).deprecated;
    // TypeScript reads a tag only at the start of a comment line, so a deprecated option gets a multi-line comment.
    const head = dep
      ? [`  /**`, `   * ${doc(notes.join(' '))}`, `   * @deprecated since ${doc(dep.since)}${dep.replacement ? doc(`; use ${dep.replacement}`) : ''}.`, `   */`]
      : [`  /** ${doc(notes.join(' '))} */`];
    const lines = [...head, `  ${name}?: ${ts};`];
    groups[group].push({ name, key, lines });
  }
  for (const x of ENUM_ALIASES) if (!usedAliases.has(x)) fail(`ENUM_ALIASES names ${x.android}/${x.ios}, which no shared enum option has`);
  const iface = (title, doc, g) =>
    `/** ${doc} */\nexport interface ${title} {\n${g.flatMap((o) => o.lines).join('\n')}\n}\n`;
  const names = (g) => `{\n${g.map((o) => `    ${o.name}: ${lit(o.key)},`).join('\n')}\n  }`;
  return `// ${COMMENT}
// The typed launch options: a camelCase name per option of the pinned SDK versions (see tools/options/generate.mjs for the rules).

${iface('SharedLaunchOptions', 'Options both platforms have: set them at the top level of the launch options.', groups.shared)}
${iface('IosLaunchOptions', 'Options only the iOS SDK has: set them under \`ios\`. On Android the section is read and its names are checked, it counts in the typed-versus-raw conflict check, then it is dropped (its keys are named in the \`dropped\` diagnostic, which lists at most 20 dropped keys, then the non-forwarded ones).', groups.ios)}
${iface('AndroidLaunchOptions', 'Options only the Android SDK has: set them under \`android\`. On iOS the section is read and its names are checked, it counts in the typed-versus-raw conflict check, then it is dropped (its keys are named in the \`dropped\` diagnostic, which lists at most 20 dropped keys, then the non-forwarded ones).', groups.android)}
/** Typed name -> raw option key, per section. */
export const typedOptionNames = {
  shared: ${names(groups.shared)},
  ios: ${names(groups.ios)},
  android: ${names(groups.android)},
} as const;

/** For each shared enum option (raw key): the constant name a typed name means on each platform (the same name, or a declared alias). A name absent here is not available there. */
export const sharedEnumNames: Readonly<Record<string, { readonly android: Readonly<Record<string, string>>; readonly ios: Readonly<Record<string, string>> }>> = ${enumTableText(enumNames)};
`;
}

function renderJava(rows) {
  const lines = rows.map((e) => {
    const names = e.type === 'enum' ? Object.keys(e.enum.values).sort(byCodeUnit).join('|') : '';
    return `        {"${e.key}", "${e.type}", "${names}"},`;
  });
  return `package com.bugsee.capacitor;

/**
 * Allow-list of the public option keys of the pinned SDK; generated from the option manifest the SDK publishes; do not edit by hand.
 * Columns: key, type (boolean|int|float|string|enum), enum constant names joined by '|'.
 */
final class GeneratedOptions {
    static final String[][] ENTRIES = {
${lines.join('\n')}
    };

    private GeneratedOptions() {}
}
`;
}

function renderSwift(entries) {
  const prefix = 'com.bugsee.option.';
  // Written without the shared prefix: the raw-message CLI scanner reads a literal that ends in `.description` as an accessor with the full prefix. (The iOS harness scanner still reads `.description-` in one name, so it skips this data file.)
  const lines = entries.map((e) => {
    if (!e.key.startsWith(prefix)) fail(`iOS key ${e.key} is outside ${prefix}`);
    return `        "${e.key.slice(prefix.length)}",`;
  });
  return `// ${COMMENT}
// Allow-list of the public option keys of the pinned iOS SDK, each written without the common prefix: a launch carrying any other key is rejected.

enum GeneratedOptions {
    static let prefix = "${prefix}"
    static let keys: Set<String> = Set(names.map { prefix + $0 })

    private static let names: [String] = [
${lines.join('\n')}
    ]
}
`;
}

/** Returns the paths whose committed content differs from a fresh generation. */
export function drift() {
  const fresh = generate();
  return Object.entries(fresh)
    .filter(([path, text]) => {
      try {
        return readFileSync(path, 'utf8') !== text;
      } catch {
        return true;
      }
    })
    .map(([path]) => path);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--check')) {
      const d = drift();
      if (d.length > 0) {
        console.error(`committed option tables differ from the manifests:\n${d.map((p) => '  ' + p.slice(NEXT.length + 1)).join('\n')}\nrun: node tools/options/generate.mjs`);
        process.exit(1);
      }
      console.log('option tables match the manifest fixtures');
    } else {
      for (const [path, text] of Object.entries(generate())) writeFileSync(path, text);
      console.log('option tables written');
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
