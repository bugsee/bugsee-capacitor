// The real core + privacy packages wired by createRuntime, driven through the in-memory bridge.
// Covers the seams between the packages (A1/A8/A21/A22), which no single package test can see.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime } from '../packages/plugin/src/runtime';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const win = { devicePixelRatio: 3, visualViewport: { scale: 1 } };
const STALE = { code: 'bugsee.publishSecureRectangles.stale' };

function setup() {
  const mock = new MockBridge();
  const rt = createRuntime({ bridge: mock.bridge, window: win });
  return { mock, rt };
}

async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flushMicrotasks();
}

const publishes = (mock: MockBridge) => mock.named('publishSecureRectangles').map((c) => JSON.parse((c.args as { json: string }).json));

describe('createRuntime wiring', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('start() refines identity, subscribes to the three native events and seeds status and page', async () => {
    const { mock, rt } = setup();
    await rt.start({ context: { framework: 'capacitor' } });
    const info = JSON.parse((mock.named('setWrapperInfo')[0]!.args as { json: string }).json);
    expect(info.type).toBe('capacitor');
    expect(info.context).toEqual({ framework: 'capacitor' });
    const names = mock.named('addListener').map((c) => c.args);
    expect(names).toEqual(expect.arrayContaining(['lifecycle', 'pageChanged', 'dataRequest']));
    expect(mock.named('getStatus').length).toBeGreaterThan(0);
    expect(rt.hub.page()).toBe(1);
    await rt.stop();
  });

  it('the app diagnostic sink reaches the data-request layer (a malformed request is reported)', async () => {
    const mock = new MockBridge();
    const lines: string[] = [];
    const rt = createRuntime({ bridge: mock.bridge, window: win, sink: (line: string) => void lines.push(line) });
    await rt.start({ context: { framework: 'capacitor' } });
    mock.emitDataRequest({ type: 'vh' }); // no id: cannot be answered, reported on every such request
    mock.emitDataRequest({ type: 'vh' });
    expect(lines.filter((l) => l.includes('dataRequest.receive')).length).toBe(2);
    await rt.stop();
  });

  it('a log produced before the SDK accepts data is held, then submitted when Launching arrives', async () => {
    const { mock, rt } = setup();
    await rt.start();
    await rt.channel.log({ message: 'early line', level: 3 });
    await settle();
    expect(mock.named('channelLog')).toHaveLength(0);
    mock.emitLifecycle({ name: 'Launching', data: null });
    await settle(50);
    const sent = mock.named('channelLog');
    expect(sent).toHaveLength(1);
    expect((sent[0]!.args as { message: string }).message).toBe('early line');
    await rt.stop();
  });

  it('a secure rectangle is published with the native page token and the page scale (A8, A21)', async () => {
    const { mock, rt } = setup();
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[10.5, 20.25, 110, 60]]);
    await settle(200);
    const sent = publishes(mock);
    expect(sent.length).toBeGreaterThan(0);
    const last = sent[sent.length - 1];
    expect(last).toMatchObject({ surface: 'main', page: 1, dpr: 3, viewportScale: 1 });
    expect(last.rects).toEqual([[10.5, 20.25, 110, 60]]);
    expect('claim' in last).toBe(false);
    await rt.stop();
  });

  it('with no window the page scale is not guessed: dpr and viewportScale cross as null (fail closed)', async () => {
    const mock = new MockBridge();
    const rt = createRuntime({ bridge: mock.bridge });
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[0, 0, 5, 5]]);
    await settle(200);
    const last = publishes(mock).pop();
    expect(last.dpr).toBeNull();
    expect(last.viewportScale).toBeNull();
    await rt.stop();
  });

  it('with no window option in a browser host the global window is used: the default runtime publishes a real scale', async () => {
    vi.stubGlobal('devicePixelRatio', 2);
    vi.stubGlobal('visualViewport', { scale: 1 });
    try {
      const mock = new MockBridge();
      const rt = createRuntime({ bridge: mock.bridge });
      await rt.start();
      rt.registry.set('main', 0, 'owner', [[0, 0, 5, 5]]);
      await settle(200);
      expect(publishes(mock).pop()).toMatchObject({ dpr: 2, viewportScale: 1 });
      await rt.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('window: null opts out of the global window even in a browser host (scale crosses as null, fail closed)', async () => {
    vi.stubGlobal('devicePixelRatio', 2);
    try {
      const mock = new MockBridge();
      const rt = createRuntime({ bridge: mock.bridge, window: null });
      await rt.start();
      rt.registry.set('main', 0, 'owner', [[0, 0, 5, 5]]);
      await settle(200);
      expect(publishes(mock).pop()).toMatchObject({ dpr: null, viewportScale: null });
      await rt.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('pageChanged: the token is refreshed first, then the lane republishes with the NEW page (A22)', async () => {
    const { mock, rt } = setup();
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    await settle(200);
    const before = publishes(mock).length;
    mock.nativePage = 2;
    mock.emitPageChanged({ page: 2 });
    await settle(500);
    const sent = publishes(mock);
    expect(sent.length).toBeGreaterThan(before);
    expect(sent[sent.length - 1]).toMatchObject({ page: 2 });
    expect(sent.slice(before).every((p) => p.page === 2)).toBe(true);
    await rt.stop();
  });

  it('a stale rejection refreshes the token and republishes with it; confirmed() waits for the accepted publish (A21)', async () => {
    const { mock, rt } = setup();
    await rt.start();
    mock.rejects['publishSecureRectangles'] = STALE; // native moved on to page 2 while we held 1
    mock.nativePage = 2;
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    let confirmed = false;
    void rt.registry.confirmed('main').then(() => (confirmed = true));
    await settle(300);
    expect(confirmed).toBe(false); // every publish so far was rejected
    delete mock.rejects['publishSecureRectangles']; // native now accepts the current page
    await settle(5000);
    const sent = publishes(mock);
    expect(sent[0]).toMatchObject({ page: 1 });
    expect(sent[sent.length - 1]).toMatchObject({ page: 2 });
    expect(confirmed).toBe(true);
    await rt.stop();
  });

  it('releaseStartupHold() calls wrapperReady only after the main set was accepted', async () => {
    const { mock, rt } = setup();
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    const done = rt.releaseStartupHold();
    expect(mock.named('wrapperReady')).toHaveLength(0);
    await settle(300);
    await done;
    expect(mock.named('wrapperReady')).toHaveLength(1);
    const order = mock.calls.map((c) => c.method);
    expect(order.indexOf('publishSecureRectangles')).toBeLessThan(order.indexOf('wrapperReady'));
    await rt.stop();
  });

  it('releaseStartupHold(): a page change right after main was confirmed re-confirms on the new page before wrapperReady', async () => {
    const { mock, rt } = setup();
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    // The page changes in the gap between the confirmation of page 1 and the hold release.
    let changed = false;
    void rt.registry.confirmed('main').then(() => {
      if (changed) return;
      changed = true;
      mock.nativePage = 2;
      mock.emitPageChanged({ page: 2 });
    });
    const done = rt.releaseStartupHold();
    await settle(1000);
    await done;
    expect(changed).toBe(true);
    const order = mock.calls.map((c) => c.method);
    const ready = order.indexOf('wrapperReady');
    expect(ready).toBeGreaterThan(-1);
    const before = mock.calls.slice(0, ready).filter((c) => c.method === 'publishSecureRectangles');
    expect(JSON.parse((before[before.length - 1]!.args as { json: string }).json)).toMatchObject({ page: 2 });
    await rt.stop();
  });

  it('unanswered data requests are answered "no payload" exactly once', async () => {
    const { mock, rt } = setup();
    await rt.start();
    mock.emitDataRequest({ id: 'r1', type: 'vh' });
    await settle(500);
    const replies = mock.named('dataReply').map((c) => c.args);
    expect(replies).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
    await rt.stop();
  });
});

describe('createRuntime lifecycle (review: stop/start symmetry)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('start() is idempotent: one identity refine and one set of listeners however often it is called', async () => {
    const { mock, rt } = setup();
    await Promise.all([rt.start(), rt.start()]);
    await rt.start();
    expect(mock.named('setWrapperInfo')).toHaveLength(1);
    expect(mock.named('addListener').filter((c) => c.args === 'lifecycle')).toHaveLength(1);
    await rt.stop();
  });

  it('a runtime is single-use: start() after stop() rejects bugsee.runtime.invalid', async () => {
    const { rt } = setup();
    await rt.start();
    await rt.stop();
    await expect(rt.start()).rejects.toMatchObject({ code: 'bugsee.runtime.invalid' });
  });

  it('stop() disposes the registry: no timer survives and nothing more crosses the bridge', async () => {
    const { mock, rt } = setup();
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    await settle(300);
    await rt.stop();
    const crossed = mock.calls.length;
    rt.registry.set('main', 0, 'owner', [[0, 0, 20, 20]]); // a late caller after stop: a silent no-op
    await settle(5000);
    expect(mock.calls.length).toBe(crossed);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop() unsubscribes the page-change path: a later pageChanged republishes nothing', async () => {
    const { mock, rt } = setup();
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    await settle(300);
    await rt.stop();
    const before = publishes(mock).length;
    mock.emitPageChanged({ page: 2 });
    await settle(1000);
    expect(publishes(mock).length).toBe(before);
  });

  it('releaseStartupHold() pending when stop() runs rejects and NEVER calls wrapperReady', async () => {
    const { mock, rt } = setup();
    await rt.start();
    mock.hangs.add('publishSecureRectangles'); // the main set is never accepted
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    const hold = rt.releaseStartupHold();
    const outcome = hold.then(() => 'resolved', (e: { code?: string }) => e.code);
    await settle(300);
    await rt.stop();
    await settle(300);
    expect(await outcome).toBe('bugsee.runtime.invalid');
    expect(mock.named('wrapperReady')).toHaveLength(0);
  });

  it('releaseStartupHold() before start() succeeded rejects and never calls wrapperReady (an empty main set must not lift the hold)', async () => {
    const { mock, rt } = setup();
    await expect(rt.releaseStartupHold()).rejects.toMatchObject({ code: 'bugsee.runtime.invalid' });
    expect(mock.named('wrapperReady')).toHaveLength(0);
    mock.addListenerError = { code: 'bugsee.addListener.unavailable' };
    await expect(rt.start()).rejects.toBeDefined();
    await expect(rt.releaseStartupHold()).rejects.toMatchObject({ code: 'bugsee.runtime.invalid' });
    expect(mock.named('wrapperReady')).toHaveLength(0);
  });

  it('concurrent releaseStartupHold() calls share one in-flight release (one wrapperReady)', async () => {
    const { mock, rt } = setup();
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    const a = rt.releaseStartupHold();
    const b = rt.releaseStartupHold();
    await settle(300);
    await Promise.all([a, b]);
    expect(mock.named('wrapperReady')).toHaveLength(1);
    await rt.stop();
  });

  it('releaseStartupHold() on a stopped runtime rejects and does not touch native', async () => {
    const { mock, rt } = setup();
    await rt.start();
    await rt.stop();
    await expect(rt.releaseStartupHold()).rejects.toMatchObject({ code: 'bugsee.runtime.invalid' });
    expect(mock.named('wrapperReady')).toHaveLength(0);
  });

  it('an explicit registry.scheduler of undefined does not remove the retry timer (the default stays)', async () => {
    const mock = new MockBridge();
    const rt = createRuntime({ bridge: mock.bridge, window: win, registry: { scheduler: undefined } });
    await rt.start();
    mock.rejects['publishSecureRectangles'] = STALE;
    mock.nativePage = 2;
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    let confirmed = false;
    void rt.registry.confirmed('main').then(() => (confirmed = true));
    await settle(300);
    delete mock.rejects['publishSecureRectangles'];
    await settle(5000);
    expect(confirmed).toBe(true); // recovered by the registry's own timer, not by the caller
    await rt.stop();
  });

  it('a start() that rejected can be retried: nothing from the failed attempt is left subscribed', async () => {
    const { mock, rt } = setup();
    mock.addListenerError = { code: 'bugsee.addListener.unavailable' }; // the plugin is not registered yet at early boot
    await expect(rt.start()).rejects.toMatchObject({ code: expect.any(String) });
    mock.addListenerError = undefined;
    await rt.start();
    expect(mock.listeners['lifecycle']).toHaveLength(1);
    expect(mock.listeners['pageChanged']).toHaveLength(1);
    expect(mock.listeners['dataRequest']).toHaveLength(1);
    // the page-change path of the SECOND attempt is the only one wired: handlePageChanged runs ONCE per event
    // (counted directly: the registry coalesces duplicate calls, which would hide a leaked subscription)
    const spy = vi.spyOn(rt.registry, 'handlePageChanged');
    mock.nativePage = 2;
    mock.emitPageChanged({ page: 2 });
    await settle(500);
    expect(spy).toHaveBeenCalledTimes(1);
    await rt.stop();
  });

  it('a start() that fails AFTER the hub started leaves nothing subscribed, and can be retried', async () => {
    const { mock, rt } = setup();
    mock.addListenerErrorFor['dataRequest'] = { code: 'bugsee.addListener.unavailable' };
    await expect(rt.start()).rejects.toBeDefined();
    // the hub's own listeners from the failed attempt are gone: nothing keeps updating the token with no page-change path wired
    expect(mock.listeners['lifecycle'] ?? []).toHaveLength(0);
    expect(mock.listeners['pageChanged'] ?? []).toHaveLength(0);
    mock.addListenerErrorFor = {};
    await rt.start();
    expect(mock.listeners['lifecycle']).toHaveLength(1);
    expect(mock.listeners['pageChanged']).toHaveLength(1);
    expect(mock.listeners['dataRequest']).toHaveLength(1);
    await rt.stop();
  });

  it('a retried start() re-asserts a lane confirmed before the failure, when native moved to a new page in between', async () => {
    const { mock, rt } = setup();
    mock.addListenerErrorFor['dataRequest'] = { code: 'bugsee.addListener.unavailable' };
    await expect(rt.start()).rejects.toBeDefined();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    await settle(300);
    expect(publishes(mock).at(-1)).toMatchObject({ page: 1 });
    mock.addListenerErrorFor = {};
    mock.nativePage = 2; // the page changed while no page-change path was wired
    await rt.start();
    await settle(500);
    expect(publishes(mock).at(-1)).toMatchObject({ page: 2 }); // native must not keep main masked on the stale page
    await rt.stop();
  });

  it('the startup hold is not released on a stale confirmation: a retried start waits for the page re-assert', async () => {
    // how many getStatus calls a clean start makes on its own (the re-assert's refresh is the one after those)
    const probe = setup();
    await probe.rt.start();
    const startupCalls = probe.mock.named('getStatus').length;
    await probe.rt.stop();

    const { mock, rt } = setup();
    mock.addListenerErrorFor['dataRequest'] = { code: 'bugsee.addListener.unavailable' };
    await expect(rt.start()).rejects.toBeDefined();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    await settle(300);
    mock.addListenerErrorFor = {};
    mock.nativePage = 2;
    const base = mock.named('getStatus').length;
    let release: (() => void) | undefined;
    mock.nativeStatus = () =>
      mock.named('getStatus').length - base > startupCalls
        ? new Promise((r) => (release = () => r({ status: 'unknown', page: 2 }))) // the re-assert's refresh: slow
        : Promise.resolve({ status: 'unknown', page: 2 });
    let ready = false;
    const restarted = rt.start().then(() => rt.releaseStartupHold()).then(() => (ready = true));
    await settle(300);
    expect(release).toBeDefined(); // the re-assert's refresh is in flight
    expect(ready).toBe(false); // the hold must not lift on the confirmation from before the page changed
    expect(mock.named('wrapperReady')).toHaveLength(0);
    release?.();
    await settle(400);
    await restarted;
    const methods = mock.calls.map((c) => c.method);
    expect(methods.lastIndexOf('publishSecureRectangles')).toBeLessThan(methods.indexOf('wrapperReady'));
    expect(publishes(mock).at(-1)).toMatchObject({ page: 2 });
    await rt.stop();
  });

  it('a second stop() resolves only once the teardown of the first has completed (one shared teardown)', async () => {
    const { mock, rt } = setup();
    await rt.start();
    const gate = deferred<void>();
    mock.removeGate = gate;
    let firstDone = false;
    let secondDone = false;
    const first = rt.stop().then(() => (firstDone = true));
    const second = rt.stop().then(() => (secondDone = true));
    await settle(100);
    expect(secondDone).toBe(false); // the native handles are still being removed
    expect(firstDone).toBe(false);
    expect(mock.removed).toBe(0);
    gate.resolve();
    await Promise.all([first, second]);
    expect(mock.removed).toBe(3); // lifecycle, pageChanged and dataRequest handles
    await rt.stop(); // a later call after completion resolves at once
    expect(mock.removed).toBe(3);
  });

  it('a failed start() followed by stop() stays terminal: no retry afterwards', async () => {
    const { mock, rt } = setup();
    mock.addListenerError = { code: 'bugsee.addListener.unavailable' };
    await expect(rt.start()).rejects.toBeDefined();
    await rt.stop();
    mock.addListenerError = undefined;
    await expect(rt.start()).rejects.toMatchObject({ code: 'bugsee.runtime.invalid' });
  });
});
