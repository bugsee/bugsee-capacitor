// Customer lifecycle observation (gap #48): onLifecycleEvent, onStatusChange, isLaunched. No new native methods.
import { describe, expect, it } from 'vitest';
import { LIFECYCLE_EVENT_NAMES } from '../packages/plugin/src/index';
import { createBugsee } from '../packages/plugin/src/testing';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';

function setup(platform = 'android') {
  const mock = new MockBridge();
  const lines: string[] = [];
  const bugsee = createBugsee({ bridge: mock.bridge, platform, sink: (l) => lines.push(l), window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => Promise.resolve(), eventTarget: { addEventListener() {}, removeEventListener() {} } });
  return { mock, bugsee, lines };
}

describe('lifecycle events', () => {
  it('delivers every event with name and data, in order, including unknown names', async () => {
    const { mock, bugsee } = setup();
    const seen: unknown[] = [];
    bugsee.onLifecycleEvent((e) => seen.push(e));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'AfterReportUploaded', data: '{"a":1}' });
    mock.emitLifecycle({ name: 'FutureEvent' });
    await flushMicrotasks();
    expect(seen).toEqual([
      { name: 'Launching', data: null },
      { name: 'AfterReportUploaded', data: '{"a":1}' },
      { name: 'FutureEvent', data: null },
    ]);
  });

  it('is not replayed to a listener added later', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched', data: null });
    const seen: string[] = [];
    bugsee.onLifecycleEvent((e) => seen.push(e.name));
    expect(seen).toEqual([]);
    mock.emitLifecycle({ name: 'BlackoutStarted', data: null });
    expect(seen).toEqual(['BlackoutStarted']);
  });

  it('remove() stops delivery and is idempotent', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    const seen: string[] = [];
    const sub = bugsee.onLifecycleEvent((e) => seen.push(e.name));
    mock.emitLifecycle({ name: 'Launching' });
    sub.remove();
    sub.remove();
    mock.emitLifecycle({ name: 'Launched' });
    expect(seen).toEqual(['Launching']);
  });

  it('a throwing or rejecting listener breaks neither other listeners nor the SDK, and its text is not logged', async () => {
    const { mock, bugsee, lines } = setup();
    const seen: string[] = [];
    bugsee.onLifecycleEvent(() => {
      throw new Error('secret-text');
    });
    bugsee.onLifecycleEvent(() => Promise.reject(new TypeError('secret-text')));
    bugsee.onStatusChange(() => {
      throw new Error('secret-text');
    });
    bugsee.onStatusChange(() => Promise.reject(new TypeError('secret-text')));
    bugsee.onLifecycleEvent((e) => seen.push(e.name));
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    await flushMicrotasks();
    expect(seen).toEqual(['launched', 'Launched']);
    expect(bugsee.isLaunched()).toBe(true);
    expect(lines.join('\n')).not.toContain('secret-text');
    expect(lines.filter((l) => l.includes('lifecycle.listener'))).toHaveLength(4); // 2 event + 2 status failures, thrown and rejected
  });

  it('listeners survive stop and relaunch', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onLifecycleEvent((e) => seen.push(e.name));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    await bugsee.stop();
    mock.emitLifecycle({ name: 'Ignored' }); // the native listener handle was removed: nothing arrives while stopped
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching' });
    expect(seen).toEqual(['Launched', 'Launching']);
  });

  it('rejects a non-function synchronously with a code', () => {
    const { bugsee } = setup();
    expect(() => bugsee.onLifecycleEvent(null as never)).toThrowError(expect.objectContaining({ code: 'bugsee.onLifecycleEvent.invalid' }));
    expect(() => bugsee.onStatusChange('x' as never)).toThrowError(expect.objectContaining({ code: 'bugsee.onStatusChange.invalid' }));
  });

  it('a status listener removed by an earlier one during a dispatch still hears that status', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    const seen: string[] = [];
    let second: { remove(): void } | undefined;
    bugsee.onStatusChange(() => second?.remove());
    second = bugsee.onStatusChange((s) => seen.push(s));
    mock.emitLifecycle({ name: 'Launching' });
    mock.emitLifecycle({ name: 'Launched' });
    expect(seen).toEqual(['launching']);
  });

  it('exports the known event names, frozen', () => {
    expect([...LIFECYCLE_EVENT_NAMES]).toEqual(['Launching', 'Launched', 'Stopping', 'Stopped', 'BlackoutStarted', 'BlackoutEnded', 'RelaunchedAfterCrash', 'BeforeReportShown', 'AfterReportShown', 'BeforeReportAssembled', 'AfterReportAssembled', 'ReportAssemblyFailed', 'BeforeReportUploaded', 'AfterReportUploaded', 'ReportUploadFailed', 'ReportUploadFailedWithFutureRetry']);
    expect(Object.isFrozen(LIFECYCLE_EVENT_NAMES)).toBe(true);
    expect(new Set(LIFECYCLE_EVENT_NAMES).size).toBe(LIFECYCLE_EVENT_NAMES.length);
  });
});

