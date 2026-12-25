import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BODY_ABSENCE_REASONS,
  FLUSH_CHUNK,
  LOG_LEVEL,
  LOG_SOURCE,
  NETWORK_EVENT_FIELDS,
  RESPONSE_CODE_MAX,
  RESPONSE_CODE_MIN,
  WrapperChannel,
  breadcrumbTimestamp,
  type ChannelOptions,
} from '../../src/core/channel';
import { JsFilters, type FilterDecision } from '../../src/core/filters';
import { LifecycleHub } from '../../src/core/lifecycle';
import { MockBridge, deferred, fakeSafety, flushMicrotasks } from './mock-bridge';

const NOW = 1_700_000_000_000;

async function setup(opts: ChannelOptions & { filters?: JsFilters; lines?: string[] } = {}) {
  const m = new MockBridge();
  m.clock = NOW;
  const hub = new LifecycleHub(m.bridge);
  await hub.start();
  const filters = opts.filters ?? new JsFilters();
  const safety = fakeSafety();
  const lines = opts.lines ?? [];
  const channel = new WrapperChannel(m.bridge, hub, filters, safety, {
    sink: (l) => lines.push(l),
    ...opts,
  });
  const status = async (...names: string[]) => {
    for (const n of names) m.emitLifecycle({ name: n, data: null });
    await flushMicrotasks();
  };
  return { m, hub, filters, channel, status, safety, lines };
}

type LogArgs = { tag: string; message: string; level: number; source: number; timestamp: number };
const nets = (m: MockBridge) =>
  m.named('channelNetworkEvent').map((c) => JSON.parse((c.args as { json: string }).json) as Record<string, unknown>);
const net = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ stage: 'request', ...extra });
const logs = (m: MockBridge): LogArgs[] => m.named('channelLog').map((c) => c.args as LogArgs);
const crumbs = (m: MockBridge) =>
  m.named('channelBreadcrumb').map((c) => ({
    ...(c.args as { json: string }),
    body: JSON.parse((c.args as { json: string }).json) as Record<string, unknown>,
  }));

describe('logs: pre-launch policy KEEP, stamped with the SDK clock', () => {
  it('holds before Launching and submits in order when status reaches Launching', async () => {
    const { m, channel, status } = await setup();
    let t = 100;
    m.clock = () => ++t;
    const outcomes = await Promise.all([
      channel.log({ message: 'a', level: LOG_LEVEL.Info }),
      channel.log({ message: 'b', level: LOG_LEVEL.Info }),
    ]);
    expect(outcomes).toEqual(['queued', 'queued']);
    expect(logs(m)).toHaveLength(0);
    await status('Launching');
    expect(logs(m).map((l) => [l.message, l.timestamp])).toEqual([['a', 101], ['b', 102]]);
  });

  it('the stamp is the clock at PRODUCTION, not at submit', async () => {
    const { m, channel, status } = await setup();
    m.clock = 5_000;
    await channel.log({ message: 'early', level: 3 });
    m.clock = 9_000;
    await status('Launching');
    expect(logs(m)[0]!.timestamp).toBe(5_000);
    expect(m.named('channelNow')).toHaveLength(1); // not re-read at submit
  });

  it('submits directly (no queue) while Launched, and the status change is visible first', async () => {
    const { m, channel, status } = await setup();
    await status('Launching', 'Launched');
    expect(await channel.log({ message: 'x', level: 3 })).toBe('submitted');
    expect(logs(m)).toHaveLength(1);
  });

  it('ordering: queued line is submitted before a line produced after the status change', async () => {
    const { m, channel, status } = await setup();
    const a = channel.log({ message: 'A', level: 3 });
    await flushMicrotasks();
    m.emitLifecycle({ name: 'Launching', data: null }); // flush A synchronously
    const b = channel.log({ message: 'B', level: 3 });
    expect(await a).toBe('queued');
    await b;
    await status();
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']);
  });

  it('a direct event whose status closes while its filter runs is held RAW and flushed on the next Launching', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    const d = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    f.set('log', () => d.promise);
    const p = channel.log({ message: 'slow', level: 3 });
    await status('Stopped');
    f.set('log', (e: { tag: string; message: string; level: number }) => ({ drop: false, event: { ...e, message: e.message + '!' } }));
    d.resolve({ drop: false, event: { tag: '', message: 'ignored', level: 3 } });
    expect(await p).toBe('queued');
    expect(logs(m)).toHaveLength(0);
    await status('Launching');
    expect(logs(m).map((l) => l.message)).toEqual(['slow!']); // RAW text, filtered with the filter current at flush
  });

  it('keeps production order even when the bridge answers clock reads out of order', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    const gates = [deferred<{ ms: number }>(), deferred<{ ms: number }>()];
    let i = 0;
    m.clock = () => gates[i++]!.promise;
    const a = channel.log({ message: 'A', level: 3 });
    const b = channel.log({ message: 'B', level: 3 });
    gates[1]!.resolve({ ms: 20 });
    await flushMicrotasks();
    expect(logs(m)).toHaveLength(0); // B waits for A's clock
    gates[0]!.resolve({ ms: 10 });
    await Promise.all([a, b]);
    expect(logs(m).map((l) => [l.message, l.timestamp])).toEqual([['A', 10], ['B', 20]]);
  });

  it('a slow filter on one line does not hold later lines back (they carry their own stamp)', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    const d = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    f.set('log', (e: { tag: string; message: string; level: number }) =>
      e.message === 'A' ? d.promise : { drop: false, event: e },
    );
    const a = channel.log({ message: 'A', level: 3 });
    await channel.log({ message: 'B', level: 3 });
    expect(logs(m).map((l) => l.message)).toEqual(['B']);
    d.resolve({ drop: false, event: { tag: '', message: 'A', level: 3 } });
    await a;
    expect(logs(m).map((l) => l.message)).toEqual(['B', 'A']);
  });

  it('during Stopping and after Stopped lines are held (nothing is submitted, A6) and flushed on the next Launching', async () => {
    const { m, channel, status } = await setup();
    await status('Launching', 'Launched', 'Stopping');
    expect(await channel.log({ message: 'while-stopping', level: 3 })).toBe('queued');
    await status('Stopped');
    expect(await channel.log({ message: 'while-stopped', level: 3 })).toBe('queued');
    expect(logs(m)).toHaveLength(0);
    await status('Launching');
    expect(logs(m).map((l) => l.message)).toEqual(['while-stopping', 'while-stopped']);
  });

  it('non-status events never flush', async () => {
    const { m, channel, status } = await setup();
    await channel.log({ message: 'x', level: 3 });
    await status('RelaunchedAfterCrash', 'BeforeReportAssembled', 'SomethingNew', 'Stopped');
    expect(logs(m)).toHaveLength(0);
  });
});

