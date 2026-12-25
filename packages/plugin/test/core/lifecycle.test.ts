import { describe, expect, it } from 'vitest';
import { LifecycleHub, statusForEvent, type LifecycleNotice, type SdkStatus } from '../../src/core/lifecycle';
import { BugseeError } from '../../src/core/errors';
import { MockBridge, deferred, flushMicrotasks } from './mock-bridge';

async function started(): Promise<{ m: MockBridge; hub: LifecycleHub; notices: LifecycleNotice[] }> {
  const m = new MockBridge();
  const hub = new LifecycleHub(m.bridge);
  const notices: LifecycleNotice[] = [];
  hub.on((n) => notices.push(n));
  await hub.start();
  return { m, hub, notices };
}

describe('lifecycle', () => {
  it('derives status only for the four transitions', () => {
    expect(statusForEvent('Launching')).toBe('launching');
    expect(statusForEvent('Launched')).toBe('launched');
    expect(statusForEvent('Stopping')).toBe('stopping');
    expect(statusForEvent('Stopped')).toBe('stopped');
    for (const n of [
      'RelaunchedAfterCrash',
      'BeforeReportAssembled',
      'AfterReportUploaded',
      'launched',
      'LAUNCHED',
      'Launched ',
      '',
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
    ]) {
      expect(statusForEvent(n), n).toBeUndefined();
    }
  });

  it('passes the name through UNCHANGED, including unknown names, and reports no status change', async () => {
    const { m, hub, notices } = await started();
    m.emitLifecycle({ name: 'SomeFutureEvent', data: '{"a":1}' });
    m.emitLifecycle({ name: 'com.bugsee.lifecycle.Launched', data: null }); // prefix not stripped here: unknown name
    expect(notices.map((n) => n.event.name)).toEqual(['SomeFutureEvent', 'com.bugsee.lifecycle.Launched']);
    expect(notices.every((n) => n.status === null)).toBe(true);
    expect(notices[0]!.event.data).toBe('{"a":1}');
    expect(hub.status).toBeUndefined();
  });

  it('does not change status on report-carrying events after Launched, and never exposes report evidence', async () => {
    const { m, hub, notices } = await started();
    m.emitLifecycle({ name: 'Launched', data: null });
    for (const n of ['RelaunchedAfterCrash', 'BeforeReportAssembled', 'AfterReportAssembled', 'ReportAssemblyFailed']) {
      m.emitLifecycle({ name: n, data: '{"id":"r1"}' });
    }
    expect(hub.status).toBe('launched');
    expect(notices.slice(1).every((n) => n.status === null)).toBe(true);
    expect(Object.keys(notices[1]!)).toEqual(['event', 'status']); // no report field exists
  });

  it('follows the full status sequence including a relaunch', async () => {
    const { m, hub, notices } = await started();
    for (const n of ['Launching', 'Launched', 'Stopping', 'Stopped', 'Launching']) m.emitLifecycle({ name: n, data: null });
    expect(notices.map((x) => x.status)).toEqual(['launching', 'launched', 'stopping', 'stopped', 'launching']);
    expect(hub.status).toBe('launching');
  });

  it('applies status before any listener runs, status listeners before generic ones', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    const seen: string[] = [];
    hub.on((n) => seen.push(`event:${n.event.name}:${hub.status}`));
    hub.onStatus((s) => seen.push(`status:${s}:${hub.status}`));
    await hub.start();
    m.emitLifecycle({ name: 'Launched', data: null });
    expect(seen).toEqual(['status:launched:launched', 'event:Launched:launched']);
  });

  it('listener errors (sync and async) never propagate and later listeners still run', async () => {
    const m = new MockBridge();
    const lines: string[] = [];
    const hub = new LifecycleHub(m.bridge, (l) => lines.push(l));
    const ran: string[] = [];
    hub.onStatus(() => {
      throw new TypeError('SECRET status');
    });
    hub.on(() => {
      throw new RangeError('SECRET event');
    });
    hub.on(async () => {
      throw new SyntaxError('SECRET async');
    });
    hub.on(() => ran.push('third'));
    await hub.start();
    expect(() => m.emitLifecycle({ name: 'Launched', data: null })).not.toThrow();
    await flushMicrotasks();
    expect(ran).toEqual(['third']);
    expect(hub.status).toBe('launched');
    expect(lines.join('|')).toContain('TypeError');
    expect(lines.join('|')).toContain('SyntaxError');
    expect(lines.join('|')).not.toContain('SECRET');
  });

  it('ignores malformed payloads without throwing', async () => {
    const { m, hub, notices } = await started();
    for (const p of [null, undefined, 5, {}, { name: 5 }, 'Launched']) {
      expect(() => m.emitLifecycle(p)).not.toThrow();
    }
    expect(notices).toHaveLength(0);
    expect(hub.status).toBeUndefined();
    m.emitLifecycle({ name: 'X', data: 5 });
    expect(notices[0]!.event.data).toBeNull();
  });

  it('unsubscribe stops delivery; start is idempotent; stop removes the native listener', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    const got: string[] = [];
    const off = hub.on((n) => got.push(n.event.name));
    await Promise.all([hub.start(), hub.start()]);
    expect(m.named('addListener').map((c) => c.args)).toEqual(['lifecycle', 'pageChanged']);
    m.emitLifecycle({ name: 'A', data: null });
    off();
    m.emitLifecycle({ name: 'B', data: null });
    expect(got).toEqual(['A']);
    await hub.stop();
    expect(m.removed).toBe(2);
    expect(m.listeners['lifecycle']).toHaveLength(0);
    expect(m.listeners['pageChanged']).toHaveLength(0);
  });

  it('stop() racing a pending start removes the listener that arrives late', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    const p = hub.start();
    await hub.stop();
    await p;
    expect(m.removed).toBe(1);
  });

  it('a failed subscription rejects with a code only', async () => {
    const m = new MockBridge();
    m.addListenerError = Object.assign(new Error('SECRET'), { code: 'bugsee.lifecycle.unavailable' });
    const hub = new LifecycleHub(m.bridge);
    const err = (await hub.start().catch((e) => e)) as BugseeError;
    expect(err).toBeInstanceOf(BugseeError);
    expect(err.code).toBe('bugsee.lifecycle.unavailable');
    expect(err.message).not.toContain('SECRET');
  });

  it('status type stays in the closed set', async () => {
    const { m, hub } = await started();
    const all: Array<SdkStatus | undefined> = [];
    for (const n of ['Launching', 'Whatever', 'Stopped']) {
      m.emitLifecycle({ name: n, data: null });
      all.push(hub.status);
    }
    expect(all).toEqual(['launching', 'launching', 'stopped']);
  });

  it('stale start/stop/start: the stale run removes ITS OWN handle and leaves the live one subscribed', async () => {
    const m = new MockBridge();
    const g = deferred<void>();
    m.gates = [g];
    const hub = new LifecycleHub(m.bridge);
    const first = hub.start(); // pending on the gate
    await hub.stop();
    await hub.start(); // second run completes at once
    expect(m.listeners['lifecycle']).toHaveLength(1);
    g.resolve();
    await first;
    expect(m.removed).toBe(1); // the stale run's lifecycle handle (it never got to subscribe pageChanged)
    expect(m.listeners['lifecycle']).toHaveLength(1); // the live ones survive
    expect(m.listeners['pageChanged']).toHaveLength(1);
    const got: string[] = [];
    hub.on((n) => got.push(n.event.name));
    m.emitLifecycle({ name: 'X', data: null });
    expect(got).toEqual(['X']);
  });
});