describe('status changes and isLaunched', () => {
  it('reports transitions only, not other events, and tracks isLaunched', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    expect(bugsee.isLaunched()).toBe(false);
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching' });
    expect(bugsee.isLaunched()).toBe(false);
    mock.emitLifecycle({ name: 'Launched' });
    expect(bugsee.isLaunched()).toBe(true);
    mock.emitLifecycle({ name: 'BlackoutStarted' });
    mock.emitLifecycle({ name: 'Stopping' });
    expect(bugsee.isLaunched()).toBe(false);
    mock.emitLifecycle({ name: 'Stopped' });
    expect(seen).toEqual(['launching', 'launched', 'stopping', 'stopped']);
  });

  it('a stop delivers no stopped when no status was ever delivered', async () => {
    const { bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN); // native reported unknown and no event arrived
    await bugsee.stop();
    expect(seen).toEqual([]);
  });

  it('a status repeated within one session reaches status listeners once and event listeners twice', async () => {
    const { mock, bugsee } = setup();
    const status: string[] = [];
    const events: string[] = [];
    bugsee.onStatusChange((s) => status.push(s));
    bugsee.onLifecycleEvent((e) => events.push(e.name));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    mock.emitLifecycle({ name: 'Launched' });
    expect(status).toEqual(['launched']);
    expect(events).toEqual(['Launched', 'Launched']);
  });

  it('is not replayed to a status listener added late; getStatus and isLaunched give the current state', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await flushMicrotasks();
    expect(seen).toEqual([]);
    expect(bugsee.getStatus()).toBe('launched');
    expect(bugsee.isLaunched()).toBe(true);
  });

  it('a listener added before launch hears the status native already holds', async () => {
    const { mock, bugsee } = setup();
    mock.nativeStatus = 'launched';
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    expect(seen).toEqual(['launched']);
    expect(bugsee.isLaunched()).toBe(true);
  });

  it('isLaunched reads false while a native stop is still pending', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    const gate = deferred<void>();
    const realStop = mock.bridge.stop.bind(mock.bridge);
    mock.bridge.stop = async (a) => (await gate.promise, realStop(a));
    const stopping = bugsee.stop();
    await flushMicrotasks();
    expect(mock.named('stop')).toHaveLength(0); // native stop is held open
    expect(bugsee.isLaunched()).toBe(false);
    gate.resolve();
    await stopping;
  });

  it('isLaunched is false after stop', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    await bugsee.stop();
    expect(bugsee.isLaunched()).toBe(false);
  });
});

describe('platform without a native SDK', () => {
  it('validates, registers nothing, one diagnostic, never touches native', async () => {
    const { mock, bugsee, lines } = setup('web');
    const sub = bugsee.onLifecycleEvent(() => {});
    bugsee.onStatusChange(() => {});
    sub.remove();
    expect(bugsee.isLaunched()).toBe(false);
    expect(() => bugsee.onLifecycleEvent(1 as never)).toThrowError(expect.objectContaining({ code: 'bugsee.onLifecycleEvent.invalid' }));
    expect(() => bugsee.onStatusChange(1 as never)).toThrowError(expect.objectContaining({ code: 'bugsee.onStatusChange.invalid' }));
    expect(lines.filter((l) => l.includes('unsupported'))).toHaveLength(1); // one in total
    expect(mock.calls).toHaveLength(0);
  });
});

