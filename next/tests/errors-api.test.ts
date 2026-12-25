// Customer error reporting (phase 2, P2-2): stack parsing, payloads, logException, global capture.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDocument, buildPayload, installGlobalCapture, MAX_DOCUMENT, MAX_FRAMES, parseStack, stableFile, stripQuery } from '../packages/plugin/src/errors';
import { sha1Hex } from '../packages/plugin/src/sha1';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { MockBridge } from '../packages/plugin/test/core/mock-bridge';

const V8 = `TypeError: x is not a function
    at render (https://app.example.test/assets/index.js:10:15)
    at https://app.example.test/assets/index.js:22:3
    at async load (capacitor://localhost/main.js:5:1)`;
const JSC = `render@https://app.example.test/assets/index.js:10:15
https://app.example.test/assets/index.js:22:3
load@capacitor://localhost/main.js:5:1
global code@http://localhost:5173/src/a.ts:1:1
[native code]`;

describe('parseStack', () => {
  it('reads V8 frames, with and without a function name', () => {
    expect(parseStack(V8)).toEqual([
      { function: 'render', file: 'https://app.example.test/assets/index.js', line: 10, column: 15 },
      { function: '', file: 'https://app.example.test/assets/index.js', line: 22, column: 3 },
      { function: 'async load', file: 'capacitor://localhost/main.js', line: 5, column: 1 },
    ]);
  });
  it('reads JavaScriptCore frames and skips [native code]', () => {
    const frames = parseStack(JSC);
    expect(frames.map((f) => f.function)).toEqual(['render', '', 'load', 'global code']);
    expect(frames[3]).toEqual({ function: 'global code', file: 'http://localhost:5173/src/a.ts', line: 1, column: 1 });
  });
  it('returns no frames for anything unreadable and never throws', () => {
    for (const bad of ['', 'garbage', undefined, null, 5, {}]) expect(parseStack(bad as never)).toEqual([]);
  });
  it('caps the number of frames at 64', () => {
    const many = Array.from({ length: 200 }, (_, i) => `    at f${i} (a.js:${i + 1}:1)`).join('\n');
    expect(parseStack(many)).toHaveLength(64);
  });
  it('maps a line or column outside the 32-bit integer range to 0 instead of passing it on', () => {
    expect(parseStack('    at f (x.js:99999999999999999999:1)')).toEqual([{ function: 'f', file: 'x.js', line: 0, column: 1 }]);
    expect(parseStack('    at f (x.js:7:2147483648)')).toEqual([{ function: 'f', file: 'x.js', line: 7, column: 0 }]);
    expect(parseStack('f@x.js:2147483647:3')).toEqual([{ function: 'f', file: 'x.js', line: 2147483647, column: 3 }]);
  });
  it('a blank line in a V8 stack is not a frame', () => {
    expect(parseStack('Error: x\n\n    at f (a.js:1:2)\n')).toEqual([{ function: 'f', file: 'a.js', line: 1, column: 2 }]);
  });
  it('skips a frame line longer than the per-line cap', () => {
    const long = `    at f (${'a'.repeat(3000)}.js:1:1)`;
    expect(parseStack(long)).toEqual([]);
    expect(parseStack(`f@${'a'.repeat(3000)}.js:1:1`)).toEqual([]);
  });
  it('only looks at the start of a huge stack and stays fast on a pathological line', () => {
    const hostile = `    at ${'('.repeat(1_000_000)}`;
    const t0 = Date.now();
    expect(parseStack(hostile)).toEqual([]);
    expect(parseStack('x'.repeat(1_000_000) + ':1:1')).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(1000);
    const frame = '    at f (a.js:1:1)';
    const beyond = `${'\n'.repeat(70_000)}${frame}`;
    expect(parseStack(`garbage\n    at g (b.js:2:2)${beyond}`)).toEqual([{ function: 'g', file: 'b.js', line: 2, column: 2 }]);
  });
});