describe('logs: source, tag, validation, clock failures', () => {
  it('missing or invalid source resolves to Custom; the five allowed sources pass; Bugsee=4 never does', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    const cases: Array<[unknown, number]> = [
      [undefined, 98], [null, 98], [4, 98], [99, 98], [3, 98], [-1, 98], [NaN, 98], ['5', 98], [1.5, 98],
      [0, 0], [1, 1], [2, 2], [5, 5], [98, 98],
    ];
    for (const [src] of cases) await channel.log({ message: 'x', level: 3, source: src as number });
    expect(logs(m).map((l) => l.source)).toEqual(cases.map((c) => c[1]));
    expect(LOG_SOURCE.Custom).toBe(98);
  });

  it('tag defaults to empty; non-string tag is replaced', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    await channel.log({ message: 'x', level: 3 });
    await channel.log({ message: 'x', level: 3, tag: 5 as never });
    await channel.log({ message: 'x', level: 3, tag: 'T' });
    expect(logs(m).map((l) => l.tag)).toEqual(['', '', 'T']);
  });

  it('invalid input is dropped without touching the bridge or the filter', async () => {
    const f = new JsFilters();
    const spy = vi.fn(() => ({ drop: true }) as never);
    f.set('log', spy);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    for (const bad of [null, undefined, 5, {}, { message: 5, level: 3 }, { message: 'x' }, { message: 'x', level: 9 }, { message: 'x', level: 2.5 }, { message: 'x', level: '3' }, { message: null, level: 3 }]) {
      expect(await channel.log(bad as never)).toBe('dropped-invalid');
    }
    expect(spy).not.toHaveBeenCalled();
    expect(m.calls.filter((c) => !['addListener', 'getStatus'].includes(c.method))).toHaveLength(0);
  });

  const clockCases: Array<[string, (m: MockBridge) => void]> = [
    ['rejects', (m) => { m.rejects['channelNow'] = { code: 'bugsee.channelNow.unavailable', message: 'SECRET' }; }],
    ['throws synchronously', (m) => { m.throws['channelNow'] = new Error('SECRET'); }],
    ['returns NaN', (m) => { m.clock = NaN; }],
    ['returns Infinity', (m) => { m.clock = Infinity; }],
    ['returns 0', (m) => { m.clock = 0; }],
    ['returns a negative', (m) => { m.clock = -5; }],
    ['returns no ms', (m) => { m.clock = () => ({} as { ms: number }); }],
    ['returns a string ms', (m) => { m.clock = () => ({ ms: '5' as unknown as number }); }],
    ['returns null', (m) => { m.clock = () => null as never; }],
  ];
  for (const [name, arrange] of clockCases) {
    it(`an unreadable SDK clock (${name}) stamps -1, never Date.now()`, async () => {
      const { m, channel, status } = await setup();
      arrange(m);
      await status('Launched');
      expect(await channel.log({ message: 'x', level: 3 })).toBe('submitted');
      expect(logs(m)[0]!.timestamp).toBe(-1);
    });
  }

  it('a clock read that never answers yields -1 after the clock timeout', async () => {
    vi.useFakeTimers();
    try {
      const { m, channel, status } = await setup({ clockTimeoutMs: 1000 });
      m.hangs.add('channelNow');
      await status('Launched');
      const p = channel.log({ message: 'x', level: 3 });
      await vi.advanceTimersByTimeAsync(999);
      expect(logs(m)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toBe('submitted');
      expect(logs(m)[0]!.timestamp).toBe(-1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces lone surrogates in tag and message before the call crosses', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    await channel.log({ message: 'cut\uD83D', level: 3, tag: '\uDE00t' });
    expect(logs(m)[0]).toMatchObject({ message: 'cut�', tag: '�t' });
  });
});

describe('queue bounds', () => {
  it('drops the OLDEST beyond the cap, counts it, never throws', async () => {
    const { m, channel, status } = await setup({ maxQueue: 3 });
    for (let i = 0; i < 10; i++) await channel.log({ message: `m${i}`, level: 3 });
    expect(channel.stats().queued.log).toBe(3);
    expect(channel.stats().dropped.log).toBe(7);
    await status('Launching');
    expect(logs(m).map((l) => l.message)).toEqual(['m7', 'm8', 'm9']);
    expect(channel.stats().queued.log).toBe(0);
  });

  it('each kind has its own queue and counter', async () => {
    const { channel } = await setup({ maxQueue: 2 });
    for (let i = 0; i < 4; i++) await channel.networkEvent(net({ id: String(i) }));
    for (let i = 0; i < 3; i++) await channel.breadcrumb({ message: 'b', level: 'info' });
    await channel.log({ message: 'l', level: 3 });
    expect(channel.stats()).toEqual({
      queued: { log: 1, network: 2, breadcrumb: 2 },
      dropped: { log: 0, network: 2, breadcrumb: 1 },
      invalid: { log: 0, network: 0, breadcrumb: 0 },
    });
  });

  it('a cap below 1 is treated as 1', async () => {
    const { channel } = await setup({ maxQueue: 0 });
    await channel.log({ message: 'a', level: 3 });
    await channel.log({ message: 'b', level: 3 });
    expect(channel.stats().queued.log).toBe(1);
  });
});

describe('network events', () => {
  it('are held through Launching and submitted when Launched', async () => {
    const { m, channel, status } = await setup();
    await channel.networkEvent(net({ url: 'u1' }));
    await status('Launching');
    expect(await channel.networkEvent(net({ url: 'u2' }))).toBe('queued');
    expect(nets(m)).toHaveLength(0);
    await status('Launched');
    expect(nets(m).map((n) => n['url'])).toEqual(['u1', 'u2']);
    expect(await channel.networkEvent(net({ url: 'u3' }))).toBe('submitted');
  });

  it('are held again during Stopping and Stopped', async () => {
    const { m, channel, status } = await setup();
    await status('Launched', 'Stopping');
    expect(await channel.networkEvent(net({ a: 1 }))).toBe('dropped-invalid'); // unknown field `a`
    expect(await channel.networkEvent(net({ url: 'x' }))).toBe('queued');
    expect(nets(m)).toHaveLength(0);
  });

  it('while Launching, logs flow but the network queue stays held; Launched flushes the network queue once', async () => {
    const { m, channel, status } = await setup();
    await channel.networkEvent(net());
    await channel.log({ message: 'l', level: 3 });
    await status('Launching');
    expect(m.named('channelLog')).toHaveLength(1);
    expect(nets(m)).toHaveLength(0);
    await status('Launched');
    expect(m.named('channelLog')).toHaveLength(1);
    expect(nets(m)).toHaveLength(1);
  });

  it('send exactly {json} (native always filters, A2) through the injected Safety', async () => {
    const { m, channel, status, safety } = await setup();
    await status('Launched');
    const before = safety.calls;
    await channel.networkEvent(net({ url: 'x\uD800', headers: { ['k\uDC00']: 'v' } }));
    expect(safety.calls).toBeGreaterThan(before);
    const args = m.named('channelNetworkEvent')[0]!.args as Record<string, unknown>;
    expect(Object.keys(args)).toEqual(['json']);
    expect(JSON.parse(args['json'] as string)).toEqual({ stage: 'request', url: 'x\uFFFD', headers: { 'k\uFFFD': 'v' } });
  });

  it('does not read the SDK clock (the value would be discarded)', async () => {
    const { m, channel, status } = await setup();
    await channel.networkEvent(net()); // held
    await status('Launched');
    await channel.networkEvent(net()); // direct
    expect(m.named('channelNow')).toHaveLength(0);
  });

  it('rejects non-object input and survives a Safety that throws', async () => {
    const { channel, status } = await setup();
    await status('Launched');
    for (const bad of [null, undefined, 'str', 5, [1, 2]]) expect(await channel.networkEvent(bad as never)).toBe('dropped-invalid');
    const cyc: Record<string, unknown> = { stage: 'request' };
    cyc['self'] = cyc;
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    const ch = new WrapperChannel(m.bridge, hub, new JsFilters(), { toJsonText: JSON.stringify });
    m.emitLifecycle({ name: 'Launched', data: null });
    expect(await ch.networkEvent(cyc)).toBe('dropped-invalid');
    expect(m.named('channelNetworkEvent')).toHaveLength(0);
  });
});

describe('network events: A2 schema is enforced locally before anything crosses', () => {
  const valid = net({
    id: 'i', timestamp: 5, mechanism: 'fetch', method: 'GET', url: 'u', redirectedUrl: 'r', headers: { a: 'b' }, body: 'b',
    size: 1, bodyByteSize: 2, bodyAbsenceReason: 'no_data', responseCode: 200, statusText: 's', errorShortMessage: 'e',
    errorDescription: 'd', timings: { t: 1 }, webSocketEventType: 'w',
  });

  it('accepts a full valid event and the field list matches the contract names', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    expect(await channel.networkEvent(valid)).toBe('submitted');
    expect(nets(m)[0]).toEqual(valid);
    expect(Object.keys(NETWORK_EVENT_FIELDS).sort()).toEqual(Object.keys(valid).sort());
  });

  it('bodyAbsenceReason: the five contract strings pass; anything else is invalid; null is absent', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    for (const r of BODY_ABSENCE_REASONS) expect(await channel.networkEvent(net({ bodyAbsenceReason: r })), r).toBe('submitted');
    for (const r of ['x', '', 'NO_DATA', 'no_data ', 'noData', 5, true]) {
      expect(await channel.networkEvent(net({ bodyAbsenceReason: r })), String(r)).toBe('dropped-invalid');
    }
    expect(await channel.networkEvent(net({ bodyAbsenceReason: null }))).toBe('submitted');
    expect(nets(m)).toHaveLength(6);
    expect('bodyAbsenceReason' in nets(m)[5]!).toBe(false);
  });

  it('a filter returning an unknown bodyAbsenceReason is a non-decision', async () => {
    const f = new JsFilters();
    f.set('network', ((e: object) => ({ drop: false, event: { ...e, bodyAbsenceReason: 'whatever' } })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    expect(await channel.networkEvent(net())).toBe('dropped-filter');
    expect(nets(m)).toHaveLength(0);
  });

  it('numeric ranges (A23): size/bodyByteSize non-negative integers; responseCode 0 or 100..599', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    const ok: Array<Record<string, unknown>> = [
      { size: 0 }, { size: 123456789 }, { bodyByteSize: 0 }, { bodyByteSize: 5 },
      { responseCode: 0 }, { responseCode: 100 }, { responseCode: 200 }, { responseCode: 404 }, { responseCode: 599 },
    ];
    for (const e of ok) expect(await channel.networkEvent(net(e)), JSON.stringify(e)).toBe('submitted');
    const bad: Array<Record<string, unknown>> = [
      { size: -1 }, { size: 1.5 }, { bodyByteSize: -1 }, { bodyByteSize: 0.1 },
      { responseCode: -1 }, { responseCode: 1 }, { responseCode: 99 }, { responseCode: 600 }, { responseCode: 200.5 }, { responseCode: 1000 },
    ];
    for (const e of bad) expect(await channel.networkEvent(net(e)), JSON.stringify(e)).toBe('dropped-invalid');
    expect(nets(m)).toHaveLength(ok.length);
    expect(channel.stats().invalid.network).toBe(bad.length);
  });

  it('a filter returning an out-of-range number is a non-decision', async () => {
    const f = new JsFilters();
    f.set('network', ((e: object) => ({ drop: false, event: { ...e, responseCode: 700 } })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    expect(await channel.networkEvent(net({ responseCode: 200 }))).toBe('dropped-filter');
    expect(nets(m)).toHaveLength(0);
  });

  it('the ranges equal the A23 "Network numbers" text of docs/bridge-contract.md', () => {
    const doc = readFileSync(resolve(__dirname, '../../../../docs/bridge-contract.md'), 'utf8');
    const line = /\*\*Network numbers\.\*\*([^\n]*)/.exec(doc);
    expect(line, 'A23 Network numbers line not found').not.toBeNull();
    expect(line![1]).toMatch(/`size`, `bodyByteSize`: non-negative integers/);
    const rc = /`responseCode`: integer 0 \(none\) or (\d+)\.\.(\d+)/.exec(line![1]!);
    expect(rc, 'responseCode range not found').not.toBeNull();
    expect([Number(rc![1]), Number(rc![2])]).toEqual([RESPONSE_CODE_MIN, RESPONSE_CODE_MAX]);
  });

  it('the bodyAbsenceReason list equals the one in docs/bridge-contract.md (A21)', () => {
    const doc = readFileSync(resolve(__dirname, '../../../../docs/bridge-contract.md'), 'utf8');
    const line = /`bodyAbsenceReason` \(A2\) is one of:([^\n]*?);/.exec(doc);
    expect(line, 'A21 bodyAbsenceReason line not found').not.toBeNull();
    const listed = Array.from(line![1]!.matchAll(/`([a-z_]+)`/g), (x) => x[1]);
    expect(listed).toHaveLength(5);
    expect([...BODY_ABSENCE_REASONS].sort()).toEqual([...listed].sort());
  });

  it('the field list and types equal the A2 paragraph of docs/bridge-contract.md', () => {
    const doc = readFileSync(resolve(__dirname, '../../../../docs/bridge-contract.md'), 'utf8');
    const a2 = /\*\*A2\.[^\n]*\n([^\n]*)\n/.exec(doc);
    expect(a2, 'A2 paragraph not found').not.toBeNull();
    const fields: Record<string, string> = {};
    for (const m of a2![1]!.matchAll(/`([A-Za-z]+)` \((?:required )?(string|number|object)/g)) fields[m[1]!] = m[2]!;
    const ours = Object.fromEntries(Object.entries(NETWORK_EVENT_FIELDS).map(([k, t]) => [k, t === 'stringMap' ? 'object' : t]));
    expect(Object.keys(fields).length).toBeGreaterThanOrEqual(18);
    expect(ours).toEqual(fields);
  });

  const bad: Array<[string, Record<string, unknown>]> = [
    ['missing stage', { url: 'u' }],
    ['empty stage', { stage: '' }],
    ['non-string stage', { stage: 5 }],
    ['unknown field', net({ requiresFiltering: false })],
    ['unknown field (case)', net({ URL: 'x' })],
    ['url not a string', net({ url: 5 })],
    ['responseCode not a number', net({ responseCode: '200' })],
    ['timestamp as string', net({ timestamp: '1' })],
    ['headers value not a string', net({ headers: { a: 1 } })],
    ['headers an array', net({ headers: ['a'] })],
    ['timings not an object', net({ timings: 'x' })],
    ['body an array', net({ body: ['x'] })],
    ['header value an array', net({ headers: { a: ['x'] } })],
  ];
  for (const [name, ev] of bad) {
    it(`rejects ${name} with a code-only diagnostic, counts it, and drops the event`, async () => {
      const lines: string[] = [];
      const { m, channel, status } = await setup({ lines });
      await status('Launched');
      expect(await channel.networkEvent(ev)).toBe('dropped-invalid');
      expect(nets(m)).toHaveLength(0);
      expect(channel.stats().invalid.network).toBe(1);
      expect(lines).toContain('bugsee: channelNetworkEvent bugsee.channelNetworkEvent.invalid');
    });
  }

  it('null in an optional field means ABSENT: it is stripped (recursively) instead of dropping the event', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    expect(
      await channel.networkEvent(net({ redirectedUrl: null, body: null, headers: { a: 'b', c: null }, timings: { x: null, y: 1 } })),
    ).toBe('submitted');
    expect(nets(m)[0]).toEqual({ stage: 'request', headers: { a: 'b' }, timings: { y: 1 } });
  });

  it('null stage is still a missing required field; array header values stay invalid and are counted', async () => {
    const { channel, status } = await setup();
    await status('Launched');
    expect(await channel.networkEvent(net({ stage: null }))).toBe('dropped-invalid');
    expect(await channel.networkEvent(net({ headers: { a: ['x'] } }))).toBe('dropped-invalid');
    expect(channel.stats().invalid.network).toBe(2);
  });

  it('a filter that returns an event with a null optional field is accepted (null = absent)', async () => {
    const f = new JsFilters();
    f.set('network', ((e: object) => ({ drop: false, event: { ...e, redirectedUrl: null } })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    expect(await channel.networkEvent(net())).toBe('submitted');
    expect(nets(m)[0]).toEqual({ stage: 'request' });
  });

  it('also rejects a held event before it is held (nothing queues)', async () => {
    const { channel } = await setup();
    expect(await channel.networkEvent(net({ bogus: 1 }))).toBe('dropped-invalid');
    expect(channel.stats().queued.network).toBe(0);
  });

  it('a filter that returns an event violating the schema is a non-decision (dropped)', async () => {
    const f = new JsFilters();
    f.set('network', ((e: object) => ({ drop: false, event: { ...e, extra: 1 } })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    expect(await channel.networkEvent(net())).toBe('dropped-filter');
    expect(nets(m)).toHaveLength(0);
  });
});

describe('breadcrumbs: level by name', () => {
  it('sends the shared lowercase name, not an integer', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    for (const level of ['debug', 'info', 'warning', 'error', 'fatal'] as const) {
      expect(await channel.breadcrumb({ message: 'm', level })).toBe('submitted');
    }
    expect(crumbs(m).map((c) => c.body['level'])).toEqual(['debug', 'info', 'warning', 'error', 'fatal']);
  });

  it('rejects an unknown level BEFORE anything crosses and before the filter runs', async () => {
    const f = new JsFilters();
    const spy = vi.fn();
    f.set('breadcrumb', spy as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    for (const level of ['Debug', 'WARN', 'verbose', 'trace', '', 'critical', 3, null, undefined, 'info ']) {
      expect(await channel.breadcrumb({ message: 'm', level: level as never })).toBe('dropped-invalid');
    }
    expect(spy).not.toHaveBeenCalled();
    expect(m.named('channelBreadcrumb')).toHaveLength(0);
    expect(m.named('channelNow')).toHaveLength(0);
  });

  it('forwards only the known breadcrumb fields: a filter cannot inject a timestamp or an unknown key', async () => {
    const f = new JsFilters();
    f.set('breadcrumb', ((e: Record<string, unknown>) => ({ drop: false, event: { ...e, timestamp: 'x', injected: 1 } })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    expect(await channel.breadcrumb({ message: 'm', level: 'info' })).toBe('submitted');
    const body = crumbs(m)[0]!.body;
    expect(body).not.toHaveProperty('injected');
    expect(body).not.toHaveProperty('timestamp'); // a direct crumb with no supplied time sends none
  });

  it('has no requiresFiltering parameter any more (A3): the call is exactly {json}', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    await channel.breadcrumb({ message: 'm', level: 'info', requiresFiltering: false } as never);
    const args = m.named('channelBreadcrumb')[0]!.args as Record<string, unknown>;
    expect(Object.keys(args)).toEqual(['json']);
    expect(JSON.parse(args['json'] as string)).not.toHaveProperty('requiresFiltering');
  });

  it('is held until Launching like a log; invalid data is rejected', async () => {
    const { m, channel, status } = await setup();
    expect(await channel.breadcrumb({ message: 'm', level: 'info' })).toBe('queued');
    expect(await channel.breadcrumb({ message: 'm', level: 'info', data: 'x' as never })).toBe('dropped-invalid');
    expect(await channel.breadcrumb({ level: 'info' } as never)).toBe('dropped-invalid');
    await status('Launching');
    expect(crumbs(m)).toHaveLength(1);
  });

  it('carries category, type and data; defaults are empty strings', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    await channel.breadcrumb({ message: 'm', level: 'info', category: 'nav', type: 'navigation', data: { to: '/a' } });
    await channel.breadcrumb({ message: 'm2', level: 'error' });
    expect(crumbs(m)[0]!.body).toMatchObject({ category: 'nav', type: 'navigation', data: { to: '/a' } });
    expect(crumbs(m)[1]!.body).toMatchObject({ category: '', type: '' });
    expect('data' in crumbs(m)[1]!.body).toBe(false);
  });
});

describe('breadcrumbs: timestamp (A3)', () => {
  const stamp = (m: MockBridge) => crumbs(m)[0]!.body['timestamp'];
  // [name, provided, now, expected sent]  (undefined = NO timestamp key: the SDK stamps it)
  const table: Array<[string, unknown, number, number | undefined]> = [
    ['valid in-range time', NOW - 5_000, NOW, NOW - 5_000],
    ['equal to now', NOW, NOW, NOW],
    ['missing', undefined, NOW, undefined],
    ['zero', 0, NOW, undefined],
    ['negative', -10, NOW, undefined],
    ['later than now', NOW + 60_000, NOW, undefined],
    ['NaN', NaN, NOW, undefined],
    ['Infinity', Infinity, NOW, undefined],
    ['non-number', '123', NOW, undefined],
    ['valid time, clock unreadable', 123_456, -1, 123_456],
    ['missing, clock unreadable', undefined, -1, undefined],
    ['zero, clock unreadable', 0, -1, undefined],
  ];
  for (const [name, provided, now, expected] of table) {
    it(`pure rule: ${name}`, () => {
      expect(breadcrumbTimestamp(provided, now)).toBe(expected);
    });
    it(`through the channel (direct): ${name}`, async () => {
      const { m, channel, status } = await setup();
      m.clock = now;
      await status('Launched');
      await channel.breadcrumb({ message: 'm', level: 'info', timestamp: provided as number });
      const body = crumbs(m)[0]!.body;
      if (expected === undefined) expect('timestamp' in body).toBe(false);
      else expect(body['timestamp']).toBe(expected);
      expect(stamp(m)).toBe(expected);
    });
  }

  it('a direct crumb with no time sends no timestamp (the clock is read at production for a possible re-hold)', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    await channel.breadcrumb({ message: 'm', level: 'info' });
    expect(m.named('channelNow')).toHaveLength(1);
    expect('timestamp' in crumbs(m)[0]!.body).toBe(false);
  });

  it('a HELD crumb carries the SDK-clock time of its production, not the flush time', async () => {
    const { m, channel, status } = await setup();
    m.clock = 5_000;
    await channel.breadcrumb({ message: 'early', level: 'info' });
    m.clock = 9_000;
    await status('Launching');
    expect(stamp(m)).toBe(5_000);
  });

  it('a HELD crumb with an unreadable clock sends no timestamp', async () => {
    const { m, channel, status } = await setup();
    m.rejects['channelNow'] = { code: 'bugsee.channelNow.unavailable' };
    await channel.breadcrumb({ message: 'early', level: 'info' });
    await status('Launching');
    expect('timestamp' in crumbs(m)[0]!.body).toBe(false);
  });
});

describe('filters through the channel (fail closed, nothing original passes)', () => {
  const sets: Array<[string, () => unknown]> = [
    ['throws', () => { throw new Error('SECRET'); }],
    ['rejects', () => Promise.reject(new Error('SECRET'))],
    ['returns the original', () => 'original'],
    ['returns undefined', () => undefined],
    ['returns keep without event', () => ({ drop: false })],
    ['explicitly drops', () => ({ drop: true })],
  ];
  for (const [name, fn] of sets) {
    it(`log filter that ${name} -> nothing crosses`, async () => {
      const f = new JsFilters();
      f.set('log', fn as never);
      const { m, channel, status } = await setup({ filters: f });
      await status('Launched');
      expect(await channel.log({ message: 'secret', level: 3 })).toBe('dropped-filter');
      expect(logs(m)).toHaveLength(0);
    });
    it(`network filter that ${name} -> nothing crosses, also for events held before launch`, async () => {
      const f = new JsFilters();
      f.set('network', fn as never);
      const { m, channel, status } = await setup({ filters: f });
      expect(await channel.networkEvent(net({ url: 'secret' }))).toBe('queued'); // held RAW (A7)
      await status('Launching', 'Launched');
      expect(nets(m)).toHaveLength(0);
      expect(channel.stats().queued.network).toBe(0);
      expect(await channel.networkEvent(net({ url: 'secret2' }))).toBe('dropped-filter');
      expect(nets(m)).toHaveLength(0);
    });
    it(`breadcrumb filter that ${name} -> nothing crosses`, async () => {
      const f = new JsFilters();
      f.set('breadcrumb', fn as never);
      const { m, channel, status } = await setup({ filters: f });
      await status('Launched');
      expect(await channel.breadcrumb({ message: 'secret', level: 'info' })).toBe('dropped-filter');
      expect(crumbs(m)).toHaveLength(0);
    });
  }

  it('a hanging filter drops at the deadline (fake timers) and the line never crosses, even after launch', async () => {
    vi.useFakeTimers();
    try {
      const f = new JsFilters({ deadlineMs: 9000 });
      f.set('log', (() => new Promise(() => undefined)) as never);
      const { m, channel, status } = await setup({ filters: f });
      await status('Launched');
      const p = channel.log({ message: 'x', level: 3 });
      await vi.advanceTimersByTimeAsync(9000);
      expect(await p).toBe('dropped-filter');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(logs(m)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the filter can modify the message, tag and level; source and timestamp stay ours', async () => {
    const f = new JsFilters();
    f.set('log', ((e: { tag: string; message: string; level: number }) => ({
      drop: false,
      event: { ...e, message: 'REDACTED', tag: 'T', level: 1, source: 4, timestamp: 1 },
    })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    await channel.log({ message: 'password', level: 3, source: LOG_SOURCE.StdErr });
    expect(logs(m)[0]).toEqual({ tag: 'T', message: 'REDACTED', level: 1, source: 2, timestamp: NOW });
  });

  it('a filter that returns a breadcrumb with an unknown level is a non-decision', async () => {
    const f = new JsFilters();
    f.set('breadcrumb', ((e: object) => ({ drop: false, event: { ...e, level: 'verbose' } })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    expect(await channel.breadcrumb({ message: 'm', level: 'info' })).toBe('dropped-filter');
    expect(crumbs(m)).toHaveLength(0);
  });

  it('a filter change applies to events that START after it; clearing mid-flight drops the in-flight line', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    const d = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    f.set('log', () => d.promise);
    const inflight = channel.log({ message: 'in-flight', level: 3 });
    f.set('log', null);
    const after = channel.log({ message: 'after-clear', level: 3 });
    d.resolve({ drop: false, event: { tag: '', message: 'in-flight', level: 3 } });
    expect(await inflight).toBe('dropped-filter');
    expect(await after).toBe('submitted');
    expect(logs(m).map((l) => l.message)).toEqual(['after-clear']);
  });

  it('the filter runs once per event and in JS (the channel installs nothing natively)', async () => {
    const f = new JsFilters();
    const spy = vi.fn((e: unknown) => ({ drop: false, event: e }));
    f.set('log', spy as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    await channel.log({ message: 'x', level: 3 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(m.calls.map((c) => c.method).filter((n) => /filter/i.test(n))).toEqual([]);
  });
});

describe('no-throw guarantees', () => {
  it('bridge rejections and sync throws never escape; diagnostics carry codes only', async () => {
    const lines: string[] = [];
    const { m, channel, status } = await setup({ lines });
    await status('Launched');
    m.rejects['channelLog'] = Object.assign(new Error('user token=SECRET'), { code: 'bugsee.channelLog.failed' });
    m.throws['channelBreadcrumb'] = new TypeError('SECRET');
    m.rejects['channelNetworkEvent'] = { code: 'SECRET', message: 'SECRET' };
    expect(await channel.log({ message: 'x', level: 3 })).toBe('dropped-failed');
    expect(await channel.breadcrumb({ message: 'x', level: 'info' })).toBe('dropped-failed');
    expect(await channel.networkEvent(net())).toBe('dropped-failed');
    const all = lines.join('\n');
    expect(all).toContain('bugsee.channelLog.failed');
    expect(all).toContain('bugsee.channelBreadcrumb.failed');
    expect(all).toContain('bugsee.channelNetworkEvent.failed');
    expect(all).not.toContain('SECRET');
  });

  it('a failing flush submit does not stop the rest of the queue', async () => {
    const { m, channel, status } = await setup();
    await channel.log({ message: '1', level: 3 });
    await channel.log({ message: '2', level: 3 });
    m.rejects['channelLog'] = { code: 'bugsee.channelLog.unavailable' };
    await status('Launching');
    expect(logs(m)).toHaveLength(2);
  });

  it('a throwing diagnostic sink does not break the channel', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    m.emitLifecycle({ name: 'Launched', data: null });
    const ch = new WrapperChannel(m.bridge, hub, new JsFilters(), fakeSafety(), {
      sink: () => {
        throw new Error('sink');
      },
    });
    m.rejects['channelLog'] = { code: 'bugsee.channelLog.failed' };
    await expect(ch.log({ message: 'x', level: 3 })).resolves.toBe('dropped-failed');
  });

  it('the forwarders never block: they return promises and do not wait for the bridge', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    m.hangs.add('channelLog');
    const p = channel.log({ message: 'x', level: 3 });
    expect(p).toBeInstanceOf(Promise);
    await flushMicrotasks();
    expect(logs(m)).toHaveLength(1); // the call was made; we simply do not wait on it elsewhere
  });

  it('a throwing Safety is contained for every kind', async () => {
    const m = new MockBridge();
    const hub = new LifecycleHub(m.bridge);
    await hub.start();
    m.emitLifecycle({ name: 'Launched', data: null });
    const ch = new WrapperChannel(m.bridge, hub, new JsFilters(), {
      toJsonText: () => {
        throw new Error('SECRET');
      },
    });
    await expect(ch.breadcrumb({ message: 'x', level: 'info' })).resolves.toBe('dropped-invalid');
    await expect(ch.log({ message: 'x', level: 3 })).resolves.toBe('dropped-invalid');
    await expect(ch.networkEvent(net())).resolves.toBe('dropped-invalid');
  });

  it('dispose stops flushing and clears queues; later calls are dropped', async () => {
    const { m, channel, status } = await setup();
    await channel.log({ message: 'x', level: 3 });
    channel.dispose();
    await status('Launching');
    expect(logs(m)).toHaveLength(0);
    expect(await channel.log({ message: 'y', level: 3 })).toBe('dropped-disposed');
    expect(channel.stats().queued.log).toBe(0);
  });

  it('an in-flight line finishing after dispose is not submitted', async () => {
    const f = new JsFilters();
    const d = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    f.set('log', () => d.promise);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    const p = channel.log({ message: 'x', level: 3 });
    channel.dispose();
    d.resolve({ drop: false, event: { tag: '', message: 'x', level: 3 } });
    expect(await p).toBe('dropped-disposed');
    expect(logs(m)).toHaveLength(0);
  });
});

describe('the crossed payload is the FILTERED event, never the original', () => {
  it('network: a filter that changes url and headers -> the crossed json holds the modified values only', async () => {
    const f = new JsFilters();
    f.set('network', ((e: Record<string, unknown>) => ({
      drop: false,
      event: { ...e, url: 'https://redacted.example/', headers: { authorization: '[removed]' } },
    })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    const original = net({ url: 'https://secret.example/?token=abc', headers: { authorization: 'Bearer abc' } });
    expect(await channel.networkEvent(original)).toBe('submitted');
    const json = (m.named('channelNetworkEvent')[0]!.args as { json: string }).json;
    expect(JSON.parse(json)).toEqual({ stage: 'request', url: 'https://redacted.example/', headers: { authorization: '[removed]' } });
    expect(json).not.toContain('secret');
    expect(json).not.toContain('Bearer');
  });

  it('breadcrumb: a filter that changes message and data -> the crossed json holds the modified values only', async () => {
    const f = new JsFilters();
    f.set('breadcrumb', ((e: Record<string, unknown>) => ({
      drop: false,
      event: { ...e, message: 'redacted', data: { to: '[removed]' } },
    })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    expect(await channel.breadcrumb({ message: 'user 555-1234', level: 'info', data: { to: '/secret' } })).toBe('submitted');
    const json = crumbs(m)[0]!.json;
    expect(crumbs(m)[0]!.body).toMatchObject({ message: 'redacted', data: { to: '[removed]' } });
    expect(json).not.toContain('555');
    expect(json).not.toContain('/secret');
  });

  it('log: same for message', async () => {
    const f = new JsFilters();
    f.set('log', ((e: object) => ({ drop: false, event: { ...e, message: 'redacted' } })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await status('Launched');
    await channel.log({ message: 'card 4111', level: 3 });
    expect(logs(m)[0]!.message).toBe('redacted');
  });

  it('the same holds for events HELD before launch and filtered at flush', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.networkEvent(net({ url: 'secret' }));
    await channel.breadcrumb({ message: 'secret', level: 'info' });
    await channel.log({ message: 'secret', level: 3 });
    f.set('network', ((e: object) => ({ drop: false, event: { ...e, url: 'x' } })) as never);
    f.set('breadcrumb', ((e: object) => ({ drop: false, event: { ...e, message: 'x' } })) as never);
    f.set('log', ((e: object) => ({ drop: false, event: { ...e, message: 'x' } })) as never);
    await status('Launching', 'Launched');
    expect(nets(m)[0]!['url']).toBe('x');
    expect(crumbs(m)[0]!.body['message']).toBe('x');
    expect(logs(m)[0]!.message).toBe('x');
  });
});

describe('held output is RAW and filtered at flush time (contract A7)', () => {
  const redact = ((e: { message: string }) => ({ drop: false, event: { ...e, message: 'REDACTED' } })) as never;

  it('a filter installed AFTER the line was logged but BEFORE launch still redacts it', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'password=hunter2', level: 3 }); // no filter exists yet
    f.set('log', redact);
    await status('Launching');
    expect(logs(m).map((l) => l.message)).toEqual(['REDACTED']);
  });

  it('the filter is not run while the event is held, only at flush', async () => {
    const f = new JsFilters();
    const spy = vi.fn((e: unknown) => ({ drop: false, event: e }));
    f.set('log', spy as never);
    const { channel, status } = await setup({ filters: f });
    await channel.log({ message: 'x', level: 3 });
    await flushMicrotasks();
    expect(spy).not.toHaveBeenCalled();
    await status('Launching');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('the filter current at flush wins over the one current at production (a replaced filter)', async () => {
    const f = new JsFilters();
    f.set('log', ((e: object) => ({ drop: false, event: { ...e, message: 'OLD' } })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'raw', level: 3 });
    f.set('log', ((e: object) => ({ drop: false, event: { ...e, message: 'NEW' } })) as never);
    await status('Launching');
    expect(logs(m)[0]!.message).toBe('NEW');
  });

  it('a filter cleared before the flush means the raw event goes through unfiltered (no filter exists)', async () => {
    const f = new JsFilters();
    f.set('log', (() => ({ drop: true })) as never);
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'raw', level: 3 });
    f.set('log', null);
    await status('Launching');
    expect(logs(m).map((l) => l.message)).toEqual(['raw']);
  });

  it('a filter that throws/drops at flush drops the held event (fail closed)', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'a', level: 3 });
    await channel.log({ message: 'b', level: 3 });
    f.set('log', ((e: { message: string }) => {
      if (e.message === 'a') throw new Error('SECRET');
      return { drop: false, event: e };
    }) as never);
    await status('Launching');
    expect(logs(m).map((l) => l.message)).toEqual(['b']);
  });

  it('a filter cleared while the flush is in flight drops the in-flight held lines', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'a', level: 3 });
    const d = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    f.set('log', () => d.promise);
    await status('Launching');
    f.set('log', null);
    d.resolve({ drop: false, event: { tag: '', message: 'a', level: 3 } });
    await flushMicrotasks();
    expect(logs(m)).toHaveLength(0);
  });

  it('a held event keeps order across flush chunks and is submitted in production order', async () => {
    const { m, channel, status } = await setup();
    const n = FLUSH_CHUNK * 2 + 5;
    for (let i = 0; i < n; i++) await channel.log({ message: String(i), level: 3 });
    await status('Launching');
    await flushMicrotasks(3000);
    expect(logs(m).map((l) => l.message)).toEqual(Array.from({ length: n }, (_, i) => String(i)));
  });

  it('events produced while a flush is running queue behind it (order kept)', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'A', level: 3 });
    const d = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    f.set('log', (e: { tag: string; message: string; level: number }) => (e.message === 'A' ? d.promise : { drop: false, event: e }));
    await status('Launching');
    const b = channel.log({ message: 'B', level: 3 });
    expect(await b).toBe('queued');
    d.resolve({ drop: false, event: { tag: '', message: 'A', level: 3 } });
    await flushMicrotasks(50);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']);
  });

  it('if the status closes mid-flush the unsent items are put back RAW and sent on the next open', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'a', level: 3 });
    await channel.log({ message: 'b', level: 3 });
    const gates = [deferred<FilterDecision<{ tag: string; message: string; level: number }>>(), deferred<FilterDecision<{ tag: string; message: string; level: number }>>()];
    let i = 0;
    f.set('log', () => gates[i++]!.promise);
    await status('Launching');
    await status('Stopping');
    gates[0]!.resolve({ drop: false, event: { tag: '', message: 'a', level: 3 } });
    gates[1]!.resolve({ drop: false, event: { tag: '', message: 'b', level: 3 } });
    await flushMicrotasks(50);
    expect(logs(m)).toHaveLength(0);
    expect(channel.stats().queued.log).toBe(2);
    f.set('log', ((e: { message: string }) => ({ drop: false, event: { ...e, message: e.message.toUpperCase() } })) as never);
    await status('Stopped', 'Launching');
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']); // slot changed: re-filtered raw at the later flush
  });
});

describe('re-held direct events', () => {
  type L = { tag: string; message: string; level: number };
  it('keeps production order [A,B], does not re-filter an unchanged slot (2 calls for 2 lines)', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    const calls: string[] = [];
    const d = deferred<FilterDecision<L>>();
    f.set('log', (e: L) => {
      calls.push(e.message);
      return e.message === 'A' ? d.promise : { drop: false, event: e };
    });
    const a = channel.log({ message: 'A', level: 3 }); // direct, slow filter
    await status('Stopping');
    const b = channel.log({ message: 'B', level: 3 }); // held raw (queued behind)
    d.resolve({ drop: false, event: { tag: '', message: 'A', level: 3 } });
    expect(await a).toBe('queued');
    expect(await b).toBe('queued');
    await status('Stopped', 'Launching');
    await flushMicrotasks(50);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']);
    expect(calls).toEqual(['A', 'B']); // A was NOT filtered a second time
  });

  it('if the filter slot changed, the re-held event is re-filtered raw at flush', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    const d = deferred<FilterDecision<L>>();
    f.set('log', () => d.promise);
    const a = channel.log({ message: 'A', level: 3 });
    await status('Stopping');
    d.resolve({ drop: false, event: { tag: '', message: 'A-old', level: 3 } });
    await a;
    f.set('log', ((e: L) => ({ drop: false, event: { ...e, message: 'A-new' } })) as never);
    await status('Stopped', 'Launching');
    await flushMicrotasks(50);
    expect(logs(m).map((l) => l.message)).toEqual(['A-new']);
  });

  it('a re-held breadcrumb keeps its PRODUCTION stamp', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    const d = deferred<FilterDecision<{ message: string }>>();
    f.set('breadcrumb', ((e: object) => d.promise.then(() => ({ drop: false, event: e }))) as never);
    m.clock = 5_000;
    const p = channel.breadcrumb({ message: 'c', level: 'info' });
    await status('Stopping');
    m.clock = 9_000;
    d.resolve({ drop: false, event: { message: 'c' } });
    await p;
    await status('Stopped', 'Launching');
    await flushMicrotasks(50);
    expect(crumbs(m)[0]!.body['timestamp']).toBe(5_000);
  });

  it('the pass is NOT reused for a filter slot that was cleared and reinstalled (same function)', async () => {
    const f = new JsFilters();
    const { channel, status } = await setup({ filters: f });
    await status('Launching');
    let calls = 0;
    const d = deferred<FilterDecision<L>>();
    const fn = (e: L) => {
      calls++;
      return calls === 1 ? d.promise : { drop: false as const, event: e };
    };
    f.set('log', fn);
    const a = channel.log({ message: 'A', level: 3 });
    await status('Stopping');
    f.set('log', null);
    f.set('log', fn);
    d.resolve({ drop: false, event: { tag: '', message: 'A', level: 3 } });
    await a; // cleared mid-flight -> dropped
    expect(calls).toBe(1);
  });
});