describe('stop and failure edges', () => {
  it('delivers stopped itself when native stop completes without the Stopped event', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    await bugsee.stop();
    expect(seen).toEqual(['launched', 'stopped']);
  });

  it('does not repeat stopped when the event did arrive, nor re-announce it on relaunch', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    mock.emitLifecycle({ name: 'Stopped' });
    await bugsee.stop();
    mock.nativeStatus = 'stopped';
    await bugsee.launch(TOKEN);
    expect(seen).toEqual(['launched', 'stopped']);
  });

  it('a listener removed by an earlier listener still gets the current event', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    const seen: string[] = [];
    let second: { remove(): void } | undefined;
    bugsee.onLifecycleEvent(() => second?.remove());
    second = bugsee.onLifecycleEvent((e) => seen.push(e.name));
    mock.emitLifecycle({ name: 'Launching' });
    mock.emitLifecycle({ name: 'Launched' });
    expect(seen).toEqual(['Launching']);
  });
});

describe('detach and stop edges', () => {
  it('a hub whose native listener stayed registered after stop does not feed listeners twice after a relaunch', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onLifecycleEvent((e) => seen.push(e.name));
    await bugsee.launch(TOKEN);
    const old = [...mock.listeners['lifecycle']!];
    await bugsee.stop();
    mock.listeners['lifecycle']!.push(...old); // the old native listener stayed registered
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'BlackoutStarted' });
    expect(seen).toEqual(['BlackoutStarted']);
  });

  it('events native emits while stopping reach listeners', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    const gate = deferred<void>();
    const realStop = mock.bridge.stop.bind(mock.bridge);
    mock.bridge.stop = async (a) => (await gate.promise, realStop(a));
    const stopping = bugsee.stop();
    await flushMicrotasks(); // the native stop is now pending
    mock.emitLifecycle({ name: 'Stopping' });
    mock.emitLifecycle({ name: 'Stopped' });
    expect(seen).toEqual(['launched', 'stopping', 'stopped']);
    gate.resolve();
    await stopping;
    expect(seen).toEqual(['launched', 'stopping', 'stopped']);
  });

  it('a failed native stop delivers no stopped', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    mock.rejects['stop'] = new Error('x');
    await expect(bugsee.stop()).rejects.toBeDefined();
    expect(seen).toEqual(['launched']);
    expect(bugsee.isLaunched()).toBe(false); // documented: the SDK may still run, the wrapper has detached
  });

  it('status subscription remove() stops delivery', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    const sub = bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    sub.remove();
    mock.emitLifecycle({ name: 'Launched' });
    expect(seen).toEqual([]);
  });
});

describe('subscriptions and refused launches', () => {
  it('the same function registered twice is two subscriptions', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    const seen: string[] = [];
    const fn = (e: { name: string }) => seen.push(e.name);
    const a = bugsee.onLifecycleEvent(fn);
    bugsee.onLifecycleEvent(fn);
    a.remove();
    mock.emitLifecycle({ name: 'Launching' });
    expect(seen).toEqual(['Launching']);
  });
  it('a launch that native rejects does not leave status listeners on launching', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    mock.rejects['launch'] = new Error('x');
    mock.nativeStatus = 'launching'; // heard from the seed, then native refuses the launch
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    expect(seen).toEqual(['launching', 'stopped']);
  });
});

