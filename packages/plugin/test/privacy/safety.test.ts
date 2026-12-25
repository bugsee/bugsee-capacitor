import { describe, expect, it } from 'vitest';
import {
  CodeOnlyError,
  MAX_JSON_DEPTH,
  createOnce,
  errorClassName,
  hasLoneSurrogate,
  isPlainObject,
  printableIdentifier,
  rejectCode,
  rejectPayload,
  replaceLoneSurrogates,
  toJsonText,
} from '../../src/privacy/safety';

const HI = '\ud83d'; // high half of U+1F600
const LO = '\ude00'; // low half
const EMOJI = HI + LO;

/** What iOS NSJSONSerialization rejects: an escaped or raw lone surrogate. */
function hasLoneSurrogateEscape(json: string): boolean {
  return /\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f][0-9a-f]{2})|(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i.test(json) || hasLoneSurrogate(json);
}

describe('rejectCode', () => {
  it.each(['invalid', 'unavailable', 'failed'] as const)('formats bugsee.<op>.%s', (reason) => {
    expect(rejectCode('launch', reason)).toBe(`bugsee.launch.${reason}`);
    expect(rejectPayload('channelLog', reason)).toEqual({ code: `bugsee.channelLog.${reason}` });
  });
  it('rejects anything that is not a plain operation name or a known reason, without echoing it', () => {
    for (const op of ['', 'a.b', 'a b', '1abc', 'a'.repeat(65), 'launch\n', 'läunch', 'x;DROP', HI]) {
      let caught: unknown;
      try {
        rejectCode(op, 'invalid');
      } catch (thrown) {
        caught = thrown;
      }
      expect(caught).toBeInstanceOf(CodeOnlyError);
      expect((caught as CodeOnlyError).message).toBe('bugsee.rejectCode.invalid');
      expect((caught as CodeOnlyError).message).not.toContain(op === '' ? '\u0000' : op);
    }
    expect(() => rejectCode('launch', 'nope' as never)).toThrow(CodeOnlyError);
    expect(() => rejectCode(undefined as never, 'failed')).toThrow(CodeOnlyError);
  });
});

describe('errorClassName', () => {
  class FooError extends Error {}
  it('returns the class only, never the message', () => {
    const secret = 'token=abc123 /private/path';
    expect(errorClassName(new TypeError(secret))).toBe('TypeError');
    expect(errorClassName(new FooError(secret))).toBe('FooError');
    expect(errorClassName(new FooError(secret))).not.toContain('abc123');
  });
  it('reports primitives by typeof and null by name', () => {
    expect(errorClassName('secret value')).toBe('string');
    expect(errorClassName(42)).toBe('number');
    expect(errorClassName(undefined)).toBe('undefined');
    expect(errorClassName(null)).toBe('null');
  });
  it('is not fooled by hostile objects', () => {
    expect(errorClassName(Object.create(null))).toBe('Unknown');
    const getterThrows = {
      get constructor(): never {
        throw new Error('boom');
      },
    };
    expect(errorClassName(getterThrows)).toBe('Unknown');
    const proxy = new Proxy({}, { get: () => { throw new Error('trap'); } });
    expect(errorClassName(proxy)).toBe('Unknown');
    // a constructor whose name carries text is not an identifier
    const Weird = function () {} as unknown as { new (): object };
    Object.defineProperty(Weird, 'name', { value: 'password is hunter2' });
    expect(errorClassName(new Weird())).toBe('Unknown');
    const Long = function () {} as unknown as { new (): object };
    Object.defineProperty(Long, 'name', { value: 'A'.repeat(200) });
    expect(errorClassName(new Long())).toBe('Unknown');
  });
});

describe('lone surrogates', () => {
  it('detects only unpaired halves', () => {
    expect(hasLoneSurrogate('abc')).toBe(false);
    expect(hasLoneSurrogate(EMOJI)).toBe(false);
    expect(hasLoneSurrogate(HI)).toBe(true);
    expect(hasLoneSurrogate(LO)).toBe(true);
    expect(hasLoneSurrogate(LO + HI)).toBe(true); // reversed pair is two lone halves
    expect(hasLoneSurrogate(`${HI}${HI}${LO}`)).toBe(true);
  });
  it('replaces each lone half with U+FFFD and keeps valid pairs', () => {
    expect(replaceLoneSurrogates(HI)).toBe('�');
    expect(replaceLoneSurrogates(`a${HI}b`)).toBe('a�b');
    expect(replaceLoneSurrogates(`${HI}${HI}${LO}`)).toBe(`�${EMOJI}`);
    expect(replaceLoneSurrogates(LO + HI)).toBe('��');
    expect(replaceLoneSurrogates(EMOJI + EMOJI)).toBe(EMOJI + EMOJI);
    const s = 'plain';
    expect(replaceLoneSurrogates(s)).toBe(s);
  });
});