describe('production order across stop/relaunch for direct events', () => {
  type L = { tag: string; message: string; level: number };
  afterEach(() => vi.useRealTimers());

  it('a direct event with a slow filter is submitted BEFORE later held events that flush after relaunch', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    const d = deferred<FilterDecision<L>>();
    f.set('log', (e: L) => (e.message === 'A' ? d.promise : { drop: false, event: e }));
    const a = channel.log({ message: 'A', level: 3 }); // direct, slow filter
    await status('Stopping');
    const b = channel.log({ message: 'B', level: 3 }); // held
    await status('Stopped', 'Launching'); // flush starts: it must wait for A
    await flushMicrotasks(50);
    expect(logs(m)).toHaveLength(0);
    d.resolve({ drop: false, event: { tag: '', message: 'A', level: 3 } });
    expect(await a).toBe('submitted');
    await b;
    await flushMicrotasks(50);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']);
  });

  it('a hung direct filter does not stall later items forever: A is dropped at ITS deadline, then B flows', async () => {
    vi.useFakeTimers();
    const f = new JsFilters({ deadlineMs: 9000 });
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    f.set('log', (e: L) => (e.message === 'A' ? (new Promise(() => undefined) as never) : { drop: false, event: e }));
    const a = channel.log({ message: 'A', level: 3 });
    await status('Stopping');
    await channel.log({ message: 'B', level: 3 });
    await status('Stopped', 'Launching');
    await vi.advanceTimersByTimeAsync(8999);
    expect(logs(m)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(await a).toBe('dropped-filter'); // fail closed, never passed through
    await vi.advanceTimersByTimeAsync(10);
    expect(logs(m).map((l) => l.message)).toEqual(['B']);
  });

  it('a direct event that finishes while the status is still closed is re-held and ordered by sequence', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    const d = deferred<FilterDecision<L>>();
    f.set('log', (e: L) => (e.message === 'A' ? d.promise : { drop: false, event: e }));
    const a = channel.log({ message: 'A', level: 3 });
    await status('Stopping');
    await channel.log({ message: 'B', level: 3 });
    d.resolve({ drop: false, event: { tag: '', message: 'A', level: 3 } });
    await a;
    await status('Stopped', 'Launching');
    await flushMicrotasks(50);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']);
  });
});

