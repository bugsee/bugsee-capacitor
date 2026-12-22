// Customer error reporting (phase 2, P2-2): stack parsing, payloads, logException, global capture.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPayload, installGlobalCapture, parseStack } from '../packages/plugin/src/errors';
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
  it('after launch the global capture reports it exactly once, as an unhandled exception with frames', async () => {
    const { mock, bugsee, runTasks } = rig();
    await bugsee.launch(TOKEN);
    bugsee.testJsCrash();
    runTasks();
    await flush();
    const sent = mock.named('logUnhandledException').map((c) => JSON.parse((c.args as { json: string }).json) as { name: string; message: string; frames: unknown[] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ name: 'Error', message: 'Bugsee test JS crash' });
    expect(sent[0]!.frames.length).toBeGreaterThan(0);
    expect(mock.named('logException')).toHaveLength(0);
  });
  it('two calls within the duplicate window are reported once', async () => {
    const { mock, bugsee, runTasks } = rig();
    await bugsee.launch(TOKEN);
    bugsee.testJsCrash();
    bugsee.testJsCrash();
    expect(runTasks()).toHaveLength(2);
    await flush();
    expect(mock.named('logUnhandledException')).toHaveLength(1);
  });
  it('is thrown but not reported before launch, after stop, and when crash detection is off', async () => {
    const early = rig();
    early.bugsee.testJsCrash();
    expect(early.runTasks()).toHaveLength(1);
    await flush();
    expect(early.mock.named('logUnhandledException')).toHaveLength(0);

    const off = rig();
    await off.bugsee.launch(TOKEN, { 'com.bugsee.option.detect.crash': false });
    off.bugsee.testJsCrash();
    expect(off.runTasks()).toHaveLength(1);
    await flush();
    expect(off.mock.named('logUnhandledException')).toHaveLength(0);

    const stopped = rig();
    await stopped.bugsee.launch(TOKEN);
    await stopped.bugsee.stop();
    stopped.bugsee.testJsCrash();
    expect(stopped.runTasks()).toHaveLength(1);
    await flush();
    expect(stopped.mock.named('logUnhandledException')).toHaveLength(0);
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
    expect(mock.named('logUnhandledException')).toHaveLength(1);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(win.count()).toBe(0);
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

  it('an identical error is reported again once two seconds have passed since it was last reported', () => {
    const clock = { t: 1000 };
    const { win, reported } = captured(clock);
    win.fire('error', { error: loopError() });
    clock.t += 1999;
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

  it('50 distinct errors in one burst send 10; after the window more are allowed', () => {
    const clock = { t: 1000 };
    const { win, reported } = captured(clock);
    for (let i = 0; i < 50; i += 1) win.fire('error', { error: new Error(`distinct ${i}`) });
    expect(reported).toHaveLength(10);
    clock.t += 500;
    win.fire('unhandledrejection', { reason: new Error('still inside the window') });
    expect(reported).toHaveLength(10);
    clock.t += 500;
    for (let i = 0; i < 5; i += 1) win.fire('error', { error: new Error(`later ${i}`) });
    expect(reported).toHaveLength(15);
  });

  it('emits one code-only diagnostic per window that dropped reports, with the count', () => {
    vi.useFakeTimers();
    const clock = { t: 1000 };
    const { win, lines } = captured(clock);
    for (let i = 0; i < 30; i += 1) win.fire('error', { error: new Error(`secret text ${i}`) });
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(lines).toEqual(['bugsee: globalCapture dropped 20']);
    clock.t += 1000;
    for (let i = 0; i < 12; i += 1) win.fire('error', { error: new Error(`again ${i}`) });
    vi.advanceTimersByTime(1000);
    expect(lines).toEqual(['bugsee: globalCapture dropped 20', 'bugsee: globalCapture dropped 2']);
    expect(lines.join('\n')).not.toContain('secret');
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
    expect(mock.named('logException')).toHaveLength(30);
    expect(mock.named('logUnhandledException')).toHaveLength(31);
  });
});
