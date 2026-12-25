// Automatic console capture (contract A39). After launch the facade patches `console.error|warn|log|info|debug`; each call still
// runs the original method first, then one line is formatted and handed to `forward` (the wrapper channel, so the JS log filter and
// the pre-launch hold apply). Restoring puts the originals back.
//
// Safety rules for the formatter (it runs on the application's hot path and on arbitrary application values):
//  * it never runs the logged values' own code: no getter, no `toString`/`valueOf`/`toJSON`, no iterator of the application's own objects.
//    Properties are read through their descriptors and only DATA properties are read; an accessor prints as `[Getter]`. The built-in
//    prototypes are assumed unmodified (a polyfill that replaces a built-in method is out of scope).
//    (A Proxy's traps are application code the language gives no way to detect: each argument is read inside its own try, so a trap that
//    throws, or a revoked Proxy, makes that argument print as `[Unreadable]`; a trap that loops or is slow is not defended against.)
//  * output is bounded: the whole line (MAX_LINE_LENGTH, which also stops the work early), nesting depth, entries per object or array,
//    nodes per line, nested string length and stack lines are all capped, and cycles print as `[Circular]`. Leaf text and key text stop the
//    expansion once the line is full. `Object.keys` still costs time in proportion to the size of each distinct object logged (read
//    once per object per line).
//  * nothing here throws into the application: a failure while formatting or forwarding drops that line only.
//  * the patch never feeds itself: a console call made while a line is being captured, or inside `suppress()` (the customer's log
//    filter and diagnostic sink run in it), runs the original method only.
//  * a feedback loop through Capacitor's own console output (it prints the reject of a failed plugin call in debug builds, and traces every
//    call when its console lacks `groupCollapsed`, `groupEnd` and `dir`) is cut three ways: a line that holds a wrapper channel reject code
//    (`bugsee.channelLog.failed`) or starts with Capacitor's `LOG TO NATIVE` / `LOG FROM NATIVE` is skipped; a circuit breaker
//    (`createFailureBreaker`) pauses forwarding after consecutive failed submits whatever the reject text is; and a rate limiter
//    (`createRateLimiter`) caps the lines per second, whatever the cause (an async log filter that prints); the facade also caps how many submits may wait for a native answer.

export type ConsoleMethod = 'error' | 'warn' | 'log' | 'info' | 'debug';
export const CONSOLE_METHODS: readonly ConsoleMethod[] = Object.freeze(['error', 'warn', 'log', 'info', 'debug'] as const);

/** error -> Error(1), warn -> Warning(2), log and info -> Info(3), debug -> Debug(4). `trace`, `assert`, `dir`, `table` and `group*` are not patched. */
export const CONSOLE_LEVEL: Readonly<Record<ConsoleMethod, number>> = Object.freeze({ error: 1, warn: 2, log: 3, info: 3, debug: 4 });

/** The tag a captured line carries, so a customer log filter can tell it from `Bugsee.log` (tag empty). */
export const CONSOLE_TAG = 'console';

/** Longest line forwarded, in UTF-16 units; a longer one is cut and ends with CONSOLE_TRUNCATED. */
export const MAX_LINE_LENGTH = 4096;
export const CONSOLE_TRUNCATED = '... [truncated]';
export const MAX_DEPTH = 3;
export const MAX_ENTRIES = 20;
export const MAX_NODES = 100;
export const MAX_NESTED_STRING = 200;
export const MAX_STACK_LINES = 8;
const MAX_PROTO_WALK = 16;

type Fn = (...args: unknown[]) => unknown;
export type ConsoleLike = Partial<Record<ConsoleMethod, Fn>>;

/** The wrapper's own channel rejects (`bugsee.channelLog.failed`, ...): what Capacitor echoes to the console for a failed plugin call. */
const OWN_CHANNEL_ECHO = /\bbugsee\.channel[A-Za-z]*\.(?:invalid|unavailable|failed|stale)\b/;
/** What Capacitor's JS bridge prints for each plugin call when the console has no `groupCollapsed`, `groupEnd` or `dir` (not a real web view). */
const CAPACITOR_BRIDGE_TRACE = /^LOG (?:TO|FROM) NATIVE\b/;

