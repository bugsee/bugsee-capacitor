import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataRequests, DEFAULT_DATA_REQUEST_DEADLINE_MS } from '../../src/core/data-requests';
import { BugseeError } from '../../src/core/errors';
import { MockBridge, deferred, fakeSafety, flushMicrotasks } from './mock-bridge';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

type Reply = { id: string; hasPayload: boolean; payload: string };
const replies = (m: MockBridge): Reply[] => m.named('dataReply').map((c) => c.args as Reply);

async function setup(lines: string[] = []) {
  const m = new MockBridge();
  const dr = new DataRequests(m.bridge, fakeSafety(), { sink: (l) => lines.push(l) });
  await dr.start();
  return { m, dr, lines };
}

describe('data requests', () => {
  it('phase 1: with no handler registered every request is answered "no payload"', async () => {
    const { m } = await setup();
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
  });

  it('answers with the handler payload', async () => {
    const { m, dr } = await setup();
    dr.setHandler('vh', () => '{"tree":1}');
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    await flushMicrotasks();
    expect(replies(m)).toEqual([{ id: 'r1', hasPayload: true, payload: '{"tree":1}' }]);
  });

  it('an empty string is still a payload; handlers are per type', async () => {
    const { m, dr } = await setup();
    dr.setHandler('vh', () => '');
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    m.emitDataRequest({ id: 'r2', type: 'other' });
    await flushMicrotasks();
    const by = Object.fromEntries(replies(m).map((r) => [r.id, r]));
    expect(by['r1']).toEqual({ id: 'r1', hasPayload: true, payload: '' });
    expect(by['r2']).toEqual({ id: 'r2', hasPayload: false, payload: '' });
  });

  it('answers hasPayload=false at 400 ms when the handler hangs, exactly once, and ignores the late result', async () => {
    expect(DEFAULT_DATA_REQUEST_DEADLINE_MS).toBe(400);
    const { m, dr } = await setup();
    const d = deferred<string>();
    dr.setHandler('vh', () => d.promise);
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    await vi.advanceTimersByTimeAsync(399);
    expect(replies(m)).toHaveLength(0);
    expect(dr.inFlight).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
    d.resolve('late');
    await vi.advanceTimersByTimeAsync(1000);
    expect(replies(m)).toHaveLength(1);
    expect(dr.inFlight).toBe(0);
  });

  it('the timer is cleared when the handler answers in time (exactly once, no second reply at 400 ms)', async () => {
    const { m, dr } = await setup();
    dr.setHandler('vh', () => 'ok');
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    await flushMicrotasks();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(replies(m)).toHaveLength(1);
  });

  const bad: Array<[string, () => unknown]> = [
    ['throws', () => { throw new Error('SECRET'); }],
    ['rejects', () => Promise.reject(new Error('SECRET'))],
    ['returns undefined', () => undefined],
    ['returns null', () => null],
    ['returns a number', () => 5],
    ['returns an object', () => ({ tree: 1 })],
    ['returns a promise of a number', () => Promise.resolve(5)],
  ];
  for (const [name, fn] of bad) {
    it(`a handler that ${name} is "no payload"`, async () => {
      const lines: string[] = [];
      const { m, dr } = await setup(lines);
      dr.setHandler('vh', fn as never);
      m.emitDataRequest({ id: 'r1', type: 'vh' });
      await flushMicrotasks();
      expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
      expect(lines.join('\n')).not.toContain('SECRET');
    });
  }

  it('never throws on malformed events; replies only when an id exists', async () => {
    const { m } = await setup();
    for (const p of [null, undefined, 5, 'x', {}, { id: 5 }, { type: 'vh' }]) {
      expect(() => m.emitDataRequest(p)).not.toThrow();
    }
    expect(replies(m)).toHaveLength(0);
    m.emitDataRequest({ id: 'r9' }); // id but no type
    m.emitDataRequest({ id: 'r10', type: 7 });
    expect(replies(m).map((r) => r.hasPayload)).toEqual([false, false]);
  });

  it('a duplicate of an in-flight id is answered once; the id is reusable after the answer', async () => {
    const { m, dr } = await setup();
    const d = deferred<string>();
    dr.setHandler('vh', () => d.promise);
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    d.resolve('p');
    await flushMicrotasks();
    expect(replies(m)).toHaveLength(1);
    dr.setHandler('vh', () => 'again');
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    await flushMicrotasks();
    expect(replies(m)).toHaveLength(2);
  });

  it('bounds in-flight requests: the overflow is answered "no payload" without calling the handler', async () => {
    const m = new MockBridge();
    const dr = new DataRequests(m.bridge, fakeSafety(), { maxPending: 2 });
    await dr.start();
    const handler = vi.fn(() => new Promise<string>(() => undefined));
    dr.setHandler('vh', handler);
    m.emitDataRequest({ id: 'a', type: 'vh' });
    m.emitDataRequest({ id: 'b', type: 'vh' });
    m.emitDataRequest({ id: 'c', type: 'vh' });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(replies(m)).toEqual([{ id: 'c', hasPayload: false, payload: '' }]);
  });

  it('unregister removes a handler', async () => {
    const { m, dr } = await setup();
    const off = dr.setHandler('vh', () => 'x');
    off();
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    expect(replies(m)[0]!.hasPayload).toBe(false);
    dr.setHandler('vh', () => 'x');
    dr.setHandler('vh', null);
    m.emitDataRequest({ id: 'r2', type: 'vh' });
    expect(replies(m)[1]!.hasPayload).toBe(false);
  });

  it('a failing dataReply never throws or rejects; diagnostics carry a code only', async () => {
    const lines: string[] = [];
    const { m } = await setup(lines);
    m.rejects['dataReply'] = Object.assign(new Error('SECRET'), { code: 'bugsee.dataReply.failed' });
    expect(() => m.emitDataRequest({ id: 'r1', type: 'vh' })).not.toThrow();
    await flushMicrotasks();
    m.rejects['dataReply'] = 'SECRET';
    m.emitDataRequest({ id: 'r2', type: 'vh' });
    delete m.rejects['dataReply'];
    m.throws['dataReply'] = new Error('SECRET');
    expect(() => m.emitDataRequest({ id: 'r3', type: 'vh' })).not.toThrow();
    await flushMicrotasks();
    expect(lines.join('\n')).not.toContain('SECRET');
    expect(lines.join('\n')).toContain('bugsee.dataReply.failed');
  });

  it('replaces lone surrogates in the payload before it crosses', async () => {
    const { m, dr } = await setup();
    dr.setHandler('vh', () => 'a\uD83D');
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    await flushMicrotasks();
    expect(replies(m)[0]!.payload).toBe('a�');
  });

  it('start is idempotent, stop removes the listener, failures reject with a code only', async () => {
    const m = new MockBridge();
    const dr = new DataRequests(m.bridge, fakeSafety());
    await Promise.all([dr.start(), dr.start()]);
    expect(m.named('addListener')).toHaveLength(1);
    await dr.stop();
    expect(m.removed).toBe(1);

    const m2 = new MockBridge();
    m2.addListenerError = Object.assign(new Error('SECRET'), { code: 'bugsee.dataRequest.unavailable' });
    const err = (await new DataRequests(m2.bridge, fakeSafety()).start().catch((e) => e)) as BugseeError;
    expect(err).toBeInstanceOf(BugseeError);
    expect(err.code).toBe('bugsee.dataRequest.unavailable');
  });

  it('stale start/stop/start: the stale run removes its OWN handle, the live one keeps working', async () => {
    const m = new MockBridge();
    const g = deferred<void>();
    m.gates = [g];
    const dr = new DataRequests(m.bridge, fakeSafety());
    const first = dr.start();
    await dr.stop();
    await dr.start();
    g.resolve();
    await first;
    expect(m.removed).toBe(1);
    expect(m.listeners['dataRequest']).toHaveLength(1);
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    expect(replies(m)).toHaveLength(1); // answered once, not twice
  });

  it('a payload that cannot be made safe (cleanText throws) is answered hasPayload=false, never raw', async () => {
    const m = new MockBridge();
    const bad = {
      toJsonText: () => {
        throw new Error('SECRET');
      },
    };
    const dr = new DataRequests(m.bridge, bad);
    await dr.start();
    dr.setHandler('vh', () => 'raw payload');
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    await flushMicrotasks();
    expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
  });

  it('a Safety that yields non-string JSON also fails closed', async () => {
    const m = new MockBridge();
    const dr = new DataRequests(m.bridge, { toJsonText: () => '{"a":1}' });
    await dr.start();
    dr.setHandler('vh', () => 'raw payload');
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    await flushMicrotasks();
    expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
  });
});