describe('status seed from getStatus (contract A1)', () => {
  it('subscribes first, THEN asks native for the status', async () => {
    const m = new MockBridge();
    await new LifecycleHub(m.bridge).start();
    expect(m.calls.map((c) => c.method)).toEqual(['addListener', 'addListener', 'getStatus']);
  });

  it('WebView reload: subscribing after Launched seeds the status, notifies status listeners and flushes held output', async () => {
    const m = new MockBridge();
    m.nativeStatus = 'launched';
    const hub = new LifecycleHub(m.bridge);
    const seen: string[] = [];
    hub.onStatus((s) => seen.push(s));
    await hub.start();
    expect(hub.status).toBe('launched');
    expect(seen).toEqual(['launched']);
  });

  it('each native status maps to the same JS status; unknown and garbage leave it unknown', async () => {
    for (const [native, expected] of [['launching', 'launching'], ['launched', 'launched'], ['stopping', 'stopping'], ['stopped', 'stopped'], ['unknown', undefined], ['bogus', undefined], ['', undefined], ['Launched', undefined]] as const) {
      const m = new MockBridge();
      m.nativeStatus = native;
      const hub = new LifecycleHub(m.bridge);
      await hub.start();
      expect(hub.status, native).toBe(expected);
    }
  });

  it('a rejected or throwing getStatus is "unknown" and start still resolves', async () => {
    for (const how of ['rejects', 'throws'] as const) {
      const m = new MockBridge();
      const lines: string[] = [];
      m[how]['getStatus'] = Object.assign(new Error('SECRET'), { code: 'bugsee.getStatus.unavailable' });
      const hub = new LifecycleHub(m.bridge, (l) => lines.push(l));
      await expect(hub.start()).resolves.toBeUndefined();
      expect(hub.status).toBeUndefined();
      expect(lines.join('')).not.toContain('SECRET');
    }
  });

  it('a malformed getStatus answer is unknown', async () => {
    const m = new MockBridge();
    m.nativeStatus = () => Promise.resolve(null as never);
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    expect(hub.status).toBeUndefined();
  });

  it('race: a status EVENT that arrives before the seed answer wins over the seed', async () => {
    const m = new MockBridge();
    const d = deferred<{ status: string }>();
    m.nativeStatus = () => d.promise;
    const hub = new LifecycleHub(m.bridge);
    const p = hub.start();
    await flushMicrotasks();
    m.emitLifecycle({ name: 'Stopped', data: null }); // arrives while getStatus is pending
    d.resolve({ status: 'launched' });
    await p;
    expect(hub.status).toBe('stopped');
  });

  it('race: a status event AFTER the seed overrides it; a non-status event does not block the seed', async () => {
    const m = new MockBridge();
    const d = deferred<{ status: string }>();
    m.nativeStatus = () => d.promise;
    const hub = new LifecycleHub(m.bridge);
    const p = hub.start();
    await flushMicrotasks();
    m.emitLifecycle({ name: 'RelaunchedAfterCrash', data: null });
    d.resolve({ status: 'launching' });
    await p;
    expect(hub.status).toBe('launching');
    m.emitLifecycle({ name: 'Launched', data: null });
    expect(hub.status).toBe('launched');
  });

  it('a seed from a stale run (stop during getStatus) is not applied', async () => {
    const m = new MockBridge();
    const d = deferred<{ status: string }>();
    m.nativeStatus = () => d.promise;
    const hub = new LifecycleHub(m.bridge);
    const p = hub.start();
    await flushMicrotasks();
    await hub.stop();
    d.resolve({ status: 'launched' });
    await p;
    expect(hub.status).toBeUndefined();
  });

  it('page token (A21): unread until start, seeded from getStatus, independent of the status answer', async () => {
    const m = new MockBridge();
    m.nativePage = 7;
    const hub = new LifecycleHub(m.bridge);
    expect(hub.page()).toBeUndefined();
    await hub.start();
    expect(hub.page()).toBe(7);
    expect(hub.status).toBeUndefined(); // status 'unknown' but the page was still taken
  });

  it('refreshPage re-reads, updates page() and returns the new value', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    expect(hub.page()).toBe(1);
    m.nativePage = 2;
    expect(await hub.refreshPage()).toBe(2);
    expect(hub.page()).toBe(2);
    expect(m.named('getStatus')).toHaveLength(2);
  });

  it('refreshPage never throws: rejection, sync throw and malformed answers give undefined and keep the last value', async () => {
    const m = new MockBridge();
    const lines: string[] = [];
    const hub = new LifecycleHub(m.bridge, (l) => lines.push(l));
    await hub.start();
    m.rejects['getStatus'] = Object.assign(new Error('SECRET'), { code: 'bugsee.getStatus.unavailable' });
    expect(await hub.refreshPage()).toBeUndefined();
    delete m.rejects['getStatus'];
    m.throws['getStatus'] = new Error('SECRET');
    expect(await hub.refreshPage()).toBeUndefined();
    delete m.throws['getStatus'];
    for (const bad of [null, undefined, {}, { status: 'launched' }, { page: '3' }, { page: 1.5 }, { page: NaN }, 'x']) {
      m.nativeStatus = () => Promise.resolve(bad as never);
      expect(await hub.refreshPage(), String(JSON.stringify(bad))).toBeUndefined();
    }
    expect(hub.page()).toBe(1);
    expect(lines.join('')).not.toContain('SECRET');
  });

  it('a malformed page at start leaves the page unread while the status seed still works', async () => {
    const m = new MockBridge();
    m.nativePage = 'x';
    m.nativeStatus = 'launched';
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    expect(hub.page()).toBeUndefined();
    expect(hub.status).toBe('launched');
  });

  it('LifecycleHub satisfies the PageTokenSource interface', async () => {
    const m = new MockBridge();
    const src: import('../../src/core/deps').PageTokenSource = new LifecycleHub(m.bridge);
    expect(typeof src.page).toBe('function');
    expect(typeof src.refreshPage).toBe('function');
  });

  it('stop() racing a start that is pending on the SECOND subscription removes both handles', async () => {
    const m = new MockBridge();
    const g1 = deferred<void>();
    const g2 = deferred<void>();
    m.gates = [g1, g2];
    const hub = new LifecycleHub(m.bridge);
    const p = hub.start();
    g1.resolve();
    await flushMicrotasks();
    await hub.stop();
    g2.resolve();
    await p;
    expect(m.removed).toBe(2);
    expect(m.listeners['lifecycle']).toHaveLength(0);
    expect(m.listeners['pageChanged']).toHaveLength(0);
  });
});