// Intrinsics read once (not every built-in used below is: see the header).
const getDescriptor = Object.getOwnPropertyDescriptor;
const getPrototype = Object.getPrototypeOf;
const apply = Reflect.apply;
const ownKeys = Object.keys;
const isArray = Array.isArray;
const jsonString = JSON.stringify;
const mapSize = getDescriptor(Map.prototype, 'size')?.get;
const setSize = getDescriptor(Set.prototype, 'size')?.get;
const mapEntries = Map.prototype.entries;
const setValues = Set.prototype.values;
const dateIso = Date.prototype.toISOString;
const regexpSource = getDescriptor(RegExp.prototype, 'source')?.get;
// Flag getters read the regular expression's internal slots; `RegExp.prototype.toString` and `.flags` would `Get` application properties.
const REGEXP_FLAGS: ReadonlyArray<readonly [string, (() => unknown) | undefined]> = ['hasIndices', 'global', 'ignoreCase', 'multiline', 'dotAll', 'unicode', 'unicodeSets', 'sticky'].map(
  (name, i) => ['dgimsuvy'[i]!, getDescriptor(RegExp.prototype, name)?.get] as const,
);
const symbolText = Symbol.prototype.toString;
// A DOMException keeps `name` and `message` as accessors on its prototype; the engine getters check the brand and run no application code.
const DOM_EXCEPTION = (globalThis as { DOMException?: { prototype: object } }).DOMException;
const domName = DOM_EXCEPTION ? getDescriptor(DOM_EXCEPTION.prototype, 'name')?.get : undefined;
const domMessage = DOM_EXCEPTION ? getDescriptor(DOM_EXCEPTION.prototype, 'message')?.get : undefined;
const isView = ArrayBuffer.isView;
// V8 (Chromium, so Android WebView) keeps `stack` as an own ACCESSOR whose getter is one shared engine function; JavaScriptCore (iOS) and
// older engines keep a data property. Only that engine getter is ever called, never an application's own `stack` getter.
const ENGINE_STACK_GETTER = getDescriptor(new Error(), 'stack')?.get;

/**
 * The error's stack text: a data property, or the engine's own getter; a throw means "no stack". The engine formats the stack lazily from
 * the error's `name` and `message`, so the getter is called only when both are string (or absent) data properties: that keeps getters and
 * `toString` of the application's objects out of it. The engine may still run the application's `Error.prepareStackTrace` hook (A39).
 */