describe('more stop and launch edges', () => {
  it('a failure before native launch is called leaves a heard launching alone', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    mock.nativeStatus = 'launching';
    mock.addListenerErrorFor['dataRequest'] = new Error('x'); // fails after the hub seeded, before native launch
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    expect(mock.named('launch')).toHaveLength(0);
    expect(seen).toEqual(['launching']);
  });

  it('after Launched and a failure in the page-ready step, stopped is delivered and the runtime is detached', async () => {
    const mock = new MockBridge();
    let fail!: () => void;
    const ready = new Promise<void>((_, reject) => (fail = () => reject(new Error('x'))));
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => ready, eventTarget: { addEventListener() {}, removeEventListener() {} } });
    const status: string[] = [];
    const events: string[] = [];
    bugsee.onStatusChange((s) => status.push(s));
    bugsee.onLifecycleEvent((e) => events.push(e.name));
    const launching = bugsee.launch(TOKEN);
    launching.catch(() => undefined);
    await flushMicrotasks();
    mock.emitLifecycle({ name: 'Launched' });
    fail();
    await expect(launching).rejects.toBeDefined();
    mock.emitLifecycle({ name: 'BlackoutStarted' }); // the cleanup stop tore the listeners down first
    expect(events).toEqual(['Launched']);
    expect(status).toEqual(['launched', 'stopped']);
    expect(bugsee.isLaunched()).toBe(false);
  });

  it('the facade stopped also follows a lost Stopped after Stopping was heard', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    const gate = deferred<void>();
    const realStop = mock.bridge.stop.bind(mock.bridge);
    mock.bridge.stop = async (a) => (await gate.promise, realStop(a));
    const stopping = bugsee.stop();
    await flushMicrotasks();
    mock.emitLifecycle({ name: 'Stopping' });
    gate.resolve();
    await stopping;
    expect(seen).toEqual(['launched', 'stopping', 'stopped']);
  });

  it('a live Launching event followed by a refused native launch ends with stopped', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    let reject!: (e: unknown) => void;
    mock.bridge.launch = () => new Promise((_, r) => (reject = r));
    const launching = bugsee.launch(TOKEN);
    launching.catch(() => undefined);
    await flushMicrotasks();
    mock.emitLifecycle({ name: 'Launching' });
    reject(new Error('x'));
    await expect(launching).rejects.toBeDefined();
    expect(seen).toEqual(['launching', 'stopped']);
  });

  it('a refused launch does not contradict a launched status seeded from an already-running SDK', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    mock.nativeStatus = 'launched';
    mock.rejects['launch'] = new Error('x');
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    expect(seen).toEqual(['launched']);
    expect(bugsee.isLaunched()).toBe(false); // the runtime is gone even though the status was not contradicted
  });

  it('listeners survive a failed launch and hear the next successful one', async () => {
    const { mock, bugsee } = setup();
    const events: string[] = [];
    bugsee.onLifecycleEvent((e) => events.push(e.name));
    mock.rejects['launch'] = new Error('x');
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    delete mock.rejects['launch'];
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    expect(events).toEqual(['Launched']);
  });

  it('a failed cleanup stop after a failed launch delivers no stopped; the retried stop does', async () => {
    const mock = new MockBridge();
    let fail!: () => void;
    const ready = new Promise<void>((_, reject) => (fail = () => reject(new Error('x'))));
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => ready, eventTarget: { addEventListener() {}, removeEventListener() {} } });
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    const launching = bugsee.launch(TOKEN);
    launching.catch(() => undefined);
    await flushMicrotasks();
    mock.emitLifecycle({ name: 'Launched' });
    mock.rejects['stop'] = new Error('x');
    fail();
    await expect(launching).rejects.toBeDefined();
    expect(seen).toEqual(['launched']);
    delete mock.rejects['stop'];
    await bugsee.stop();
    expect(seen).toEqual(['launched', 'stopped']);
  });
});

describe('stop then launch without awaiting', () => {
  it('delivers the facade stopped once, before the new session', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    bugsee.onStatusChange((s) => seen.push(s));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    const stopping = bugsee.stop();
    const relaunch = bugsee.launch(TOKEN);
    await stopping;
    await relaunch;
    mock.emitLifecycle({ name: 'Launching' });
    expect(seen).toEqual(['launched', 'stopped', 'launching']);
  });

  it('a listener may call stop() from inside its callback without breaking delivery', async () => {
    const { mock, bugsee } = setup();
    const seen: string[] = [];
    let stopped: Promise<void> | undefined;
    bugsee.onLifecycleEvent(() => (stopped ??= bugsee.stop()));
    bugsee.onLifecycleEvent((e) => seen.push(e.name));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    expect(seen).toEqual(['Launched']);
    await expect(stopped).resolves.toBeUndefined();
    expect(bugsee.isLaunched()).toBe(false);
    expect(mock.named('stop')).toHaveLength(1);
  });

  it('a status listener added between sessions does not hear a repeated stopped seed', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launched' });
    await bugsee.stop();
    const late: string[] = [];
    bugsee.onStatusChange((s) => late.push(s));
    mock.nativeStatus = 'stopped';
    await bugsee.launch(TOKEN);
    expect(late).toEqual([]);
  });
});

describe('events while launch() is in flight', () => {
  it('are delivered before the launch promise settles', async () => {
    const mock = new MockBridge();
    let release!: () => void;
    const ready = new Promise<void>((resolve) => (release = resolve));
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => ready, eventTarget: { addEventListener() {}, removeEventListener() {} } });
    const seen: string[] = [];
    bugsee.onLifecycleEvent((e) => seen.push(e.name));
    const launching = bugsee.launch(TOKEN);
    await flushMicrotasks();
    mock.emitLifecycle({ name: 'Launching' });
    mock.emitLifecycle({ name: 'Launched' });
    expect(seen).toEqual(['Launching', 'Launched']);
    expect(bugsee.isLaunched()).toBe(true);
    release();
    await launching;
  });
});
