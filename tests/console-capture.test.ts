// Automatic console capture (contract A39): the safe formatter, the patch, and the facade wiring.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONSOLE_LEVEL,
  CONSOLE_TAG,
  CONSOLE_TRUNCATED,
  MAX_DEPTH,
  MAX_ENTRIES,
  MAX_LINE_LENGTH,
  MAX_NODES,
  BREAKER_FAILURES,
  createConsoleCapture,
  createFailureBreaker,
  CONSOLE_MAX_OUTSTANDING,
  createRateLimiter,
  formatConsoleArgs as fmt,
} from '../packages/plugin/src/console-capture';
import type { ConsoleLike } from '../packages/plugin/src/console-capture';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { LOG_SOURCE } from '../packages/plugin/src/core/channel';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';

describe('formatConsoleArgs', () => {
  it('prints primitives the way a console would, joined by a space', () => {
    expect(fmt(['a', 1, true, undefined, null, -0, NaN])).toBe('a 1 true undefined null -0 NaN');
    expect(fmt([10n, Symbol('s'), Symbol()])).toBe('10n Symbol(s) Symbol()');
    expect(fmt([])).toBe('');
  });
  it('prints plain objects and arrays structurally, strings quoted inside', () => {
    expect(fmt([{ a: 1, b: 'x', 'c d': [1, 2] }])).toBe('{a: 1, b: "x", "c d": [1, 2]}');
    expect(fmt([[], {}])).toBe('[] {}');
    expect(fmt([new (class Cart { items = 2; })()])).toBe('Cart {items: 2}');
    expect(fmt([Object.create(null)])).toBe('{}');
  });
  it('caps depth, entries and nodes', () => {
    const deep = { a: { b: { c: { d: 1 } } } };
    expect(MAX_DEPTH).toBe(3);
    expect(fmt([deep])).toBe('{a: {b: {c: [Object]}}}');
    expect(fmt([[[[[1]]]]])).toBe('[[[[Array]]]]');
    const wide = Object.fromEntries(Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => [`k${i}`, i]));
    expect(fmt([wide])).toMatch(/k19: 19, \.\.\. 5 more\}$/);
    expect(fmt([Array.from({ length: 30 }, (_, i) => i)])).toMatch(/19, \.\.\. 10 more items\]$/);
    expect(fmt([new Set([{ a: { b: { c: 1 } } }])])).toBe('Set(1) {{a: {b: [Object]}}}');
    expect(fmt([new Map([[{ a: { b: { c: 1 } } }, 1]])])).toBe('Map(1) {{a: {b: [Object]}} => 1}');
    const siblings = fmt([Array.from({ length: MAX_ENTRIES }, () => Array.from({ length: 5 }, () => ({}))), Array.from({ length: MAX_ENTRIES }, () => ({}))]);
    expect(siblings).toContain('...');
    const exact = fmt([Array.from({ length: MAX_ENTRIES }, () => ({})), Array.from({ length: MAX_ENTRIES }, () => ({})), Array.from({ length: MAX_ENTRIES }, () => ({})), Array.from({ length: MAX_ENTRIES }, () => ({})), Array.from({ length: MAX_ENTRIES }, () => ({}))]);
    expect(exact.split('{}').length - 1).toBe(MAX_NODES - 5); // 100 nodes: the 5 arrays and 95 of the 100 objects expand, the rest print `...`
    const tree = (n: number): unknown => (n === 0 ? 1 : { l: tree(n - 1), r: tree(n - 1) });
    const text = fmt([Array.from({ length: MAX_ENTRIES }, () => tree(3))]);
    expect(text).toContain('...');
    expect(text.split('{').length - 1).toBeLessThanOrEqual(MAX_NODES);
  });
  it('prints a cycle as [Circular] and a shared reference in full', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a['self'] = a;
    expect(fmt([a])).toBe('{name: "a", self: [Circular]}');
    const shared = { v: 1 };
    expect(fmt([{ x: shared, y: shared }])).toBe('{x: {v: 1}, y: {v: 1}}');
    const arr: unknown[] = [];
    arr.push(arr);
    expect(fmt([arr])).toBe('[[Circular]]');
  });
  it('never runs application code: getters, toString, valueOf, toJSON, toPrimitive, a throwing name', () => {
    let ran = 0;
    const boom = (): never => {
      ran += 1;
      throw new Error('ran');
    };
    const hostile = {
      get g() { return boom(); },
      set s(_v: unknown) { boom(); },
      get gs() { return boom(); },
      toString: boom,
      valueOf: boom,
      toJSON: boom,
      [Symbol.toPrimitive]: boom,
      [Symbol.toStringTag]: 'X',
      constructor: undefined,
    };
    Object.defineProperty(hostile, 'gs', { get: boom, set: boom, enumerable: true });
    const fn = function () {};
    Object.defineProperty(fn, 'name', { get: boom });
    const err = new Error('m');
    Object.defineProperty(err, 'message', { get: boom });
    Object.defineProperty(err, 'name', { get: boom });
    const out = fmt([hostile, fn, err, `%s %d`, hostile]);
    expect(ran).toBe(0);
    expect(out).toContain('g: [Getter]');
    expect(out).toContain('gs: [Getter/Setter]');
    expect(out).toContain('[Function (anonymous)]');
    const members = '{g: [Getter], s: [Setter], gs: [Getter/Setter], toString: [Function: boom], valueOf: [Function: boom], toJSON: [Function: boom], constructor: undefined}';
    // accessor name and message print as the bare class name, and the engine's stack is not asked for
    expect(out).toBe(`${members} [Function (anonymous)] Error %s %d ${members}`);
  });
  it('prints an Error as name and message, with a bounded stack only at the top level', () => {
    const err = new TypeError('bad input');
    err.stack = `TypeError: bad input\n${Array.from({ length: 30 }, (_, i) => `    at f${i} (file.js:${i}:1)`).join('\n')}`;
    const top = fmt([err]);
    expect(top.startsWith('TypeError: bad input\n    at f0')).toBe(true);
    expect(top.split('\n')).toHaveLength(1 + 8 + 1);
    expect(top.endsWith('    ...')).toBe(true);
    expect(fmt([{ error: err }])).toBe('{error: TypeError: bad input}');
    const jsc = new Error('boom');
    jsc.stack = 'fn@file.js:1:2\nother@file.js:3:4';
    expect(fmt([jsc])).toBe('Error: boom\nfn@file.js:1:2\nother@file.js:3:4');
    const bare = new RangeError('');
    Object.defineProperty(bare, 'stack', { value: undefined });
    expect(fmt([bare])).toBe('RangeError');
    let userGetterRan = 0;
    const own = new Error('own');
    Object.defineProperty(own, 'stack', { get() { userGetterRan += 1; return 'from the application'; } });
    expect(fmt([own])).toBe('Error: own');
    expect(userGetterRan).toBe(0);
    const prepare = Error.prepareStackTrace;
    try {
      Error.prepareStackTrace = () => { throw new Error('hook'); };
      expect(fmt([new Error('hooked')])).toBe('Error: hooked');
    } finally {
      Error.prepareStackTrace = prepare;
    }
    const data = new Error('data');
    Object.defineProperty(data, 'stack', { value: 'Error: data\n    at x (y.js:1:1)' });
    expect(fmt([data])).toBe('Error: data\n    at x (y.js:1:1)');
  });
  it('prints wrapper objects of primitives by their value, cheaply and without application code', () => {
    let ran = 0;
    const sneaky = new String('s');
    Object.defineProperty(sneaky, 'valueOf', { value: () => { ran += 1; return 'bad'; } });
    expect(fmt([sneaky, new Number(-1.5), new Boolean(false), Object(10n), Object(Symbol('q'))])).toBe('[String: "s"] [Number: -1.5] [Boolean: false] [BigInt: 10n] [Symbol: Symbol(q)]');
    expect(ran).toBe(0);
    expect(fmt([new String('x'.repeat(2_000_000))]).length).toBeLessThan(260);
    expect(fmt([Object.create(String.prototype)])).toBe('String {}');
  });
  it('stops walking a long template once the line is full', () => {
    let touched = 0;
    const probe = new Proxy({}, { ownKeys() { touched += 1; return []; } });
    const out = fmt(['a'.repeat(MAX_LINE_LENGTH + 10) + '%s', probe]);
    expect(touched).toBe(0);
    expect(out.endsWith(CONSOLE_TRUNCATED)).toBe(true);
    expect(fmt(['%s', ' ', '  '])).toBe('    '); // the formatter keeps the spaces; the capture skips a line that is only whitespace
  });
  it('marks array holes, and stops reading arguments once the line is full', () => {
    expect(fmt([[1, , 3]])).toBe('[1, <empty>, 3]');
    let looked = 0;
    const counted = (): object => new Proxy({}, { getPrototypeOf(t) { looked += 1; return Reflect.getPrototypeOf(t); } });
    fmt(['y'.repeat(MAX_LINE_LENGTH + 1), ...Array.from({ length: 5000 }, counted)]);
    expect(looked).toBe(0); // the first argument filled the line: nothing after it is touched
    looked = 0;
    const many = fmt([...Array.from({ length: 300 }, () => 'z'.repeat(100)), ...Array.from({ length: 5000 }, counted)]);
    expect(looked).toBe(0);
    expect(many.endsWith(CONSOLE_TRUNCATED)).toBe(true);
  });
  it('reads Date, Map and Set through the built-in methods only, never an override or iterator of the object', () => {
    let ran = 0;
    const spy = () => { ran += 1; throw new Error('app code'); };
    class D extends Date { toISOString() { return spy(); } toJSON() { return spy(); } valueOf() { return spy(); } }
    class M extends Map<unknown, unknown> { entries() { return spy(); } keys() { return spy(); } values() { return spy(); } forEach() { return spy(); } [Symbol.iterator]() { return spy(); } }
    class S extends Set<unknown> { entries() { return spy(); } keys() { return spy(); } values() { return spy(); } forEach() { return spy(); } [Symbol.iterator]() { return spy(); } }
    expect(fmt([new D(Date.UTC(2026, 0, 2, 3, 4, 5))])).toContain('2026-01-02T03:04:05.000Z');
    expect(fmt([new M([[1, 2]])])).toContain('1 => 2');
    expect(fmt([new S([7])])).toContain('7');
    expect(ran).toBe(0);
  });
  it('prints Date, RegExp, Map, Set, typed arrays and functions without expanding them', () => {
    expect(fmt([new Date(Date.UTC(2026, 0, 2, 3, 4, 5))])).toBe('2026-01-02T03:04:05.000Z');
    expect(fmt([new Date(NaN)])).toBe('Invalid Date');
    expect(fmt([/a+/gi])).toBe('/a+/gi');
    expect(fmt([/x/dgimsuy, /y/v])).toBe('/x/dgimsuy /y/v');
    const sneaky = /safe/g;
    let ran = 0;
    Object.defineProperty(sneaky, 'source', { get() { ran += 1; return 'bad'; } });
    Object.defineProperty(sneaky, 'flags', { get() { ran += 1; return 'zz'; } });
    Object.defineProperty(sneaky, 'global', { get() { ran += 1; return false; } });
    expect(fmt([sneaky])).toBe('/safe/g');
    expect(ran).toBe(0);
    expect(fmt([new Map([['k', { v: 1 }]])])).toBe('Map(1) {"k" => {v: 1}}');
    expect(fmt([new Set([1, 2])])).toBe('Set(2) {1, 2}');
    expect(fmt([new Map(Array.from({ length: 25 }, (_, i) => [i, i]))])).toMatch(/\.\.\. 5 more\}$/);
    expect(fmt([new Uint8Array(1_000_000), new ArrayBuffer(8)])).toBe('[Uint8Array] [ArrayBuffer]');
    expect(fmt([function named() {}, () => 1, class K {}])).toBe('[Function: named] [Function (anonymous)] [Function: K]');
  });
  it('applies the console substitutions only with more than one argument', () => {
    expect(fmt(['100%'])).toBe('100%');
    expect(fmt(['%%'])).toBe('%%');
    expect(fmt(['%s'])).toBe('%s');
    expect(fmt(['%s and %%', 'x'])).toBe('x and %');
    expect(fmt(['%d|%i|%f|%f', '42.9', 42.9, 1.5, '2.5x'])).toBe('42|42|1.5|2.5');
    expect(fmt(['%d %d', 7n, Symbol('s')])).toBe('7n NaN');
    expect(fmt(['%d %i', 1e21, -0.5])).toBe('1e+21 0');
    expect(fmt([new Set(Array.from({ length: 30 }, (_, i) => i))])).toMatch(/19, \.\.\. 10 more\}$/);
    expect(fmt(['%o %O %j', { a: 1 }, [1], 'q'])).toBe('{a: 1} [1] q');
    expect(fmt(['%c styled', 'color: red', 'tail'])).toBe(' styled tail');
    expect(fmt(['%s %s', 'only'])).toBe('only %s');
    expect(fmt(['%x %s', 'a', 'b'])).toBe('%x a b');
    expect(fmt(['%d', {}])).toBe('NaN');
    expect(fmt(['%s', { toString: () => 'ran' }])).toBe('{toString: [Function: toString]}');
  });
  it('long key text fills the line budget too', () => {
    let enumerated = 0;
    const key = 'k'.repeat(60);
    const counted = () => new Proxy(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${key}${i}`, 1])), { ownKeys(t) { enumerated += 1; return Reflect.ownKeys(t); } });
    fmt([Array.from({ length: 20 }, counted)]);
    expect(enumerated).toBeLessThan(10); // 20 keys of 61 characters: the line is full after about four objects
  });
  it('a getter on the prototype of a non-Error class named like an error is never run, and a very long name prints the header only', () => {
    let ran = 0;
    class FooError { get name(): string { ran += 1; return 'boom'; } message = 'm'; stack = 's'; }
    fmt([new FooError()]);
    expect(ran).toBe(0);
    const err = new Error('m');
    err.name = 'N'.repeat(65);
    expect(fmt([err])).toBe(`${'N'.repeat(64)}: m`); // the name is cut at 64 and the stack is not read
    const short = new Error('m');
    short.name = 'N'.repeat(64);
    expect(fmt([short])).toContain('\n    at '); // a name of 64 keeps its stack
  });
  it('stops expanding once the line is full, and keeps a very long message to the header', () => {
    let enumerated = 0;
    const counted = () => new Proxy({ text: 'z'.repeat(190) }, { ownKeys(t) { enumerated += 1; return Reflect.ownKeys(t); } });
    const rows = Array.from({ length: 60 }, counted);
    const out = fmt([rows.slice(0, 20), rows.slice(20, 40), rows.slice(40)]);
    expect(out).toContain('...');
    expect(enumerated).toBeGreaterThan(10);
    expect(enumerated).toBeLessThan(30); // 60 rows, but the line was full after about 22: the rest were not enumerated
    let reads = 0;
    const shared = new Proxy({ a: 1 }, { ownKeys(t) { reads += 1; return Reflect.ownKeys(t); } });
    fmt([[shared, shared, shared], shared]);
    expect(reads).toBe(1); // a shared object is enumerated once per line
    const long = new Error('m'.repeat(1500));
    expect(fmt([long])).toBe(`Error: ${'m'.repeat(1000)}`);
  });
  it('prints objects that only inherit from Map, Set or RegExp, and errors from another realm', () => {
    expect(fmt([Object.create(Map.prototype), Object.create(Set.prototype), Object.create(RegExp.prototype), Object.create(Date.prototype)])).toBe('Map {} Set {} RegExp {} Date {}');
    const foreignCtor = function TypeError() {}; // the other realm's own TypeError
    const foreignProto = Object.create(Object.create(null), { constructor: { value: foreignCtor } });
    const foreign = Object.assign(Object.create(foreignProto), { name: 'TypeError', message: 'from an iframe', stack: 'TypeError: from an iframe\n    at x (y.js:1:1)' });
    expect(fmt([foreign])).toBe('TypeError: from an iframe\n    at x (y.js:1:1)');
    expect(fmt([{ name: 'n', message: 'm' }])).toBe('{name: "n", message: "m"}'); // no stack: just data
    expect(fmt([{ name: 'n', message: 'm', stack: 's', extra: 1 }])).toBe('{name: "n", message: "m", stack: "s", extra: 1}'); // a plain data object is not an error
    expect(fmt([{ constructor: function XError() {}, name: 'n', message: 'm', stack: 's' }])).toBe('XError {constructor: [Function: XError], name: "n", message: "m", stack: "s"}'); // an own `constructor` field on a plain object is data: printed as an object, not as an error
    class Ticket { name = 'n'; message = 'm'; stack = 's'; status = 500; }
    expect(fmt([new Ticket()])).toBe('Ticket {name: "n", message: "m", stack: "s", status: 500}'); // a class that is not named like an error keeps its fields
  });
  it('prints a DOMException with its name and message (accessors on its prototype), without running application code', () => {
    const dom = new DOMException('The operation was aborted', 'AbortError');
    expect(fmt([dom]).startsWith('AbortError: The operation was aborted')).toBe(true);
    expect(fmt([{ error: dom }])).toBe('{error: AbortError: The operation was aborted}');
  });
  it('finds the engine stack accessor on a prototype too, and cuts a nested string before it is escaped', () => {
    const err = new Error('proto stack');
    const own = Object.getOwnPropertyDescriptor(err, 'stack');
    if (own?.get) {
      delete (err as { stack?: string }).stack;
      Object.defineProperty(Object.getPrototypeOf(err), 'stack', { ...own, configurable: true });
      try {
        expect(fmt([err]).startsWith('Error: proto stack\n    at ')).toBe(true);
      } finally {
        delete (Object.getPrototypeOf(err) as { stack?: string }).stack;
      }
    }
    const nested = fmt([{ s: '\n'.repeat(500) }]);
    expect(nested.endsWith('"}')).toBe(true);
    expect(nested.length).toBeLessThan(1300);
  });
  it('does not ask the engine for a stack when name or message is an object (V8 would run its toString)', () => {
    let ran = 0;
    for (const field of ['message', 'name'] as const) {
      const err = new Error('x');
      Object.defineProperty(err, field, { value: { toString() { ran += 1; return 'from the application'; } }, configurable: true, writable: true });
      expect(fmt([err])).not.toContain('\n    at ');
    }
    expect(ran).toBe(0);
  });
  it('prints only enumerable own properties, and cuts a very long class name', () => {
    const o = { shown: 1 };
    Object.defineProperty(o, 'hidden', { value: 'secret', enumerable: false });
    expect(fmt([o])).toBe('{shown: 1}');
    const Long = { [`L${'x'.repeat(100)}`]: class {} }[`L${'x'.repeat(100)}`]!;
    expect(fmt([new Long()]).split(' ')[0]!.length).toBeLessThanOrEqual(64);
  });
  it('message length 1000 keeps the stack, 1001 does not; 8 stack frames print whole, 9 are cut', () => {
    const e1000 = new Error('m'.repeat(1000));
    expect(fmt([e1000])).toContain('\n    at ');
    const e1001 = new Error('m'.repeat(1001));
    expect(fmt([e1001])).toBe(`Error: ${'m'.repeat(1000)}`);
    const frames = (n: number): string => Array.from({ length: n }, (_, i) => `    at f${i} (x.js:1:1)`).join('\n');
    const eight = Object.assign(new Error('m'), {});
    Object.defineProperty(eight, 'stack', { value: `Error: m\n${frames(8)}`, configurable: true, writable: true });
    expect(fmt([eight])).toBe(`Error: m\n${frames(8)}`);
    const nine = Object.assign(new Error('m'), {});
    Object.defineProperty(nine, 'stack', { value: `Error: m\n${frames(9)}`, configurable: true, writable: true });
    expect(fmt([nine])).toBe(`Error: m\n${frames(8)}\n    ...`);
  });
  it('a foreign-realm error needs a stack, like an error does', () => {
    const ctor = function FooError() {};
    const proto = Object.create(Object.create(null), { constructor: { value: ctor } });
    const noStack = Object.assign(Object.create(proto), { name: 'FooError', message: 'm' });
    expect(fmt([noStack])).toBe('FooError {name: "FooError", message: "m"}');
    const withStack = Object.assign(Object.create(proto), { name: 'FooError', message: 'm', stack: 'FooError: m\n    at x' });
    expect(fmt([withStack])).toContain('FooError: m');
    expect(fmt([withStack])).not.toContain('{');
  });
  it('walks at most a bounded number of prototypes looking for a field', () => {
    let steps = 0;
    let proto: object = Object.prototype;
    for (let i = 0; i < 60; i += 1) proto = new Proxy(Object.create(proto), { getOwnPropertyDescriptor(t, k) { steps += 1; return Reflect.getOwnPropertyDescriptor(t, k); } });
    const err = new Error('x');
    Object.setPrototypeOf(err, proto);
    fmt([err]);
    expect(steps).toBeGreaterThan(0);
    expect(steps).toBeLessThanOrEqual(16 * 4); // name and message, each at most MAX_PROTO_WALK deep; 60 levels per key would be far above
  });
  it('does not trigger an application getter hidden deeper than the prototype walk bound', () => {
    let ran = 0;
    let proto: object = Object.create(Error.prototype, { name: { get() { ran += 1; return 'Deep'; } } });
    for (let i = 0; i < 20; i += 1) proto = Object.create(proto);
    const err = new Error('x');
    Object.setPrototypeOf(err, proto);
    expect(fmt([err])).toMatch(/^Error: x$/);
    expect(ran).toBe(0);
  });
  it('bounds the whole line and never splits a surrogate pair', () => {
    const long = fmt(['x'.repeat(100_000)]);
    expect(long).toBe('x'.repeat(MAX_LINE_LENGTH) + CONSOLE_TRUNCATED);
    const pairs = fmt(['a' + '\u{1F600}'.repeat(MAX_LINE_LENGTH)]);
    const body = pairs.slice(0, pairs.length - CONSOLE_TRUNCATED.length);
    expect(body.length).toBeLessThanOrEqual(MAX_LINE_LENGTH);
    expect(body.charCodeAt(body.length - 1)).toBeGreaterThanOrEqual(0xdc00);
    expect(fmt(Array.from({ length: 5000 }, () => 'abcdefgh')).length).toBeLessThanOrEqual(MAX_LINE_LENGTH + 100);
    expect(fmt([{ s: 'y'.repeat(1000) }]).length).toBeLessThan(260);
  });
});

function fakeConsole(): { host: ConsoleLike; calls: Array<[string, unknown[]]>; original: Record<string, (...a: unknown[]) => unknown> } {
  const calls: Array<[string, unknown[]]> = [];
  const original: Record<string, (...a: unknown[]) => unknown> = {};
  const host: Record<string, unknown> = {};
  for (const m of ['error', 'warn', 'log', 'info', 'debug', 'trace']) {
    original[m] = (...a: unknown[]) => (calls.push([m, a]), `ret-${m}`);
    host[m] = original[m];
  }
  return { host: host as ConsoleLike, calls, original };
}

describe('monotonic clock', () => {
  it('reads performance.now, not the wall clock', () => {
    const realNow = performance.now.bind(performance);
    const realDate = Date.now;
    let mono = 100;
    performance.now = () => mono;
    Date.now = () => 9_000_000_000;
    try {
      const b = createFailureBreaker();
      for (let i = 0; i < 3; i += 1) b.record(true);
      expect(b.allow()).toBe(false);
      Date.now = () => 1; // the device clock was set back: the pause is still 1 s long
      mono = 1100;
      expect(b.allow()).toBe(true);
    } finally {
      performance.now = realNow;
      Date.now = realDate;
    }
  });
});

describe('rate limiter (clock)', () => {
  it('a clock that goes backwards adds no tokens', () => {
    let t = 1000;
    const r = createRateLimiter(() => t, 2, 1000);
    expect([r.take(), r.take(), r.take()]).toEqual([true, true, false]);
    t = 0; // set back
    expect(r.take()).toBe(false);
    t = 1000; // back where it was: only the time since the last read counts, which is 1000 ms after the set-back reading
    expect(r.take()).toBe(true);
  });
});

describe('rate limiter', () => {
  it('lets a burst through, refills over time, and counts what it dropped', () => {
    let t = 0;
    const r = createRateLimiter(() => t, 5, 10);
    expect([1, 2, 3, 4, 5, 6, 7].map(() => r.take())).toEqual([true, true, true, true, true, false, false]);
    t = 250; // 2.5 tokens
    expect([r.take(), r.take(), r.take()]).toEqual([true, true, false]);
    t = 100_000; // never more than the capacity
    expect(Array.from({ length: 7 }, () => r.take()).filter(Boolean)).toHaveLength(5);
  });
});

describe('failure breaker', () => {
  it('pauses after consecutive failures with doubling pauses, resumes after a success', () => {
    let t = 0;
    const b = createFailureBreaker(() => t);
    for (let i = 0; i < BREAKER_FAILURES - 1; i += 1) b.record(true);
    expect(b.allow()).toBe(true);
    b.record(true); // third in a row
    expect(b.allow()).toBe(false);
    t = 999;
    expect(b.allow()).toBe(false);
    t = 1000;
    expect(b.allow()).toBe(true);
    b.record(true); // fourth: pause 2 s
    t = 2999;
    expect(b.allow()).toBe(false);
    t = 3000;
    expect(b.allow()).toBe(true);
    for (let i = 0; i < 30; i += 1) {
      b.record(true);
      t += 60_000; // each failure after a pause ended doubles it, up to the cap
    }
    expect(b.allow()).toBe(true); // never longer than 60 s
    b.record(false);
    b.record(true);
    b.record(true);
    expect(b.allow()).toBe(true); // a success reset the count
  });
});

describe('failure breaker (cap)', () => {
  it('never pauses longer than the cap, however many failures follow', () => {
    let t = 0;
    const b = createFailureBreaker(() => t);
    for (let i = 0; i < 20; i += 1) {
      b.record(true);
      t += 61_000; // each failure lands after the previous pause ended
    }
    b.record(true);
    t += 60_000; // exactly the cap after the last failure
    expect(b.allow()).toBe(true);
  });
});

describe('failure breaker (success)', () => {
  it('a success resumes at once, even while a pause is active', () => {
    let t = 0;
    const b = createFailureBreaker(() => t);
    for (let i = 0; i < BREAKER_FAILURES; i += 1) b.record(true);
    expect(b.allow()).toBe(false);
    t = 10; // well inside the pause
    b.record(false); // a line that was in flight succeeded
    expect(b.allow()).toBe(true);
  });
});

describe('failure breaker (in-flight failures)', () => {
  it('a burst of failures that were all already in flight gives one 1 s pause, not a long one', () => {
    let t = 0;
    const b = createFailureBreaker(() => t);
    for (let i = 0; i < 20; i += 1) b.record(true);
    expect(b.allow()).toBe(false);
    t = 1000;
    expect(b.allow()).toBe(true);
  });
});

describe('console patch', () => {
  it('runs the original first with the same arguments and result, then forwards one line at the level of the method', () => {
    const { host, calls, original } = fakeConsole();
    const lines: Array<[string, number]> = [];
    createConsoleCapture(host).install((l, lv) => lines.push([l, lv]));
    const obj = { a: 1 };
    expect((host.log as (...a: unknown[]) => unknown)('hi', obj)).toBe('ret-log');
    host.error!('e');
    host.warn!('w');
    host.info!('i');
    host.debug!('d');
    expect(calls[0]).toEqual(['log', ['hi', obj]]);
    expect(lines).toEqual([['hi {a: 1}', 3], ['e', 1], ['w', 2], ['i', 3], ['d', 4]]);
    expect(CONSOLE_LEVEL).toEqual({ error: 1, warn: 2, log: 3, info: 3, debug: 4 });
    expect(host['trace' as 'log']).toBe(original['trace']);
  });
  it('a console method replaced before launch that calls another console method is captured once', () => {
    const lines: string[] = [];
    const host: ConsoleLike = { log() {}, error: (...a: unknown[]) => host.log!('relayed', ...a) };
    createConsoleCapture(host).install((l) => lines.push(l));
    host.error!('boom');
    expect(lines).toEqual(['boom']);
    host.log!('plain');
    expect(lines).toEqual(['boom', 'plain']);
  });
  it('keeps `this` of the call', () => {
    let seen: unknown;
    const host: ConsoleLike = { log(this: unknown) { seen = this; } };
    createConsoleCapture(host).install(() => undefined);
    const owner = { log: host.log! };
    owner.log();
    expect(seen).toBe(owner);
  });
  it('a throwing original still forwards and rethrows; a throwing forwarder never reaches the application', () => {
    const lines: string[] = [];
    const host: ConsoleLike = { error() { throw new Error('orig'); }, log() {} };
    createConsoleCapture(host).install((l) => (lines.push(l), (() => { throw new Error('fwd'); })()));
    expect(() => host.error!('x')).toThrow('orig');
    expect(() => host.log!('y')).not.toThrow();
    expect(lines).toEqual(['x', 'y']);
  });
  it('prints only the argument that cannot be read as [Unreadable] (a throwing or revoked Proxy), keeping the rest of the line', () => {
    const { host, calls } = fakeConsole();
    const lines: string[] = [];
    createConsoleCapture(host).install((l) => lines.push(l));
    const proxy = new Proxy({}, { ownKeys() { throw new Error('trap'); }, getPrototypeOf() { throw new Error('trap'); } });
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    expect(() => host.log!('before', proxy, revoked.proxy, { nested: proxy }, 'after')).not.toThrow();
    host.log!('next');
    expect(calls).toHaveLength(2);
    expect(lines).toEqual(['before [Unreadable] [Unreadable] [Unreadable] after', 'next']);
  });
  it('asks `admit` before formatting, and a restore during the original call forwards nothing', () => {
    let touched = 0;
    const probe = () => new Proxy({}, { ownKeys() { touched += 1; return []; } });
    const host: ConsoleLike = { log() {} };
    const lines: string[] = [];
    let allow = false;
    const restore = createConsoleCapture(host).install((l) => lines.push(l), () => allow);
    host.log!(probe()); // refused: the argument is never looked at
    host.log!('skipped');
    expect(touched).toBe(0);
    allow = true;
    host.log!('kept');
    host.log!(probe());
    expect(touched).toBe(1); // formatted once the line is admitted
    expect(lines).toEqual(['kept', '{}']);
    const hostB: ConsoleLike = { log() { restoreB(); } };
    const linesB: string[] = [];
    const restoreB = createConsoleCapture(hostB).install((l) => linesB.push(l));
    hostB.log!('x');
    expect(linesB).toEqual([]);
    restore();
  });
  it('does not capture a console call made while capturing, or inside suppress()', () => {
    const { host } = fakeConsole();
    const lines: string[] = [];
    const cap = createConsoleCapture(host);
    cap.install((l) => {
      lines.push(l);
      host.log!('from the forwarder');
    });
    host.log!('one');
    expect(lines).toEqual(['one']);
    expect(cap.suppress(() => (host.log!('quiet'), 7))).toBe(7);
    expect(() => cap.suppress(() => { host.log!('quiet'); throw new Error('x'); })).toThrow('x');
    host.log!('two');
    expect(lines).toEqual(['one', 'two']);
  });
  it('skips empty lines and the wrapper channel\'s own code-only rejects (no feedback loop)', () => {
    const { host } = fakeConsole();
    const lines: string[] = [];
    createConsoleCapture(host).install((l) => lines.push(l));
    host.log!();
    host.log!('');
    host.log!('', '  ');
    host.error!({ code: 'bugsee.channelLog.failed' });
    host.error!('bugsee.channelNow.unavailable');
    host.error!({ code: 'bugsee.channelBreadcrumb.invalid' });
    host.error!({ code: 'bugsee.channelNetworkEvent.stale' });
    host.log!('LOG TO NATIVE: ', { pluginId: 'X' }); // Capacitor's trace when its console lacks the group methods
    host.log!('LOG FROM NATIVE', {});
    host.error!('bugsee.launch.failed'); // the app's own failure is kept
    host.log!('LOG TOTALLY DIFFERENT');
    host.log!('x LOG TO NATIVE y'); // only a line that STARTS with the trace text is Capacitor's
    expect(lines).toEqual(['bugsee.launch.failed', 'LOG TOTALLY DIFFERENT', 'x LOG TO NATIVE y']);
  });
  it('restores the originals, is idempotent, and can be installed again', () => {
    const { host, original } = fakeConsole();
    const cap = createConsoleCapture(host);
    const lines: string[] = [];
    const restore = cap.install((l) => lines.push(l));
    expect(host.log).not.toBe(original['log']);
    restore();
    restore();
    expect(host.log).toBe(original['log']);
    host.log!('gone');
    const again = cap.install((l) => lines.push(l));
    host.log!('back');
    again();
    expect(lines).toEqual(['back']);
  });
  it('when the application patched on top, the restore leaves that patch alone and ours becomes a pass-through', () => {
    const { host, calls } = fakeConsole();
    const lines: string[] = [];
    const restore = createConsoleCapture(host).install((l) => lines.push(l));
    const ours = host.log!;
    const theirs = (...a: unknown[]): unknown => ours(...a);
    host.log = theirs;
    restore();
    expect(host.log).toBe(theirs);
    host.log!('x');
    expect(calls).toHaveLength(1);
    expect(lines).toEqual([]);
  });
  it('install is total: a console method whose getter throws is skipped, the others are patched and restored', () => {
    const lines: string[] = [];
    const host: ConsoleLike = { log() {} };
    Object.defineProperty(host, 'warn', { get() { throw new Error('getter'); }, configurable: true });
    let restore: () => void = () => undefined;
    expect(() => (restore = createConsoleCapture(host).install((l) => lines.push(l)))).not.toThrow();
    host.log!('kept');
    expect(lines).toEqual(['kept']);
    expect(() => restore()).not.toThrow();
  });
  it('leaves a console member that is not a function alone', () => {
    const host = { log: 5, warn() {} } as unknown as ConsoleLike;
    createConsoleCapture(host).install(() => undefined);
    expect((host as { log: unknown }).log).toBe(5);
    expect(host.warn).toBeTypeOf('function');
  });
  it('skips a missing method, and survives a console that cannot be patched', () => {
    const lines: string[] = [];
    const frozen = Object.freeze({ log() {} }) as ConsoleLike;
    expect(() => createConsoleCapture(frozen).install(() => undefined)()).not.toThrow();
    const partial: ConsoleLike = { log() {} };
    createConsoleCapture(partial).install((l) => lines.push(l));
    partial.log!('p');
    expect(partial.warn).toBeUndefined();
    expect(lines).toEqual(['p']);
    expect(createConsoleCapture({} as ConsoleLike).install(() => undefined)).toBeTypeOf('function');
  });
});

// ---- facade -----------------------------------------------------------------------------------------------------------------------

const spies: Array<ReturnType<typeof vi.spyOn>> = [];
function quietConsole(): Record<'error' | 'warn' | 'log' | 'info' | 'debug', ReturnType<typeof vi.fn>> {
  const out = {} as Record<'error' | 'warn' | 'log' | 'info' | 'debug', ReturnType<typeof vi.fn>>;
  for (const m of ['error', 'warn', 'log', 'info', 'debug'] as const) {
    const spy = vi.spyOn(console, m).mockImplementation(() => undefined);
    spies.push(spy);
    out[m] = spy as never;
  }
  return out;
}
const facades: Array<{ stop(): Promise<void> }> = [];
afterEach(async () => {
  for (const f of facades.splice(0)) await f.stop().catch(() => undefined);
  for (const s of spies.splice(0)) s.mockRestore();
});

function make(extra: { sink?: (l: string) => void } = {}) {
  const mock = new MockBridge();
  const bugsee = createBugsee({
    bridge: mock.bridge,
    platform: 'android',
    window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
    ready: () => Promise.resolve(),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
    ...extra,
  });
  facades.push(bugsee);
  return { mock, bugsee };
}
async function up(bugsee: ReturnType<typeof make>['bugsee'], mock: MockBridge, options: Record<string, unknown> = {}) {
  await bugsee.launch(TOKEN, { captureCrashSignals: 128, ...options });
  mock.emitLifecycle({ name: 'Launching', data: null });
  mock.emitLifecycle({ name: 'Launched', data: null });
  await flushMicrotasks();
}
const sent = (mock: MockBridge) => mock.named('channelLog').map((c) => c.args as { message: string; level: number; tag: string; source: number });

describe('Bugsee console capture (facade)', () => {
  it('after launch a console call is printed as before and added to the session log: tag console, WebView source, level by method', async () => {
    const orig = quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock);
    console.log('hello', { n: 1 });
    console.error('bad');
    console.warn('careful');
    console.info('fyi');
    console.debug('dbg');
    await flushMicrotasks();
    expect(orig.log).toHaveBeenCalledWith('hello', { n: 1 });
    expect(sent(mock).map((s) => [s.message, s.level, s.tag, s.source])).toEqual([
      ['hello {n: 1}', 3, CONSOLE_TAG, LOG_SOURCE.WebView],
      ['bad', 1, CONSOLE_TAG, LOG_SOURCE.WebView],
      ['careful', 2, CONSOLE_TAG, LOG_SOURCE.WebView],
      ['fyi', 3, CONSOLE_TAG, LOG_SOURCE.WebView],
      ['dbg', 4, CONSOLE_TAG, LOG_SOURCE.WebView],
    ]);
  });
  it('does not capture before launch, and a line printed while the SDK is still starting is held, then sent', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    console.log('too early');
    await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    console.log('starting');
    await flushMicrotasks();
    expect(sent(mock)).toHaveLength(0);
    mock.emitLifecycle({ name: 'Launching', data: null });
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['starting']);
  });
  it('the customer log filter sees the line (tag console) and can drop or rewrite it', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock);
    const seen: string[] = [];
    bugsee.setLogFilter((e) => (seen.push(e.tag), e.message.includes('secret') ? { drop: true } : { drop: false, event: { ...e, message: e.message.toUpperCase() } }));
    console.log('secret key');
    console.log('fine');
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['FINE']);
    expect(seen).toEqual(['console', 'console']);
  });
  it('a log filter or a diagnostic sink that prints to the console does not feed the capture', async () => {
    quietConsole();
    const { mock, bugsee } = make({ sink: (l) => console.log('SINK', l) });
    await up(bugsee, mock);
    bugsee.setLogFilter((e) => (console.log('FILTER', e.message), { drop: false, event: e }));
    mock.rejects['logException'] = { code: 'bugsee.logException.failed' };
    await bugsee.logException(new Error('x')).catch(() => undefined);
    console.log('real');
    await flushMicrotasks();
    await bugsee.log('explicit');
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['real', 'explicit']);
  });
  it('a failing channel whose echoed reject has any other text is stopped by the circuit breaker', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock);
      (mock.bridge as { channelLog: unknown }).channelLog = async (args: unknown) => {
        mock.calls.push({ method: 'channelLog', args });
        console.error('Unable to find the plugin method'); // not a wrapper code: only the breaker can stop this
        throw new Error('native');
      };
      console.log('start');
      for (let i = 0; i < 200; i += 1) await vi.advanceTimersByTimeAsync(5);
      const early = mock.named('channelLog').length;
      expect(early).toBeGreaterThanOrEqual(3);
      expect(early).toBeLessThan(8);
      await vi.advanceTimersByTimeAsync(70_000);
      expect(mock.named('channelLog').length).toBeLessThan(early + 20);
    } finally {
      vi.useRealTimers();
    }
  });
  it('an async log filter that prints cannot make the capture run away: the rate limiter bounds it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock);
      let runs = 0;
      bugsee.setLogFilter(async (e) => {
        await Promise.resolve();
        runs += 1;
        if (runs < 3000) console.log('filtered'); // after an await: outside the pause, so it is captured and filtered again (capped so a broken limiter fails cleanly)
        return { drop: false, event: e };
      });
      console.log('start');
      for (let i = 0; i < 400; i += 1) await vi.advanceTimersByTimeAsync(5); // two seconds
      const sentCount = mock.named('channelLog').length;
      expect(sentCount).toBeGreaterThan(50);
      expect(sentCount).toBeLessThanOrEqual(200 + 100 * 2 + 5); // burst plus the refill over two seconds
      expect(runs).toBeLessThan(3000);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a log filter that is not a function clears the slot instead of dropping every line', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock);
    bugsee.setLogFilter(() => ({ drop: true }));
    bugsee.setLogFilter(undefined as never);
    bugsee.setLogFilter(() => ({ drop: true }));
    bugsee.setLogFilter('not a function' as never); // truthy, but not callable
    console.log('visible');
    await bugsee.log('explicit');
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['visible', 'explicit']);
  });
  it('a held console line goes through the guarded filter at flush time too', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    bugsee.setLogFilter((e) => (console.log('FILTER', e.message), { drop: false, event: e }));
    console.log('held');
    await flushMicrotasks();
    mock.emitLifecycle({ name: 'Launching', data: null });
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['held']);
  });
  it('a stop whose native stop fails still restores the console', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    const before = console.log;
    await up(bugsee, mock);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    expect(console.log).toBe(before);
  });
  const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  const drops = (lines: string[]) => lines.filter((l) => l.includes('consoleCapture dropped'));
  it('names the lines the limiter dropped (count only) on a timer, without a later line', async () => {
    fakeTimers();
    try {
      quietConsole();
      const lines: string[] = [];
      const { mock, bugsee } = make({ sink: (l) => lines.push(l) });
      await up(bugsee, mock);
      for (let i = 0; i < 250; i += 1) console.log(`line ${i}`); // 50 dropped
      expect(drops(lines)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(drops(lines)).toEqual(['bugsee: consoleCapture dropped 50']);
      await vi.advanceTimersByTimeAsync(5000);
      expect(drops(lines)).toHaveLength(1); // named once
    } finally {
      vi.useRealTimers();
    }
  });
  it('the timer diagnostic goes out at most once a second', async () => {
    fakeTimers();
    try {
      quietConsole();
      const lines: string[] = [];
      const { mock, bugsee } = make({ sink: (l) => lines.push(l) });
      await up(bugsee, mock);
      for (let i = 0; i < 205; i += 1) console.log(`a ${i}`); // 5 dropped: the first diagnostic is not delayed
      await vi.advanceTimersByTimeAsync(0);
      expect(drops(lines)).toEqual(['bugsee: consoleCapture dropped 5']);
      await vi.advanceTimersByTimeAsync(100);
      for (let i = 0; i < 300; i += 1) console.log(`b ${i}`); // nearly all dropped again
      await vi.advanceTimersByTimeAsync(800);
      expect(drops(lines)).toHaveLength(1); // not yet: less than a second since the last one
      await vi.advanceTimersByTimeAsync(150);
      expect(drops(lines)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('names the dropped lines when the capture is switched off and at stop', async () => {
    fakeTimers();
    try {
      quietConsole();
      const lines: string[] = [];
      const { mock, bugsee } = make({ sink: (l) => lines.push(l) });
      await up(bugsee, mock);
      for (let i = 0; i < 210; i += 1) console.log(`a ${i}`); // 10 dropped
      bugsee.setConsoleCapture(false);
      expect(drops(lines)).toEqual(['bugsee: consoleCapture dropped 10']);
      bugsee.setConsoleCapture(true);
      await vi.advanceTimersByTimeAsync(1000); // one second of tokens refilled: of the next 230 Info lines about 130 are refused
      for (let i = 0; i < 230; i += 1) console.log(`b ${i}`);
      await bugsee.stop();
      expect(drops(lines)).toEqual(['bugsee: consoleCapture dropped 10', expect.stringMatching(/^bugsee: consoleCapture dropped (?:[1-9]\d*)$/)]);
      const n = drops(lines).length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(drops(lines)).toHaveLength(n); // the timer was cleared by the removal
    } finally {
      vi.useRealTimers();
    }
  });
  it('a relaunch does not carry the dropped count of the earlier launch into the new one', async () => {
    // The count does not survive into the next launch (today it is cleared when the stop reports it). Only the stop path is covered here: a count still pending without the capture being removed is not.
    fakeTimers();
    try {
      quietConsole();
      const lines: string[] = [];
      const { mock, bugsee } = make({ sink: (l) => lines.push(l) });
      await up(bugsee, mock);
      for (let i = 0; i < 210; i += 1) console.log(`a ${i}`); // 10 dropped
      await bugsee.stop(); // names them, and leaves no diagnostic timer pending
      expect(drops(lines)).toEqual(['bugsee: consoleCapture dropped 10']);
      await vi.advanceTimersByTimeAsync(1500); // longer than the diagnostic's one-second window; it refills only 150 of the limiter's 200 tokens, so the 5 below relies on the new launch renewing the limiter
      expect(drops(lines)).toHaveLength(1); // nothing is left pending after the stop
      await up(bugsee, mock);
      for (let i = 0; i < 205; i += 1) console.log(`b ${i}`); // 5 dropped in the new launch, not 15
      await vi.advanceTimersByTimeAsync(0); // the window of the stop's report is long over: the first notice is not delayed
      expect(drops(lines)).toEqual(['bugsee: consoleCapture dropped 10', 'bugsee: consoleCapture dropped 5']);
      await bugsee.stop();
      expect(drops(lines)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a sink that switches the capture from inside the removal diagnostic leaves it patched once', async () => {
    fakeTimers();
    try {
      const orig = quietConsole();
      let reenter = false;
      let bugseeRef: ReturnType<typeof make>['bugsee'] | undefined;
      const { mock, bugsee } = make({ sink: (l) => { if (reenter && l.includes('consoleCapture dropped')) bugseeRef?.setConsoleCapture(true); } });
      bugseeRef = bugsee;
      await up(bugsee, mock);
      reenter = true;
      for (let i = 0; i < 210; i += 1) console.log(`a ${i}`);
      await flushMicrotasks();
      bugsee.setConsoleCapture(false); // the diagnostic's sink turns it on again
      await vi.advanceTimersByTimeAsync(1000);
      const before = mock.named('channelLog').length;
      console.log('once');
      await flushMicrotasks();
      expect(mock.named('channelLog').length - before).toBe(1); // capturing again, once
      await bugsee.stop();
      expect(console.log).toBe(orig.log); // one restore puts the original back
    } finally {
      vi.useRealTimers();
    }
  });
  it('the circuit breaker resumes after a success and then pauses for 1 s again, not longer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock);
      let failing = true;
      const real = mock.bridge.channelLog.bind(mock.bridge);
      (mock.bridge as { channelLog: unknown }).channelLog = (args: never) => (failing ? (mock.calls.push({ method: 'channelLog', args }), Promise.reject(new Error('native'))) : real(args));
      for (let i = 0; i < 3; i += 1) {
        console.log(`fail ${i}`);
        await vi.advanceTimersByTimeAsync(5);
      }
      console.log('paused');
      await vi.advanceTimersByTimeAsync(5);
      expect(sent(mock).map((m) => m.message)).toEqual(['fail 0', 'fail 1', 'fail 2']);
      failing = false;
      await vi.advanceTimersByTimeAsync(1000);
      console.log('ok');
      await vi.advanceTimersByTimeAsync(5);
      failing = true;
      for (let i = 0; i < 3; i += 1) {
        console.log(`again ${i}`);
        await vi.advanceTimersByTimeAsync(5);
      }
      failing = false;
      console.log('paused again');
      await vi.advanceTimersByTimeAsync(1000); // the success reset the count: 1 s, not 2 s
      console.log('resumed');
      await vi.advanceTimersByTimeAsync(5);
      expect(sent(mock).map((m) => m.message)).toEqual(['fail 0', 'fail 1', 'fail 2', 'ok', 'again 0', 'again 1', 'again 2', 'resumed']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a flood of ordinary lines does not starve errors and warnings, which have a bucket of their own', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock);
      for (let i = 0; i < 400; i += 1) console.log(`noise ${i}`);
      console.error('important error');
      console.warn('important warning');
      await vi.advanceTimersByTimeAsync(10);
      const messages = sent(mock).map((m) => m.message);
      expect(messages).toContain('important error');
      expect(messages).toContain('important warning');
      expect(messages.filter((m) => m.startsWith('noise'))).toHaveLength(200);
    } finally {
      vi.useRealTimers();
    }
  });
  it('the breaker and limiter start fresh at each launch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock);
      const real = mock.bridge.channelLog.bind(mock.bridge);
      (mock.bridge as { channelLog: unknown }).channelLog = (args: never) => (mock.calls.push({ method: 'channelLog', args }), Promise.reject(new Error('native')));
      for (let i = 0; i < 3; i += 1) {
        console.log(`fail ${i}`);
        await vi.advanceTimersByTimeAsync(5);
      }
      console.log('refused'); // the breaker is open
      for (let i = 0; i < 250; i += 1) console.log('x'); // and so is the limiter's bucket for these
      await vi.advanceTimersByTimeAsync(5);
      (mock.bridge as { channelLog: unknown }).channelLog = real;
      mock.calls.length = 0;
      await bugsee.stop();
      await up(bugsee, mock);
      console.log('fresh launch');
      await vi.advanceTimersByTimeAsync(5);
      expect(sent(mock).map((m) => m.message)).toEqual(['fresh launch']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('answered submits free their place: a long run of lines is sent in full', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock);
      for (let batch = 0; batch < 6; batch += 1) {
        for (let i = 0; i < 150; i += 1) console.log(`line ${batch}-${i}`);
        await vi.advanceTimersByTimeAsync(3000);
      }
      expect(sent(mock)).toHaveLength(900); // more than the cap of 512 in total: every answered submit frees its place
    } finally {
      vi.useRealTimers();
    }
  });
  it('the cap counts per launch: late answers of an earlier launch do not widen the next one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock);
      const real = mock.bridge.channelLog.bind(mock.bridge);
      const release: Array<() => void> = [];
      (mock.bridge as { channelLog: unknown }).channelLog = (args: never) => new Promise<unknown>((resolve) => release.push(() => resolve(real(args))));
      for (let batch = 0; batch < 3; batch += 1) {
        for (let i = 0; i < 150; i += 1) console.log(`first ${batch}-${i}`);
        await vi.advanceTimersByTimeAsync(3000);
      }
      expect(release).toHaveLength(450);
      await bugsee.stop();
      await up(bugsee, mock);
      const second: unknown[] = [];
      (mock.bridge as { channelLog: unknown }).channelLog = (args: never) => (second.push(args), new Promise(() => undefined));
      for (let batch = 0; batch < 6; batch += 1) {
        for (let i = 0; i < 150; i += 1) console.log(`second ${batch}-${i}`);
        await vi.advanceTimersByTimeAsync(3000);
      }
      expect(second).toHaveLength(CONSOLE_MAX_OUTSTANDING); // the new launch starts with an empty count, whatever the earlier one still waits for
      for (const answer of release) answer(); // the earlier launch's submits are answered now
      await vi.advanceTimersByTimeAsync(3000);
      for (let batch = 0; batch < 6; batch += 1) {
        for (let i = 0; i < 150; i += 1) console.log(`third ${batch}-${i}`);
        await vi.advanceTimersByTimeAsync(3000);
      }
      expect(second).toHaveLength(CONSOLE_MAX_OUTSTANDING);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a native call that never answers cannot make console submits pile up without bound', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock);
      (mock.bridge as { channelLog: unknown }).channelLog = (args: never) => (mock.calls.push({ method: 'channelLog', args }), new Promise(() => undefined));
      for (let batch = 0; batch < 6; batch += 1) {
        for (let i = 0; i < 150; i += 1) console.log(`line ${batch}-${i}`);
        await vi.advanceTimersByTimeAsync(3000); // the limiter refills; the answers never come
      }
      expect(mock.calls.filter((c) => c.method === 'channelLog').length).toBe(CONSOLE_MAX_OUTSTANDING);
    } finally {
      vi.useRealTimers();
    }
  });
  it('the dropped-lines diagnostic interval starts fresh at each launch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const lines: string[] = [];
      const { mock, bugsee } = make({ sink: (l) => lines.push(l) });
      const diags = (): string[] => lines.filter((l) => l.includes('consoleCapture dropped'));
      await up(bugsee, mock);
      for (let i = 0; i < 250; i += 1) console.log('x'); // 50 dropped
      await vi.advanceTimersByTimeAsync(1000);
      console.log('a'); // the first diagnostic
      await vi.advanceTimersByTimeAsync(10);
      expect(diags()).toHaveLength(1);
      await bugsee.stop();
      await up(bugsee, mock);
      for (let i = 0; i < 250; i += 1) console.log('y'); // 50 dropped again, well within a second of the last diagnostic
      await vi.advanceTimersByTimeAsync(20);
      console.log('b');
      await vi.advanceTimersByTimeAsync(10);
      expect(diags()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a log filter set before launch is guarded too (it runs at flush time, outside the capture)', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    bugsee.setLogFilter((e) => (console.log('FILTER', e.message), { drop: false, event: e }));
    await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    console.log('line'); // held: the SDK is not accepting yet, so the filter runs when it flushes
    await flushMicrotasks();
    mock.emitLifecycle({ name: 'Launching', data: null });
    await flushMicrotasks();
    expect(sent(mock).map((m) => m.message)).toEqual(['line']);
  });
  it('the rate limiters start full at each launch, for ordinary and for severe lines', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      const burst = async (): Promise<[number, number]> => {
        mock.calls.length = 0;
        for (let i = 0; i < 250; i += 1) console.log('plain');
        for (let i = 0; i < 150; i += 1) console.error('severe');
        await vi.advanceTimersByTimeAsync(5);
        const messages = sent(mock).map((m) => m.message);
        return [messages.filter((m) => m === 'plain').length, messages.filter((m) => m === 'severe').length];
      };
      await up(bugsee, mock);
      expect(await burst()).toEqual([200, 100]);
      await bugsee.stop();
      await up(bugsee, mock);
      expect(await burst()).toEqual([200, 100]); // a launch that kept the drained buckets would let almost nothing through
    } finally {
      vi.useRealTimers();
    }
  });
  it('the dropped-lines diagnostic is sent at most once a second', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const lines: string[] = [];
      const { mock, bugsee } = make({ sink: (l) => lines.push(l) });
      await up(bugsee, mock);
      const diags = (): string[] => lines.filter((l) => l.includes('consoleCapture dropped'));
      for (let i = 0; i < 250; i += 1) console.log('x'); // 50 dropped
      await vi.advanceTimersByTimeAsync(200);
      console.log('a'); // first diagnostic
      expect(diags()).toHaveLength(1);
      for (let i = 0; i < 40; i += 1) console.log('x');
      await vi.advanceTimersByTimeAsync(200);
      console.log('b'); // dropped lines pending, but less than a second since the last diagnostic
      expect(diags()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      console.log('c');
      expect(diags()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('the launch option captureLogsLevel works as the number iOS turns it into', async () => {
    quietConsole();
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => Promise.resolve(), eventTarget: { addEventListener() {}, removeEventListener() {} } });
    facades.push(bugsee);
    await up(bugsee as never, mock, { captureLogsLevel: 'Warning' });
    console.error('e');
    console.log('i');
    await flushMicrotasks();
    expect(sent(mock).map((m) => m.message)).toEqual(['e']);
  });
  it('the clock-read echo of a stopped channel (bugsee.channelNow.unavailable) is not captured either', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock);
    console.error({ code: 'bugsee.channelNow.unavailable' });
    await flushMicrotasks();
    expect(sent(mock)).toHaveLength(0);
  });
  it('a burst of console lines leaves room in the shared filter budget for the app\'s own log, errors and warnings', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock);
    bugsee.setLogFilter((e) => ({ drop: false, event: e })); // any filter: every decision takes a slot of the budget (256, shared with network and breadcrumbs)
    for (let i = 0; i < 250; i += 1) console.log(`noise ${i}`);
    for (let i = 0; i < 100; i += 1) console.error(`error ${i}`);
    const explicit = bugsee.log('explicit line');
    await explicit;
    await flushMicrotasks();
    const messages = sent(mock).map((m) => m.message);
    expect(messages).toContain('explicit line');
    expect(messages.filter((m) => m.startsWith('noise')).length).toBeLessThanOrEqual(128);
    expect(messages.filter((m) => m.startsWith('noise')).length).toBeGreaterThan(100);
    expect(messages.filter((m) => m.startsWith('error')).length).toBeGreaterThan(50);
    expect(messages.length).toBeLessThan(256); // nothing the app sent was dropped as `filter-overload`
  });
  it('lower-case level names (Android accepts them) and breaker state: a filtered or held line does not reset it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    try {
      quietConsole();
      const { mock, bugsee } = make();
      await up(bugsee, mock, { 'com.bugsee.option.capture.logs.level': 'warning' });
      console.warn('w');
      console.log('i');
      await vi.advanceTimersByTimeAsync(5);
      expect(sent(mock).map((m) => m.message)).toEqual(['w']);
      mock.calls.length = 0;
      let failing = true;
      const real = mock.bridge.channelLog.bind(mock.bridge);
      (mock.bridge as { channelLog: unknown }).channelLog = (args: never) => (failing ? (mock.calls.push({ method: 'channelLog', args }), Promise.reject(new Error('native'))) : real(args));
      console.warn('f1');
      await vi.advanceTimersByTimeAsync(5);
      console.warn('f2');
      await vi.advanceTimersByTimeAsync(5);
      bugsee.setLogFilter((e) => (e.message === 'dropped by filter' ? { drop: true } : { drop: false, event: e }));
      console.warn('dropped by filter'); // a filter drop says nothing about the channel: it must not reset the failure count
      await vi.advanceTimersByTimeAsync(5);
      console.warn('f3'); // third consecutive failure: the breaker opens
      await vi.advanceTimersByTimeAsync(5);
      failing = false;
      console.warn('refused');
      await vi.advanceTimersByTimeAsync(5);
      expect(sent(mock).map((m) => m.message)).toEqual(['f1', 'f2', 'f3']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('console lines leave room in the held log queue for the app\'s own lines before the SDK accepts any', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await bugsee.launch(TOKEN, { captureCrashSignals: 128 }); // no lifecycle event yet: lines are held
    await bugsee.log('app line');
    for (let i = 0; i < 250; i += 1) console.log(`noise ${i}`);
    for (let i = 0; i < 100; i += 1) console.error(`error ${i}`);
    await flushMicrotasks();
    mock.emitLifecycle({ name: 'Launching', data: null });
    await flushMicrotasks();
    const messages = sent(mock).map((m) => m.message);
    expect(messages).toContain('app line');
    expect(messages.filter((m) => m.startsWith('noise')).length).toBeLessThanOrEqual(128);
    expect(messages.filter((m) => m.startsWith('error')).length).toBeGreaterThan(30);
  });
  it('lines below the launch option captureLogsLevel are not added', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock, { captureLogsLevel: 'Warning' });
    console.error('e');
    console.warn('w');
    console.log('i');
    console.debug('d');
    await flushMicrotasks();
    expect(sent(mock).map((m) => m.message)).toEqual(['e', 'w']);
    await bugsee.stop();
    await up(bugsee, mock, { 'com.bugsee.option.capture.logs.level': 'verbose' });
    console.debug('d2');
    await flushMicrotasks();
    expect(sent(mock).map((m) => m.message)).toEqual(['e', 'w', 'd2']);
  });
  it('stop() called while the launch is still waiting for the page leaves the console restored once both settle', async () => {
    quietConsole();
    const mock = new MockBridge();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => gate, eventTarget: { addEventListener() {}, removeEventListener() {} } });
    facades.push(bugsee);
    const before = console.log;
    const launching = bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    await flushMicrotasks();
    const stopping = bugsee.stop();
    release();
    await launching.catch(() => undefined);
    await stopping;
    expect(console.log).toBe(before);
  });
  it('a failing channel that prints its own reject does not log forever', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock);
    const real = mock.bridge.channelLog.bind(mock.bridge);
    (mock.bridge as { channelLog: unknown }).channelLog = async (args: never) => {
      await real(args);
      console.error({ code: 'bugsee.channelLog.failed' }); // what Capacitor prints for a rejected plugin call
      throw new Error('native');
    };
    console.log('first');
    for (let i = 0; i < 5; i += 1) await flushMicrotasks();
    expect(mock.named('channelLog')).toHaveLength(1);
  });
  it('stop restores the console; relaunch patches it again; the old runtime gets no more lines', async () => {
    const orig = quietConsole();
    const { mock, bugsee } = make();
    const before = console.log;
    await up(bugsee, mock);
    expect(console.log).not.toBe(before);
    await bugsee.stop();
    expect(console.log).toBe(before);
    console.log('after stop');
    await flushMicrotasks();
    expect(sent(mock)).toHaveLength(0);
    await up(bugsee, mock);
    console.log('again');
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['again']);
    expect(orig.log).toHaveBeenCalledWith('after stop');
    await bugsee.stop();
    expect(console.log).toBe(before);
  });
  it('relaunch() restores the console in its stop and patches it again, only after the new launch succeeded', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    const before = console.log;
    await up(bugsee, mock);
    const patched = console.log;
    expect(patched).not.toBe(before);
    const gate = Promise.withResolvers<unknown>();
    mock.bridge.launch = (() => gate.promise) as never;
    const re = bugsee.relaunch();
    for (let i = 0; i < 10; i += 1) await flushMicrotasks();
    expect(console.log).toBe(before); // the relaunch's stop restored it; the new launch is still pending
    gate.resolve({});
    await re;
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    expect(console.log).not.toBe(before);
    expect(console.log).not.toBe(patched); // the new runtime's patch
    console.log('after relaunch');
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['after relaunch']);
    await bugsee.stop();
    expect(console.log).toBe(before);
  });
  it('a relaunch whose stop fails, or whose launch fails, leaves the console unpatched', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    const before = console.log;
    await up(bugsee, mock);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(console.log).toBe(before);
    delete mock.rejects['stop'];
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(console.log).toBe(before);
  });
  it('relaunch decides the console capture again from its own options; a bare relaunch replays the last ones', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    const before = console.log;
    await up(bugsee, mock);
    await bugsee.relaunch({ captureCrashSignals: 128, captureLogs: false });
    expect(console.log).toBe(before);
    await bugsee.relaunch(); // replays captureLogs: false
    expect(console.log).toBe(before);
    await bugsee.relaunch({ captureCrashSignals: 128 });
    expect(console.log).not.toBe(before);
    bugsee.setConsoleCapture(false); // the app's switch is kept across the next relaunch
    await bugsee.relaunch();
    expect(console.log).toBe(before);
  });
  it('captureLogs: false at launch leaves the console alone', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    const before = console.log;
    await up(bugsee, mock, { captureLogs: false });
    expect(console.log).toBe(before);
    bugsee.setConsoleCapture(true); // the switch cannot override the launch option
    expect(console.log).toBe(before);
    console.log('x');
    await flushMicrotasks();
    expect(sent(mock)).toHaveLength(0);
    await bugsee.stop();
    await up(bugsee, mock); // the next launch decides again
    console.log('y');
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['y']);
  });
  it('the raw option key works too', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    const before = console.log;
    await up(bugsee, mock, { 'com.bugsee.option.capture.logs': false });
    expect(console.log).toBe(before);
  });
  it('setConsoleCapture switches at once, is remembered across relaunch, and validates', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    const before = console.log;
    bugsee.setConsoleCapture(false); // before launch
    await up(bugsee, mock);
    expect(console.log).toBe(before);
    bugsee.setConsoleCapture(true);
    expect(console.log).not.toBe(before);
    console.log('on');
    bugsee.setConsoleCapture(false);
    expect(console.log).toBe(before);
    console.log('off');
    bugsee.setConsoleCapture(true);
    bugsee.setConsoleCapture(true); // idempotent: patched once
    const app = (): void => undefined;
    const ours = console.log;
    console.log = app; // the application patches on top of ours
    bugsee.setConsoleCapture(true); // no second install while capture is on: the application's patch stays
    expect(console.log).toBe(app);
    console.log = ours;
    console.log('on2');
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['on', 'on2']);
    bugsee.setConsoleCapture(false);
    await bugsee.stop();
    await up(bugsee, mock);
    expect(console.log).toBe(before);
    for (const bad of [1, 'yes', null, undefined, {}]) {
      expect(() => bugsee.setConsoleCapture(bad as never), String(bad)).toThrow(expect.objectContaining({ code: 'bugsee.setConsoleCapture.invalid' }));
    }
  });
  it('a switch made during a launch, and a later stop and relaunch, leave the console as the app chose', async () => {
    quietConsole();
    const mock = new MockBridge();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => gate, eventTarget: { addEventListener() {}, removeEventListener() {} } });
    facades.push(bugsee);
    const before = console.log;
    const launching = bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    await flushMicrotasks();
    bugsee.setConsoleCapture(false);
    release();
    await launching;
    expect(console.log).toBe(before); // switched off while launching: never installed
    bugsee.setConsoleCapture(true);
    expect(console.log).not.toBe(before);
    await bugsee.stop();
    expect(console.log).toBe(before);
    await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    expect(console.log).not.toBe(before);
  });
  it('an application patch placed over ours stays after stop, and a relaunch patches over it', async () => {
    quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock);
    const ours = console.log;
    const theirs = (...a: unknown[]): void => ours(...a);
    console.log = theirs;
    await bugsee.stop();
    expect(console.log).toBe(theirs);
    console.log('passes through, not captured');
    await up(bugsee, mock);
    console.log('captured');
    await flushMicrotasks();
    expect(sent(mock).map((s) => s.message)).toEqual(['captured']);
  });
  it('a failed launch leaves the console untouched, and an unsupported platform validates and does nothing', async () => {
    quietConsole();
    const mock = new MockBridge();
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => Promise.resolve() });
    const before = console.log;
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 128 })).rejects.toBeDefined();
    expect(console.log).toBe(before);
    const web = createBugsee({ bridge: new MockBridge().bridge, platform: 'web' });
    await web.launch(TOKEN);
    web.setConsoleCapture(true);
    expect(console.log).toBe(before);
    expect(() => web.setConsoleCapture('x' as never)).toThrow(expect.objectContaining({ code: 'bugsee.setConsoleCapture.invalid' }));
  });
  it('a hostile argument never breaks the application call or the capture of the next line', async () => {
    const orig = quietConsole();
    const { mock, bugsee } = make();
    await up(bugsee, mock);
    const proxy = new Proxy({}, { ownKeys() { throw new Error('trap'); }, getPrototypeOf() { throw new Error('trap'); } });
    expect(() => console.log(proxy)).not.toThrow();
    console.log('next');
    await flushMicrotasks();
    expect(orig.log).toHaveBeenCalledTimes(2);
    expect(sent(mock).map((s) => s.message)).toEqual(['[Unreadable]', 'next']);
  });
  describe('held lines (before the SDK reports its first status) and the breaker and the cap', () => {
    const launchHeld = async (bugsee: ReturnType<typeof make>['bugsee']) => {
      await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    };
    const open = async (mock: MockBridge) => {
      mock.emitLifecycle({ name: 'Launching', data: null });
      mock.emitLifecycle({ name: 'Launched', data: null });
      await flushMicrotasks();
    };
    it('held lines whose flush fails open the breaker, so later lines are not forwarded', async () => {
      fakeTimers();
      try {
        quietConsole();
        const { mock, bugsee } = make();
        await launchHeld(bugsee);
        for (let i = 0; i < 5; i += 1) console.log(`held ${i}`);
        await flushMicrotasks();
        mock.rejects['channelLog'] = new Error('native');
        await open(mock);
        expect(mock.named('channelLog')).toHaveLength(5);
        console.log('after');
        await flushMicrotasks();
        expect(mock.named('channelLog')).toHaveLength(5); // the breaker is open
        delete mock.rejects['channelLog'];
        await vi.advanceTimersByTimeAsync(1100);
        console.log('resumed');
        await flushMicrotasks();
        expect(mock.named('channelLog')).toHaveLength(6);
      } finally {
        vi.useRealTimers();
      }
    });
    it('held lines put back by a status that closes mid-flush give back their outstanding count once they are sent (the full cap is available afterwards)', async () => {
      // Begin and settled stay balanced here; that each is reported exactly once is asserted in the channel tests (FlushWatch).
      fakeTimers();
      try {
        quietConsole();
        const { mock, bugsee } = make();
        await launchHeld(bugsee);
        let slow = true;
        const late: Array<() => void> = [];
        bugsee.setLogFilter(((e: unknown) => (slow ? new Promise((resolve) => late.push(() => resolve({ drop: false, event: e }))) : { drop: false, event: e })) as never);
        for (let i = 0; i < 3; i += 1) console.log(`held ${i}`);
        await flushMicrotasks();
        mock.emitLifecycle({ name: 'Launching', data: null });
        await flushMicrotasks(50);
        expect(late).toHaveLength(3); // all three filters have started
        slow = false;
        mock.emitLifecycle({ name: 'Stopping', data: null }); // closes while all three decisions are pending
        await flushMicrotasks(20);
        for (const release of late) release();
        await flushMicrotasks(50);
        expect(mock.named('channelLog')).toHaveLength(0);
        mock.emitLifecycle({ name: 'Stopped', data: null });
        await open(mock);
        await flushMicrotasks(100);
        expect(sent(mock).map((l) => l.message)).toEqual(['held 0', 'held 1', 'held 2']); // each once
        // The cap is exact only if every held line gave its count back: a leaked one would stop the capture short of it.
        const before = mock.named('channelLog').length;
        mock.hangs.add('channelLog');
        for (let batch = 0; batch < 8; batch += 1) {
          for (let i = 0; i < 100; i += 1) {
            console.log(`i${batch}-${i}`);
            console.error(`e${batch}-${i}`);
          }
          await vi.advanceTimersByTimeAsync(6000);
        }
        expect(mock.named('channelLog').length - before).toBe(CONSOLE_MAX_OUTSTANDING);
      } finally {
        vi.useRealTimers();
      }
    });
    it('held lines whose submits wait for a native answer count toward the outstanding cap', async () => {
      fakeTimers();
      try {
        quietConsole();
        const { mock, bugsee } = make();
        await launchHeld(bugsee);
        for (let i = 0; i < 100; i += 1) console.log(`held ${i}`);
        await flushMicrotasks();
        mock.hangs.add('channelLog');
        await open(mock);
        expect(mock.named('channelLog')).toHaveLength(100);
        for (let batch = 0; batch < 8; batch += 1) {
          for (let i = 0; i < 100; i += 1) {
            console.log(`i${batch}-${i}`);
            console.error(`e${batch}-${i}`);
          }
          await vi.advanceTimersByTimeAsync(6000);
        }
        expect(mock.named('channelLog')).toHaveLength(CONSOLE_MAX_OUTSTANDING); // 100 held + 412 live; without the held ones 612 would go
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