describe('toJsonText: surrogates', () => {
  it('replaces a lone surrogate in a VALUE', () => {
    const out = toJsonText({ a: `x${HI}y` });
    expect(out).toBe('{"a":"x�y"}');
    expect(hasLoneSurrogateEscape(out)).toBe(false);
  });
  it('replaces a lone surrogate in a KEY', () => {
    const out = toJsonText({ [`k${LO}`]: 1 });
    expect(out).toBe('{"k�":1}');
    expect(hasLoneSurrogateEscape(out)).toBe(false);
  });
  it('an emoji cut mid-pair (slice) is repaired, a whole one is kept', () => {
    const text = `ab${EMOJI}cd`;
    expect(toJsonText(text.slice(0, 3))).toBe('"ab�"');
    expect(toJsonText(text.slice(0, 4))).toBe(`"ab${EMOJI}"`);
    expect(toJsonText({ t: text.slice(0, 3) })).not.toMatch(/\\ud83d/i);
  });
  it('handles nesting: arrays inside objects inside arrays', () => {
    const out = toJsonText([{ [`${HI}`]: [`${LO}`, { deep: `${HI}${HI}` }] }]);
    expect(out).toBe('[{"�":["�",{"deep":"��"}]}]');
    expect(hasLoneSurrogateEscape(out)).toBe(false);
  });
  it('a bare top-level string is repaired', () => {
    expect(toJsonText(HI)).toBe('"�"');
  });
  it('two keys that collide after repair are refused (silent merge would lose data), code only', () => {
    let caught: unknown;
    try {
      toJsonText({ [HI]: 1, [LO]: 2 });
    } catch (thrown) {
      caught = thrown;
    }
    expect(caught).toBeInstanceOf(CodeOnlyError);
    expect((caught as CodeOnlyError).message).toBe('bugsee.toJsonText.invalid');
  });
  it('does not mutate its input', () => {
    const input = { [HI]: HI, list: [HI] };
    toJsonText(input);
    expect(Object.keys(input)[0]).toBe(HI);
    expect(input.list[0]).toBe(HI);
  });
});

describe('toJsonText: equivalence with JSON.stringify on clean input', () => {
  const corpus: unknown[] = [
    null, true, false, 0, -0, 1.5, -2e21, 'héllo "quoted" \n\t\u0001  ', EMOJI, [], {}, [1, [2, [3]]],
    { a: 1, b: [true, null, 'x'], c: { d: {} } },
    { 2: 'two', 1: 'one', b: 1, a: 2 },
    { u: undefined, f: () => 1, s: Symbol('x'), n: null },
    [undefined, () => 1, Symbol('x')],
    { toJSON: () => ({ replaced: true }) },
    { d: new Date(0) },
    { boxed: [new Number(3), new String('s'), new Boolean(false)] },
    { nan: NaN, inf: Infinity, ninf: -Infinity },
    new Map([[1, 2]]),
    new Set([1]),
    { nested: { toJSON: (k: string) => `key:${k}` } },
  ];
  it.each(corpus.map((v, i) => [i, v] as const))('case %i', (_i, v) => {
    expect(toJsonText(v)).toBe(JSON.stringify(v));
  });
});

