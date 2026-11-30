import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FILTER_DEADLINE_MS, JsFilters, type FilterDecision } from '../../src/core/filters';
import { deferred } from './mock-bridge';

interface Ev {
  text: string;
}
const isEv = (v: unknown): v is Ev =>
  typeof v === 'object' && v !== null && typeof (v as { text?: unknown }).text === 'string';
const ev = (text: string): Ev => ({ text });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('filters: pass-through and decisions', () => {
  it('passes the event untouched when no filter is installed', async () => {
    const f = new JsFilters();
    const e = ev('a');
    expect(await f.run('log', e, isEv)).toEqual({ kind: 'pass', event: e });
  });

  it('keep returns the (possibly modified) event; drop drops', async () => {
    const f = new JsFilters();
    f.set<Ev>('log', (e) => ({ drop: false, event: { text: e.text.toUpperCase() } }));
    expect(await f.run('log', ev('abc'), isEv)).toEqual({ kind: 'pass', event: { text: 'ABC' } });
    f.set<Ev>('log', () => ({ drop: true }));
    expect(await f.run('log', ev('abc'), isEv)).toEqual({ kind: 'drop', reason: 'filter-dropped' });
  });

  it('supports async decisions', async () => {
    const f = new JsFilters();
    const d = deferred<FilterDecision<Ev>>();
    f.set<Ev>('log', () => d.promise);
    const p = f.run('log', ev('x'), isEv);
    d.resolve({ drop: false, event: ev('y') });
    expect(await p).toEqual({ kind: 'pass', event: { text: 'y' } });
  });

  it('kinds are independent', async () => {
    const f = new JsFilters();
    f.set<Ev>('network', () => ({ drop: true }));
    expect((await f.run('log', ev('a'), isEv)).kind).toBe('pass');
    expect((await f.run('breadcrumb', ev('a'), isEv)).kind).toBe('pass');
    expect((await f.run('network', ev('a'), isEv)).kind).toBe('drop');
  });

  it('hands the filter a copy: mutating it does not change what we hold', async () => {
    const f = new JsFilters();
    const e = ev('orig');
    f.set<Ev>('log', (x) => {
      x.text = 'mutated';
      return { drop: true };
    });
    await f.run('log', e, isEv);
    expect(e.text).toBe('orig');
  });
});

describe('filters: fail closed', () => {
  const bad: Array<[string, () => unknown, string]> = [
    ['sync throw', () => { throw new Error('SECRET'); }, 'filter-threw'],
    ['async reject', () => Promise.reject(new Error('SECRET')), 'filter-threw'],
    ['undefined', () => undefined, 'filter-invalid'],
    ['null', () => null, 'filter-invalid'],
    ['the original event', () => ev('same'), 'filter-invalid'],
    ['boolean true', () => true, 'filter-invalid'],
    ['string "keep"', () => 'keep', 'filter-invalid'],
    ['keep without event', () => ({ drop: false }), 'filter-invalid'],
    ['keep with wrong-shaped event', () => ({ drop: false, event: { nope: 1 } }), 'filter-invalid'],
    ['keep with null event', () => ({ drop: false, event: null }), 'filter-invalid'],
    ['drop as a string', () => ({ drop: 'true' }), 'filter-invalid'],
    ['promise of non-decision', () => Promise.resolve(42), 'filter-invalid'],
    ['thenable whose then throws', () => ({ then() { throw new Error('x'); } }), 'filter-threw'],
  ];
  for (const [name, fn, reason] of bad) {
    it(`drops on ${name}`, async () => {
      const f = new JsFilters();
      f.set('log', fn as never);
      const out = await f.run('log', ev('same'), isEv);
      expect(out).toEqual({ kind: 'drop', reason });
      expect(f.pending).toBe(0);
    });
  }

  it('a hanging filter is dropped at the deadline (default 9 s) and a late answer is ignored', async () => {
    expect(DEFAULT_FILTER_DEADLINE_MS).toBe(9000);
    const f = new JsFilters();
    const d = deferred<FilterDecision<Ev>>();
    f.set<Ev>('log', () => d.promise);
    let out: unknown;
    void f.run('log', ev('x'), isEv).then((o) => (out = o));
    await vi.advanceTimersByTimeAsync(8999);
    expect(out).toBeUndefined();
    expect(f.pending).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(out).toEqual({ kind: 'drop', reason: 'filter-timeout' });
    expect(f.pending).toBe(0);
    d.resolve({ drop: false, event: ev('late') }); // must change nothing
    await vi.advanceTimersByTimeAsync(0);
    expect(out).toEqual({ kind: 'drop', reason: 'filter-timeout' });
  });

  it('deadline is configurable and the timer is cleared when the filter answers', async () => {
    const f = new JsFilters({ deadlineMs: 50 });
    f.set<Ev>('log', () => ({ drop: false, event: ev('ok') }));
    expect((await f.run('log', ev('x'), isEv)).kind).toBe('pass');
    expect(vi.getTimerCount()).toBe(0);
    const d = deferred<FilterDecision<Ev>>();
    f.set<Ev>('log', () => d.promise);
    let out: { kind: string } | undefined;
    void f.run('log', ev('x'), isEv).then((o) => (out = o));
    await vi.advanceTimersByTimeAsync(50);
    expect(out?.kind).toBe('drop');
  });

  it('clearing the filter while an event is in flight drops that event', async () => {
    const f = new JsFilters();
    const d = deferred<FilterDecision<Ev>>();
    f.set<Ev>('log', () => d.promise);
    const p = f.run('log', ev('x'), isEv);
    f.set('log', null);
    d.resolve({ drop: false, event: ev('x') });
    expect(await p).toEqual({ kind: 'drop', reason: 'filter-cleared' });
  });

  it('clear then reinstall of the SAME function mid-flight still drops', async () => {
    const f = new JsFilters();
    const d = deferred<FilterDecision<Ev>>();
    const fn = () => d.promise;
    f.set<Ev>('log', fn);
    const p = f.run('log', ev('x'), isEv);
    f.set('log', undefined);
    f.set<Ev>('log', fn);
    d.resolve({ drop: false, event: ev('x') });
    expect((await p).kind).toBe('drop');
  });

  it('bounds in-flight decisions and drops the overflow', async () => {
    const f = new JsFilters({ maxInFlight: 2 });
    const ds = [deferred<FilterDecision<Ev>>(), deferred<FilterDecision<Ev>>()];
    let i = 0;
    f.set<Ev>('log', () => ds[i++]!.promise);
    const p1 = f.run('log', ev('1'), isEv);
    const p2 = f.run('log', ev('2'), isEv);
    expect(f.pending).toBe(2);
    expect(await f.run('log', ev('3'), isEv)).toEqual({ kind: 'drop', reason: 'filter-overload' });
    expect(f.overloaded).toBe(1);
    expect(i).toBe(2); // the overflow event never reached the filter
    ds[0]!.resolve({ drop: true });
    await p1;
    expect(f.pending).toBe(1);
    f.set<Ev>('log', () => ({ drop: false, event: ev('4') }));
    expect((await f.run('log', ev('4'), isEv)).kind).toBe('pass'); // capacity freed
    ds[1]!.resolve({ drop: true });
    await p2;
  });

  it('diagnostics carry the operation and an error class only, never the thrown text', async () => {
    const lines: string[] = [];
    const f = new JsFilters({ sink: (l) => lines.push(l) });
    f.set('log', (() => {
      throw new TypeError('password=hunter2');
    }) as never);
    await f.run('log', ev('x'), isEv);
    expect(lines).toEqual(['bugsee: filter.log TypeError']);
  });
});