describe('pageChanged (A22)', () => {
  it('updates page() and notifies listeners with the integer page, in order', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    const got: number[] = [];
    hub.onPageChanged((p) => got.push(p));
    await hub.start();
    expect(hub.page()).toBe(1);
    m.emitPageChanged({ page: 2 });
    expect(hub.page()).toBe(2);
    m.emitPageChanged({ page: 2 }); // same number still notifies: the registry must invalidate again
    m.emitPageChanged({ page: 5 });
    expect(got).toEqual([2, 2, 5]);
    expect(hub.page()).toBe(5);
  });

  it('ignores malformed payloads: no update, no notification, no throw', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    const got: number[] = [];
    hub.onPageChanged((p) => got.push(p));
    await hub.start();
    for (const bad of [null, undefined, 5, 'x', {}, { page: '2' }, { page: 1.5 }, { page: NaN }, { page: null }]) {
      expect(() => m.emitPageChanged(bad)).not.toThrow();
    }
    expect(got).toEqual([]);
    expect(hub.page()).toBe(1);
  });

  it('listener errors (sync and async) never propagate; later listeners still run; unsubscribe works', async () => {
    const m = new MockBridge();
    const lines: string[] = [];
    const hub = new LifecycleHub(m.bridge, (l) => lines.push(l));
    const ran: number[] = [];
    hub.onPageChanged(() => {
      throw new TypeError('SECRET');
    });
    hub.onPageChanged((async () => {
      throw new RangeError('SECRET');
    }) as never);
    const off = hub.onPageChanged((p) => ran.push(p));
    await hub.start();
    expect(() => m.emitPageChanged({ page: 3 })).not.toThrow();
    await flushMicrotasks();
    expect(ran).toEqual([3]);
    expect(hub.page()).toBe(3);
    expect(lines.join('|')).toContain('TypeError');
    expect(lines.join('|')).not.toContain('SECRET');
    off();
    m.emitPageChanged({ page: 4 });
    expect(ran).toEqual([3]);
  });

  it('a pageChanged event that arrives while the start getStatus is pending beats the (older) answer', async () => {
    const m = new MockBridge();
    const d = deferred<{ status: string; page: number }>();
    m.nativeStatus = () => d.promise;
    const hub = new LifecycleHub(m.bridge);
    const p = hub.start();
    await flushMicrotasks();
    m.emitPageChanged({ page: 9 });
    d.resolve({ status: 'unknown', page: 8 });
    await p;
    expect(hub.page()).toBe(9);
  });

  it('after stop() events are no longer delivered', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    const got: number[] = [];
    hub.onPageChanged((p) => got.push(p));
    await hub.start();
    await hub.stop();
    m.emitPageChanged({ page: 2 });
    expect(got).toEqual([]);
  });

  it('a failing pageChanged subscription rejects with a code only and leaves no lifecycle listener behind', async () => {
    const m = new MockBridge();
    const orig = m.bridge.addListener.bind(m.bridge) as (n: string, l: never) => Promise<unknown>;
    (m.bridge as unknown as { addListener: unknown }).addListener = (n: string, l: never) =>
      n === 'pageChanged' ? Promise.reject(Object.assign(new Error('SECRET'), { code: 'bugsee.pageChanged.unavailable' })) : orig(n, l);
    const hub = new LifecycleHub(m.bridge);
    const err = (await hub.start().catch((e) => e)) as Error & { code: string };
    expect(err.code).toBe('bugsee.pageChanged.unavailable');
    expect(err.message).not.toContain('SECRET');
    expect(m.listeners['lifecycle']).toHaveLength(0);
  });

  it('the web fallback accepts a pageChanged listener as a harmless no-op', async () => {
    const { createUnavailableBridge } = await import('../../src/core/native');
    const h = await createUnavailableBridge().addListener('pageChanged', () => undefined);
    await expect(h.remove()).resolves.toBeUndefined();
  });

  it('refreshPage: a pageChanged event delivered while getStatus is in flight is NOT overwritten by the older answer', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    const d = deferred<{ status: string; page: number }>();
    m.nativeStatus = () => d.promise;
    const p = hub.refreshPage();
    await flushMicrotasks();
    m.emitPageChanged({ page: 4 }); // native bumped to 4 after it computed the answer {page: 3}
    d.resolve({ status: 'unknown', page: 3 });
    expect(await p).toBe(4); // the newer value is returned too
    expect(hub.page()).toBe(4);
  });

  it('refreshPage: an answer that races a stop() does not resurrect the token', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    const d = deferred<{ status: string; page: number }>();
    m.nativeStatus = () => d.promise;
    const p = hub.refreshPage();
    await flushMicrotasks();
    await hub.stop();
    d.resolve({ status: 'unknown', page: 3 });
    await p;
    expect(hub.page()).toBeUndefined();
  });
});