describe('sha1Hex', () => {
  it('matches the published SHA-1 test vectors', () => {
    expect(sha1Hex('')).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
    expect(sha1Hex('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(sha1Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('84983e441c3bd26ebaae4aa1f95129e5e54670f1');
    expect(sha1Hex('a'.repeat(1_000_000))).toBe('34aa973cd4c4daa4f61eeb2bdbad27316534016f');
  });
  it('hashes the UTF-8 bytes, and a lone surrogate as U+FFFD', () => {
    expect(sha1Hex('\u00e9')).toBe('bf15be717ac1b080b4f1c456692825891ff5073d');
    expect(sha1Hex('\ud800')).toBe(sha1Hex('\ufffd'));
    expect(sha1Hex('\ud83d\ude00')).not.toBe(sha1Hex('\ufffd'));
  });
});

describe('stableFile', () => {
  it('removes the origin, the query and the fragment', () => {
    expect(stableFile('https://localhost/assets/app.js?v=3#x')).toBe('/assets/app.js');
    expect(stableFile('capacitor://localhost/assets/app.js')).toBe('/assets/app.js');
    expect(stableFile('http://localhost:5173/src/a.ts')).toBe('/src/a.ts');
    expect(stableFile('file:///android_asset/public/app.js')).toBe('/android_asset/public/app.js');
    expect(stableFile('app.js')).toBe('app.js');
  });
  it('removes a bundler content hash but not an ordinary file name part', () => {
    expect(stableFile('https://localhost/assets/index-DxK3a9Zq.js')).toBe('/assets/index.js');
    expect(stableFile('https://localhost/assets/index-a1b2c3d4.mjs')).toBe('/assets/index.mjs');
    expect(stableFile('/assets/vendor-react-DxK3a9Zq.js')).toBe('/assets/vendor-react.js');
    expect(stableFile('/static/js/main.3f9a1c2b.chunk.js')).toBe('/static/js/main.chunk.js');
    expect(stableFile('/static/js/main.3f9a1c2b4d5e6f708192.js')).toBe('/static/js/main.js');
    expect(stableFile('/assets/main-3f9a1c2b4d.js')).toBe('/assets/main.js');
    expect(stableFile('/assets/index.DxK3a9Zq.js')).toBe('/assets/index.js');
    expect(stableFile('/assets/react.production.min.js')).toBe('/assets/react.production.min.js');
    expect(stableFile('/assets/react-dom-production.js')).toBe('/assets/react-dom-production.js');
    expect(stableFile('/assets/index-abcdefgh.js')).toBe('/assets/index-abcdefgh.js');
    expect(stableFile('/assets/main.deadbeef.js')).toBe('/assets/main.deadbeef.js');
    expect(stableFile('/dir-DxK3a9Zq/app.js')).toBe('/dir-DxK3a9Zq/app.js');
    // known trade-off (A43): a camel-case suffix of exactly eight characters is taken for a hash
    expect(stableFile('/assets/use-Settings.js')).toBe('/assets/use.js');
  });
});

const STACK_A = 'TypeError: x\n    at render (https://localhost/assets/index-DxK3a9Zq.js:1:2345)\n    at https://localhost/assets/index-DxK3a9Zq.js:1:9000';
const STACK_A_REBUILT = 'TypeError: x\n    at render (capacitor://localhost/assets/index-Zz81QpLm.js:1:2345)\n    at capacitor://localhost/assets/index-Zz81QpLm.js:1:9000';
const errorWith = (name: string, message: string, stack: string, cause?: unknown): Error => {
  const e = new Error(message, cause === undefined ? undefined : { cause });
  e.name = name;
  e.stack = stack;
  return e;
};

describe('buildDocument', () => {
  it('uses the name, message and frames of an Error', () => {
    const e = new RangeError('too far');
    e.stack = V8;
    const d = buildDocument(e, true);
    expect(d.name).toBe('RangeError');
    expect(d.message).toBe('too far');
    expect(d.frames.length).toBe(3);
    expect(d.frames[0]).toEqual({ function: 'render', file: 'https://app.example.test/assets/index.js', line: 10, column: 15 });
    expect(d.cause).toBeUndefined();
    expect(d.debug_ids).toBeUndefined();
    expect(d.signature).toMatch(/^[0-9a-f]{40}$/);
  });
  it('accepts a thrown string, number, object and null without losing the fact that something was thrown', () => {
    expect(buildDocument('boom', true)).toMatchObject({ name: 'Error', message: 'boom', frames: [] });
    expect(buildDocument(42, true)).toMatchObject({ name: 'Error', message: '42' });
    expect(buildDocument({ code: 7 }, true).message).toBe('[object Object]');
    expect(buildDocument(null, true)).toMatchObject({ name: 'Error', message: 'null' });
  });
  it('caps the message and survives a hostile error whose getters throw', () => {
    const long = buildDocument(new Error('x'.repeat(10_000)), true);
    expect(long.message.length).toBeLessThanOrEqual(4096);
    const hostile = {
      get message(): string { throw new Error('secret'); },
      get name(): string { throw new Error('secret'); },
      get stack(): string { throw new Error('secret'); },
      get cause(): unknown { throw new Error('secret'); },
    };
    expect(buildDocument(hostile, true)).toMatchObject({ name: 'Error', frames: [] });
  });
  it('follows the cause chain to a bounded depth, with no cycles, and shares one frame budget', () => {
    const inner = errorWith('RangeError', 'inner', 'RangeError: inner\n    at deep (a.js:3:4)');
    const outer = errorWith('TypeError', 'outer', 'TypeError: outer\n    at top (a.js:1:2)', inner);
    const d = buildDocument(outer, true);
    expect(d.cause).toMatchObject({ name: 'RangeError', message: 'inner', frames: [{ function: 'deep', line: 3, column: 4 }] });
    expect(d.cause?.cause).toBeUndefined();
    const a: { name: string; message: string; cause?: unknown } = { name: 'A', message: 'a' };
    a.cause = { name: 'B', message: 'b', cause: a };
    expect(buildDocument(a, true).cause?.cause).toBeUndefined();
    let chain: unknown = 'end';
    for (let i = 0; i < 20; i++) chain = errorWith('E', `m${i}`, `E\n    at f (a.js:${i + 1}:1)`, chain);
    let depth = 0;
    for (let n = buildDocument(chain, true) as { cause?: unknown }; n.cause; n = n.cause as { cause?: unknown }) depth++;
    expect(depth).toBe(4);
    const many = Array.from({ length: 50 }, (_, i) => `    at f${i} (a.js:${i + 1}:1)`).join('\n');
    const heavy = buildDocument(errorWith('E', 'm', many, errorWith('C', 'c', many)), true);
    expect(heavy.frames.length + (heavy.cause?.frames.length ?? 0)).toBe(MAX_FRAMES);
    expect(heavy.frames.length).toBe(50);
  });
  it('an unreadable cause (a revoked Proxy) does not stop the root error from being reported', () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const d = buildDocument(errorWith('E', 'm', 'E\n    at f (a.js:1:1)', revoked.proxy), true);
    expect(d).toMatchObject({ name: 'E', message: 'm', frames: [{ function: 'f' }] });
    expect(d.cause).toMatchObject({ name: 'Error', frames: [] });
    expect(() => buildPayload(revoked.proxy, false)).not.toThrow();
  });
  it('a cause that is not an Error is described like any thrown value', () => {
    expect(buildDocument(errorWith('E', 'm', 'E\n    at f (a.js:1:1)', 'plain text'), true).cause).toEqual({ name: 'Error', message: 'plain text', frames: [] });
    expect(buildDocument(errorWith('E', 'm', 'E\n    at f (a.js:1:1)', null), true).cause).toBeUndefined();
  });
  it('shrinks an oversize document to its own frames, keeping the signature of the full one', () => {
    const file = (i: number): string => `${'u'.repeat(400)}${String(i).padStart(4, '0')}.js`;
    const frames = Array.from({ length: 64 }, (_, i) => `    at ${'f'.repeat(400)}${String(i).padStart(4, '0')} (${file(i)}:1:1)`).join('\n');
    const reg: Record<string, string> = {};
    for (let i = 0; i < 64; i++) reg[`Error\n    at x (${file(i)}:1:1)`] = 'i'.repeat(256);
    (globalThis as { _bugseeDebugIds?: unknown })._bugseeDebugIds = reg;
    try {
      let cause: unknown;
      for (let i = 0; i < 4; i++) cause = errorWith('C', '\u0001'.repeat(4096), 'C', cause);
      const thrown = errorWith('E', '\u0001'.repeat(4096), frames, cause);
      expect(JSON.stringify(buildDocument(thrown, true)).length).toBeGreaterThan(MAX_DOCUMENT);
      const payload = buildPayload(thrown, true);
      expect(payload.document.length).toBeLessThanOrEqual(MAX_DOCUMENT);
      const doc = JSON.parse(payload.document);
      expect(doc).toMatchObject({ name: 'E' });
      expect(doc.frames).toHaveLength(64);
      expect(doc.frames[0].debug_id).toBeUndefined();
      expect(doc.cause).toBeUndefined();
      expect(doc.debug_ids).toBeUndefined();
      expect(doc.signature).toBe(buildDocument(thrown, true).signature);
    } finally {
      delete (globalThis as { _bugseeDebugIds?: unknown })._bugseeDebugIds;
    }
  });
});

describe('the document bound with hostile control characters', () => {
  it('stays under the limit even when the frames themselves are too long once escaped, and keeps the full signature', () => {
    const ctl = '\u0001'.repeat(500);
    const frames = Array.from({ length: 64 }, (_, i) => `    at ${ctl}${i} (${ctl}${i}.js:1:1)`).join('\n');
    const thrown = errorWith('E', '\u0001'.repeat(4096), frames);
    const doc = JSON.parse(buildPayload(thrown, true).document);
    expect(buildPayload(thrown, true).document.length).toBeLessThanOrEqual(MAX_DOCUMENT);
    expect(doc).toMatchObject({ name: 'E', frames: [] });
    expect(doc.message.length).toBe(256);
    expect(doc.signature).toBe(buildDocument(thrown, true).signature);
  });
});

describe('text cut and cleaned for the document', () => {
  const registry = (globalThis as { _bugseeDebugIds?: unknown });
  afterEach(() => {
    delete registry._bugseeDebugIds;
  });
  it('never cuts inside a surrogate pair and never leaves a lone one', () => {
    const d = buildDocument(errorWith('E', `${'a'.repeat(4095)}\ud83d\ude00`, 'E'), true);
    expect(d.message).toBe('a'.repeat(4095));
    expect(buildDocument(errorWith('E', 'a\ud800b', 'E'), true).message).toBe('a\ufffdb');
    const long = `${'a'.repeat(511)}\ud83d\ude00`;
    expect(buildDocument(errorWith('E', 'm', `E\n    at f (${long}.js:1:1)`), true).frames[0]?.file).toBe('a'.repeat(511));
  });
  it('two files that differ only by a character the cut removes still send, with one debug id entry', async () => {
    const base = 'a'.repeat(511);
    registry._bugseeDebugIds = { [`Error\n    at x (${base}\ud83d\ude00.js:1:1)`]: 'id-1', [`Error\n    at x (${base}\ud83d\ude01.js:1:1)`]: 'id-2' };
    const e = errorWith('E', 'm', `E\n    at a (${base}\ud83d\ude00.js:1:1)\n    at b (${base}\ud83d\ude01.js:2:2)`);
    const payload = buildPayload(e, true);
    expect(() => JSON.parse(payload.document)).not.toThrow();
    expect(Object.keys(JSON.parse(payload.document).debug_ids)).toEqual([base]);
  });
});

describe('document signature', () => {
  const sig = (e: unknown, handled = true): string => buildDocument(e, handled).signature;
  it('is the same for the same error after a rebuild changed the chunk hash and the host', () => {
    expect(sig(errorWith('TypeError', 'x', STACK_A))).toBe(sig(errorWith('TypeError', 'x', STACK_A_REBUILT)));
  });
  it('differs for different errors at the same frame', () => {
    expect(sig(errorWith('TypeError', 'x', STACK_A))).not.toBe(sig(errorWith('RangeError', 'x', STACK_A)));
    expect(sig(errorWith('TypeError', 'x', STACK_A))).not.toBe(sig(errorWith('TypeError', 'x', STACK_A.replace(':2345', ':2346'))));
    expect(sig(errorWith('TypeError', 'x', STACK_A))).not.toBe(sig(errorWith('TypeError', 'x', STACK_A.replace('render', 'draw'))));
  });
  it('groups an iOS (JavaScriptCore) stack across a rebuild too', () => {
    const jsc = (hash: string): string => `TypeError: x\nhandleClick@capacitor://localhost/assets/index-${hash}.js:1:2345\nglobal code@capacitor://localhost/assets/index-${hash}.js:1:9000`;
    expect(sig(errorWith('TypeError', 'x', jsc('DxK3a9Zq')))).toBe(sig(errorWith('TypeError', 'x', jsc('Zz81QpLm'))));
  });
  it('leaves the top skipFrames frames of the root error out of the signature, but not out of the document', () => {
    const a = errorWith('E', 'm', 'E\n    at wrapper (a.js:1:1)\n    at real (a.js:5:5)');
    const b = errorWith('E', 'm', 'E\n    at otherWrapper (a.js:9:9)\n    at real (a.js:5:5)');
    expect(buildDocument(a, true, 1).signature).toBe(buildDocument(b, true, 1).signature);
    expect(buildDocument(a, true, 0).signature).not.toBe(buildDocument(b, true, 0).signature);
    expect(buildDocument(a, true, 1).frames).toHaveLength(2);
    expect(buildDocument(a, true, 5).signature).toBe(buildDocument(a, true, 0).signature);
    expect(JSON.parse(buildPayload(a, true, { skipFrames: 1 }).document).signature).toBe(buildDocument(a, true, 1).signature);
    expect(JSON.parse(buildPayload(a, true, { skipFrames: -1 }).document).signature).toBe(buildDocument(a, true, 0).signature);
  });
  it('differs for a different cause, and between handled and unhandled', () => {
    expect(sig(errorWith('TypeError', 'x', STACK_A, new Error('a')))).not.toBe(sig(errorWith('TypeError', 'x', STACK_A, new RangeError('a'))));
    expect(sig(errorWith('TypeError', 'x', STACK_A), true)).not.toBe(sig(errorWith('TypeError', 'x', STACK_A), false));
  });
  it('an error without frames is told apart by its message, digits ignored', () => {
    expect(sig('first failure 12')).toBe(sig('first failure 99'));
    expect(sig('first failure')).not.toBe(sig('second failure'));
    expect(sig(errorWith('TypeError', 'x', 'TypeError: x'))).not.toBe(sig(errorWith('TypeError', 'y', 'TypeError: y')));
  });
});

describe('script file names are sent without query or fragment (A43, #121)', () => {
  const registry = (globalThis as { _bugseeDebugIds?: unknown });
  afterEach(() => {
    delete registry._bugseeDebugIds;
  });
  const fileOf = (stack: string) => parseStack(stack).map((f) => f.file);

  it('stripQuery cuts at the first ? or #, whichever comes first, and keeps scheme, host and path', () => {
    expect(stripQuery('capacitor://localhost/assets/app.js?v=123')).toBe('capacitor://localhost/assets/app.js');
    expect(stripQuery('https://localhost/assets/app.js#hash')).toBe('https://localhost/assets/app.js');
    expect(stripQuery('http://192.168.1.5:5173/src/a.ts?t=1700000000#frag')).toBe('http://192.168.1.5:5173/src/a.ts');
    expect(stripQuery('https://localhost/a.js#x?y=1')).toBe('https://localhost/a.js');
    expect(stripQuery('https://localhost/a.js?x=1#y?z')).toBe('https://localhost/a.js');
    expect(stripQuery('https://localhost/a.js?')).toBe('https://localhost/a.js');
    expect(stripQuery('https://localhost/a.js#')).toBe('https://localhost/a.js');
    expect(stripQuery('https://localhost/a.js')).toBe('https://localhost/a.js');
    expect(stripQuery('?v=1')).toBe('');
    expect(stripQuery('')).toBe('');
  });
  it('keeps encoded characters: %3F and %23 are part of the path, not delimiters', () => {
    expect(stripQuery('https://localhost/a%3Fb%23c.js?token=%2Fsecret')).toBe('https://localhost/a%3Fb%23c.js');
    expect(stripQuery('https://localhost/caf%C3%A9/\u00fc.js?x=%C3%A9')).toBe('https://localhost/caf%C3%A9/\u00fc.js');
    expect(stripQuery('https://localhost/a%3Fb.js')).toBe('https://localhost/a%3Fb.js');
  });
  it('blob: and data: URLs follow the same rule: cut at the first ? or #, nothing kept after it', () => {
    expect(stripQuery('blob:https://localhost/5f2c1d9e-1b2a-4c3d-8e9f-0a1b2c3d4e5f')).toBe('blob:https://localhost/5f2c1d9e-1b2a-4c3d-8e9f-0a1b2c3d4e5f');
    expect(stripQuery('blob:https://localhost/5f2c1d9e#frag')).toBe('blob:https://localhost/5f2c1d9e');
    expect(stripQuery('data:text/javascript;base64,AAAA')).toBe('data:text/javascript;base64,AAAA');
    expect(stripQuery('data:text/javascript,alert(1)//?secret#x')).toBe('data:text/javascript,alert(1)//');
  });
  it('leaves anonymous and native frames alone', () => {
    expect(stripQuery('<anonymous>')).toBe('<anonymous>');
    expect(stripQuery('[native code]')).toBe('[native code]');
    expect(fileOf('E\n    at f (<anonymous>:1:2)\n    at g (native)\n    at <anonymous>:3:4')).toEqual(['<anonymous>', '<anonymous>']);
    expect(fileOf('f@<anonymous>:1:2\ng@https://localhost/a.js?v=1:3:4')).toEqual(['<anonymous>', 'https://localhost/a.js']);
  });
  it('removes the query of a V8 eval frame together with its tail, never keeping any of the query', () => {
    expect(fileOf('E\n    at eval (eval at run (https://localhost/a.js?sig=SECRET:1:1), <anonymous>:1:1)')).toEqual(['eval at run (https://localhost/a.js']);
  });
  it('an @ in the query or path of a JavaScriptCore frame with no function does not split off a function (#188)', () => {
    expect(parseStack('https://h/a.js?u=a@b:1:2')).toEqual([{ function: '', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('capacitor://localhost/a.js?u=a@b:1:2')).toEqual([{ function: '', file: 'capacitor://localhost/a.js', line: 1, column: 2 }]);
    expect(parseStack('https://h/a.js?u=a@b@c:1:2')[0]?.file).toBe('https://h/a.js');
    expect(parseStack('http://localhost:5173/@vite/client:1:2')).toEqual([{ function: '', file: 'http://localhost:5173/@vite/client', line: 1, column: 2 }]);
    expect(fileOf('f@https://h/c.js?u=a@b:5:6\ng@https://h/d.js?u=x:7:8')).toEqual(['https://h/c.js', 'https://h/d.js']);
  });
  it('a frame with no function keeps its whole location when it has userinfo or a scoped package path', () => {
    expect(parseStack('https://u:p@h/a.js:1:2')).toEqual([{ function: '', file: 'https://u:p@h/a.js', line: 1, column: 2 }]);
    expect(parseStack('webpack-internal:///./src/@scope/a.js:1:2')).toEqual([{ function: '', file: 'webpack-internal:///./src/@scope/a.js', line: 1, column: 2 }]);
  });
  it('with a function the first @ still splits, and a function name with a ? is still a function', () => {
    expect(parseStack('f@https://h/c.js?u=a@b:5:6')).toEqual([{ function: 'f', file: 'https://h/c.js', line: 5, column: 6 }]);
    // (a computed method name such as `obj['Foo?.bar']`)
    expect(parseStack('Foo?.bar@https://h/a.js:1:2')).toEqual([{ function: 'Foo?.bar', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('a/b<@https://h/e.js:1:1')).toEqual([{ function: 'a/b<', file: 'https://h/e.js', line: 1, column: 1 }]);
    expect(parseStack('f@x.js:1:2')).toEqual([{ function: 'f', file: 'x.js', line: 1, column: 2 }]);
  });
  it('an empty function, async*, a fragment with @ and a /< marker', () => {
    expect(parseStack('@https://h/a.js?u=a@b:1:2')).toEqual([{ function: '', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('async*@https://h/a.js:1:2')).toEqual([{ function: 'async*', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('https://h/a.js#x@y:1:2')).toEqual([{ function: '', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('/<@https://h/a.js:1:2')).toEqual([{ function: '/<', file: 'https://h/a.js', line: 1, column: 2 }]);
  });
  it('a SpiderMonkey eval frame with an @ in the outer query is cut at the query', () => {
    expect(parseStack('@https://h/a.js?x=a@b line 2 > eval:1:2')).toEqual([{ function: '', file: 'https://h/a.js', line: 1, column: 2 }]);
  });
  it('a frame whose query holds an @ gets the signature of the same file without it', () => {
    const sig = (stack: string) => buildDocument(errorWith('E', 'm', stack), true).signature;
    expect(sig('https://h/a.js?u=a@b:1:2')).toBe(sig('https://h/a.js:1:2'));
  });
  it('documented limits: an @ in a relative file name, a URL without //, an indented line or an opaque blob URL is read with the text before it as the function', () => {
    expect(parseStack('a.js?u=a@b:1:2')).toEqual([{ function: 'a.js?u=a', file: 'b', line: 1, column: 2 }]);
    expect(parseStack('a.js#x@y:1:2')).toEqual([{ function: 'a.js#x', file: 'y', line: 1, column: 2 }]);
    expect(parseStack('data:text/javascript,x@y:1:2')).toEqual([{ function: 'data:text/javascript,x', file: 'y', line: 1, column: 2 }]);
    expect(parseStack('\ufeffhttps://h/a.js?u=a@b:1:2')).toEqual([{ function: '\ufeffhttps://h/a.js?u=a', file: 'b', line: 1, column: 2 }]);
    expect(parseStack('javascript:void(0)?x=a@b:1:2')).toEqual([{ function: 'javascript:void(0)?x=a', file: 'b', line: 1, column: 2 }]);
    expect(parseStack('about:srcdoc?x=a@b:1:2')).toEqual([{ function: 'about:srcdoc?x=a', file: 'b', line: 1, column: 2 }]);
    expect(parseStack('blob:null/uuid?u=a@b:1:2')).toEqual([{ function: 'blob:null/uuid?u=a', file: 'b', line: 1, column: 2 }]);
    expect(parseStack('  https://h/a.js?u=a@b:1:2')).toEqual([{ function: '  https://h/a.js?u=a', file: 'b', line: 1, column: 2 }]);
  });
  it('a blob: URL with an @ in its query or fragment is a location, whatever the case of the scheme', () => {
    expect(parseStack('BLOB:HTTPS://h/a.js?u=a@b:1:2')[0]?.file).toBe('BLOB:HTTPS://h/a.js');
    expect(parseStack('blob:https://h/uuid?u=a@b:1:2')[0]).toEqual({ function: '', file: 'blob:https://h/uuid', line: 1, column: 2 });
    expect(parseStack('blob:https://h/uuid#a@b:1:2')[0]?.file).toBe('blob:https://h/uuid');
  });
  it('a no-function frame between frames that have functions keeps its own location', () => {
    expect(parseStack('a@https://h/a.js:1:2\nhttps://h/b.js?u=x@y:3:4\nc@https://h/c.js:5:6').map((f) => [f.function, f.file])).toEqual([
      ['a', 'https://h/a.js'], ['', 'https://h/b.js'], ['c', 'https://h/c.js'],
    ]);
  });
  it('a no-function frame with trailing whitespace, and a //< name that is not a location', () => {
    expect(parseStack('https://h/a.js?u=a@b:1:2 \t')).toEqual([{ function: '', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('/</<@https://h/a.js:1:2')).toEqual([{ function: '/</<', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('//<@https://h/a.js:1:2')).toEqual([{ function: '//<', file: 'https://h/a.js', line: 1, column: 2 }]);
  });
  it('a function named after a path-like object key keeps its function (JavaScriptCore names `{ \'/home\': () => {} }` that way)', () => {
    expect(parseStack('/home@capacitor://localhost/assets/index-abc.js:1:50')).toEqual([{ function: '/home', file: 'capacitor://localhost/assets/index-abc.js', line: 1, column: 50 }]);
    expect(parseStack('/api/:id@https://h/a.js:1:2')[0]).toEqual({ function: '/api/:id', file: 'https://h/a.js', line: 1, column: 2 });
    expect(parseStack('https://api/x@https://h/a.js:1:2')[0]).toEqual({ function: 'https://api/x', file: 'https://h/a.js', line: 1, column: 2 });
    expect(parseStack('/users/@me@capacitor://localhost/a.js:1:2')[0]).toEqual({ function: '/users/@me', file: 'capacitor://localhost/a.js', line: 1, column: 2 });
    expect(parseStack('/@:user@capacitor://localhost/a.js:1:2')[0]).toEqual({ function: '/@:user', file: 'capacitor://localhost/a.js', line: 1, column: 2 });
    expect(parseStack('a?b#c@d@capacitor://localhost/a.js:1:2')[0]).toEqual({ function: 'a?b#c@d', file: 'capacitor://localhost/a.js', line: 1, column: 2 });
    expect(parseStack('@media@capacitor://localhost/a.js:1:2')[0]).toEqual({ function: '@media', file: 'capacitor://localhost/a.js', line: 1, column: 2 });
    expect(parseStack('user@host@capacitor://localhost/a.js:1:2')[0]).toEqual({ function: 'user@host', file: 'capacitor://localhost/a.js', line: 1, column: 2 });
    expect(parseStack('/@capacitor://localhost/a.js:1:2')[0]).toEqual({ function: '/', file: 'capacitor://localhost/a.js', line: 1, column: 2 });
    expect(parseStack('https://h/a.js#x@/y:1:2')[0]).toEqual({ function: '', file: 'https://h/a.js', line: 1, column: 2 });
    expect(parseStack('https://h/a.js?token=SECRET&n=a@/b:1:2')[0]).toEqual({ function: '', file: 'https://h/a.js', line: 1, column: 2 });
    expect(parseStack('//cdn@https://h/a.js:1:2')[0]).toEqual({ function: '//cdn', file: 'https://h/a.js', line: 1, column: 2 });
    expect(parseStack('/users/:id?@capacitor://localhost/a.js:1:51')[0]).toEqual({ function: '/users/:id?', file: 'capacitor://localhost/a.js', line: 1, column: 51 });
    expect(parseStack('/s#t@capacitor://localhost/a.js:1:2')[0]).toEqual({ function: '/s#t', file: 'capacitor://localhost/a.js', line: 1, column: 2 });
    expect(parseStack('https://api/x?y@https://h/a.js:1:2')[0]).toEqual({ function: 'https://api/x?y', file: 'https://h/a.js', line: 1, column: 2 });
  });
  it('a no-function frame with an @/ in its path is one file; documented limit: an @scheme:// in its query splits there', () => {
    expect(parseStack('http://h/@/x.js:1:2')).toEqual([{ function: '', file: 'http://h/@/x.js', line: 1, column: 2 }]);
    expect(parseStack('https://h/a.js#x@https://y:1:2')).toEqual([{ function: 'https://h/a.js#x', file: 'https://y', line: 1, column: 2 }]);
    expect(parseStack('https://h/a.js?r=a@https://x/y:1:2')).toEqual([{ function: 'https://h/a.js?r=a', file: 'https://x/y', line: 1, column: 2 }]);
    expect(parseStack('https://api/x@/assets/a.js:1:2')).toEqual([{ function: '', file: 'https://api/x@/assets/a.js', line: 1, column: 2 }]);
  });
  it('documented limit: a path-only file with an @ and no function is cut at the first @', () => {
    expect(parseStack('/a.js?u=a@b:1:2')).toEqual([{ function: '/a.js?u=a', file: 'b', line: 1, column: 2 }]);
    expect(parseStack('/@fs/x/a.js:1:2')).toEqual([{ function: '/', file: 'fs/x/a.js', line: 1, column: 2 }]);
  });
  it('a path-like name before a relative or path-only file, and a name that holds @/ before a scheme:// file', () => {
    expect(parseStack('/home@x.js:1:2')).toEqual([{ function: '/home', file: 'x.js', line: 1, column: 2 }]);
    expect(parseStack('/users/:id?@/assets/a.js:1:2')).toEqual([{ function: '/users/:id?', file: '/assets/a.js', line: 1, column: 2 }]);
    expect(parseStack('foo@/bar@capacitor://localhost/a.js:1:2')).toEqual([{ function: 'foo@/bar', file: 'capacitor://localhost/a.js', line: 1, column: 2 }]);
  });
  it('a name that holds @ before a blob: or upper-case scheme file, and a query or fragment with @scheme:// after the first @ stays in the file', () => {
    expect(parseStack('x@y@blob:https://h/uuid:1:2')).toEqual([{ function: 'x@y', file: 'blob:https://h/uuid', line: 1, column: 2 }]);
    expect(parseStack('x@y@CAPACITOR://localhost/a.js:1:2')).toEqual([{ function: 'x@y', file: 'CAPACITOR://localhost/a.js', line: 1, column: 2 }]);
    expect(parseStack('f@about:blank?x@https://y:1:2')).toEqual([{ function: 'f', file: 'about:blank', line: 1, column: 2 }]);
    expect(parseStack('f@data:text/javascript,x?y@https://z:1:2')).toEqual([{ function: 'f', file: 'data:text/javascript,x', line: 1, column: 2 }]);
    expect(parseStack('f@about:srcdoc?x=a@/b:1:2')[0]).toEqual({ function: 'f', file: 'about:srcdoc', line: 1, column: 2 });
    expect(parseStack('f@about:blank?r=x@https://y:1:2')).toEqual([{ function: 'f', file: 'about:blank', line: 1, column: 2 }]);
    expect(parseStack('f@https://h/a.js?r=x@https://y:1:2')).toEqual([{ function: 'f', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('https://u:p@h/a.js?r=x@https://y:1:2')).toEqual([{ function: '', file: 'https://u:p@h/a.js', line: 1, column: 2 }]);
  });
  it('documented limit: a URL-like function name that holds an @ and then a ? is read as a frame with no function; a query on the file of a name with @ is stripped', () => {
    expect(parseStack('https://a/x@y?z@capacitor://localhost/a.js:1:2')).toEqual([{ function: '', file: 'https://a/x@y', line: 1, column: 2 }]);
    expect(parseStack('/users/@me@capacitor://localhost/a.js?v=1&u=a@b:1:2')).toEqual([{ function: '/users/@me', file: 'capacitor://localhost/a.js', line: 1, column: 2 }]);
  });
  it('a function name that holds an @ and then a ? or # keeps its function before a scheme:// file; documented limit: when it then starts with a scheme:', () => {
    expect(parseStack('a@b?c@capacitor://localhost/a.js:1:2')).toEqual([{ function: 'a@b?c', file: 'capacitor://localhost/a.js', line: 1, column: 2 }]);
    expect(parseStack('/u/@me?tab@capacitor://localhost/a.js:1:2')).toEqual([{ function: '/u/@me?tab', file: 'capacitor://localhost/a.js', line: 1, column: 2 }]);
    expect(parseStack('@/foo?bar@capacitor://localhost/a.js:1:2')).toEqual([{ function: '@/foo?bar', file: 'capacitor://localhost/a.js', line: 1, column: 2 }]);
    expect(parseStack('f@/a.js?r=x@https://y:1:2')).toEqual([{ function: 'f@/a.js?r=x', file: 'https://y', line: 1, column: 2 }]);
    expect(parseStack('f@about:blank#x@https://y:1:2')).toEqual([{ function: 'f', file: 'about:blank', line: 1, column: 2 }]);
    expect(parseStack('a@/</b@/c.js:1:2')).toEqual([{ function: 'a@/</b', file: '/c.js', line: 1, column: 2 }]);
    expect(parseStack('f@./@/x.js:1:2')).toEqual([{ function: 'f@./', file: '/x.js', line: 1, column: 2 }]);
    expect(parseStack('f@javascript:foo@https://y:1:2')).toEqual([{ function: 'f@javascript:foo', file: 'https://y', line: 1, column: 2 }]);
    expect(parseStack('https://a/x@y#z@capacitor://localhost/a.js:1:2')).toEqual([{ function: '', file: 'https://a/x@y', line: 1, column: 2 }]);
    expect(parseStack('f@data:text/javascript,foo@https://x:1:2')).toEqual([{ function: 'f@data:text/javascript,foo', file: 'https://x', line: 1, column: 2 }]);
    expect(parseStack('f@a.js?u=x@https://y:1:2')).toEqual([{ function: 'f@a.js?u=x', file: 'https://y', line: 1, column: 2 }]);
    expect(parseStack('x@y@/a.js?q=1@https://z:1:2')).toEqual([{ function: 'x@y@/a.js?q=1', file: 'https://z', line: 1, column: 2 }]);
    expect(parseStack('a@b:c?d@capacitor://localhost/a.js:1:2')).toEqual([{ function: 'a', file: 'b:c', line: 1, column: 2 }]);
  });
  it('documented limit: a function name that holds @scheme:// is cut inside the name', () => {
    expect(parseStack('a@https://x@capacitor://localhost/a.js:1:2')).toEqual([{ function: 'a', file: 'https://x@capacitor://localhost/a.js', line: 1, column: 2 }]);
  });
  it('V8 lines never take the JavaScriptCore path', () => {
    expect(parseStack('E\n    at https://h/a.js?u=a@b:1:2')).toEqual([{ function: '', file: 'https://h/a.js', line: 1, column: 2 }]);
  });
  it('file: locations, SpiderMonkey nested names and userinfo with a function', () => {
    expect(parseStack('Ab+c.d-e://h/a.js?u=a@b:1:2')[0]?.file).toBe('Ab+c.d-e://h/a.js');
    expect(parseStack('file:///var/app/a.js?u=a@b:1:2')).toEqual([{ function: '', file: 'file:///var/app/a.js', line: 1, column: 2 }]);
    expect(parseStack('ionic://localhost/a.js?u=a@b:1:2\r\nf@ionic://localhost/b.js?u=c@d:3:4\r\n')).toEqual([
      { function: '', file: 'ionic://localhost/a.js', line: 1, column: 2 },
      { function: 'f', file: 'ionic://localhost/b.js', line: 3, column: 4 },
    ]);
    expect(parseStack('foo/<@https://h/a.js?u=a@b:1:2')).toEqual([{ function: 'foo/<', file: 'https://h/a.js', line: 1, column: 2 }]);
    expect(parseStack('global code@https://u:p@h/a.js:1:2')).toEqual([{ function: 'global code', file: 'https://u:p@h/a.js', line: 1, column: 2 }]);
  });
  it('a function and a file are each cut at 512 characters when the frame is cut at a later @', () => {
    const [frame] = parseStack(`${'k'.repeat(600)}@x@capacitor://localhost/${'a'.repeat(600)}.js:1:2`);
    expect(frame?.function).toHaveLength(512);
    expect(frame?.file).toHaveLength(512);
  });
  it('a no-function frame is cut at 512 characters', () => {
    expect(parseStack(`https://h/${'a'.repeat(600)}@b:1:2`)[0]?.file).toHaveLength(512);
  });
  it('parseStack handles ?v=123, #hash and both together in V8 and JavaScriptCore stacks', () => {
    expect(fileOf('E\n    at a (https://localhost/assets/app.js?v=123:10:5)\n    at b (capacitor://localhost/assets/app.js#hash:1:2)\n    at c (http://localhost:5173/src/m.ts?t=9#x:3:4)')).toEqual([
      'https://localhost/assets/app.js', 'capacitor://localhost/assets/app.js', 'http://localhost:5173/src/m.ts',
    ]);
    expect(fileOf('a@capacitor://localhost/assets/app.js?v=123:10:5\nb@https://localhost/x.js#h:1:2\nhttps://localhost/y.js?q=1#h:3:3')).toEqual([
      'capacitor://localhost/assets/app.js', 'https://localhost/x.js', 'https://localhost/y.js',
    ]);
    // line and column are untouched
    expect(parseStack('E\n    at a (https://localhost/a.js?v=1:10:5)')).toEqual([{ function: 'a', file: 'https://localhost/a.js', line: 10, column: 5 }]);
  });
  it('a document carries no query or fragment in any frame file, cause included, and keeps the signature of the plain file', () => {
    const d = buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/assets/app.js?v=123#h:1:5)', errorWith('C', 'c', 'C\n    at b (capacitor://localhost/x.js?sig=SECRET:2:2)')), true);
    expect(d.frames[0]?.file).toBe('https://localhost/assets/app.js');
    expect(d.cause?.frames[0]?.file).toBe('capacitor://localhost/x.js');
    const plain = buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/assets/app.js:1:5)', errorWith('C', 'c', 'C\n    at b (capacitor://localhost/x.js:2:2)')), true);
    expect(d.signature).toBe(plain.signature);
  });
  it('never puts a query token into the payload text, also when the file name is cut at 512 characters', () => {
    const long = `https://localhost/${'p'.repeat(100)}.js?token=SECRET${'x'.repeat(600)}`;
    const text = buildPayload(errorWith('E', 'm', `E\n    at a (${long}:1:5)\n    at b (https://localhost/b.js#SECRET2:1:1)`), true).document;
    expect(text).not.toContain('SECRET');
    expect(JSON.parse(text).frames[0].file).toBe(`https://localhost/${'p'.repeat(100)}.js`);
  });
  it('debug ids: each frame keeps its exact id; debug_ids is keyed by the sent name, the first id read wins a collision', () => {
    registry._bugseeDebugIds = {
      'Error\n    at x (https://localhost/assets/app.js?v=1:1:1)': 'id-v1',
      'Error\n    at x (https://localhost/assets/app.js?v=2:1:1)': 'id-v2',
    };
    const d = buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/assets/app.js?v=2:1:5)\n    at b (https://localhost/assets/app.js?v=1:2:5)'), true);
    expect(d.frames.map((f) => [f.file, f.debug_id])).toEqual([['https://localhost/assets/app.js', 'id-v2'], ['https://localhost/assets/app.js', 'id-v1']]);
    expect(d.debug_ids).toEqual({ 'https://localhost/assets/app.js': 'id-v2' });
    // every key of debug_ids names a frame file as sent
    for (const key of Object.keys(d.debug_ids ?? {})) expect(d.frames.some((f) => f.file === key)).toBe(true);
  });
  it('debug ids: a registration key with a fragment or query still matches, and its file is not sent anywhere', () => {
    registry._bugseeDebugIds = { 'Error\n    at x (capacitor://localhost/a.js?sig=SECRET#h:1:1)': 'id-a' };
    const text = buildPayload(errorWith('E', 'm', 'E\n    at a (capacitor://localhost/a.js:1:5)'), true).document;
    expect(JSON.parse(text).debug_ids).toEqual({ 'capacitor://localhost/a.js': 'id-a' });
    expect(text).not.toContain('SECRET');
  });
  it('a frame whose file is only a query becomes an empty file name', () => {
    expect(fileOf('E\n    at a (?v=1:1:2)')).toEqual(['']);
  });
  it('the stable signature is unchanged by the stripping', () => {
    expect(stableFile('https://localhost/assets/app.js?v=3#x')).toBe('/assets/app.js');
    expect(buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/a.js?v=1:1:5)'), true).signature)
      .toBe(buildDocument(errorWith('E', 'm', 'E\n    at a (capacitor://other/a.js#h:1:5)'), true).signature);
  });
});

describe('debug ids', () => {
  const registry = (globalThis as { _bugseeDebugIds?: unknown });
  afterEach(() => {
    delete registry._bugseeDebugIds;
  });
  it('adds the id of each frame file named by globalThis._bugseeDebugIds, and lists only those files', () => {
    registry._bugseeDebugIds = {
      'Error\n    at foo (https://localhost/assets/index-DxK3a9Zq.js:1:1)': 'id-main',
      'Error\n    at bar (https://localhost/assets/other.js?x=1:1:1)': 'id-other',
      'Error\n    at baz (https://localhost/assets/unused.js:1:1)': 'id-unused',
      'not a stack': 'id-bad',
    };
    const e = errorWith('E', 'm', 'E\n    at a (https://localhost/assets/index-DxK3a9Zq.js:1:5)\n    at b (https://localhost/assets/other.js?x=2:3:4)\n    at c (https://localhost/x.js:1:1)', errorWith('C', 'c', 'C\n    at d (https://localhost/assets/index-DxK3a9Zq.js:9:9)'));
    const d = buildDocument(e, true);
    expect(d.frames.map((f) => f.debug_id)).toEqual(['id-main', 'id-other', undefined]);
    expect(d.cause?.frames[0]?.debug_id).toBe('id-main');
    expect(d.debug_ids).toEqual({ 'https://localhost/assets/index-DxK3a9Zq.js': 'id-main', 'https://localhost/assets/other.js': 'id-other' });
  });
  it('finds the id of a file registered after the first sixty-four registrations', () => {
    const reg: Record<string, string> = {};
    for (let i = 0; i < 100; i++) reg[`Error\n    at x (https://localhost/assets/chunk${i}.js:1:1)`] = `id-${i}`;
    registry._bugseeDebugIds = reg;
    const d = buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/assets/chunk97.js:1:5)'), true);
    expect(d.frames[0]?.debug_id).toBe('id-97');
    expect(d.debug_ids).toEqual({ 'https://localhost/assets/chunk97.js': 'id-97' });
  });
  it('keeps a frame file named __proto__ (or toJSON) in debug_ids as an ordinary key', () => {
    registry._bugseeDebugIds = { 'Error\n    at x (__proto__:1:1)': 'id-proto', 'Error\n    at x (toJSON:2:2)': 'id-json' };
    const payload = buildPayload(errorWith('E', 'm', 'E\n    at a (__proto__:1:5)\n    at b (toJSON:2:3)'), true);
    const parsed = JSON.parse(payload.document);
    expect(Object.keys(parsed.debug_ids).sort()).toEqual(['__proto__', 'toJSON']);
    expect(Object.getOwnPropertyDescriptor(parsed.debug_ids, '__proto__')?.value).toBe('id-proto');
    expect(parsed.debug_ids.toJSON).toBe('id-json');
    expect(parsed.frames.map((f: { debug_id?: string }) => f.debug_id)).toEqual(['id-proto', 'id-json']);
  });
  it('reads a registration made from JavaScriptCore stacks, and frames written that way', () => {
    registry._bugseeDebugIds = { 'a@capacitor://localhost/assets/index-DxK3a9Zq.js:1:1': 'id-ios' };
    const d = buildDocument(errorWith('E', 'm', 'handleClick@capacitor://localhost/assets/index-DxK3a9Zq.js:1:2345\nglobal code@capacitor://localhost/assets/index-DxK3a9Zq.js:1:9000'), true);
    expect(d.frames.map((f) => f.debug_id)).toEqual(['id-ios', 'id-ios']);
    expect(d.debug_ids).toEqual({ 'capacitor://localhost/assets/index-DxK3a9Zq.js': 'id-ios' });
  });
  it('prefers the registration of the exact file, query included, and falls back to the first one for the same path', () => {
    registry._bugseeDebugIds = {
      'Error\n    at x (https://localhost/assets/app.js?v=1:1:1)': 'id-v1',
      'Error\n    at x (https://localhost/assets/app.js?v=2:1:1)': 'id-v2',
    };
    const at = (q: string) => `E\n    at a (https://localhost/assets/app.js${q}:1:5)`;
    const d2 = buildDocument(errorWith('E', 'm', at('?v=2')), true);
    expect(d2.frames[0]?.debug_id).toBe('id-v2');
    expect(d2.debug_ids).toEqual({ 'https://localhost/assets/app.js': 'id-v2' });
    expect(d2.frames[0]?.file).toBe('https://localhost/assets/app.js');
    expect(buildDocument(errorWith('E', 'm', at('?v=1')), true).frames[0]?.debug_id).toBe('id-v1');
    // no registration for this query: the first one for the path
    expect(buildDocument(errorWith('E', 'm', at('?v=3')), true).frames[0]?.debug_id).toBe('id-v1');
    expect(buildDocument(errorWith('E', 'm', at('')), true).frames[0]?.debug_id).toBe('id-v1');
  });
  it('two files that differ only by a query: one debug_ids key (the first in frame order), each frame keeps its own id', () => {
    registry._bugseeDebugIds = {
      'Error\n    at x (https://localhost/assets/app.js?v=1:1:1)': 'id-v1',
      'Error\n    at x (https://localhost/assets/app.js?v=2:1:1)': 'id-v2',
    };
    const d = buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/assets/app.js?v=2:1:5)\n    at b (https://localhost/assets/app.js?v=1:2:5)'), true);
    expect(d.frames.map((f) => f.debug_id)).toEqual(['id-v2', 'id-v1']);
    expect(d.debug_ids).toEqual({ 'https://localhost/assets/app.js': 'id-v2' });
  });
  it('a registration whose top JavaScriptCore frame has no function and an @ in its URL matches a frame of the same file', () => {
    registry._bugseeDebugIds = { 'https://localhost/a.js?u=a@b:1:1\nf@https://localhost/z.js:2:2': 'id-at' };
    const d = buildDocument(errorWith('E', 'm', 'g@https://localhost/a.js?u=c@d:3:4'), true);
    expect(d.frames[0]?.debug_id).toBe('id-at');
    expect(d.debug_ids).toEqual({ 'https://localhost/a.js': 'id-at' });
  });
  it('a no-function frame with an @ in its query takes the id of its exact file before the one of another query', () => {
    registry._bugseeDebugIds = {
      'Error\n    at x (https://localhost/a.js?v=2:1:1)': 'id-v2',
      'https://localhost/a.js?u=a@b:1:1': 'id-at',
    };
    const d = buildDocument(errorWith('E', 'm', 'g@https://localhost/z.js:9:9\nhttps://localhost/a.js?u=a@b:3:4'), true);
    expect(d.frames[1]?.debug_id).toBe('id-at');
  });
  it('matches a registration without a query to frames that carry one, and the other way round', () => {
    registry._bugseeDebugIds = { 'Error\n    at x (https://localhost/a.js:1:1)': 'id-plain', 'Error\n    at x (https://localhost/b.js?t=9:1:1)': 'id-b' };
    const d = buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/a.js?t=1:1:5)\n    at b (https://localhost/b.js:2:2)\n    at c (https://localhost/b.js#frag:2:2)'), true);
    expect(d.frames.map((f) => f.debug_id)).toEqual(['id-plain', 'id-b', 'id-b']);
  });
  it('does not stop at the first registration of a path while a frame names another query of it', () => {
    const reg: Record<string, string> = { 'Error\n    at x (https://localhost/a.js?v=1:1:1)': 'id-1' };
    for (let i = 0; i < 50; i++) reg[`Error\n    at x (https://localhost/o${i}.js:1:1)`] = `id-o${i}`;
    reg['Error\n    at x (https://localhost/a.js?v=2:1:1)'] = 'id-2';
    registry._bugseeDebugIds = reg;
    expect(buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/a.js?v=2:1:5)\n    at b (https://localhost/o3.js:1:5)'), true).frames.map((f) => f.debug_id)).toEqual(['id-2', 'id-o3']);
  });
  it('reads the registration afresh on every document: later registrations, changed ids and a replaced registry are seen', () => {
    const reg: Record<string, string> = { 'Error\n    at x (https://localhost/a.js:1:1)': 'id-a' };
    registry._bugseeDebugIds = reg;
    const e = () => errorWith('E', 'm', 'E\n    at a (https://localhost/a.js:1:5)\n    at b (https://localhost/lazy.js:1:5)');
    expect(buildDocument(e(), true).frames.map((f) => f.debug_id)).toEqual(['id-a', undefined]);
    reg['Error\n    at x (https://localhost/lazy.js:1:1)'] = 'id-lazy';
    reg['Error\n    at x (https://localhost/a.js:1:1)'] = 'id-a2';
    expect(buildDocument(e(), true).frames.map((f) => f.debug_id)).toEqual(['id-a2', 'id-lazy']);
    delete reg['Error\n    at x (https://localhost/a.js:1:1)'];
    expect(buildDocument(e(), true).frames.map((f) => f.debug_id)).toEqual([undefined, 'id-lazy']);
    registry._bugseeDebugIds = { 'Error\n    at x (https://localhost/a.js:1:1)': 'id-new' };
    expect(buildDocument(e(), true).frames.map((f) => f.debug_id)).toEqual(['id-new', undefined]);
  });
  it('keeps working past the bound of the parsed-registration cache', () => {
    const reg: Record<string, string> = {};
    for (let i = 0; i < 6000; i++) reg[`Error\n    at x (https://localhost/c${i}.js:1:1)`] = `id-${i}`;
    registry._bugseeDebugIds = reg;
    for (let round = 0; round < 3; round++) {
      const d = buildDocument(errorWith('E', 'm', 'E\n    at a (https://localhost/c5.js:1:5)\n    at b (https://localhost/c4000.js:1:5)\n    at c (https://localhost/c5990.js:1:5)'), true);
      // the first 4096 registrations are examined, as before
      expect(d.frames.map((f) => f.debug_id)).toEqual(['id-5', 'id-4000', undefined]);
    }
  });
  it('is absent without the registration, and a hostile or malformed registration is ignored', () => {
    const e = errorWith('E', 'm', 'E\n    at a (https://localhost/a.js:1:1)');
    expect(buildDocument(e, true).debug_ids).toBeUndefined();
    for (const bad of [null, 5, 'x', [], { 'E\n    at a (https://localhost/a.js:1:1)': 7 }, { 'E\n    at a (https://localhost/a.js:1:1)': '' }]) {
      registry._bugseeDebugIds = bad;
      expect(buildDocument(e, true).debug_ids).toBeUndefined();
    }
    Object.defineProperty(globalThis, '_bugseeDebugIds', { configurable: true, get: () => { throw new Error('secret'); } });
    expect(buildDocument(e, true).debug_ids).toBeUndefined();
    delete registry._bugseeDebugIds;
  });
});

describe('buildPayload', () => {
  it('carries the document as JSON text', () => {
    const p = buildPayload(errorWith('TypeError', 'x', STACK_A), true);
    expect(JSON.parse(p.document)).toEqual(buildDocument(errorWith('TypeError', 'x', STACK_A), true));
  });
  it('carries domain and skipFrames only when valid', () => {
    expect(buildPayload(new Error('a'), true, { domain: 'checkout', skipFrames: 2 })).toMatchObject({ domain: 'checkout', skipFrames: 2 });
    const p = buildPayload(new Error('a'), true, { domain: '', skipFrames: -1 });
    expect(p.domain).toBeUndefined();
    expect(p.skipFrames).toBeUndefined();
  });
  it('sends a skipFrames beyond both SDKs bridges as the same bounded value, without changing the signature', () => {
    const a = errorWith('E', 'm', 'E\n    at wrapper (a.js:1:1)\n    at real (a.js:5:5)');
    for (const huge of [1e9, 2 ** 31, 2 ** 40, Number.MAX_SAFE_INTEGER]) {
      const p = buildPayload(a, true, { skipFrames: huge });
      expect(p.skipFrames).toBe(999_999_999);
      expect(JSON.parse(p.document).signature).toBe(buildDocument(a, true, 0).signature);
    }
    expect(buildPayload(a, true, { skipFrames: 999_999_999 }).skipFrames).toBe(999_999_999);
    expect(buildPayload(a, true, { skipFrames: 1 }).skipFrames).toBe(1);
  });
});

const TOKEN = '00000000-0000-4000-8000-000000000000';
function setup(platform = 'android') {
  const mock = new MockBridge();
  const bugsee = createBugsee({ bridge: mock.bridge, platform, window: { devicePixelRatio: 1, visualViewport: { scale: 1 } } });
  return { mock, bugsee };
}
const payload = (mock: MockBridge, method: string) => JSON.parse((mock.named(method)[0]!.args as { json: string }).json);
const documentOf = (mock: MockBridge, method: string) => JSON.parse(payload(mock, method).document);

describe('Bugsee.logException and logUnhandledException', () => {
  it('sends the payload as JSON text', async () => {
    const { mock, bugsee } = setup();
    const e = new Error('bad');
    e.stack = V8;
    await bugsee.logException(e, { domain: 'checkout' });
    expect(payload(mock, 'logException')).toMatchObject({ domain: 'checkout' });
    const d = documentOf(mock, 'logException');
    expect(d).toMatchObject({ name: 'Error', message: 'bad' });
    expect(d.frames[0]).toEqual({ function: 'render', file: 'https://app.example.test/assets/index.js', line: 10, column: 15 });
  });
  it('logUnhandledException files an error report (the bridge logException), never a crash report that would take the run\'s crash slot (#193, A55)', async () => {
    for (const platform of ['ios', 'android'] as const) {
      const { mock, bugsee } = setup(platform);
      await bugsee.logUnhandledException(new Error('x'));
      expect(mock.named('logException')).toHaveLength(1);
      expect(mock.named('logUnhandledException')).toHaveLength(0);
    }
  });
  it('every logUnhandledException call is its own report and none uses the crash method', async () => {
    const { mock, bugsee } = setup('ios');
    for (let i = 0; i < 10; i += 1) await bugsee.logUnhandledException(new Error(`u${i}`));
    expect(mock.named('logException')).toHaveLength(10);
    expect(mock.named('logUnhandledException')).toHaveLength(0);
  });
  it('the report of logUnhandledException carries the unhandled signature and takes no options', async () => {
    const { mock, bugsee } = setup();
    const e = errorWith('TypeError', 'x', STACK_A);
    await bugsee.logUnhandledException(e);
    const p = payload(mock, 'logException');
    expect(Object.keys(p).sort()).toEqual(['document']);
    expect(p.document).toBe(buildPayload(e, false).document);
    expect(p.document).not.toBe(buildPayload(e, true).document);
  });
  it('logUnhandledException rejects with its own code, also when the bridge rejects as logException, and names itself in the diagnostic', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', sink: (l: string) => lines.push(l), ready: () => Promise.resolve() });
    for (const reason of ['failed', 'stale', 'invalid', 'unavailable'] as const) {
      mock.rejects['logException'] = { code: `bugsee.logException.${reason}`, message: 'native text' };
      await expect(bugsee.logUnhandledException(new Error('a'))).rejects.toMatchObject({ code: `bugsee.logUnhandledException.${reason}` });
    }
    expect(lines).toEqual(['bugsee: logUnhandledException bugsee.logUnhandledException.failed', 'bugsee: logUnhandledException bugsee.logUnhandledException.stale', 'bugsee: logUnhandledException bugsee.logUnhandledException.invalid', 'bugsee: logUnhandledException bugsee.logUnhandledException.unavailable']);
    const web = setup('web');
    await web.bugsee.logUnhandledException(new Error('a'));
    expect(web.mock.calls).toHaveLength(0);
  });
  it('handled and unhandled calls of one error carry different signatures', async () => {
    const { mock, bugsee } = setup();
    const e = errorWith('TypeError', 'x', STACK_A);
    await bugsee.logException(e);
    await bugsee.logUnhandledException(e);
    const docs = mock.named('logException').map((c) => JSON.parse(JSON.parse((c.args as { json: string }).json).document));
    expect(docs).toHaveLength(2);
    expect(docs[0].signature).not.toBe(docs[1].signature);
  });
  it('a native failure rejects with a code only; a platform without a native SDK resolves', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['logException'] = { code: 'bugsee.logException.failed', message: 'native text' };
    await expect(bugsee.logException(new Error('a'))).rejects.toMatchObject({ code: 'bugsee.logException.failed' });
    const web = setup('web');
    await web.bugsee.logException(new Error('a'));
    expect(web.mock.calls).toHaveLength(0);
  });
  it('lone surrogates in the message never reach native as invalid JSON', async () => {
    const { mock, bugsee } = setup();
    await bugsee.logException(new Error('bad \ud800 text'));
    expect(() => documentOf(mock, 'logException')).not.toThrow();
    expect(JSON.stringify(payload(mock, 'logException'))).not.toContain('\\ud800');
  });
});

describe('Bugsee.testNativeCrash', () => {
  it('asks native to crash, and does nothing on a platform without a native SDK', async () => {
    const { mock, bugsee } = setup();
    await bugsee.testNativeCrash();
    expect(mock.named('testNativeCrash')).toHaveLength(1);
    const web = setup('web');
    await web.bugsee.testNativeCrash();
    expect(web.mock.calls).toHaveLength(0);
  });
});

describe('Bugsee.testJsCrash', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  /** Runs the scheduled task the way the page does: an uncaught throw becomes one window `error` event. */
  function rig(opts: { eventTarget?: boolean } = {}) {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const tasks: Array<() => void> = [];
    const bugsee = createBugsee({
      bridge: mock.bridge, platform: 'android', window: win, ...(opts.eventTarget === false ? {} : { eventTarget: win }), ready: () => Promise.resolve(),
      schedule: (task) => void tasks.push(task),
    });
    const runTasks = (): unknown[] => {
      const thrown: unknown[] = [];
      for (const task of tasks.splice(0)) {
        try {
          task();
        } catch (error) {
          thrown.push(error);
          win.fire('error', { error, message: String((error as Error).message) });
        }
      }
      return thrown;
    };
    return { mock, win, bugsee, tasks, runTasks };
  }

  it('returns at once and throws nothing to the caller; the error is thrown from a separate task', () => {
    const { bugsee, tasks, runTasks } = rig();
    expect(bugsee.testJsCrash()).toBeUndefined();
    expect(tasks).toHaveLength(1);
    const thrown = runTasks();
    expect(thrown).toHaveLength(1);
    expect(thrown[0]).toBeInstanceOf(Error);
    expect((thrown[0] as Error).message).toBe('Bugsee test JS crash');
  });
  it('after launch the global capture reports it exactly once, as an error report (not a crash) with frames', async () => {
    const { mock, bugsee, runTasks } = rig();
    await bugsee.launch(TOKEN);
    bugsee.testJsCrash();
    runTasks();
    await flush();
    const sent = mock.named('logException').map((c) => JSON.parse((JSON.parse((c.args as { json: string }).json) as { document: string }).document) as { name: string; message: string; frames: unknown[] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ name: 'Error', message: 'Bugsee test JS crash' });
    expect(sent[0]!.frames.length).toBeGreaterThan(0);
    expect(mock.named('logUnhandledException')).toHaveLength(0);
  });
  it('after setGlobalErrorsAsCrash(true) the same path files a crash report instead', async () => {
    const { mock, bugsee, runTasks } = rig();
    bugsee.setGlobalErrorsAsCrash(true);
    await bugsee.launch(TOKEN);
    bugsee.testJsCrash();
    runTasks();
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(1);
    expect(mock.named('logException')).toHaveLength(0);
  });
  it('two calls within the duplicate window are reported once', async () => {
    const { mock, bugsee, runTasks } = rig();
    await bugsee.launch(TOKEN);
    bugsee.testJsCrash();
    bugsee.testJsCrash();
    expect(runTasks()).toHaveLength(2);
    await flush();
    expect(mock.named('logException')).toHaveLength(1);
  });
  it('is thrown but not reported before launch, after stop, and when crash detection is off', async () => {
    const early = rig();
    early.bugsee.testJsCrash();
    expect(early.runTasks()).toHaveLength(1);
    await flush();
    expect(early.mock.named('logUnhandledException')).toHaveLength(0);
    expect(early.mock.named('logException')).toHaveLength(0);

    const off = rig();
    await off.bugsee.launch(TOKEN, { 'com.bugsee.option.detect.crash': false });
    off.bugsee.testJsCrash();
    expect(off.runTasks()).toHaveLength(1);
    await flush();
    expect(off.mock.named('logUnhandledException')).toHaveLength(0);
    expect(off.mock.named('logException')).toHaveLength(0);

    const stopped = rig();
    await stopped.bugsee.launch(TOKEN);
    await stopped.bugsee.stop();
    stopped.bugsee.testJsCrash();
    expect(stopped.runTasks()).toHaveLength(1);
    await flush();
    expect(stopped.mock.named('logUnhandledException')).toHaveLength(0);
    expect(stopped.mock.named('logException')).toHaveLength(0);
  });
  it('on a platform without a native SDK it still throws and never touches the bridge', () => {
    const mock = new MockBridge();
    const tasks: Array<() => void> = [];
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'web', schedule: (t) => void tasks.push(t) });
    bugsee.testJsCrash();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toThrow('Bugsee test JS crash');
    expect(mock.calls).toHaveLength(0);
  });
  it('by default the throw happens in a timer task, not synchronously', async () => {
    vi.useFakeTimers();
    try {
      const bugsee = createBugsee({ bridge: new MockBridge().bridge, platform: 'web' });
      expect(() => bugsee.testJsCrash()).not.toThrow();
      expect(() => vi.runAllTimers()).toThrow('Bugsee test JS crash');
    } finally {
      vi.useRealTimers();
    }
  });
});

class FakeWindow {
  handlers: Record<string, Array<(e: unknown) => void>> = {};
  devicePixelRatio = 1;
  visualViewport = { scale: 1 };
  addEventListener(type: string, fn: (e: unknown) => void): void { (this.handlers[type] ??= []).push(fn); }
  removeEventListener(type: string, fn: (e: unknown) => void): void { this.handlers[type] = (this.handlers[type] ?? []).filter((f) => f !== fn); }
  fire(type: string, event: unknown): void { for (const f of [...(this.handlers[type] ?? [])]) f(event); }
  count(): number { return Object.values(this.handlers).reduce((n, l) => n + l.length, 0); }
}

describe('query and fragment are stripped on every reporting path (#121)', () => {
  const STACK = 'E\n    at a (https://localhost/assets/app.js?v=123#h:1:5)';
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const files = (mock: MockBridge, method: string) =>
    mock.named(method).map((c) => (JSON.parse(JSON.parse((c.args as { json: string }).json).document) as { frames: Array<{ file: string }> }).frames.map((f) => f.file));
  it('logException, logUnhandledException, window errors and unhandled rejections', async () => {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', window: win, eventTarget: win, ready: () => Promise.resolve() });
    await bugsee.launch(TOKEN);
    await bugsee.logException(errorWith('E', 'handled', STACK));
    await bugsee.logUnhandledException(errorWith('E', 'unhandled', STACK));
    win.fire('error', { error: errorWith('E', 'window', STACK) });
    win.fire('unhandledrejection', { reason: errorWith('E', 'rejection', STACK) });
    await flush();
    expect(files(mock, 'logException')).toEqual([['https://localhost/assets/app.js'], ['https://localhost/assets/app.js'], ['https://localhost/assets/app.js'], ['https://localhost/assets/app.js']]);
    expect(mock.named('logUnhandledException')).toHaveLength(0);
    for (const c of [...mock.named('logException'), ...mock.named('logUnhandledException')]) expect((c.args as { json: string }).json).not.toContain('v=123');
  });
  it('the duplicate throttle compares the stripped name: errors that differ only by a query are one error', async () => {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', window: win, eventTarget: win, ready: () => Promise.resolve() });
    await bugsee.launch(TOKEN);
    win.fire('error', { error: errorWith('E', 'same', 'E\n    at a (https://localhost/app.js?v=1:1:5)') });
    win.fire('error', { error: errorWith('E', 'same', 'E\n    at a (https://localhost/app.js?v=2:1:5)') });
    await flush();
    expect(mock.named('logException')).toHaveLength(1);
  });
  it('the duplicate throttle also counts a no-function frame with an @ in its query as the same error', async () => {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', window: win, eventTarget: win, ready: () => Promise.resolve() });
    await bugsee.launch(TOKEN);
    win.fire('error', { error: errorWith('E', 'same', 'https://localhost/app.js?u=a@b:1:5') });
    win.fire('error', { error: errorWith('E', 'same', 'https://localhost/app.js:1:5') });
    await flush();
    expect(mock.named('logException')).toHaveLength(1);
  });
  it('a global crash capture sends the stripped name too', async () => {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, eventTarget: win, ready: () => Promise.resolve() });
    await bugsee.launch(TOKEN);
    bugsee.setGlobalErrorsAsCrash(true);
    win.fire('unhandledrejection', { reason: errorWith('E', 'x', 'E\n    at a (capacitor://localhost/m.js#only-a-fragment:1:1)') });
    await flush();
    expect(files(mock, 'logUnhandledException')).toEqual([['capacitor://localhost/m.js']]);
  });
});

describe('global error capture', () => {
  function withWindow() {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, eventTarget: win, ready: () => Promise.resolve() });
    return { mock, win, bugsee };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('reports window errors and unhandled rejections as error reports (logException) after launch', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    win.fire('error', { error: new Error('from window'), message: 'from window' });
    win.fire('unhandledrejection', { reason: new Error('from promise') });
    await flush();
    const sent = mock.named('logException').map((c) => JSON.parse(JSON.parse((c.args as { json: string }).json).document).message);
    expect(sent).toEqual(['from window', 'from promise']);
    expect(mock.named('logUnhandledException')).toHaveLength(0);
  });
  it('setGlobalErrorsAsCrash files window errors and rejections as crash reports; the choice applies to a running launch, to a relaunch, and can be undone', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    bugsee.setGlobalErrorsAsCrash(true);
    win.fire('error', { error: new Error('a crash') });
    win.fire('unhandledrejection', { reason: new Error('a rejected crash') });
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(2);
    expect(mock.named('logException')).toHaveLength(0);
    await bugsee.stop();
    await bugsee.launch(TOKEN);
    win.fire('error', { error: new Error('after relaunch') });
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(3);
    bugsee.setGlobalErrorsAsCrash(false);
    win.fire('error', { error: new Error('an error again') });
    await flush();
    expect(mock.named('logException')).toHaveLength(1);
    expect(mock.named('logUnhandledException')).toHaveLength(3);
  });
  it('several distinct unhandled errors in one run each reach native, in both modes (a native that keeps one crash per run is not the wrapper\'s doing, #162)', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    const fire = () => {
      win.fire('error', { error: new Error('U1') });
      win.fire('error', { error: new Error('U2') });
      win.fire('unhandledrejection', { reason: new Error('U3') });
      win.fire('error', { error: new Error('U4') });
    };
    const messages = (method: string) => mock.named(method).map((c) => JSON.parse(JSON.parse((c.args as { json: string }).json).document).message);
    fire();
    await flush();
    expect(messages('logException')).toEqual(['U1', 'U2', 'U3', 'U4']);
    expect(mock.named('logUnhandledException')).toHaveLength(0);
    bugsee.setGlobalErrorsAsCrash(true);
    win.fire('error', { error: new Error('C1') });
    win.fire('error', { error: new Error('C2') });
    win.fire('unhandledrejection', { reason: new Error('C3') });
    win.fire('error', { error: new Error('C4') });
    await flush();
    expect(messages('logUnhandledException')).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(messages('logException')).toEqual(['U1', 'U2', 'U3', 'U4']);
  });
  it('with the opt-in on, the capture uses the crash method and the customer\'s own logUnhandledException still files an error report (A55, #193)', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    bugsee.setGlobalErrorsAsCrash(true);
    win.fire('error', { error: new Error('C1') });
    await flush();
    await bugsee.logUnhandledException(new Error('own'));
    const messages = (method: string) => mock.named(method).map((c) => JSON.parse(JSON.parse((c.args as { json: string }).json).document).message);
    expect(messages('logUnhandledException')).toEqual(['C1']);
    expect(messages('logException')).toEqual(['own']);
  });
  it('the crash-type filing is not part of the public object', () => {
    const { bugsee } = withWindow();
    expect(Object.keys(bugsee).filter((k) => /crash/i.test(k)).sort()).toEqual(['setGlobalErrorsAsCrash', 'testJsCrash', 'testNativeCrash']);
  });
  it('setGlobalErrorsAsCrash rejects a non-boolean synchronously and changes nothing', async () => {
    const { mock, win, bugsee } = withWindow();
    for (const bad of [undefined, null, 1, 'true', {}]) {
      expect(() => bugsee.setGlobalErrorsAsCrash(bad as never)).toThrowError(expect.objectContaining({ code: 'bugsee.setGlobalErrorsAsCrash.invalid' }));
    }
    await bugsee.launch(TOKEN);
    win.fire('error', { error: new Error('still an error report') });
    await flush();
    expect(mock.named('logException')).toHaveLength(1);
    bugsee.setGlobalErrorsAsCrash(true);
    for (const bad of [undefined, null, 0, 'false']) expect(() => bugsee.setGlobalErrorsAsCrash(bad as never)).toThrow();
    win.fire('error', { error: new Error('still a crash report') });
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(1);
    expect(mock.named('logException')).toHaveLength(1);
  });
  it('captures nothing before launch and nothing after stop', async () => {
    const { mock, win, bugsee } = withWindow();
    win.fire('error', { error: new Error('early') });
    await bugsee.launch(TOKEN);
    await bugsee.stop();
    win.fire('error', { error: new Error('late') });
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(0);
    expect(mock.named('logException')).toHaveLength(0);
    expect(win.count()).toBe(0);
  });
  it('does not capture when crash detection is turned off in the launch options', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN, { 'com.bugsee.option.detect.crash': false });
    win.fire('error', { error: new Error('ignored') });
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(0);
    expect(mock.named('logException')).toHaveLength(0);
  });
  it('a cross-origin script error without details is still reported, as the message it has', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    win.fire('error', { message: 'Script error.', error: null });
    await flush();
    expect(JSON.parse(JSON.parse((mock.named('logException')[0]!.args as { json: string }).json).document).message).toBe('Script error.');
  });
  it('one launch installs one set of listeners, and a relaunch does not double them', async () => {
    const { win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    const first = win.count();
    await bugsee.stop();
    await bugsee.launch(TOKEN);
    expect(win.count()).toBe(first);
  });
  it('Bugsee.relaunch() keeps exactly one set of listeners and reports an error once; a relaunch whose stop failed has removed them', async () => {
    const { mock, win, bugsee } = withWindow();
    const options = { 'com.bugsee.option.capture.crash-signals': 128 };
    await bugsee.launch(TOKEN, options);
    const first = win.count();
    expect(first).toBeGreaterThan(0);
    await bugsee.relaunch();
    expect(win.count()).toBe(first);
    win.fire('error', { error: new Error('after relaunch'), message: 'after relaunch' });
    await flush();
    expect(mock.named('logException')).toHaveLength(1);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(win.count()).toBe(0);
  });
  it('a failing native report never becomes an unhandled rejection of its own', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    mock.rejects['logException'] = { code: 'bugsee.logException.failed' };
    win.fire('error', { error: new Error('x') });
    await flush();
    expect(true).toBe(true);
  });
  it('a failing native crash report (opt-in) never becomes an unhandled rejection of its own', async () => {
    const { mock, win, bugsee } = withWindow();
    bugsee.setGlobalErrorsAsCrash(true);
    await bugsee.launch(TOKEN);
    mock.rejects['logUnhandledException'] = { code: 'bugsee.logUnhandledException.failed' };
    win.fire('error', { error: new Error('x') });
    await flush();
    expect(true).toBe(true);
  });
});

describe('global error capture is throttled', () => {
  function captured(clock: { t: number }) {
    const win = new FakeWindow();
    const reported: unknown[] = [];
    const lines: string[] = [];
    const remove = installGlobalCapture(win, (thrown) => (reported.push(thrown), Promise.resolve()), { now: () => clock.t, sink: (l) => lines.push(l) });
    return { win, reported, lines, remove };
  }
  // The same error from the same place: a render loop throwing every frame.
  const loopError = (): Error => {
    const e = new Error('tick failed');
    e.stack = 'Error: tick failed\n    at render (https://app.example.test/assets/index.js:10:15)';
    return e;
  };
  afterEach(() => vi.useRealTimers());

  it('100 identical errors within one second are reported once', () => {
    const clock = { t: 1000 };
    const { win, reported } = captured(clock);
    for (let i = 0; i < 100; i += 1) {
      win.fire('error', { error: loopError() });
      clock.t += 10;
    }
    expect(reported).toHaveLength(1);
  });

  it('an identical error is reported again once 30 seconds have passed since it was last reported', () => {
    const clock = { t: 1000 };
    const { win, reported } = captured(clock);
    win.fire('error', { error: loopError() });
    clock.t += 29_999;
    win.fire('error', { error: loopError() });
    expect(reported).toHaveLength(1);
    clock.t += 1;
    win.fire('error', { error: loopError() });
    expect(reported).toHaveLength(2);
  });

  it('the same message from another place is not a duplicate', () => {
    const clock = { t: 1000 };
    const { win, reported } = captured(clock);
    const other = loopError();
    other.stack = 'Error: tick failed\n    at paint (https://app.example.test/assets/index.js:99:1)';
    win.fire('error', { error: loopError() });
    win.fire('unhandledrejection', { reason: other });
    expect(reported).toHaveLength(2);
  });

  it('50 distinct errors in one burst send 10; after the 60 s window more are allowed', () => {
    const clock = { t: 1000 };
    const { win, reported } = captured(clock);
    for (let i = 0; i < 50; i += 1) win.fire('error', { error: new Error(`distinct ${i}`) });
    expect(reported).toHaveLength(10);
    clock.t += 59_999;
    win.fire('unhandledrejection', { reason: new Error('still inside the window') });
    expect(reported).toHaveLength(10);
    clock.t += 1;
    for (let i = 0; i < 5; i += 1) win.fire('error', { error: new Error(`later ${i}`) });
    expect(reported).toHaveLength(15);
  });

  it('emits one code-only diagnostic per window that dropped reports, with the count', () => {
    vi.useFakeTimers();
    const clock = { t: 1000 };
    const { win, lines } = captured(clock);
    for (let i = 0; i < 30; i += 1) win.fire('error', { error: new Error(`secret text ${i}`) });
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(59_999);
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(lines).toEqual(['bugsee: globalCapture dropped 20']);
    clock.t += 60_000;
    for (let i = 0; i < 12; i += 1) win.fire('error', { error: new Error(`again ${i}`) });
    vi.advanceTimersByTime(60_000);
    expect(lines).toEqual(['bugsee: globalCapture dropped 20', 'bugsee: globalCapture dropped 2']);
    expect(lines.join('\n')).not.toContain('secret');
  });

  it('a dropped duplicate stays dropped for the whole 30 s, and the cap counts duplicates and overflow together in one diagnostic', () => {
    vi.useFakeTimers();
    const clock = { t: 0 };
    const { win, reported, lines } = captured(clock);
    win.fire('error', { error: loopError() });
    clock.t = 20_000;
    win.fire('error', { error: loopError() }); // duplicate: dropped, and does not restart the 30 s
    clock.t = 30_000;
    win.fire('error', { error: loopError() }); // 30 s after it was SENT: allowed
    expect(reported).toHaveLength(2);
    for (let i = 0; i < 20; i += 1) win.fire('error', { error: new Error(`overflow ${i}`) });
    expect(reported).toHaveLength(10);
    vi.advanceTimersByTime(60_000);
    expect(lines).toEqual(['bugsee: globalCapture dropped 13']);
  });

  it('a report that is sent and then fails still counts against the duplicate window and the cap', async () => {
    const clock = { t: 0 };
    const win = new FakeWindow();
    const attempts: unknown[] = [];
    installGlobalCapture(win, (thrown) => (attempts.push(thrown), Promise.reject(new Error('native refused'))), { now: () => clock.t });
    win.fire('error', { error: loopError() });
    await Promise.resolve();
    clock.t = 29_999;
    win.fire('error', { error: loopError() });
    expect(attempts).toHaveLength(1);
    for (let i = 0; i < 20; i += 1) win.fire('error', { error: new Error(`distinct ${i}`) });
    expect(attempts).toHaveLength(10);
  });

  it('a stop and a new launch start the limits from zero', async () => {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, eventTarget: win, ready: () => Promise.resolve() });
    await bugsee.launch(TOKEN);
    win.fire('error', { error: loopError() });
    await bugsee.stop();
    await bugsee.launch(TOKEN);
    win.fire('error', { error: loopError() });
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.named('logException')).toHaveLength(2);
  });

  it('removing the capture reports what was dropped so far and cancels the timer', () => {
    vi.useFakeTimers();
    const clock = { t: 1000 };
    const { win, lines, remove } = captured(clock);
    for (let i = 0; i < 3; i += 1) win.fire('error', { error: loopError() });
    remove();
    expect(lines).toEqual(['bugsee: globalCapture dropped 2']);
    vi.advanceTimersByTime(5000);
    expect(lines).toHaveLength(1);
  });

  it('customer logException and logUnhandledException calls are never throttled', async () => {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, eventTarget: win, ready: () => Promise.resolve() });
    await bugsee.launch(TOKEN);
    for (let i = 0; i < 100; i += 1) win.fire('error', { error: loopError() });
    for (let i = 0; i < 30; i += 1) await bugsee.logException(loopError());
    for (let i = 0; i < 30; i += 1) await bugsee.logUnhandledException(loopError());
    expect(mock.named('logException')).toHaveLength(61);
    expect(mock.named('logUnhandledException')).toHaveLength(0);
  });
});
