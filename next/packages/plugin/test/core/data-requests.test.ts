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
  it('with no handler registered every request is answered "no payload"', async () => {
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

  it('an async handler that settles after the timer already answered is ignored without a late diagnostic', async () => {
    const lines: string[] = [];
    const { m, dr } = await setup(lines);
    const d = deferred<string>();
    dr.setHandler('vh', () => d.promise);
    m.emitDataRequest({ id: 'r1', type: 'vh' });
    await vi.advanceTimersByTimeAsync(400);
    d.resolve('late');
    await vi.advanceTimersByTimeAsync(1000);
    expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
    expect(lines).toEqual([]);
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

  describe('the deadline runs from native emission (A41)', () => {
    async function clocked(now: { t: number }) {
      const m = new MockBridge();
      const dr = new DataRequests(m.bridge, fakeSafety(), { wallClock: () => now.t, monotonic: () => now.t });
      await dr.start();
      return { m, dr };
    }

    it('an event whose emittedAt cannot be read is still answered, counted from now', async () => {
      const { m, dr } = await clocked({ t: 10_000 });
      const seen: number[] = [];
      dr.setHandler('vh', (r) => {
        seen.push(r.remainingMs);
        return new Promise<string>(() => undefined);
      });
      const event = { id: 'r9', type: 'vh' };
      Object.defineProperty(event, 'emittedAt', { get() { throw new Error('x'); } });
      m.emitDataRequest(event as never);
      expect(seen).toEqual([400]);
      await vi.advanceTimersByTimeAsync(400);
      expect(replies(m)).toEqual([{ id: 'r9', hasPayload: false, payload: '' }]);
    });

    it('a handler that returns after the 400 ms are spent is answered with no payload', async () => {
      const now = { t: 10_000 };
      const lines: string[] = [];
      const m = new MockBridge();
      const dr = new DataRequests(m.bridge, fakeSafety(), { wallClock: () => now.t, monotonic: () => now.t, sink: (l) => lines.push(l) });
      await dr.start();
      dr.setHandler('vh', () => {
        now.t += 80; // a slow synchronous walk
        return '{"late":true}';
      });
      m.emitDataRequest({ id: 'r1', type: 'vh', emittedAt: 9_670 }); // 330 ms ago: 70 ms left, the handler takes 80
      await flushMicrotasks();
      expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
      expect(lines).toEqual(['bugsee: dataRequest.late']);
      dr.setHandler('vh', () => {
        now.t += 20; // fast enough
        return '{"ok":true}';
      });
      m.emitDataRequest({ id: 'r3', type: 'vh', emittedAt: now.t - 330 });
      await flushMicrotasks();
      expect(replies(m).find((r) => r.id === 'r3')).toEqual({ id: 'r3', hasPayload: true, payload: '{"ok":true}' });
      expect(lines).toEqual(['bugsee: dataRequest.late']); // an on-time answer said nothing more
    });

    it('a monotonic clock that moves back or cannot be read never calls an answer late', async () => {
      const m = new MockBridge();
      const lines: string[] = [];
      const mono = { t: 500, mode: 'ok' as 'ok' | 'throw' | 'nan' };
      const dr = new DataRequests(m.bridge, fakeSafety(), {
        wallClock: () => 10_000,
        monotonic: () => {
          if (mono.mode === 'throw') throw new Error('clock');
          return mono.mode === 'nan' ? Number.NaN : mono.t;
        },
        sink: (l) => lines.push(l),
      });
      await dr.start();
      const run = async (id: string, change: () => void) => {
        dr.setHandler('vh', () => {
          change();
          return `{"id":"${id}"}`;
        });
        m.emitDataRequest({ id, type: 'vh', emittedAt: 10_000 });
        await flushMicrotasks();
        return replies(m).find((r) => r.id === id);
      };
      // a clock that steps back while the handler runs (the answer is on time, whatever the sign of the difference)
      expect(await run('back', () => void (mono.t -= 10_000))).toMatchObject({ hasPayload: true });
      mono.t = 500;
      expect(await run('throws', () => void (mono.mode = 'throw'))).toMatchObject({ hasPayload: true });
      mono.mode = 'ok';
      expect(await run('nan', () => void (mono.mode = 'nan'))).toMatchObject({ hasPayload: true });
      expect(lines).toEqual([]);
    });

    it('a handler that returns late is answered with no payload also when emittedAt is missing (counted from receipt)', async () => {
      const now = { t: 10_000 };
      const { m, dr } = await clocked(now);
      dr.setHandler('vh', () => {
        now.t += 450; // a very slow synchronous walk
        return '{"late":true}';
      });
      m.emitDataRequest({ id: 'r1', type: 'vh' });
      await flushMicrotasks();
      expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
      dr.setHandler('vh', () => {
        now.t += 50;
        return '{"ok":true}';
      });
      m.emitDataRequest({ id: 'r2', type: 'vh' });
      await flushMicrotasks();
      expect(replies(m).find((r) => r.id === 'r2')).toEqual({ id: 'r2', hasPayload: true, payload: '{"ok":true}' });
    });

    it('a system clock that steps forward or back, or stops being readable, while the handler runs does not drop an answer that was on time', async () => {
      const m = new MockBridge();
      const wall = { t: 10_000, broken: false };
      const mono = { t: 500 };
      const dr = new DataRequests(m.bridge, fakeSafety(), {
        wallClock: () => {
          if (wall.broken) throw new Error('clock');
          return wall.t;
        },
        monotonic: () => mono.t,
      });
      await dr.start();
      const run = async (id: string, change: () => void) => {
        dr.setHandler('vh', () => {
          mono.t += 20; // on time on the monotonic clock
          change();
          return `{"id":"${id}"}`;
        });
        m.emitDataRequest({ id, type: 'vh', emittedAt: wall.t - 100 });
        await flushMicrotasks();
        return replies(m).find((r) => r.id === id);
      };
      expect(await run('fwd', () => void (wall.t += 60_000))).toMatchObject({ hasPayload: true });
      expect(await run('back', () => void (wall.t -= 120_000))).toMatchObject({ hasPayload: true });
      expect(await run('broken', () => void (wall.broken = true))).toMatchObject({ hasPayload: true });
      expect(m.named('dataReply').every((c) => (c.args as { hasPayload: boolean }).hasPayload)).toBe(true);
    });

    it('hands the handler what is left of the 400 ms and times out at that moment', async () => {
      const now = { t: 10_000 };
      const { m, dr } = await clocked(now);
      const seen: number[] = [];
      dr.setHandler('vh', (r) => {
        seen.push(r.remainingMs);
        return new Promise<string>(() => undefined);
      });
      m.emitDataRequest({ id: 'r1', type: 'vh', emittedAt: 9_850 }); // 150 ms ago
      expect(seen).toEqual([250]);
      await vi.advanceTimersByTimeAsync(249);
      expect(replies(m)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(replies(m)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
    });

    it('answers "no payload" at once, without calling the handler, when the budget is spent', async () => {
      const now = { t: 10_000 };
      const { m, dr } = await clocked(now);
      const handler = vi.fn(() => 'late');
      dr.setHandler('vh', handler);
      m.emitDataRequest({ id: 'r1', type: 'vh', emittedAt: 9_600 }); // exactly 400 ms ago
      m.emitDataRequest({ id: 'r2', type: 'vh', emittedAt: 1 }); // long ago
      expect(handler).not.toHaveBeenCalled();
      expect(replies(m).map((r) => [r.id, r.hasPayload])).toEqual([['r1', false], ['r2', false]]);
      expect(dr.inFlight).toBe(0);
    });

    it('counts from receipt when emittedAt is missing or unusable, and a clock that moved back costs nothing', async () => {
      const now = { t: 10_000 };
      const { m, dr } = await clocked(now);
      const seen: number[] = [];
      dr.setHandler('vh', (r) => {
        seen.push(r.remainingMs);
        return 'x';
      });
      for (const [i, emittedAt] of [undefined, 'soon', Number.NaN, Infinity, 10_500].entries()) m.emitDataRequest({ id: `r${i}`, type: 'vh', emittedAt });
      expect(seen).toEqual([400, 400, 400, 400, 400]);
    });

    it('a throwing or non-numeric wall clock counts from receipt', async () => {
      const m = new MockBridge();
      let mode: 'throw' | 'nan' = 'throw';
      const dr = new DataRequests(m.bridge, fakeSafety(), {
        wallClock: () => {
          if (mode === 'throw') throw new Error('clock');
          return Number.NaN;
        },
      });
      await dr.start();
      const seen: number[] = [];
      dr.setHandler('vh', (r) => {
        seen.push(r.remainingMs);
        return 'x';
      });
      m.emitDataRequest({ id: 'a', type: 'vh', emittedAt: 5 });
      mode = 'nan';
      m.emitDataRequest({ id: 'b', type: 'vh', emittedAt: 5 });
      expect(seen).toEqual([400, 400]);
    });

    it('uses Date.now by default', async () => {
      vi.setSystemTime(50_000);
      const { m, dr } = await setup();
      const seen: number[] = [];
      dr.setHandler('vh', (r) => {
        seen.push(r.remainingMs);
        return 'x';
      });
      m.emitDataRequest({ id: 'r1', type: 'vh', emittedAt: 49_900 });
      expect(seen).toEqual([300]);
    });
  });

  describe('the placement of the web view (A41)', () => {
    const placement = { originX: 10, originY: 20, unit: 1, density: 2.75, tolerance: 0.005, decimals: 0 };
    async function seenBy(event: Record<string, unknown>) {
      const { m, dr } = await setup();
      const seen: unknown[] = [];
      dr.setHandler('vh', (r) => {
        seen.push(r);
        return 'x';
      });
      m.emitDataRequest({ id: 'r1', type: 'vh', ...event });
      return seen[0] as { id: string; type: string; remainingMs: number; placement?: unknown };
    }

    it('is passed on when every field is usable', async () => {
      expect((await seenBy(placement)).placement).toEqual(placement);
    });

    it.each([
      ['a missing field', { ...placement, originX: undefined }],
      ['a non-number', { ...placement, originY: '20' }],
      ['a non-finite number', { ...placement, density: Number.POSITIVE_INFINITY }],
      ['a zero unit', { ...placement, unit: 0 }],
      ['a negative density', { ...placement, density: -1 }],
      ['a negative tolerance', { ...placement, tolerance: -0.1 }],
      ['a tolerance of 1', { ...placement, tolerance: 1 }],
      ['fractional decimals', { ...placement, decimals: 1.5 }],
      ['too many decimals', { ...placement, decimals: 5 }],
    ])('is left out for %s', async (_name, event) => {
      const request = await seenBy(event);
      expect(request.placement).toBeUndefined();
      expect(request).toMatchObject({ id: 'r1', type: 'vh' });
    });
  });
});
