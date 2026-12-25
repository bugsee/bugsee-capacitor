// The AND rule of contract A53 for the wrapper's other captures: effective = global option AND `captureWebview<Source>` key, on both platforms, with the
// raw `capture.webview.<source>` key too. Masking is never touched by these keys. The view-hierarchy key is accepted and read by nothing.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';
const RAW = 'com.bugsee.option.';

class FakeWindow {
  handlers: Record<string, Array<(e: unknown) => void>> = {};
  devicePixelRatio = 1;
  visualViewport = { scale: 1 };
  addEventListener(type: string, fn: (e: unknown) => void): void { (this.handlers[type] ??= []).push(fn); }
  removeEventListener(type: string, fn: (e: unknown) => void): void { this.handlers[type] = (this.handlers[type] ?? []).filter((f) => f !== fn); }
  fire(type: string, event: unknown): void { for (const f of [...(this.handlers[type] ?? [])]) f(event); }
}

function fakeHistory() {
  const loc = { pathname: '/home', search: '', hash: '' };
  const history = {
    pushState(...args: unknown[]) {
      if (typeof args[2] === 'string') loc.pathname = args[2];
    },
    replaceState(...args: unknown[]) {
      if (typeof args[2] === 'string') loc.pathname = args[2];
    },
  };
  const target = { addEventListener() {}, removeEventListener() {} };
  return { env: { history, location: loc, target }, history };
}

const spies: Array<ReturnType<typeof vi.spyOn>> = [];
const facades: Array<{ stop(): Promise<void> }> = [];
afterEach(async () => {
  for (const f of facades.splice(0)) await f.stop().catch(() => undefined);
  for (const s of spies.splice(0)) s.mockRestore();
});

async function up(platform: 'android' | 'ios', options: Record<string, unknown>, navigate: boolean) {
  for (const m of ['error', 'warn', 'log', 'info', 'debug'] as const) spies.push(vi.spyOn(console, m).mockImplementation(() => undefined));
  const mock = new MockBridge();
  const win = new FakeWindow();
  const nav = fakeHistory();
  const bugsee = createBugsee({ bridge: mock.bridge, platform, window: win, eventTarget: win, ready: () => Promise.resolve(), navigation: () => nav.env });
  facades.push(bugsee);
  if (navigate) bugsee.setNavigationCapture(true);
  await bugsee.launch(TOKEN, options as never);
  mock.emitLifecycle({ name: 'Launching', data: null });
  mock.emitLifecycle({ name: 'Launched', data: null });
  await flushMicrotasks();
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const log = async (): Promise<number> => {
    console.log('line');
    await flushMicrotasks();
    return mock.named('channelLog').length;
  };
  const crumb = async (): Promise<number> => {
    nav.history.pushState(null, '', `/p${Math.random()}`);
    await flushMicrotasks();
    return mock.named('channelBreadcrumb').length;
  };
  const error = async (): Promise<number> => {
    win.fire('error', { error: new Error('boom'), message: 'boom' });
    win.fire('unhandledrejection', { reason: new Error('rejected') });
    await flush();
    return mock.named('logException').length + mock.named('logUnhandledException').length;
  };
  return { mock, bugsee, log, crumb, error };
}

