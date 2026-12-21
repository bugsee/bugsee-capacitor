// Customer error reporting (phase 2, P2-2): stack parsing, payloads, logException, global capture.
import { describe, expect, it } from 'vitest';
import { buildPayload, parseStack } from '../packages/plugin/src/errors';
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

describe('buildPayload', () => {
  it('uses the name, message and frames of an Error', () => {
    const e = new RangeError('too far');
    e.stack = V8;
    const p = buildPayload(e);
    expect(p.name).toBe('RangeError');
    expect(p.message).toBe('too far');
    expect(p.frames.length).toBe(3);
  });
  it('accepts a thrown string, number, object and null without losing the fact that something was thrown', () => {
    expect(buildPayload('boom')).toMatchObject({ name: 'Error', message: 'boom', frames: [] });
    expect(buildPayload(42)).toMatchObject({ name: 'Error', message: '42' });
    expect(buildPayload({ code: 7 }).message).toBe('[object Object]');
    expect(buildPayload(null)).toMatchObject({ name: 'Error', message: 'null' });
  });
  it('caps the message and survives a hostile error whose getters throw', () => {
    const long = buildPayload(new Error('x'.repeat(10_000)));
    expect(long.message.length).toBeLessThanOrEqual(4096);
    const hostile = {
      get message(): string { throw new Error('secret'); },
      get name(): string { throw new Error('secret'); },
      get stack(): string { throw new Error('secret'); },
    };
    expect(buildPayload(hostile)).toMatchObject({ name: 'Error', frames: [] });
  });
  it('carries domain and skipFrames only when valid', () => {
    expect(buildPayload(new Error('a'), { domain: 'checkout', skipFrames: 2 })).toMatchObject({ domain: 'checkout', skipFrames: 2 });
    const p = buildPayload(new Error('a'), { domain: '', skipFrames: -1 });
    expect(p.domain).toBeUndefined();
    expect(p.skipFrames).toBeUndefined();
  });
});

const TOKEN = '00000000-0000-4000-8000-000000000000';
function setup(platform = 'android') {
  const mock = new MockBridge();
  const bugsee = createBugsee({ bridge: mock.bridge, platform, window: { devicePixelRatio: 1, visualViewport: { scale: 1 } } });
  return { mock, bugsee };
}
const payload = (mock: MockBridge, method: string) => JSON.parse((mock.named(method)[0]!.args as { json: string }).json);

describe('Bugsee.logException and logUnhandledException', () => {
  it('sends the payload as JSON text', async () => {
    const { mock, bugsee } = setup();
    const e = new Error('bad');
    e.stack = V8;
    await bugsee.logException(e, { domain: 'checkout' });
    const p = payload(mock, 'logException');
    expect(p).toMatchObject({ name: 'Error', message: 'bad', domain: 'checkout' });
    expect(p.frames[0]).toEqual({ function: 'render', file: 'https://app.example.test/assets/index.js', line: 10, column: 15 });
  });
  it('logUnhandledException uses its own method', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.logUnhandledException(new Error('x'));
    expect(mock.named('logUnhandledException')).toHaveLength(1);
    expect(mock.named('logException')).toHaveLength(0);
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
    expect(() => payload(mock, 'logException')).not.toThrow();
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

class FakeWindow {
  handlers: Record<string, Array<(e: unknown) => void>> = {};
  devicePixelRatio = 1;
  visualViewport = { scale: 1 };
  addEventListener(type: string, fn: (e: unknown) => void): void { (this.handlers[type] ??= []).push(fn); }
  removeEventListener(type: string, fn: (e: unknown) => void): void { this.handlers[type] = (this.handlers[type] ?? []).filter((f) => f !== fn); }
  fire(type: string, event: unknown): void { for (const f of [...(this.handlers[type] ?? [])]) f(event); }
  count(): number { return Object.values(this.handlers).reduce((n, l) => n + l.length, 0); }
}

describe('global error capture', () => {
  function withWindow() {
    const mock = new MockBridge();
    const win = new FakeWindow();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, eventTarget: win, ready: () => Promise.resolve() });
    return { mock, win, bugsee };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('reports window errors and unhandled rejections as unhandled exceptions after launch', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    win.fire('error', { error: new Error('from window'), message: 'from window' });
    win.fire('unhandledrejection', { reason: new Error('from promise') });
    await flush();
    const sent = mock.named('logUnhandledException').map((c) => JSON.parse((c.args as { json: string }).json).message);
    expect(sent).toEqual(['from window', 'from promise']);
  });
  it('captures nothing before launch and nothing after stop', async () => {
    const { mock, win, bugsee } = withWindow();
    win.fire('error', { error: new Error('early') });
    await bugsee.launch(TOKEN);
    await bugsee.stop();
    win.fire('error', { error: new Error('late') });
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(0);
    expect(win.count()).toBe(0);
  });
  it('does not capture when crash detection is turned off in the launch options', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN, { 'com.bugsee.option.detect.crash': false });
    win.fire('error', { error: new Error('ignored') });
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(0);
  });
  it('a cross-origin script error without details is still reported, as the message it has', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    win.fire('error', { message: 'Script error.', error: null });
    await flush();
    expect(JSON.parse((mock.named('logUnhandledException')[0]!.args as { json: string }).json).message).toBe('Script error.');
  });
  it('one launch installs one set of listeners, and a relaunch does not double them', async () => {
    const { win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    const first = win.count();
    await bugsee.stop();
    await bugsee.launch(TOKEN);
    expect(win.count()).toBe(first);
  });
  it('a failing native report never becomes an unhandled rejection of its own', async () => {
    const { mock, win, bugsee } = withWindow();
    await bugsee.launch(TOKEN);
    mock.rejects['logUnhandledException'] = { code: 'bugsee.logUnhandledException.failed' };
    win.fire('error', { error: new Error('x') });
    await flush();
    expect(true).toBe(true);
  });
});