describe('status closes mid-flush: nothing is lost, nothing is sent twice', () => {
  type L = { tag: string; message: string; level: number };
  afterEach(() => vi.useRealTimers());
  const ok = (message: string): FilterDecision<L> => ({ drop: false, event: { tag: '', message, level: 3 } });

  it('control: while the status stays open a ready B is submitted without waiting for a slow A (A follows once)', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'A', level: 3 });
    await channel.log({ message: 'B', level: 3 });
    const d = deferred<FilterDecision<L>>();
    f.set('log', (e: L) => (e.message === 'A' ? d.promise : ok(e.message)));
    await status('Launching');
    await flushMicrotasks(50);
    expect(logs(m).map((l) => l.message)).toEqual(['B']);
    d.resolve(ok('A'));
    await flushMicrotasks(50);
    expect(logs(m).map((l) => l.message)).toEqual(['B', 'A']);
  });

  it('close BEFORE the fast decision is processed: B lands first (i = 1), A pending: both are re-held, A is not lost', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'A', level: 3 });
    await channel.log({ message: 'B', level: 3 });
    const dA = deferred<FilterDecision<L>>();
    const dB = deferred<FilterDecision<L>>();
    const calls: string[] = [];
    let first = true;
    f.set('log', (e: L) => {
      calls.push(e.message);
      if (!first) return ok(e.message);
      return e.message === 'A' ? dA.promise : dB.promise;
    });
    await status('Launching');
    await flushMicrotasks(20);
    first = false;
    await status('Stopping'); // closes while both decisions are pending
    dB.resolve(ok('B')); // B lands first
    await flushMicrotasks(50);
    expect(channel.stats().queued.log).toBe(2); // A (pending when it closed) AND B are both held
    dA.resolve(ok('A')); // A's late decision must be discarded
    await flushMicrotasks(50);
    expect(logs(m)).toHaveLength(0);
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']); // once each, production order
    expect(calls.filter((c) => c === 'A')).toHaveLength(2); // A was re-filtered raw at the next flush
    expect(calls.filter((c) => c === 'B')).toHaveLength(1); // B's landed pass was reused (same slot)
    expect(channel.stats().queued.log).toBe(0);
  });

  it('a close with several pending items keeps them all, in production order, with no duplicates', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    const names = ['A', 'B', 'C', 'D', 'E'];
    for (const n of names) await channel.log({ message: n, level: 3 });
    const gates = new Map(names.map((n) => [n, deferred<FilterDecision<L>>()]));
    let slow = true;
    let filterCalls = 0;
    f.set('log', (e: L) => {
      filterCalls++;
      return slow ? gates.get(e.message)!.promise : ok(e.message);
    });
    await status('Launching');
    await flushMicrotasks(20);
    slow = false;
    await status('Stopping');
    for (const n of ['D', 'B', 'E', 'A', 'C']) gates.get(n)!.resolve(ok(n)); // land in scrambled order
    await flushMicrotasks(100);
    expect(logs(m)).toHaveLength(0);
    expect(channel.stats().queued.log).toBe(5);
    await status('Stopped', 'Launching');
    await flushMicrotasks(200);
    expect(logs(m).map((l) => l.message)).toEqual(names);
    // decisions that had already LANDED before the close were reused (same slot); only still-pending ones re-ran
    expect(filterCalls).toBeLessThan(10);
    expect(filterCalls).toBeGreaterThanOrEqual(5);
  });

  it('items already submitted or dropped before the close are NOT re-held (no duplicates after relaunch)', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    for (const n of ['A', 'B', 'C', 'D']) await channel.log({ message: n, level: 3 });
    const d = deferred<FilterDecision<L>>();
    f.set('log', (e: L) => (e.message === 'C' ? d.promise : e.message === 'B' ? { drop: true } : ok(e.message)));
    await status('Launching'); // A submitted, B dropped, D submitted; C pending
    await flushMicrotasks(50);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'D']);
    await status('Stopping');
    f.set('log', (e: L) => ok(e.message));
    d.resolve(ok('C')); // lands while closed -> re-held
    await flushMicrotasks(50);
    expect(channel.stats().queued.log).toBe(1);
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'D', 'C']); // each exactly once; B never resurrected
  });

  it('drop-oldest accounting stays intact when the re-held chunk overflows the cap', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f, maxQueue: 2 });
    await channel.log({ message: 'A', level: 3 });
    await channel.log({ message: 'B', level: 3 });
    const gates = [deferred<FilterDecision<L>>(), deferred<FilterDecision<L>>()];
    let i = 0;
    let slow = true;
    f.set('log', (e: L) => (slow ? gates[i++]!.promise : ok(e.message)));
    await status('Launching'); // chunk [A, B] in flight
    await flushMicrotasks(20);
    await channel.log({ message: 'C', level: 3 }); // flushing: held behind
    slow = false;
    await status('Stopping');
    gates[1]!.resolve(ok('B'));
    gates[0]!.resolve(ok('A'));
    await flushMicrotasks(100);
    // [A, B] re-held by sequence next to C, cap 2: the OLDEST (A) is dropped and counted
    expect(channel.stats().queued.log).toBe(2);
    expect(channel.stats().dropped.log).toBe(1);
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(logs(m).map((l) => l.message)).toEqual(['B', 'C']);
  });

  it('a hung pending item that was re-held is still dropped at ITS deadline at the next flush; the others flow', async () => {
    vi.useFakeTimers();
    const f = new JsFilters({ deadlineMs: 9000 });
    const { m, channel, status } = await setup({ filters: f, flushFilterDeadlineMs: 500 });
    await channel.log({ message: 'HUNG', level: 3 });
    await channel.log({ message: 'B', level: 3 });
    const dB = deferred<FilterDecision<L>>();
    let first = true;
    f.set('log', (e: L) => {
      if (e.message === 'HUNG') return new Promise(() => undefined) as never;
      return first ? dB.promise : ok(e.message);
    });
    await status('Launching');
    await vi.advanceTimersByTimeAsync(0);
    first = false;
    await status('Stopping');
    dB.resolve(ok('B'));
    await vi.advanceTimersByTimeAsync(0);
    expect(channel.stats().queued.log).toBe(2); // HUNG was not lost by the close
    await status('Stopped', 'Launching');
    await vi.advanceTimersByTimeAsync(499);
    expect(logs(m).map((l) => l.message)).toEqual(['B']); // B is not stalled behind the hung item
    await vi.advanceTimersByTimeAsync(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logs(m).map((l) => l.message)).toEqual(['B']); // HUNG dropped at its deadline, never passed through
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('flush deadline', () => {
  type L = { tag: string; message: string; level: number };
  afterEach(() => vi.useRealTimers());

  it('a hung held line is dropped at ITS (shorter) deadline; live lines are not stalled and none is lost beyond the cap', async () => {
    vi.useFakeTimers();
    const f = new JsFilters({ deadlineMs: 9000 });
    const { m: m2, channel: ch2, status: st2 } = await setup({ filters: f, maxQueue: 10, flushFilterDeadlineMs: 500 });
    // 30 live lines in total, maxQueue=10: the cap keeps the NEWEST 10 (the hung line is among them)
    for (let i = 0; i < 21; i++) await ch2.log({ message: `old-${i}`, level: 3 });
    expect(ch2.stats().dropped.log).toBe(11);
    for (let i = 0; i < 4; i++) await ch2.log({ message: `live-${i}`, level: 3 });
    await ch2.log({ message: 'HUNG', level: 3 });
    for (let i = 4; i < 9; i++) await ch2.log({ message: `live-${i}`, level: 3 });
    f.set('log', (e: L) => (e.message === 'HUNG' ? new Promise(() => undefined) : { drop: false, event: e }));
    await st2('Launching');
    await vi.advanceTimersByTimeAsync(0);
    // live lines were submitted at once, without waiting for the hung one
    expect(logs(m2).map((l) => l.message)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => `live-${i}`));
    await vi.advanceTimersByTimeAsync(499);
    expect(f.pending).toBe(1); // the hung decision is still waiting for ITS 500 ms deadline
    await vi.advanceTimersByTimeAsync(2);
    expect(f.pending).toBe(0); // dropped at 500 ms, not at the 9 s default
    expect(logs(m2).map((l) => l.message)).not.toContain('HUNG');
    expect(logs(m2)).toHaveLength(9);
    expect(ch2.stats().dropped.log).toBe(21); // only cap overflow; the hung line is not a cap drop
  });

  it('the hung item is never passed through, even at the long default filter deadline', async () => {
    vi.useFakeTimers();
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await channel.log({ message: 'HUNG', level: 3 });
    f.set('log', () => new Promise(() => undefined) as never);
    await status('Launching');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(logs(m)).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('snapshot at production and clock timer hygiene', () => {
  it('mutating the caller object after the call (before any await) cannot change what crosses', async () => {
    const { m, channel, status } = await setup();
    await status('Launched');
    const headers = { a: 'orig' };
    const ev = net({ url: 'orig', headers });
    const bc = { message: 'orig', level: 'info' as const, data: { k: 'orig' } };
    const p1 = channel.networkEvent(ev);
    const p2 = channel.breadcrumb(bc);
    ev['url'] = 'MUTATED';
    headers.a = 'MUTATED';
    bc.message = 'MUTATED';
    bc.data.k = 'MUTATED';
    await Promise.all([p1, p2]);
    expect(nets(m)[0]).toEqual({ stage: 'request', url: 'orig', headers: { a: 'orig' } });
    expect(crumbs(m)[0]!.body).toMatchObject({ message: 'orig', data: { k: 'orig' } });
  });

  it('a held event is also a snapshot', async () => {
    const { m, channel, status } = await setup();
    const input = { message: 'orig', level: 3 };
    await channel.log(input);
    input.message = 'MUTATED';
    await status('Launching');
    expect(logs(m)[0]!.message).toBe('orig');
  });

  it('a filter mutating its argument (even nested) cannot change what we hold or what crosses', async () => {
    const f = new JsFilters();
    f.set('network', ((e: { headers: Record<string, string> }) => {
      e.headers['x'] = 'MUTATED';
      return { drop: true };
    }) as never);
    const { channel, status } = await setup({ filters: f });
    await status('Launched');
    const headers = { a: 'b' };
    await channel.networkEvent(net({ headers }));
    expect(headers).toEqual({ a: 'b' });
  });

  it('the clock timer is cleared once the read answers (no leaked timers)', async () => {
    vi.useFakeTimers();
    try {
      const { channel, status } = await setup();
      await status('Launched');
      await channel.log({ message: 'x', level: 3 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

afterEach(() => vi.useRealTimers());
beforeEach(() => undefined);

describe('FlushWatch: what a held event reports once a later flush submits it', () => {
  const watcher = () => {
    const events: string[] = [];
    return { events, watch: { begin: () => events.push('begin'), settled: (o: string) => events.push(o) } as never };
  };
  it('reports begin and settled for a held log and breadcrumb that are submitted; the call itself still resolves queued', async () => {
    const { channel, status } = await setup();
    const a = watcher();
    const b = watcher();
    expect(await channel.log({ message: 'a', level: LOG_LEVEL.Info }, a.watch)).toBe('queued');
    expect(await channel.breadcrumb({ message: 'b', level: 'info' }, b.watch)).toBe('queued');
    expect(a.events).toEqual([]);
    await status('Launching');
    expect(a.events).toEqual(['begin', 'submitted']);
    expect(b.events).toEqual(['begin', 'submitted']);
  });
  it('reports dropped-failed when the flush submit is rejected', async () => {
    const { m, channel, status } = await setup();
    const a = watcher();
    await channel.log({ message: 'a', level: LOG_LEVEL.Info }, a.watch);
    m.rejects['channelLog'] = new Error('native');
    await status('Launching');
    expect(a.events).toEqual(['begin', 'dropped-failed']);
  });
  it('a held event put back by a status that closes mid-flush reports begin and settled exactly once, when it is finally submitted', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    const a = watcher();
    const b = watcher();
    await channel.log({ message: 'A', level: LOG_LEVEL.Info }, a.watch);
    await channel.breadcrumb({ message: 'B', level: 'info' }, b.watch);
    const gateA = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    let logCalls = 0;
    f.set('log', (() => ((logCalls += 1), gateA.promise)) as never);
    await status('Launching');
    await flushMicrotasks(100);
    expect(b.events).toEqual(['begin', 'submitted']); // the breadcrumb flush is not held back by the slow log filter
    expect(logCalls).toBe(1); // A's filter has started
    await status('Stopping'); // closes while A's decision is pending: A goes back
    gateA.resolve({ drop: false, event: { tag: '', message: 'A', level: LOG_LEVEL.Info } });
    await flushMicrotasks(100);
    expect(a.events).toEqual([]);
    expect(channel.stats().queued.log).toBe(1);
    expect(logs(m)).toEqual([]); // nothing is sent while the status is closed
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(a.events).toEqual(['begin', 'submitted']);
    expect(logCalls).toBe(1); // A's landed pass was reused at the reopen
    expect(logs(m).map((l) => l.message)).toEqual(['A']);
    expect(b.events).toEqual(['begin', 'submitted']);
    // another close and reopen sends and reports nothing twice
    await status('Stopping');
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(logs(m).map((l) => l.message)).toEqual(['A']);
    expect(a.events).toEqual(['begin', 'submitted']);
    expect(b.events).toEqual(['begin', 'submitted']);
  });
  // Logs: A is the pending sibling that goes back without its decision. Breadcrumb: C is the item that notices the close.
  it('items of one chunk that are still pending when another notices the close are re-held and report begin and settled once', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    const a = watcher();
    const b = watcher();
    const c = watcher();
    await channel.log({ message: 'A', level: LOG_LEVEL.Info }, a.watch);
    await channel.log({ message: 'B', level: LOG_LEVEL.Info }, b.watch);
    await channel.breadcrumb({ message: 'C', level: 'info' }, c.watch);
    type L = { tag: string; message: string; level: number };
    const gateA = deferred<FilterDecision<L>>();
    const gateB = deferred<FilterDecision<L>>();
    const gateC = deferred<FilterDecision<unknown>>();
    let gated = true;
    const calls: string[] = [];
    f.set('log', ((e: L) => {
      calls.push(e.message);
      return gated ? (e.message === 'A' ? gateA.promise : gateB.promise) : { drop: false, event: e };
    }) as never);
    let crumb: unknown;
    let crumbCalls = 0;
    f.set('breadcrumb', ((e: unknown) => ((crumb = e), (crumbCalls += 1), gated ? gateC.promise : { drop: false, event: e })) as never);
    await status('Launching');
    await flushMicrotasks(100);
    expect(calls).toEqual(['A', 'B']); // the log filters have started
    expect(crumbCalls).toBe(1); // and the breadcrumb filter
    gated = false;
    await status('Stopping'); // closes while all three decisions are pending
    gateB.resolve({ drop: false, event: { tag: '', message: 'B', level: LOG_LEVEL.Info } }); // B notices the close first: A is put back still pending
    gateC.resolve({ drop: false, event: crumb });
    await flushMicrotasks(100);
    gateA.resolve({ drop: false, event: { tag: '', message: 'A', level: LOG_LEVEL.Info } }); // A's late decision is discarded
    await flushMicrotasks(100);
    expect([a.events, b.events, c.events]).toEqual([[], [], []]);
    expect(channel.stats().queued.log).toBe(2);
    expect(channel.stats().queued.breadcrumb).toBe(1);
    expect(logs(m)).toEqual([]); // nothing is sent while the status is closed
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']);
    expect(calls.filter((x) => x === 'A')).toHaveLength(2); // A was filtered again at the next flush: it really was the pending sibling
    expect(calls.filter((x) => x === 'B')).toHaveLength(1); // B's landed pass was reused
    expect(crumbCalls).toBe(1); // C's landed pass was reused too
    expect([a.events, b.events, c.events]).toEqual([['begin', 'submitted'], ['begin', 'submitted'], ['begin', 'submitted']]);
    await status('Stopping');
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(logs(m).map((l) => l.message)).toEqual(['A', 'B']);
    expect([a.events, b.events, c.events]).toEqual([['begin', 'submitted'], ['begin', 'submitted'], ['begin', 'submitted']]);
  });
  it('a held event put back by a mid-flush close whose later submit fails reports dropped-failed exactly once', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    const a = watcher();
    await channel.log({ message: 'A', level: LOG_LEVEL.Info }, a.watch);
    const gate = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    let filterCalls = 0;
    f.set('log', (() => ((filterCalls += 1), gate.promise)) as never);
    await status('Launching');
    await flushMicrotasks(100);
    expect(filterCalls).toBe(1); // the filter has started
    await status('Stopping');
    gate.resolve({ drop: false, event: { tag: '', message: 'A', level: LOG_LEVEL.Info } });
    await flushMicrotasks(100);
    expect(a.events).toEqual([]);
    m.rejects['channelLog'] = new Error('native');
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(filterCalls).toBe(1); // the finished decision was reused
    expect(a.events).toEqual(['begin', 'dropped-failed']);
    expect(m.named('channelLog')).toHaveLength(1); // a failed submit is not retried
    await status('Stopping');
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(a.events).toEqual(['begin', 'dropped-failed']);
    expect(m.named('channelLog')).toHaveLength(1); // still not retried
  });
  it('a direct event re-held because the status closed while its filter ran reports begin and settled exactly once, at the later flush', async () => {
    const f = new JsFilters();
    const { m, channel, status } = await setup({ filters: f });
    await status('Launching');
    const gate = deferred<FilterDecision<{ tag: string; message: string; level: number }>>();
    let filterCalls = 0;
    f.set('log', (() => ((filterCalls += 1), gate.promise)) as never);
    const w = watcher();
    const outcome = channel.log({ message: 'D', level: LOG_LEVEL.Info }, w.watch); // direct: the filter is slow
    await flushMicrotasks(20);
    expect(filterCalls).toBe(1); // the filter has started
    await status('Stopping');
    gate.resolve({ drop: false, event: { tag: '', message: 'D', level: LOG_LEVEL.Info } });
    expect(await outcome).toBe('queued');
    expect(w.events).toEqual([]);
    expect(logs(m)).toEqual([]); // nothing is sent while the status is closed
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(filterCalls).toBe(1); // the finished decision is reused at the reopen
    expect(w.events).toEqual(['begin', 'submitted']);
    expect(logs(m).map((l) => l.message)).toEqual(['D']); // sent once
    await status('Stopping');
    await status('Stopped', 'Launching');
    await flushMicrotasks(100);
    expect(logs(m).map((l) => l.message)).toEqual(['D']);
    expect(w.events).toEqual(['begin', 'submitted']);
  });
  it('says nothing for a direct submit, a filtered held event, or a throwing observer (the flush goes on)', async () => {
    const { channel, status, filters, m } = await setup();
    const direct = watcher();
    await status('Launching');
    expect(await channel.log({ message: 'd', level: LOG_LEVEL.Info }, direct.watch)).toBe('submitted');
    expect(direct.events).toEqual([]);
    await status('Stopping');
    const dropped = watcher();
    filters.set('log', ((e: { message: string }) => (e.message === 'x' ? { drop: true } : { drop: false, event: e })) as never);
    await channel.log({ message: 'x', level: LOG_LEVEL.Info }, dropped.watch);
    const boom = { begin: () => { throw new Error('x'); }, settled: () => { throw new Error('y'); } };
    await channel.log({ message: 'y', level: LOG_LEVEL.Info }, boom);
    await status('Launching');
    expect(m.named('channelLog').map((c) => (c.args as LogArgs).message)).toContain('y');
    expect(dropped.events).toEqual([]);
  });
});