function stackOf(error: object): string | undefined {
  try {
    // V8 turns `name` and `message` into text with ToString when it builds the stack: an object there would run its own toString.
    for (const key of ['name', 'message']) {
      const value = dataProp(error, key);
      if (isAccessor(error, key) || (value !== undefined && typeof value !== 'string')) return undefined;
    }
    const { descriptor } = lookup(error, 'stack');
    if (!descriptor) return undefined;
    const value: unknown = 'value' in descriptor ? descriptor.value : descriptor.get && descriptor.get === ENGINE_STACK_GETTER ? descriptor.get.call(error) : undefined;
    return typeof value === 'string' && value !== '' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The first descriptor for `key` along the prototype chain (bounded); `walkEnded` is true when the walk stopped at the bound, so "absent" is not known. */
function lookup(object: unknown, key: string): { descriptor?: PropertyDescriptor; walkEnded: boolean } {
  let current: unknown = object;
  for (let i = 0; i < MAX_PROTO_WALK; i += 1) {
    if (current === null || (typeof current !== 'object' && typeof current !== 'function')) return { walkEnded: false };
    const descriptor = getDescriptor(current, key);
    if (descriptor) return { descriptor, walkEnded: false };
    current = getPrototype(current);
  }
  return { walkEnded: true };
}

/** True for an accessor, and also when the answer is not known (the walk hit its bound): callers treat both as "do not trigger it". */
function isAccessor(object: unknown, key: string): boolean {
  const { descriptor, walkEnded } = lookup(object, key);
  return walkEnded || (descriptor !== undefined && !('value' in descriptor));
}

/** A data property found along the prototype chain; an accessor (never invoked) and a missing property are both `undefined`. */
function dataProp(object: unknown, key: string): unknown {
  const { descriptor } = lookup(object, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // never end on half a surrogate pair
  return text.slice(0, end);
}

function className(value: object): string {
  const ctor = dataProp(value, 'constructor');
  const name = typeof ctor === 'function' ? dataProp(ctor, 'name') : undefined;
  return typeof name === 'string' && name.length > 0 ? cut(name, 64) : '';
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
function keyText(key: string): string {
  const short = cut(key, 64);
  return IDENTIFIER.test(short) ? short : (jsonString(short) ?? '""');
}

interface State {
  nodes: number;
  /** Characters of leaf values produced so far on this line; once past MAX_LINE_LENGTH nothing more is expanded. */
  chars: number;
  readonly path: Set<object>;
  /** Own enumerable keys, read once per object per line (a shared large object is not enumerated again). */
  readonly keys: Map<object, string[]>;
}

function keysOf(object: object, state: State): string[] {
  let keys = state.keys.get(object);
  if (!keys) {
    keys = ownKeys(object);
    state.keys.set(object, keys);
  }
  return keys;
}

/** An Error of this realm, or from another realm (an iframe): then `instanceof` fails, so an object whose class is named `...Error` or `...Exception`, with string `name` and `message` data and a `stack`, counts as one. */
function isErrorLike(object: object): boolean {
  if (object instanceof Error) return true;
  const proto = getPrototype(object);
  if (proto === null || proto === Object.prototype) return false; // a plain data object that happens to have these fields
  if (!/(?:Error|Exception)$/.test(className(object))) return false; // a foreign-realm error class is named TypeError, AbortError, ...
  return typeof dataProp(object, 'name') === 'string' && typeof dataProp(object, 'message') === 'string' && lookup(object, 'stack').descriptor !== undefined;
}

/** `name` or `message` of an error: a data property, or (for a DOMException, which keeps them as accessors) the engine's own getter. */
function errorField(error: object, key: 'name' | 'message'): unknown {
  const value = dataProp(error, key);
  if (value !== undefined) return value;
  const getter = key === 'name' ? domName : domMessage;
  // (the `instanceof` check is belt and braces: the engine getter also checks the brand and throws for anything else)
  if (!getter || !DOM_EXCEPTION || !(error instanceof (DOM_EXCEPTION as unknown as new () => object))) return undefined;
  try {
    return getter.call(error);
  } catch {
    return undefined;
  }
}

function errorText(error: object, withStack: boolean): string {
  const rawName = errorField(error, 'name');
  const rawMessage = errorField(error, 'message');
  const name = typeof rawName === 'string' && rawName !== '' ? cut(rawName, 64) : 'Error';
  const message = typeof rawMessage === 'string' ? cut(rawMessage, 1000) : '';
  const header = message === '' ? name : `${name}: ${message}`;
  if (!withStack || (typeof rawMessage === 'string' && rawMessage.length > 1000) || (typeof rawName === 'string' && rawName.length > 64)) return header;
  const stack = stackOf(error);
  if (stack === undefined) return header;
  // V8 starts the stack with "name: message"; JavaScriptCore and others list frames only.
  const body = cut(stack, MAX_LINE_LENGTH);
  const frames = body.startsWith(header) ? body.slice(header.length) : `\n${body}`;
  const lines = frames.split('\n');
  const kept = lines.slice(0, MAX_STACK_LINES + 1).join('\n');
  return header + kept + (lines.length > MAX_STACK_LINES + 1 ? '\n    ...' : '');
}

type BoxedKind = readonly [string, new (...a: never[]) => object, (this: unknown) => unknown];
// Built once; an engine without BigInt (an old web view) just has no BigInt entry.
const BOXED_KINDS: readonly BoxedKind[] = [
  ['String', String as never, String.prototype.valueOf],
  ['Number', Number as never, Number.prototype.valueOf],
  ['Boolean', Boolean as never, Boolean.prototype.valueOf],
  ...(typeof BigInt === 'function' ? ([['BigInt', BigInt as never, BigInt.prototype.valueOf]] as const) : []),
  ['Symbol', Symbol as never, Symbol.prototype.valueOf],
];

/** `[String: "x"]`, `[Number: 1]`, `[Boolean: true]`, `[BigInt: 1n]`, `[Symbol: Symbol(s)]` for wrapper objects, read with the built-in `valueOf` (brand-checked, no application code). */
function boxedText(object: object): string | undefined {
  for (const [label, ctor, valueOf] of BOXED_KINDS) {
    if (!(object instanceof ctor)) continue;
    try {
      const value = valueOf.call(object);
      const text = typeof value === 'string' ? (jsonString(cut(value, MAX_NESTED_STRING)) ?? '""') : typeof value === 'symbol' ? cut(symbolText.call(value), MAX_NESTED_STRING) : cut(String(value) + (typeof value === 'bigint' ? 'n' : ''), MAX_NESTED_STRING);
      return `[${label}: ${text}]`;
    } catch {
      // an object that only inherits from the prototype has no such value: printed like any object
    }
  }
  return undefined;
}

/** The size of a real Map or Set (the engine getter checks the brand); undefined for an object that only inherits from the prototype. */
function brandSize(getter: () => unknown, object: object): number | undefined {
  try {
    const size = Number(getter.call(object));
    return Number.isFinite(size) && size >= 0 ? size : undefined;
  } catch {
    return undefined;
  }
}

function entries(label: string, items: string[], extra: number): string {
  const more = extra > 0 ? `${items.length > 0 ? ', ' : ''}... ${extra} more` : '';
  return `${label}{${items.join(', ')}${more}}`;
}

function formatValue(value: unknown, depth: number, state: State, top: boolean): string {
  const text = formatNode(value, depth, state, top);
  // Only leaves count (an object's text already holds its members' text).
  if (typeof value !== 'object' || value === null) state.chars += text.length;
  return text;
}

function formatNode(value: unknown, depth: number, state: State, top: boolean): string {
  switch (typeof value) {
    case 'string':
      return top ? cut(value, MAX_LINE_LENGTH + 2) : (jsonString(cut(value, MAX_NESTED_STRING)) ?? '""');
    case 'number':
      return Object.is(value, -0) ? '-0' : String(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'undefined':
      return 'undefined'; // not String(value): `document.all` reports typeof 'undefined' and is a real object
    case 'bigint':
      return cut(`${String(value)}n`, MAX_NESTED_STRING);
    case 'symbol':
      return cut(symbolText.call(value), MAX_NESTED_STRING);
    case 'function': {
      const name = dataProp(value, 'name');
      return typeof name === 'string' && name !== '' ? `[Function: ${cut(name, 64)}]` : '[Function (anonymous)]';
    }
    default:
      break;
  }
  if (value === null) return 'null';
  const object = value as object;
  if (state.path.has(object)) return '[Circular]';
  state.nodes += 1;
  if (state.nodes > MAX_NODES || state.chars > MAX_LINE_LENGTH) return '...';
  if (isErrorLike(object)) return errorText(object, top);
  if (object instanceof Date) {
    try {
      return dateIso.call(object);
    } catch (thrown) {
      if (thrown instanceof RangeError) return 'Invalid Date'; // a real Date holding NaN; any other throw means no Date brand: printed like an object
    }
  }
  if (object instanceof RegExp && regexpSource) {
    try {
      const flags = REGEXP_FLAGS.map(([ch, getter]) => (getter?.call(object) === true ? ch : '')).join('');
      return cut(`/${String(regexpSource.call(object))}/${flags}`, 200);
    } catch {
      // not a real regular expression (an object that only inherits from RegExp.prototype): printed like any object
    }
  }
  const boxed = boxedText(object);
  if (boxed !== undefined) return boxed;
  if (isView(object)) return `[${className(object) || 'TypedArray'}]`;
  if (object instanceof ArrayBuffer) return '[ArrayBuffer]';
  const arrayLike = isArray(object);
  const name = className(object);
  if (depth >= MAX_DEPTH) return arrayLike ? '[Array]' : `[${name || 'Object'}]`;
  state.path.add(object);
  try {
    if (arrayLike) {
      const length = getDescriptor(object, 'length')?.value;
      const total = typeof length === 'number' && length >= 0 ? length : 0;
      const items: string[] = [];
      for (let i = 0; i < Math.min(total, MAX_ENTRIES); i += 1) items.push(formatMember(object, String(i), depth, state));
      return `[${items.join(', ')}${total > MAX_ENTRIES ? `${items.length > 0 ? ', ' : ''}... ${total - MAX_ENTRIES} more items` : ''}]`;
    }
    if (object instanceof Map && mapSize) {
      const size = brandSize(mapSize, object);
      if (size !== undefined) {
        const items: string[] = [];
        const it = mapEntries.call(object) as Iterator<[unknown, unknown]>;
        for (let i = 0; i < Math.min(size, MAX_ENTRIES); i += 1) {
          const next = it.next();
          if (next.done) break;
          items.push(`${formatValue(next.value[0], depth + 1, state, false)} => ${formatValue(next.value[1], depth + 1, state, false)}`);
        }
        return entries(`${name || 'Map'}(${size}) `, items, size - items.length);
      }
    }
    if (object instanceof Set && setSize) {
      const size = brandSize(setSize, object);
      if (size !== undefined) {
        const items: string[] = [];
        const it = setValues.call(object) as Iterator<unknown>;
        for (let i = 0; i < Math.min(size, MAX_ENTRIES); i += 1) {
          const next = it.next();
          if (next.done) break;
          items.push(formatValue(next.value, depth + 1, state, false));
        }
        return entries(`${name || 'Set'}(${size}) `, items, size - items.length);
      }
    }
    const keys = keysOf(object, state);
    const items: string[] = [];
    for (const key of keys.slice(0, MAX_ENTRIES)) {
      const label = keyText(key);
      state.chars += label.length;
      items.push(`${label}: ${formatMember(object, key, depth, state)}`);
    }
    return entries(name === '' || name === 'Object' ? '' : `${name} `, items, keys.length - items.length);
  } finally {
    state.path.delete(object);
  }
}

function formatMember(owner: object, key: string, depth: number, state: State): string {
  const descriptor = getDescriptor(owner, key);
  if (!descriptor) return '<empty>';
  if ('value' in descriptor) return formatValue(descriptor.value, depth + 1, state, false);
  return descriptor.get ? (descriptor.set ? '[Getter/Setter]' : '[Getter]') : '[Setter]';
}

function formatArg(value: unknown, state: State): string {
  try {
    return formatValue(value, 0, state, true);
  } catch {
    return '[Unreadable]'; // for example a Proxy whose trap throws, or a revoked Proxy: the rest of the line is still printed
  }
}

/** `%d`, `%i` (integer part, like `parseInt`) and `%f` (like `parseFloat`). Only primitives are converted: `Number(object)` would run the object's own valueOf. */
function numberFor(kind: string, arg: unknown): string {
  if (typeof arg === 'bigint') return `${String(arg)}n`;
  if (kind === 'f') return String(typeof arg === 'number' ? arg : typeof arg === 'string' ? parseFloat(arg) : NaN);
  return String(typeof arg === 'number' ? Math.trunc(arg) : typeof arg === 'string' ? parseInt(arg, 10) : NaN);
}

/** `%s %d %i %f %o %O %j %c %%` as the console standard reads them (`%j` is accepted and formatted like `%o`, not as JSON): only when more than one argument is given; unknown or unsupplied ones stay as written. */
function substitute(template: string, rest: readonly unknown[], state: State): { text: string; used: number } {
  let text = '';
  let used = 0;
  for (let i = 0; i < template.length && text.length <= MAX_LINE_LENGTH; i += 1) {
    const ch = template[i]!;
    const next = template[i + 1];
    if (ch !== '%' || next === undefined) {
      text += ch;
    } else if (next === '%') {
      text += '%';
      i += 1;
    } else if ('sdifoOjc'.includes(next) && used < rest.length) {
      const arg = rest[used]!;
      used += 1;
      i += 1;
      if (next === 's' || next === 'o' || next === 'O' || next === 'j') text += formatArg(arg, state);
      else if (next === 'c') continue; // style argument: consumed, prints nothing
      else text += numberFor(next, arg);
    } else {
      text += ch;
    }
  }
  return { text, used };
}

/** The line a console call would print, as one bounded string. Never throws for an application value: an argument that cannot be read prints as `[Unreadable]`. */
export function formatConsoleArgs(args: readonly unknown[]): string {
  const state: State = { nodes: 0, chars: 0, path: new Set(), keys: new Map() };
  let line = '';
  let start = 0;
  if (args.length > 1 && typeof args[0] === 'string' && args[0].includes('%')) {
    const result = substitute(args[0], args.slice(1), state);
    line = result.text;
    start = 1 + result.used;
  }
  for (let i = start; i < args.length && line.length <= MAX_LINE_LENGTH; i += 1) {
    line += (i === 0 ? '' : ' ') + formatArg(args[i], state);
  }
  return line.length > MAX_LINE_LENGTH ? cut(line, MAX_LINE_LENGTH) + CONSOLE_TRUNCATED : line;
}

/**
 * Pauses forwarding after consecutive failed submits (1 s after the third, doubling, at most 60 s), and resumes on a success. Without it, a
 * failure reply that Capacitor prints to the console in a text the code filter does not know would be captured and submitted again, and fail
 * again, without end.
 */
export interface FailureBreaker {
  allow(): boolean;
  /** `true`: the submit failed; `false`: it succeeded (a held or dropped-by-filter line says nothing and is not reported). */
  record(failed: boolean): void;
}

export const BREAKER_FAILURES = 3;
export const BREAKER_MIN_PAUSE_MS = 1000;
export const BREAKER_MAX_PAUSE_MS = 60_000;

export function createFailureBreaker(now: () => number = monotonicNow): FailureBreaker {
  let failures = 0;
  let pausedUntil = 0;
  return {
    allow: () => now() >= pausedUntil,
    record(failed) {
      if (!failed) {
        failures = 0;
        pausedUntil = 0;
        return;
      }
      if (now() < pausedUntil) return; // a failure of a line that was already in flight when the pause began: one pause window escalates at most once
      failures += 1;
      if (failures >= BREAKER_FAILURES) pausedUntil = now() + Math.min(BREAKER_MAX_PAUSE_MS, BREAKER_MIN_PAUSE_MS * 2 ** (failures - BREAKER_FAILURES));
    },
  };
}

/**
 * A token bucket: `capacity` lines at once, refilled at `perSecond`. It bounds the cost of ANY feedback loop or console flood, whatever the
 * cause (an asynchronous log filter that prints), at the price of dropping lines in a burst above it. (How many submits may wait for a native
 * answer at once is capped separately: `CONSOLE_MAX_OUTSTANDING`.)
 * `take()` returns false when the line is dropped.
 */
export interface RateLimiter {
  take(): boolean;
}

/** Info and Debug lines (console.log, info, debug): a burst of 200, 100 per second sustained. */
export const RATE_BURST = 200;
export const RATE_PER_SECOND = 100;
/** Error and Warning lines have a bucket of their own, so a flood of ordinary lines cannot starve them (and a loop through console.error stays bounded too). */
export const RATE_BURST_SEVERE = 100;
export const RATE_PER_SECOND_SEVERE = 50;
/** Console submits of one launch that may be waiting for an answer at once; above the 300 lines the two limiters let through in one burst. */
export const CONSOLE_MAX_OUTSTANDING = 512;
/** The `consoleCapture dropped <n>` diagnostic is sent at most this often. */
export const DROPPED_DIAG_INTERVAL_MS = 1000;

/** Milliseconds from a clock that does not jump when the device clock is set: `performance.now()` when there is one. */
export function monotonicNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

export function createRateLimiter(now: () => number = monotonicNow, capacity = RATE_BURST, perSecond = RATE_PER_SECOND): RateLimiter {
  let tokens = capacity;
  let last = now();
  return {
    take() {
      const t = now();
      if (t > last) tokens = Math.min(capacity, tokens + ((t - last) * perSecond) / 1000);
      last = t;
      if (tokens >= 1) {
        tokens -= 1;
        return true;
      }
      return false;
    },
  };
}

export type ForwardLine = (line: string, level: number) => void;

export interface ConsoleCapture {
  /**
   * Patches the console; returns the restore function (idempotent). `admit(level)` is asked BEFORE a line is formatted: false skips it (the
   * log level, the breaker and the rate limiter). A restore while another patch sits on top keeps ours as a pass-through.
   */
  install(forward: ForwardLine, admit?: (level: number) => boolean): () => void;
  /** Runs `fn` with this capture paused: console calls inside it are not captured. Returns what `fn` returns. */
  suppress<T>(fn: () => T): T;
}

/** `target` is the console to patch; default: `globalThis.console`, read at each install. */
export function createConsoleCapture(target?: ConsoleLike): ConsoleCapture {
  let paused = 0;
  const capture = (args: unknown[], level: number, forward: ForwardLine, admit: ((level: number) => boolean) | undefined): void => {
    paused += 1;
    try {
      if (admit && !admit(level)) return;
      const line = formatConsoleArgs(args);
      if (line.trim() !== '' && !OWN_CHANNEL_ECHO.test(line) && !CAPACITOR_BRIDGE_TRACE.test(line)) forward(line, level);
    } catch {
      // drop this line; the application's console call already ran
    } finally {
      paused -= 1;
    }
  };
  return {
    suppress<T>(fn: () => T): T {
      paused += 1;
      try {
        return fn();
      } finally {
        paused -= 1;
      }
    },
    install(forward, admit) {
      const host = target ?? (globalThis as { console?: ConsoleLike }).console;
      if (!host) return () => undefined;
      let active = true;
      let fwd: ForwardLine | undefined = forward; // dropped on restore (with `adm`), so a pass-through wrapper left behind keeps nothing alive
      let adm = admit;
      const patched: Array<{ method: ConsoleMethod; original: Fn; wrapper: Fn }> = [];
      for (const method of CONSOLE_METHODS) {
        let original: Fn | undefined;
        try {
          const candidate = host[method]; // an application's accessor may throw
          if (typeof candidate === 'function') original = candidate;
        } catch {
          continue;
        }
        if (!original) continue;
        const call: Fn = original;
        const level = CONSOLE_LEVEL[method];
        const wrapper = function (this: unknown, ...args: unknown[]): unknown {
          if (!active || paused > 0 || !fwd) return apply(call, this, args);
          paused += 1; // a console method the application replaced before launch may call another console method: that call is not captured twice
          try {
            return apply(call, this, args);
          } finally {
            paused -= 1;
            const current = fwd; // a restore during the original call clears it
            if (current) capture(args, level, current, adm);
          }
        };
        try {
          host[method] = wrapper;
          patched.push({ method, original: call, wrapper });
        } catch {
          // a frozen or accessor-only method stays as it is
        }
      }
      return () => {
        if (!active) return;
        active = false;
        fwd = undefined;
        adm = undefined;
        for (const { method, original, wrapper } of patched) {
          try {
            if (host[method] === wrapper) host[method] = original;
          } catch {
            // the wrapper stays in place as a pass-through
          }
        }
      };
    },
  };
}
