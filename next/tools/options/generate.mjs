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
// Outputs: packages/plugin/src/privacy/generated/{options.json,enums.json,data.ts} and
// packages/plugin/android/src/main/java/com/bugsee/capacitor/GeneratedOptions.java and
// packages/plugin/ios/Sources/BugseePlugin/GeneratedOptions.swift.
//
// Rules (each one is what the committed tables already follow):
//  - hidden options (internal `$$` keys) are not emitted;
//  - an option entry is {key, type, default, deprecated?, enum?}, sorted by key; enum values sorted by name;
//  - an Android entry of a module in allowListExcludesModules carries `nativeUnsupported: true` (the registry validates it, but the
//    plugin's native allow-list does not list it, so the wrapper never forwards it);
//  - Swift allow-list: the emitted iOS keys (names only);
//  - Java allow-list: the emitted keys except those of the modules in allowListExcludesModules, as {key, type, enum names joined by '|'};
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
const COMMENT = 'Generated from the public option constants of the pinned SDK artefacts; do not edit by hand.';

export const OUTPUTS = {
  options: join(NEXT, 'packages/plugin/src/privacy/generated/options.json'),
  enums: join(NEXT, 'packages/plugin/src/privacy/generated/enums.json'),
  data: join(NEXT, 'packages/plugin/src/privacy/generated/data.ts'),
  java: join(NEXT, 'packages/plugin/android/src/main/java/com/bugsee/capacitor/GeneratedOptions.java'),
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

export function loadManifest(platform, version) {
  const rel = `${platform}/${version}.json`;
  let bytes;
  try {
    bytes = readFileSync(join(FIXTURES, rel));
  } catch {
    fail(`no committed manifest fixture ${rel} for the pinned version (run tools/options/refresh-fixtures.mjs)`);
  }
  const sums = JSON.parse(readFileSync(join(FIXTURES, 'checksums.json'), 'utf8'));
  if (sums[rel] !== sha256(bytes)) fail(`fixture ${rel} does not match its recorded SHA-256`);
  const m = JSON.parse(bytes.toString('utf8'));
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

export function generate() {
  const pins = readPins();
  const cfg = JSON.parse(readFileSync(join(HERE, 'enum-constants.json'), 'utf8'));
  const allowed = { android: ['allowListExcludesModules', 'omitEnums', 'extraEnumTables'], ios: ['constantPrefix', 'omitEnums', 'extraEnumValues', 'extraEnumTables'] };
  for (const k of Object.keys(cfg)) if (k !== '$comment' && !PLATFORMS.includes(k)) fail(`enum-constants.json: unknown section ${k}`);
  for (const p of PLATFORMS) for (const k of Object.keys(cfg[p])) if (!allowed[p].includes(k)) fail(`enum-constants.json: unknown key ${p}.${k}`);
  const options = { $comment: COMMENT, sdkVersions: pins };
  const enums = { $comment: COMMENT, sdkVersions: pins };
  const javaRows = [];
  for (const platform of PLATFORMS) {
    const rel = `${platform}/${pins[platform]}.json`;
    const manifest = loadManifest(platform, pins[platform]);
    const seen = new Set();
    const list = [];
    const tables = {};
    const modules = new Set();
    const usedOmit = new Set();
    const usedPrefix = new Set();
    const usedExtra = new Set();
    for (const o of manifest.options) {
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

function renderJava(rows) {
  const lines = rows.map((e) => {
    const names = e.type === 'enum' ? Object.keys(e.enum.values).sort(byCodeUnit).join('|') : '';
    return `        {"${e.key}", "${e.type}", "${names}"},`;
  });
  return `package com.bugsee.capacitor;

/**
 * Allow-list of the public option keys of the pinned SDK; generated from the public option constants; do not edit by hand.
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
