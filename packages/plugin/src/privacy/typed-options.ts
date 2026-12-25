// Typed launch options -> the raw `com.bugsee.option.*` map (JS only: native keeps receiving the raw map, so no bridge change).
//
// `launch(token, options)` takes the readable camelCase names (shared at the top level, `ios` / `android` sections for options one
// platform has) and, for compatibility, the raw keys. Everything is turned into ONE raw map here, before the gate, so the existing gate
// (`validateOptionValues`) stays the only judge of keys and values:
//  - a typed name is replaced by its raw key; a shared enum name is replaced by the platform's own constant name (the same name, or a declared alias);
//  - a name that is not a top-level typed name, not a raw key and not a section (a name only a section has, used at the top level, is one) is passed through unchanged, so the gate rejects it like any unknown key;
//  - a name inside `ios` / `android` that the section does not have, or a section that is not a plain object (a Map, a Date, a class instance, null, an array, a primitive) rejects `bugsee.launch.invalid`;
//  - the same option given twice (typed and raw) with different values rejects `bugsee.launch.invalid`; the same value twice is fine;
//  - a section for the other platform is expanded too, so the gate drops its keys with the usual diagnostic (its values are not checked);
//  - a typed value of `undefined` means "not set".
// The names and the enum mapping come from `generated/launch-options.ts`; no option is written by hand here.

import { sharedEnumNames, typedOptionNames } from './generated/launch-options.js';
import { OptionValueError } from './options-registry.js';
import { CodeOnlyError } from './safety.js';
import type { Platform } from './report-values.js';

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b); // map/list options do not exist yet; when one does, key order may need a canonical form
  } catch {
    return false;
  }
}

function plainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** An object literal (or `Object.create(null)`): a Map, a Date or a class instance has no option names and must not pass as an empty section. */
function plainSection(v: unknown): v is Record<string, unknown> {
  if (!plainObject(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** The raw option map for `options`, which may use typed names, raw keys or both. A value that is not an object is returned as is (the gate judges it). */
export function expandLaunchOptions(platform: Platform, options: unknown): unknown {
  if (!plainObject(options)) return options;
  const out = new Map<string, unknown>();
  const put = (key: string, value: unknown): void => {
    if (out.has(key) && !sameValue(out.get(key), value)) throw new OptionValueError(key);
    out.set(key, value);
  };
  const read = (o: Record<string, unknown>, prefix = ''): [string, unknown][] => {
    let keys: string[];
    try {
      keys = Object.keys(o);
    } catch {
      throw new CodeOnlyError('bugsee.options.invalid'); // a Proxy trap threw: its text is dropped
    }
    return keys.map((k) => {
      try {
        return [k, o[k]] as [string, unknown];
      } catch {
        throw new OptionValueError(prefix + k); // a getter or Proxy get trap threw: the key is named, its text is dropped
      }
    });
  };
  for (const [name, value] of read(options)) {
    if (name === 'ios' || name === 'android') {
      if (value === undefined) continue;
      if (!plainSection(value)) throw new OptionValueError(name);
      const names: Readonly<Record<string, string>> = typedOptionNames[name];
      for (const [inner, v] of read(value, `${name}.`)) {
        if (!own(names, inner)) throw new OptionValueError(`${name}.${inner}`);
        if (v !== undefined) put(names[inner]!, v);
      }
    } else if (own(typedOptionNames.shared, name)) {
      if (value === undefined) continue;
      const key = (typedOptionNames.shared as Readonly<Record<string, string>>)[name]!;
      const mapping = own(sharedEnumNames, key) ? sharedEnumNames[key]![platform] : undefined;
      if (mapping !== undefined && typeof value === 'string') {
        // An enum name the platform lacks is refused here; a non-string is left for the gate to refuse.
        if (!own(mapping, value)) throw new OptionValueError(key);
        put(key, mapping[value]);
      } else {
        put(key, value);
      }
    } else {
      put(name, value);
    }
  }
  return Object.fromEntries(out);
}