describe.each(['android', 'ios'] as const)('WebView keys, AND rule (%s)', (platform) => {
  describe('console lines (A39): capture.logs AND capture.webview.logs', () => {
    it('both on (or absent): recorded', async () => {
      expect(await (await up(platform, {}, false)).log()).toBe(1);
      expect(await (await up(platform, { captureLogs: true, captureWebviewLogs: true }, false)).log()).toBe(1);
    });
    it('the WebView key false narrows, typed and raw', async () => {
      expect(await (await up(platform, { captureWebviewLogs: false }, false)).log()).toBe(0);
      expect(await (await up(platform, { [`${RAW}capture.webview.logs`]: false }, false)).log()).toBe(0);
    });
    it('the global false wins over the WebView key true', async () => {
      expect(await (await up(platform, { captureLogs: false, captureWebviewLogs: true }, false)).log()).toBe(0);
    });
    it('the explicit log and addBreadcrumb calls are not gated by the WebView keys', async () => {
      const r = await up(platform, { captureWebviewLogs: false, captureWebviewBreadcrumbs: false }, false);
      await r.bugsee.log('mine');
      await r.bugsee.addBreadcrumb({ message: 'mine', level: 'info' });
      await flushMicrotasks();
      expect(r.mock.named('channelLog').length).toBe(1);
      expect(r.mock.named('channelBreadcrumb').length).toBe(1);
    });
    it('a bare relaunch replays the key; a relaunch with new options decides again', async () => {
      const r = await up(platform, { captureWebviewLogs: false }, false);
      await r.bugsee.relaunch();
      r.mock.emitLifecycle({ name: 'Launching', data: null });
      r.mock.emitLifecycle({ name: 'Launched', data: null });
      await flushMicrotasks();
      expect(await r.log()).toBe(0);
      await r.bugsee.relaunch({} as never);
      r.mock.emitLifecycle({ name: 'Launching', data: null });
      r.mock.emitLifecycle({ name: 'Launched', data: null });
      await flushMicrotasks();
      expect(await r.log()).toBe(1);
    });
    it('the app switch cannot override a false key; the next launch decides again', async () => {
      const r = await up(platform, { captureWebviewLogs: false }, false);
      r.bugsee.setConsoleCapture(true);
      expect(await r.log()).toBe(0);
      await r.bugsee.stop();
      await r.bugsee.launch(TOKEN, {} as never);
      r.mock.emitLifecycle({ name: 'Launching', data: null });
      r.mock.emitLifecycle({ name: 'Launched', data: null });
      await flushMicrotasks();
      expect(await r.log()).toBe(1);
    });
  });

  describe('navigation breadcrumbs (A47): opt-in AND capture.breadcrumbs not false AND capture.webview.breadcrumbs', () => {
    it('opted in, nothing forbids it: recorded (an absent captureBreadcrumbs does not block the explicit opt-in)', async () => {
      expect(await (await up(platform, {}, true)).crumb()).toBe(1);
      expect(await (await up(platform, { captureBreadcrumbs: true, captureWebviewBreadcrumbs: true }, true)).crumb()).toBe(1);
    });
    it('not opted in: nothing, whatever the keys say', async () => {
      expect(await (await up(platform, { captureBreadcrumbs: true, captureWebviewBreadcrumbs: true }, false)).crumb()).toBe(0);
    });
    it('a relaunch with new options decides again', async () => {
      const r = await up(platform, { captureWebviewBreadcrumbs: false }, true);
      expect(await r.crumb()).toBe(0);
      await r.bugsee.relaunch({} as never);
      r.mock.emitLifecycle({ name: 'Launched', data: null });
      expect(await r.crumb()).toBe(1);
    });
    it('the WebView key false forbids it, typed and raw', async () => {
      expect(await (await up(platform, { captureWebviewBreadcrumbs: false }, true)).crumb()).toBe(0);
      expect(await (await up(platform, { [`${RAW}capture.webview.breadcrumbs`]: false }, true)).crumb()).toBe(0);
    });
    it('the raw global key false forbids it; a bare relaunch replays the keys', async () => {
      expect(await (await up(platform, { [`${RAW}capture.breadcrumbs`]: false }, true)).crumb()).toBe(0);
      const r = await up(platform, { captureWebviewBreadcrumbs: false }, true);
      await r.bugsee.relaunch();
      r.mock.emitLifecycle({ name: 'Launching', data: null });
      r.mock.emitLifecycle({ name: 'Launched', data: null });
      await flushMicrotasks();
      expect(await r.crumb()).toBe(0);
    });
    it('an explicit global false forbids it even with the WebView key true; setNavigationCapture(true) cannot override', async () => {
      const r = await up(platform, { captureBreadcrumbs: false, captureWebviewBreadcrumbs: true }, true);
      r.bugsee.setNavigationCapture(true);
      expect(await r.crumb()).toBe(0);
    });
  });

  describe('page errors and rejections (A51): detect.crash AND capture.webview.errors', () => {
    it('both on (or absent): reported', async () => {
      expect(await (await up(platform, {}, false)).error()).toBe(2);
      expect(await (await up(platform, { detectCrash: true, captureWebviewErrors: true }, false)).error()).toBe(2);
    });
    it('the WebView key false narrows, typed and raw', async () => {
      expect(await (await up(platform, { captureWebviewErrors: false }, false)).error()).toBe(0);
      expect(await (await up(platform, { [`${RAW}capture.webview.errors`]: false }, false)).error()).toBe(0);
    });
    it('the global false wins over the WebView key true', async () => {
      expect(await (await up(platform, { detectCrash: false, captureWebviewErrors: true }, false)).error()).toBe(0);
    });
    it('a bare relaunch replays the key; setGlobalErrorsAsCrash does not enable a capture', async () => {
      const r = await up(platform, { captureWebviewErrors: false }, false);
      r.bugsee.setGlobalErrorsAsCrash(true);
      await r.bugsee.relaunch();
      expect(await r.error()).toBe(0);
    });
    it('a relaunch with new options decides again, and tears a running capture down', async () => {
      const r = await up(platform, {}, false);
      expect(await r.error()).toBe(2);
      await r.bugsee.relaunch({ captureWebviewErrors: false } as never);
      r.mock.emitLifecycle({ name: 'Launched', data: null });
      const before = r.mock.named('logException').length;
      await r.error();
      expect(r.mock.named('logException').length).toBe(before);
      await r.bugsee.relaunch({} as never);
      expect(await r.error()).toBeGreaterThan(before);
    });
    it('the explicit logUnhandledException call is not affected either', async () => {
      const r = await up(platform, { captureWebviewErrors: false }, false);
      await r.bugsee.logUnhandledException(new Error('handled'));
      expect(r.mock.named('logException')).toHaveLength(1);
      expect(r.mock.named('logUnhandledException')).toHaveLength(0);
    });
    it('the explicit logException call is not affected', async () => {
      const r = await up(platform, { captureWebviewErrors: false }, false);
      await r.bugsee.logException(new Error('handled'));
      expect(r.mock.named('logException')).toHaveLength(1);
    });
  });

  describe('view hierarchy and masking', () => {
    it('captureWebviewViewHierarchy is accepted, never forwarded, and changes nothing the wrapper captures', async () => {
      for (const value of [true, false]) {
        const r = await up(platform, { captureWebviewViewHierarchy: value }, true);
        const json = JSON.stringify(r.mock.named('launch').map((c) => c.args));
        expect(json).not.toContain('webview');
        expect(await r.log()).toBe(1);
        expect(await r.crumb()).toBe(1);
        expect(await r.error()).toBe(2);
      }
      const raw = await up(platform, { [`${RAW}capture.webview.view-hierarchy`]: false }, false);
      expect(await raw.log()).toBe(1);
    });
    it('the keys are never forwarded to the SDK, and masking calls are unaffected', async () => {
      const r = await up(platform, { captureWebviewLogs: false, captureWebviewBreadcrumbs: false, captureWebviewErrors: false, captureWebviewNetwork: false }, false);
      const sentOptions = JSON.stringify(r.mock.named('launch').map((c) => c.args));
      expect(sentOptions).not.toContain('capture.webview');
      await r.bugsee.startBlackout();
      expect(r.mock.named('startBlackout').length).toBeGreaterThan(0);
      r.mock.calls.length = 0;
      r.bugsee.setSecureRectangles([{ x: 5, y: 5, width: 1, height: 1 }]); // masking is never gated by the WebView keys
      await flushMicrotasks();
      const published = r.mock.named('publishSecureRectangles').map((c) => JSON.parse((c.args as { json: string }).json) as { surface: string; rects: number[][] });
      expect(published.filter((p) => p.surface === 'main').at(-1)?.rects).toEqual([[5, 5, 6, 6]]);
    });
  });
});