describe('stop() resets derived state', () => {
  it('status and page token are cleared by stop()', async () => {
    const m = new MockBridge();
    m.nativeStatus = 'launched';
    m.nativePage = 4;
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    expect(hub.status).toBe('launched');
    expect(hub.page()).toBe(4);
    await hub.stop();
    expect(hub.status).toBeUndefined();
    expect(hub.page()).toBeUndefined();
  });

  it('launched -> stop -> start with a REJECTING getStatus: network events are HELD, not sent into a stopped SDK', async () => {
    const { JsFilters } = await import('../../src/core/filters');
    const { WrapperChannel } = await import('../../src/core/channel');
    const { fakeSafety } = await import('./mock-bridge');
    const m = new MockBridge();
    m.nativeStatus = 'launched';
    const hub = new LifecycleHub(m.bridge);
    const ch = new WrapperChannel(m.bridge, hub, new JsFilters(), fakeSafety());
    await hub.start();
    expect(await ch.networkEvent({ stage: 'request' })).toBe('submitted');
    await hub.stop();
    m.rejects['getStatus'] = { code: 'bugsee.getStatus.unavailable' };
    await hub.start();
    expect(await ch.networkEvent({ stage: 'request' })).toBe('queued');
    expect(await ch.log({ message: 'x', level: 3 })).toBe('queued');
    expect(m.named('channelNetworkEvent')).toHaveLength(1);
  });

  it('same with an `unknown` answer after restart', async () => {
    const { JsFilters } = await import('../../src/core/filters');
    const { WrapperChannel } = await import('../../src/core/channel');
    const { fakeSafety } = await import('./mock-bridge');
    const m = new MockBridge();
    m.nativeStatus = 'launched';
    const hub = new LifecycleHub(m.bridge);
    const ch = new WrapperChannel(m.bridge, hub, new JsFilters(), fakeSafety());
    await hub.start();
    await hub.stop();
    m.nativeStatus = 'unknown';
    await hub.start();
    expect(await ch.networkEvent({ stage: 'request' })).toBe('queued');
  });
});