describe('toJsonText: failure is code-only', () => {
  const expectCodeOnly = (fn: () => unknown, leaked: string[] = []): void => {
    let caught: unknown;
    try {
      fn();
    } catch (thrown) {
      caught = thrown;
    }
    expect(caught).toBeInstanceOf(CodeOnlyError);
    expect((caught as CodeOnlyError).message).toBe('bugsee.toJsonText.invalid');
    expect((caught as CodeOnlyError).code).toBe('bugsee.toJsonText.invalid');
    for (const l of leaked) expect(String((caught as Error).message) + String((caught as Error).stack ?? '').split('\n')[0]).not.toContain(l);
  };

  it('a direct cycle', () => {
    const a: Record<string, unknown> = { secretKeyName: 1 };
    a.self = a;
    expectCodeOnly(() => toJsonText(a), ['secretKeyName', 'self']);
  });
  it('an indirect cycle through an array', () => {
    const a: unknown[] = [];
    const b = { a };
    a.push(b);
    expectCodeOnly(() => toJsonText(b));
  });
  it('the same object twice (a DAG) is NOT a cycle', () => {
    const shared = { v: 1 };
    expect(toJsonText({ a: shared, b: shared, c: [shared, shared] })).toBe('{"a":{"v":1},"b":{"v":1},"c":[{"v":1},{"v":1}]}');
  });
  it('a BigInt that no toJSON converts', () => {
    expectCodeOnly(() => toJsonText({ n: 10n }));
  });
  it('a boxed BigInt is refused like JSON.stringify refuses it', () => {
    expect(() => JSON.stringify(Object(10n))).toThrow();
    expectCodeOnly(() => toJsonText(Object(10n)));
    expectCodeOnly(() => toJsonText({ n: [Object(10n)] }));
  });
  it('a BigInt WITH a toJSON is converted exactly as JSON.stringify does (header claim)', () => {
    const proto = BigInt.prototype as unknown as { toJSON?: () => string };
    proto.toJSON = function (this: bigint) { return `big:${this.toString()}`; };
    try {
      expect(JSON.stringify({ n: 10n })).toBe('{"n":"big:10"}');
      expect(toJsonText({ n: 10n })).toBe('{"n":"big:10"}');
      expect(toJsonText([1n])).toBe(JSON.stringify([1n]));
    } finally {
      delete proto.toJSON;
    }
    expectCodeOnly(() => toJsonText({ n: 10n }));
  });
  it('a throwing getter: the getter error text never survives', () => {
    const hostile = {
      get v(): never {
        throw new Error('super secret value 4111-1111');
      },
    };
    expectCodeOnly(() => toJsonText(hostile), ['4111']);
  });
  it('a throwing toJSON', () => {
    expectCodeOnly(() => toJsonText({ toJSON: () => { throw new TypeError('secret'); } }), ['secret']);
  });
  it('a top-level value JSON cannot represent', () => {
    expectCodeOnly(() => toJsonText(undefined));
    expectCodeOnly(() => toJsonText(() => 1));
    expectCodeOnly(() => toJsonText(Symbol('s')));
  });
  it('nesting beyond MAX_JSON_DEPTH is refused instead of overflowing the stack', () => {
    let deep: unknown = 1;
    for (let i = 0; i < MAX_JSON_DEPTH + 5; i++) deep = [deep];
    expectCodeOnly(() => toJsonText(deep));
    let ok: unknown = 1;
    for (let i = 0; i < MAX_JSON_DEPTH - 1; i++) ok = [ok];
    expect(() => toJsonText(ok)).not.toThrow();
  });
  it('pathological depth (100k) does not crash the process', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i++) deep = { d: deep };
    expectCodeOnly(() => toJsonText(deep));
  });
  it('a Proxy whose traps throw', () => {
    const p = new Proxy({}, { ownKeys: () => { throw new Error('trap secret'); } });
    expectCodeOnly(() => toJsonText(p), ['trap secret']);
  });
});

describe('toJsonText: huge and odd shapes', () => {
  it('a million-element array and a 5 MB string', () => {
    const arr = Array.from({ length: 1_000_000 }, (_, i) => i);
    expect(toJsonText(arr).length).toBe(JSON.stringify(arr).length);
    const big = `${'a'.repeat(5_000_000)}${HI}`;
    const out = toJsonText(big);
    expect(out.length).toBe(5_000_003);
    expect(out.endsWith('�"')).toBe(true);
  });
  it('many keys', () => {
    const o: Record<string, number> = {};
    for (let i = 0; i < 50_000; i++) o[`k${i}`] = i;
    expect(toJsonText(o)).toBe(JSON.stringify(o));
  });
  it('non-string keys: numbers become their string, symbols are skipped, like JSON', () => {
    const sym = Symbol('hidden');
    const o = { [sym]: 'x', 7: 'seven', [Symbol.iterator]: 1 } as Record<PropertyKey, unknown>;
    expect(toJsonText(o)).toBe('{"7":"seven"}');
    expect(toJsonText(new Map([[HI, 1]]))).toBe('{}'); // Map entries are not enumerable properties, as in JSON
  });
  it('inherited and non-enumerable properties are skipped like JSON', () => {
    const proto = { inherited: 1 };
    const o = Object.create(proto) as Record<string, unknown>;
    o.own = 2;
    Object.defineProperty(o, 'hidden', { value: 3, enumerable: false });
    expect(toJsonText(o)).toBe('{"own":2}');
  });
  it('an empty-string key and keys needing escapes', () => {
    expect(toJsonText({ '': 1, 'a"b': 2, 'c\\d': 3, 'e\nf': 4 })).toBe(JSON.stringify({ '': 1, 'a"b': 2, 'c\\d': 3, 'e\nf': 4 }));
  });
});

describe('helpers', () => {
  it('isPlainObject', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject('x')).toBe(false);
  });
  it('createOnce logs a key once and swallows a throwing sink', () => {
    const lines: string[] = [];
    const once = createOnce((l) => lines.push(l));
    once('a', 'one');
    once('a', 'two');
    once('b', 'three');
    expect(lines).toEqual(['one', 'three']);
    const bad = createOnce(() => { throw new Error('sink'); });
    expect(() => bad('k', 'x')).not.toThrow();
    expect(() => createOnce(undefined)('k', 'x')).not.toThrow();
  });
  it('printableIdentifier sanitises and caps without cutting a pair', () => {
    expect(printableIdentifier(`a${HI}b`)).toBe('a�b');
    expect(printableIdentifier('a\nb\u0000c')).toBe('a�b�c');
    expect(printableIdentifier('x'.repeat(200))).toBe(`${'x'.repeat(128)}...`);
    const cut = printableIdentifier(`${'x'.repeat(127)}${EMOJI}`);
    expect(hasLoneSurrogate(cut)).toBe(false);
    expect(cut).toBe(`${'x'.repeat(127)}...`);
  });
});