describe('filters: copies', () => {
  it('the filter receives a deep copy that keeps a __proto__ key as an OWN property (nested too)', async () => {
    const f = new JsFilters();
    let seen: Record<string, unknown> | undefined;
    f.set('log', ((e: Record<string, unknown>) => {
      seen = e;
      return { drop: true };
    }) as never);
    const input = JSON.parse('{"text":"t","__proto__":{"x":1},"n":{"__proto__":"p"}}') as Ev;
    await f.run('log', input, isEv);
    expect(Object.prototype.hasOwnProperty.call(seen, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(seen)).toBe(Object.prototype); // prototype untouched
    expect(JSON.parse(JSON.stringify(seen))).toEqual(JSON.parse(JSON.stringify(input)));
    expect(Object.prototype.hasOwnProperty.call((seen as { n: object }).n, '__proto__')).toBe(true);
  });
});

describe('filters: change semantics', () => {
  it('an event keeps the filter it started with; a later replacement applies to later events only', async () => {
    const f = new JsFilters();
    const d = deferred<FilterDecision<Ev>>();
    f.set<Ev>('log', () => d.promise.then(() => ({ drop: false, event: ev('old') })));
    const first = f.run('log', ev('x'), isEv);
    f.set<Ev>('log', () => ({ drop: false, event: ev('new') }));
    const second = f.run('log', ev('x'), isEv);
    d.resolve({ drop: true });
    expect(await first).toEqual({ kind: 'pass', event: { text: 'old' } });
    expect(await second).toEqual({ kind: 'pass', event: { text: 'new' } });
  });

  it('an event started before any filter existed is not filtered by one installed later', async () => {
    const f = new JsFilters();
    const out = f.run('log', ev('x'), isEv);
    f.set<Ev>('log', () => ({ drop: true }));
    expect((await out).kind).toBe('pass');
    expect((await f.run('log', ev('y'), isEv)).kind).toBe('drop');
  });

  it('the filter is invoked synchronously at start, and re-entering from the filter is safe', async () => {
    const f = new JsFilters();
    const order: string[] = [];
    let inner: Promise<unknown> | undefined;
    f.set<Ev>('log', (e) => {
      order.push(`filter:${e.text}`);
      if (e.text === 'outer') {
        f.set('log', null); // a filter that touches the registry while running
        inner = f.run('log', ev('inner'), isEv);
      }
      return { drop: false, event: e };
    });
    const p = f.run('log', ev('outer'), isEv);
    order.push('after-start');
    expect(order).toEqual(['filter:outer', 'after-start']);
    await p;
    expect(await inner).toEqual({ kind: 'pass', event: { text: 'inner' } }); // no filter at that moment
  });

  it('installs nothing in any native slot (no bridge is even referenced)', () => {
    // JsFilters has no constructor parameter that could reach a bridge.
    expect(new JsFilters().has('log')).toBe(false);
  });
});
