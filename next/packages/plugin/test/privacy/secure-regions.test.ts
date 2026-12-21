import { describe, expect, it } from 'vitest';
import {
  CodeOnlyError,
  MAX_INTERVAL_MS,
  MIN_INTERVAL_MS,
  SecureRegionRegistry,
  SecureRegionTracker,
  UNSETTLED_MS,
  STALE_CODE,
  browserScheduler,
  browserViewport,
  MAX_RECTS_PER_PUBLISH,
  canonicalRects,
  capRects,
  domMeasure,
} from '../../src/privacy';
import type { PageTokenSource, ViewportProvider, Rect, SecurePublisher, TrackerScheduler } from '../../src/privacy';

interface Call {
  surface: string;
  display: number;
  rects: Rect[];
}

class FakePublisher implements SecurePublisher {
  publishes: Call[] = [];
  pages: unknown[] = [];
  releases: string[] = [];
  releasePages: unknown[] = [];
  /** When set, the next N publishes reject (as a promise) or throw synchronously. */
  rejectNext = 0;
  throwNext = 0;
  releaseRejects = 0;
  publishSecureRectangles(args: { json: string }): unknown {
    if (this.throwNext > 0) {
      this.throwNext--;
      throw new Error('native refused with secret text');
    }
    const parsed = JSON.parse(args.json) as Call & { page?: unknown };
    this.pages.push(parsed.page);
    this.publishes.push(parsed);
    if (this.rejectNext > 0) {
      this.rejectNext--;
      return Promise.reject(new Error('native refused with secret text'));
    }
    return Promise.resolve({});
  }
  releaseSecureSurface(args: { surface: string; page?: number }): unknown {
    this.releases.push(args.surface);
    this.releasePages.push(args.page);
    if (this.releaseRejects > 0) {
      this.releaseRejects--;
      return Promise.reject(new Error('nope'));
    }
    return Promise.resolve({});
  }
  last(surface = 's', display = 0): Rect[] | undefined {
    return [...this.publishes].reverse().find((p) => p.surface === surface && p.display === display)?.rects;
  }
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
/** The end of the current task: one microtask turn, so the tracker's coalesced mount publish lands (no timer, no promise settles). */
const endOfTask = (): Promise<void> => Promise.resolve();
const R = (l: number, t: number, r: number, b: number): Rect => [l, t, r, b];

const UNSETTLED_TICKS = UNSETTLED_MS / 100;

/** A page token source with a settable token and a scripted refresh. */
class FixedPages implements PageTokenSource {
  refreshes = 0;
  /** What the next refreshPage() resolves with (default: the current token). Set to undefined to simulate "could not read". */
  next: number | undefined | 'same' = 'same';
  constructor(public token: number | undefined) {}
  page(): number | undefined {
    return this.token;
  }
  refreshPage(): Promise<number | undefined> {
    this.refreshes++;
    if (this.next !== 'same') this.token = this.next;
    return Promise.resolve(this.token);
  }
}

/** A registry on a fake clock: every retry() (a ~100 ms tick) advances time by 100 ms. */
class TestRegistry extends SecureRegionRegistry {
  constructor(publisher: SecurePublisher, pages: PageTokenSource, clock: { t: number }, options: ConstructorParameters<typeof SecureRegionRegistry>[2] = {}) {
    super(publisher, pages, { ...options, now: () => clock.t });
    this.clock = clock;
  }
  readonly clock: { t: number };
  override retry(): void {
    this.clock.t += 100;
    super.retry();
  }
}

function mkReg(publisher: SecurePublisher, options?: ConstructorParameters<typeof SecureRegionRegistry>[2], pages: PageTokenSource = new FixedPages(1)): TestRegistry {
  return new TestRegistry(publisher, pages, { t: 1_000_000 }, options);
}

describe('canonicalRects', () => {
  it('drops degenerate rects, normalises -0, dedupes and sorts', () => {
    expect(canonicalRects([R(5, 5, 5, 9), R(5, 5, 9, 5), R(9, 9, 1, 1), R(10, 10, 20, 20), R(0, 0, 5, 5), R(10, 10, 20, 20), R(-0, 0, 5, 5)])).toEqual([
      [0, 0, 5, 5],
      [10, 10, 20, 20],
    ]);
    expect(Object.is(canonicalRects([R(-0, -0, 1, 1)])[0]![0], -0)).toBe(false);
  });
  it('passes fractional values through unrounded', () => {
    expect(canonicalRects([R(0.25, 0.5, 10.75, 20.125)])).toEqual([[0.25, 0.5, 10.75, 20.125]]);
  });
});

describe('registry: union and change detection', () => {
  it('publishes the union of two owners on one surface/display', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 10, 10)]);
    reg.set('s', 0, 'b', [R(20, 20, 30, 30)]);
    expect(p.last()).toEqual([[0, 0, 10, 10], [20, 20, 30, 30]]);
    expect(p.publishes).toHaveLength(2);
  });

  it('the FIRST publish for a surface/display crosses even when empty', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', []);
    expect(p.publishes).toHaveLength(1);
    expect(p.publishes[0]).toMatchObject({ surface: 's', display: 0, rects: [] });
    // and a second identical empty set does not cross again
    reg.set('s', 0, 'a', []);
    reg.set('s', 0, 'b', []);
    expect(p.publishes).toHaveLength(1);
  });

  it('the first publish is per surface AND per display', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', []);
    reg.set('s', 1, 'a', []);
    reg.set('t', 0, 'a', []);
    expect(p.publishes.map((c) => `${c.surface}/${c.display}`)).toEqual(['s/0', 's/1', 't/0']);
  });

  it('emits no no-op: identical union, reordered rects, duplicate rect from another owner, degenerate extras', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 10, 10), R(20, 20, 30, 30)]);
    expect(p.publishes).toHaveLength(1);
    reg.set('s', 0, 'a', [R(20, 20, 30, 30), R(0, 0, 10, 10)]); // reordered
    reg.set('s', 0, 'b', [R(0, 0, 10, 10)]); // same rect from another owner: union unchanged
    reg.set('s', 0, 'a', [R(20, 20, 30, 30), R(0, 0, 10, 10), R(7, 7, 7, 40)]); // degenerate extra
    reg.set('s', 0, 'c', []);
    expect(p.publishes).toHaveLength(1);
  });

  it('never suppresses a real change: 1px, a fraction, one edge, a removed rect', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 10, 10)]);
    reg.set('s', 0, 'a', [R(0, 0, 10, 11)]);
    reg.set('s', 0, 'a', [R(0, 0, 10, 11.0001)]);
    reg.set('s', 0, 'a', [R(0, 0.5, 10, 11.0001)]);
    reg.set('s', 0, 'a', []);
    expect(p.publishes.map((c) => c.rects)).toEqual([
      [[0, 0, 10, 10]],
      [[0, 0, 10, 11]],
      [[0, 0, 10, 11.0001]],
      [[0, 0.5, 10, 11.0001]],
      [],
    ]);
  });

  it('a change back to a previous set is a change (compares against what was LAST published)', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 10, 10)]);
    reg.set('s', 0, 'a', [R(5, 5, 15, 15)]);
    reg.set('s', 0, 'a', [R(0, 0, 10, 10)]);
    expect(p.publishes).toHaveLength(3);
  });

  it('keeps displays and surfaces independent', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.set('s', 1, 'a', [R(2, 2, 3, 3)]);
    reg.set('t', 0, 'a', [R(4, 4, 5, 5)]);
    expect(p.last('s', 0)).toEqual([[0, 0, 1, 1]]);
    expect(p.last('s', 1)).toEqual([[2, 2, 3, 3]]);
    expect(p.last('t', 0)).toEqual([[4, 4, 5, 5]]);
    reg.set('s', 0, 'a', [R(0, 0, 2, 2)]);
    expect(p.publishes.filter((c) => c.surface === 's' && c.display === 1)).toHaveLength(1);
    expect(p.publishes.filter((c) => c.surface === 't')).toHaveLength(1);
  });

  it('the payload is the contract shape: {surface, display, rects} as JSON text', () => {
    const calls: { json: string }[] = [];
    const reg = mkReg({
      publishSecureRectangles: (a) => { calls.push(a); },
      releaseSecureSurface: () => undefined,
    });
    reg.set('main', 0, 'o', [[1.5, 2.5, 3.5, 4.5]]);
    expect(Object.keys(calls[0]!)).toEqual(['json']);
    expect(JSON.parse(calls[0]!.json)).toEqual({ surface: 'main', display: 0, page: 1, dpr: null, viewportScale: null, rects: [[1.5, 2.5, 3.5, 4.5]] });
  });

  it('a lone surrogate in a surface id is repaired in the payload', () => {
    const calls: { json: string }[] = [];
    const reg = mkReg({ publishSecureRectangles: (a) => { calls.push(a); }, releaseSecureSurface: () => undefined });
    reg.set('modal\ud83d', 0, 'o', []);
    expect(calls[0]!.json).toBe('{"surface":"modal\ufffd","display":0,"page":1,"dpr":null,"viewportScale":null,"rects":[]}');
  });

  it('rejects malformed input with a code-only error and changes nothing', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    const bad: unknown[] = [[[NaN, 0, 1, 1]], [[0, 0, Infinity, 1]], [[0, 0, 1]], ['x'], [[0, 0, 1, '1']], 'rects', null];
    for (const rects of bad) {
      let caught: unknown;
      try {
        reg.set('s', 0, 'a', rects as never);
      } catch (thrown) {
        caught = thrown;
      }
      expect(caught).toBeInstanceOf(CodeOnlyError);
      expect((caught as CodeOnlyError).message).toBe('bugsee.secureRegions.invalid');
    }
    for (const [surface, display] of [['', 0], [3, 0], ['s', -1], ['s', 1.5], ['s', NaN]] as const) {
      expect(() => reg.set(surface as never, display, 'a', [])).toThrow(CodeOnlyError);
    }
    expect(p.publishes).toHaveLength(0);
  });
});

describe('registry: owners', () => {
  it('an owner disposing removes only its own rectangles and republishes the rest', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 10, 10)]);
    reg.set('s', 0, 'b', [R(20, 20, 30, 30)]);
    reg.removeOwner('s', 'a');
    expect(p.last()).toEqual([[20, 20, 30, 30]]);
    reg.removeOwner('s', 'b');
    expect(p.last()).toEqual([]); // the all-clear crosses
  });
  it('removing an owner whose rectangles another owner duplicates changes nothing', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 10, 10)]);
    reg.set('s', 0, 'b', [R(0, 0, 10, 10)]);
    const n = p.publishes.length;
    reg.removeOwner('s', 'a');
    expect(p.publishes).toHaveLength(n);
    expect(reg.union('s')).toEqual([[0, 0, 10, 10]]);
  });
  it('removing an unknown owner or surface is a no-op that does not throw', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.removeOwner('nope', 'x');
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.removeOwner('s', 'zzz');
    expect(p.publishes).toHaveLength(1);
  });
  it('an owner may be any identity (object, symbol, number) and string "1" differs from number 1', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    const o = {};
    const sym = Symbol('o');
    reg.set('s', 0, o, [R(0, 0, 1, 1)]);
    reg.set('s', 0, sym, [R(2, 2, 3, 3)]);
    reg.set('s', 0, 1, [R(4, 4, 5, 5)]);
    reg.set('s', 0, '1', [R(6, 6, 7, 7)]);
    expect(reg.union('s')).toHaveLength(4);
    reg.removeOwner('s', 1);
    expect(reg.union('s')).toHaveLength(3);
  });
  it('owner removal on one display leaves the other display of the same owner', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.set('s', 1, 'a', [R(0, 0, 2, 2)]);
    reg.removeOwner('s', 'a', 1);
    expect(reg.union('s', 0)).toEqual([[0, 0, 1, 1]]);
    expect(reg.union('s', 1)).toEqual([]);
  });
});

describe('registry: surfaces', () => {
  it('releaseSurface drops the lane, tells native, and the next publish is a FIRST publish again', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.releaseSurface('s');
    expect(p.releases).toEqual(['s']);
    expect(reg.union('s')).toEqual([]);
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]); // identical to what was published before the release: must still cross
    expect(p.publishes).toHaveLength(2);
    reg.releaseSurface('s');
    reg.set('s', 0, 'a', []);
    expect(p.publishes).toHaveLength(3); // an empty first publish crosses after a release too
  });
  it('releasing an untouched surface does not call native', () => {
    const p = new FakePublisher();
    mkReg(p).releaseSurface('never');
    expect(p.releases).toEqual([]);
  });
  it('release touches only that surface', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.set('t', 0, 'a', [R(0, 0, 1, 1)]);
    reg.releaseSurface('s');
    expect(reg.union('t')).toEqual([[0, 0, 1, 1]]);
    reg.set('t', 0, 'b', [R(0, 0, 1, 1)]); // no change on t
    expect(p.publishes).toHaveLength(2);
  });
});

describe('registry: batch', () => {
  it('publishes once per lane at the end of a batch, and not at all when nothing changed', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.batch(() => {
      reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
      reg.set('s', 0, 'b', [R(2, 2, 3, 3)]);
      reg.set('s', 0, 'a', [R(0, 0, 5, 5)]);
    });
    expect(p.publishes).toHaveLength(1);
    expect(p.last()).toEqual([[0, 0, 5, 5], [2, 2, 3, 3]]);
    reg.batch(() => {
      reg.set('s', 0, 'a', [R(0, 0, 9, 9)]);
      reg.set('s', 0, 'a', [R(0, 0, 5, 5)]); // back to the published set within the batch
    });
    expect(p.publishes).toHaveLength(1);
  });
  it('a throw inside the batch still flushes what was set and rethrows', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    expect(() =>
      reg.batch(() => {
        reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
        throw new Error('x');
      }),
    ).toThrow();
    expect(p.publishes).toHaveLength(1);
  });
});

describe('registry: native failure (fail closed)', () => {
  it('a rejected publish is re-sent by retry() even though the union has not changed', async () => {
    const p = new FakePublisher();
    const logs: string[] = [];
    const reg = mkReg(p, { log: (l) => logs.push(l) });
    p.rejectNext = 1;
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    await flush();
    reg.retry();
    expect(p.publishes).toHaveLength(2);
    reg.retry(); // confirmed now: nothing more
    expect(p.publishes).toHaveLength(2);
    expect(logs).toEqual(['bugsee: secure region publish failed (Error)']);
    expect(logs.join('')).not.toContain('secret');
  });
  it('a synchronous throw from the publisher is contained and retried', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    p.throwNext = 1;
    expect(() => reg.set('s', 0, 'a', [R(0, 0, 1, 1)])).not.toThrow();
    reg.retry();
    expect(p.publishes).toHaveLength(1);
    expect(p.last()).toEqual([[0, 0, 1, 1]]);
  });
  it('a stale rejection cannot invalidate a newer success', async () => {
    const rejectors: ((e: unknown) => void)[] = [];
    const sent: string[] = [];
    const reg = mkReg({
      publishSecureRectangles: (a) => {
        sent.push(a.json);
        return new Promise((_ok, no) => rejectors.push(no));
      },
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.set('s', 0, 'a', [R(0, 0, 2, 2)]);
    rejectors[0]!(new Error('old'));
    await flush();
    reg.retry();
    expect(sent).toHaveLength(2); // the second send is still considered live
    rejectors[1]!(new Error('new'));
    await flush();
    reg.retry();
    expect(sent).toHaveLength(3);
  });
  it('a failed release is retried', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', []);
    p.releaseRejects = 1;
    reg.releaseSurface('s');
    await flush();
    reg.retry();
    expect(p.releases).toEqual(['s', 's']);
    await flush();
    reg.retry();
    expect(p.releases).toEqual(['s', 's']);
  });
  it('a publisher returning a non-promise is fine', () => {
    const reg = mkReg({ publishSecureRectangles: () => 5, releaseSecureSurface: () => null });
    reg.set('s', 0, 'a', []);
    reg.releaseSurface('s');
  });
});

// ------------------------------------------------------------------------------------------------------------------ tracker

class FakeScheduler implements TrackerScheduler {
  intervals = new Map<number, { fn: () => void; ms: number }>();
  paints: (() => void)[] = [];
  cancelledPaints = 0;
  viewport = new Set<() => void>();
  private id = 0;
  setInterval(fn: () => void, ms: number): () => void {
    const id = ++this.id;
    this.intervals.set(id, { fn, ms });
    return () => this.intervals.delete(id);
  }
  beforePaint(fn: () => void): () => void {
    this.paints.push(fn);
    return () => {
      this.cancelledPaints++;
      this.paints = this.paints.filter((f) => f !== fn);
    };
  }
  onViewportChange(fn: () => void): () => void {
    this.viewport.add(fn);
    return () => this.viewport.delete(fn);
  }
  tick(): void {
    for (const { fn } of [...this.intervals.values()]) fn();
  }
  paint(): void {
    const p = this.paints;
    this.paints = [];
    for (const f of p) f();
  }
  scroll(): void {
    for (const f of [...this.viewport]) f();
  }
}

interface El {
  rect: Rect | readonly Rect[] | null;
  throws?: boolean;
}

function setup(opts: { intervalMs?: number } = {}) {
  const p = new FakePublisher();
  const logs: string[] = [];
  const reg = mkReg(p);
  const sch = new FakeScheduler();
  const tracker = new SecureRegionTracker<El>({
    registry: reg,
    scheduler: sch,
    log: (l) => logs.push(l),
    measure: (el) => {
      if (el.throws) throw new RangeError('measurement secret text');
      return el.rect;
    },
    ...opts,
  });
  return { p, logs, reg, sch, tracker };
}

describe('tracker: measurement timing', () => {
  it('measures at track() and again before the first paint', async () => {
    const { p, sch, tracker } = setup();
    const el: El = { rect: R(0, 0, 10, 10) };
    tracker.track(el, { surface: 's' });
    await endOfTask();
    expect(p.last()).toEqual([[0, 0, 10, 10]]);
    expect(sch.paints).toHaveLength(1);
    el.rect = R(0, 5, 10, 15); // layout settled before the paint
    sch.paint();
    expect(p.last()).toEqual([[0, 5, 10, 15]]);
  });

  it('re-measures on the timer with no layout event, at <= 100 ms', async () => {
    const { p, sch, tracker } = setup();
    const el: El = { rect: R(0, 0, 10, 10) };
    tracker.track(el, { surface: 's' });
    await endOfTask();
    expect([...sch.intervals.values()].map((i) => i.ms)).toEqual([MAX_INTERVAL_MS]);
    el.rect = R(0, 40, 10, 50); // an ancestor scrolled; no event fired
    sch.tick();
    expect(p.last()).toEqual([[0, 40, 10, 50]]);
    sch.tick();
    expect(p.publishes).toHaveLength(2); // an unchanged tick publishes nothing
  });

  it('clamps the interval into [MIN, MAX]', async () => {
    for (const [asked, expected] of [[500, MAX_INTERVAL_MS], [1, MIN_INTERVAL_MS], [50, 50], [NaN, MAX_INTERVAL_MS], [undefined, MAX_INTERVAL_MS]] as const) {
      const { sch, tracker } = setup({ intervalMs: asked as number });
      tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
      await endOfTask();
      expect([...sch.intervals.values()].map((i) => i.ms)).toEqual([expected]);
    }
  });

  it('one timer for many elements; it stops when the last is disposed (and confirmed) and restarts for a new one', async () => {
    const { sch, tracker } = setup();
    const h1 = tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    const h2 = tracker.track({ rect: R(2, 2, 3, 3) }, { surface: 's' });
    await endOfTask();
    expect(sch.intervals.size).toBe(1);
    expect(sch.viewport.size).toBe(1);
    h1.dispose();
    expect(sch.intervals.size).toBe(1);
    h2.dispose();
    await flush(); // the all-clear publish is confirmed
    sch.tick();
    expect(sch.intervals.size).toBe(0);
    expect(sch.viewport.size).toBe(0);
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    await endOfTask();
    expect(sch.intervals.size).toBe(1);
  });

  it('scroll / resize events re-measure immediately (scroll-aware)', async () => {
    const { p, sch, tracker } = setup();
    const el: El = { rect: R(0, 100, 50, 150) };
    tracker.track(el, { surface: 's' });
    await endOfTask();
    el.rect = R(0, 60, 50, 110);
    sch.scroll();
    sch.paint(); // the re-measure is coalesced into the next animation frame
    expect(p.last()).toEqual([[0, 60, 50, 110]]);
  });

  it('a scroll storm coalesces into ONE measureAll per animation frame', async () => {
    const { sch } = setup();
    let measures = 0;
    const t2 = new SecureRegionTracker<El>({
      registry: mkReg(new FakePublisher()),
      scheduler: sch,
      measure: () => { measures++; return R(0, 0, 1, 1); },
    });
    t2.track({ rect: null }, { surface: 'x' });
    await endOfTask();
    sch.paint(); // drain the first-paint measure
    const base = measures;
    for (let i = 0; i < 50; i++) sch.scroll();
    expect(measures).toBe(base); // nothing measured synchronously per event
    expect(sch.paints).toHaveLength(1); // exactly one pending frame callback however many events
    sch.paint();
    expect(measures).toBe(base + 1);
    sch.scroll();
    sch.paint();
    expect(measures).toBe(base + 2); // and a later storm schedules a new frame
  });

  it('a throwing beforePaint during a scroll falls back to measuring now and does not throw', async () => {
    const p = new FakePublisher();
    let calls = 0;
    const viewport = new Set<() => void>();
    const el: El = { rect: R(0, 0, 1, 1) };
    const tracker = new SecureRegionTracker<El>({
      registry: mkReg(p),
      measure: (e) => e.rect,
      scheduler: {
        setInterval: () => () => undefined,
        beforePaint: () => { if (++calls > 1) throw new Error('no frames'); return () => undefined; },
        onViewportChange: (fn) => { viewport.add(fn); return () => viewport.delete(fn); },
      },
    });
    tracker.track(el, { surface: 's' });
    await endOfTask();
    el.rect = R(0, 9, 1, 10);
    expect(() => viewport.forEach((f) => f())).not.toThrow();
    expect(p.last()).toEqual([[0, 9, 1, 10]]);
  });

  it('a throwing scheduler does not throw out of track()', async () => {
    const p = new FakePublisher();
    const logs: string[] = [];
    const tracker = new SecureRegionTracker<El>({
      registry: mkReg(p),
      measure: (el) => el.rect,
      log: (l) => logs.push(l),
      scheduler: {
        setInterval: () => { throw new Error('no timers'); },
        beforePaint: () => { throw new Error('no frames'); },
      },
    });
    expect(() => tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' })).not.toThrow();
    await endOfTask();
    expect(p.last()).toEqual([[0, 0, 1, 1]]); // the synchronous measurement still protected it
    expect(logs.length).toBeGreaterThan(0);
  });
});

describe('tracker: mounts in one task coalesce into one publish (PR #12 review)', () => {
  it('50 synchronous track() calls on one surface publish ONCE, carrying all 50 rects', async () => {
    const { p, tracker } = setup();
    for (let i = 0; i < 50; i++) tracker.track({ rect: R(0, i * 10, 10, i * 10 + 5) }, { surface: 's' });
    await flush();
    expect(p.publishes).toHaveLength(1);
    expect(p.last()).toHaveLength(50);
  });
  it('the coalesced publish lands in a microtask: before the next beforePaint callback and before any macrotask', async () => {
    const { p, sch, tracker } = setup();
    let atPaint = -1;
    sch.beforePaint(() => (atPaint = p.publishes.length));
    tracker.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    tracker.track({ rect: R(0, 20, 10, 30) }, { surface: 's' });
    await Promise.resolve(); // one microtask turn: no timer, no frame
    expect(p.publishes).toHaveLength(1);
    expect(p.last()).toEqual([[0, 0, 10, 10], [0, 20, 10, 30]]);
    sch.paint();
    expect(atPaint).toBe(1);
  });
  it('a later task opens a new batch (one publish per task, not one ever)', async () => {
    const { p, tracker } = setup();
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    await flush();
    tracker.track({ rect: R(2, 2, 3, 3) }, { surface: 's' });
    tracker.track({ rect: R(4, 4, 5, 5) }, { surface: 's' });
    await flush();
    expect(p.publishes).toHaveLength(2);
    expect(p.last()).toEqual([[0, 0, 1, 1], [2, 2, 3, 3], [4, 4, 5, 5]]);
  });
  it('tracker.dispose() inside the window closes the batch at once; nothing is left open on the registry', async () => {
    const { p, reg, tracker } = setup();
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    tracker.dispose();
    expect(p.publishes).toHaveLength(1); // the batch closed and flushed (an empty first publish)
    expect(p.last()).toEqual([]);
    await flush();
    reg.set('s', 0, 'imperative', [R(7, 7, 8, 8)]);
    expect(p.last()).toEqual([[7, 7, 8, 8]]); // the registry is not stuck in a batch
  });
  it('registry.deferFlush(): holds every flush until closed; the closer is idempotent; a disposed registry returns a no-op', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    const close = reg.deferFlush();
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.set('s', 0, 'b', [R(2, 2, 3, 3)]);
    expect(p.publishes).toHaveLength(0);
    close();
    close();
    expect(p.publishes).toHaveLength(1);
    reg.set('s', 0, 'c', [R(4, 4, 5, 5)]);
    expect(p.publishes).toHaveLength(2); // a second close() did not unbalance the depth
    reg.dispose();
    expect(() => reg.deferFlush()()).not.toThrow();
  });
  it('a registry without deferFlush (a test double) still publishes per track()', () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    const bare = new Proxy(reg, { get: (t, k) => (k === 'deferFlush' ? undefined : (Reflect.get(t, k) as unknown)) });
    const tracker = new SecureRegionTracker<El>({ registry: bare, scheduler: new FakeScheduler(), measure: (e) => e.rect });
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    expect(p.last()).toEqual([[0, 0, 1, 1]]);
  });
});

describe('tracker: fail closed', () => {
  it('keeps the LAST published rectangle when measure throws, logs once with the class only', async () => {
    const { p, sch, logs, tracker } = setup();
    const el: El = { rect: R(0, 0, 10, 10) };
    tracker.track(el, { surface: 's' });
    await endOfTask();
    el.throws = true;
    for (let i = 0; i < 5; i++) expect(() => sch.tick()).not.toThrow();
    expect(p.publishes).toHaveLength(1);
    expect(p.last()).toEqual([[0, 0, 10, 10]]);
    expect(logs).toEqual(['bugsee: secure region measurement failed (RangeError)']);
    expect(logs.join('')).not.toContain('secret');
    el.throws = false;
    el.rect = R(0, 1, 10, 11);
    sch.tick();
    expect(p.last()).toEqual([[0, 1, 10, 11]]); // recovers
  });

  it.each([
    ['null', null],
    ['NaN', R(NaN, 0, 1, 1)],
    ['Infinity', R(0, 0, Infinity, 1)],
    ['wrong shape', [1, 2, 3] as unknown as Rect],
    ['string coordinate', ['0', 0, 1, 1] as unknown as Rect],
    ['array with a bad member', [R(0, 0, 1, 1), R(NaN, 0, 1, 1)] as unknown as Rect[]],
  ])('an unusable result (%s) keeps the last rectangle', async (_n, bad) => {
    const { p, sch, tracker } = setup();
    const el: El = { rect: R(0, 0, 10, 10) };
    tracker.track(el, { surface: 's' });
    await endOfTask();
    el.rect = bad as never;
    sch.tick();
    expect(p.publishes).toHaveLength(1);
    expect(p.last()).toEqual([[0, 0, 10, 10]]);
  });

  it('a failing element does not stop its neighbours from updating', async () => {
    const { p, sch, tracker } = setup();
    const a: El = { rect: R(0, 0, 10, 10) };
    const b: El = { rect: R(20, 20, 30, 30) };
    tracker.track(a, { surface: 's' });
    tracker.track(b, { surface: 's' });
    await endOfTask();
    a.throws = true;
    b.rect = R(20, 25, 30, 35);
    sch.tick();
    expect(p.last()).toEqual([[0, 0, 10, 10], [20, 25, 30, 35]]);
  });

  it('a first measurement that fails publishes nothing for that element and recovers on the next tick', async () => {
    const { p, sch, tracker } = setup();
    const el: El = { rect: R(0, 0, 1, 1), throws: true };
    tracker.track(el, { surface: 's' });
    await endOfTask();
    expect(p.publishes).toHaveLength(0);
    el.throws = false;
    sch.tick();
    expect(p.last()).toEqual([[0, 0, 1, 1]]);
  });

  it('a publisher that throws never escapes the tracker, and the timer retries it', async () => {
    const { p, sch, tracker } = setup();
    p.throwNext = 1;
    expect(() => tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' })).not.toThrow();
    await endOfTask();
    sch.tick();
    expect(p.last()).toEqual([[0, 0, 1, 1]]);
  });

  it('never throws on invalid track arguments', async () => {
    const { p, logs, tracker } = setup();
    for (const [surface, display] of [['', 0], [undefined, 0], ['s', -1], ['s', 0.5]] as const) {
      const h = tracker.track({ rect: R(0, 0, 1, 1) }, { surface: surface as never, display });
      await endOfTask();
      expect(() => h.remeasure()).not.toThrow();
      expect(() => h.dispose()).not.toThrow();
    }
    expect(p.publishes).toHaveLength(0);
    expect(logs).toHaveLength(1);
  });
});

describe('tracker: hidden and zero-size elements', () => {
  it('an empty result or a zero-size rect contributes nothing, and removes a previous rectangle', async () => {
    const { p, sch, tracker } = setup();
    const el: El = { rect: R(0, 0, 10, 10) };
    tracker.track(el, { surface: 's' });
    await endOfTask();
    el.rect = [];
    sch.tick();
    expect(p.last()).toEqual([]);
    el.rect = R(5, 5, 5, 5);
    sch.tick();
    expect(p.publishes).toHaveLength(2);
    el.rect = R(0, 0, 10, 10);
    sch.tick();
    expect(p.last()).toEqual([[0, 0, 10, 10]]);
  });
  it('a hidden element at first measurement still triggers the all-clear first publish', async () => {
    const { p, tracker } = setup();
    tracker.track({ rect: [] }, { surface: 's' });
    await endOfTask();
    expect(p.publishes).toMatchObject([{ surface: 's', display: 0, rects: [] }]);
  });
  it('an element with several boxes (a wrapped inline) contributes all of them', async () => {
    const { p, tracker } = setup();
    tracker.track({ rect: [R(0, 0, 10, 10), R(0, 10, 4, 20)] }, { surface: 's' });
    await endOfTask();
    expect(p.last()).toEqual([[0, 0, 10, 10], [0, 10, 4, 20]]);
  });
});

describe('tracker: disposal and surfaces', () => {
  it('dispose removes only that element and is idempotent; further ticks do not resurrect it', async () => {
    const { p, sch, tracker } = setup();
    const a: El = { rect: R(0, 0, 10, 10) };
    const b: El = { rect: R(20, 20, 30, 30) };
    const ha = tracker.track(a, { surface: 's' });
    tracker.track(b, { surface: 's' });
    await endOfTask();
    ha.dispose();
    ha.dispose();
    expect(p.last()).toEqual([[20, 20, 30, 30]]);
    ha.remeasure();
    sch.tick();
    sch.paint();
    expect(p.last()).toEqual([[20, 20, 30, 30]]);
    expect(sch.cancelledPaints).toBeGreaterThanOrEqual(1);
  });
  it('a paint callback scheduled before dispose does not publish after it', async () => {
    const { p, sch, tracker } = setup();
    const h = tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    await endOfTask();
    const pending = [...sch.paints];
    h.dispose();
    const before = p.publishes.length;
    pending.forEach((f) => f());
    expect(p.publishes).toHaveLength(before);
  });
  it('two surfaces are independent; tracker.releaseSurface disposes only ITS items on that surface and never releases natively', async () => {
    const { p, sch, tracker } = setup();
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 'main' });
    tracker.track({ rect: R(5, 5, 6, 6) }, { surface: 'modal' });
    await endOfTask();
    expect(p.last('main')).toEqual([[0, 0, 1, 1]]);
    expect(p.last('modal')).toEqual([[5, 5, 6, 6]]);
    tracker.releaseSurface('modal');
    expect(p.releases).toEqual([]); // only registry.releaseSurface releases (A15)
    expect(p.last('modal')).toEqual([]); // its own rectangle left, the lane stays (all-clear)
    await flush();
    sch.tick();
    expect(p.last('main')).toEqual([[0, 0, 1, 1]]);
    expect(p.publishes.filter((c) => c.surface === 'modal')).toHaveLength(2); // not resurrected
    expect(sch.intervals.size).toBe(1);
    tracker.releaseSurface('main');
    await flush();
    sch.tick();
    expect(sch.intervals.size).toBe(0);
  });
  it('the same element tracked on two surfaces/displays is two owners', async () => {
    const { p, tracker } = setup();
    const el: El = { rect: R(0, 0, 1, 1) };
    tracker.track(el, { surface: 'a' });
    tracker.track(el, { surface: 'b', display: 1 });
    await endOfTask();
    expect(p.last('a', 0)).toEqual([[0, 0, 1, 1]]);
    expect(p.last('b', 1)).toEqual([[0, 0, 1, 1]]);
  });
  it('two elements with identical rects: disposing one keeps the region (no republish at all)', async () => {
    const { p, tracker } = setup();
    const h1 = tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    await endOfTask();
    const n = p.publishes.length;
    h1.dispose();
    expect(p.publishes).toHaveLength(n);
  });
  it('dispose() removes its own items (all-clear published), never releases a surface, stops timers once confirmed, ignores later track()', async () => {
    const { p, sch, tracker } = setup();
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 'a' });
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 'b' });
    await endOfTask();
    tracker.dispose();
    tracker.dispose();
    expect(p.releases).toEqual([]);
    expect(p.last('a')).toEqual([]);
    expect(p.last('b')).toEqual([]);
    await flush();
    sch.tick();
    expect(sch.intervals.size).toBe(0);
    const n = p.publishes.length;
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 'a' });
    await endOfTask();
    expect(p.publishes).toHaveLength(n);
  });
});

describe('tracker: production adapters', () => {
  it('domMeasure returns the rect UNROUNDED and [] for a detached element', () => {
    const live = { isConnected: true, getBoundingClientRect: () => ({ left: 10.25, top: 20.5, right: 30.75, bottom: 40.125 }) };
    expect(domMeasure(live)).toEqual([[10.25, 20.5, 30.75, 40.125]]);
    expect(domMeasure({ ...live, isConnected: false })).toEqual([]);
    expect(domMeasure({ getBoundingClientRect: live.getBoundingClientRect })).toEqual([[10.25, 20.5, 30.75, 40.125]]);
  });
  it('domMeasure throws (so the tracker fails closed) on a non-finite coordinate', () => {
    expect(() => domMeasure({ getBoundingClientRect: () => ({ left: NaN, top: 0, right: 1, bottom: 1 }) })).toThrow(CodeOnlyError);
  });
  it('end to end with domMeasure: a scroll moves the published rect', async () => {
    const p = new FakePublisher();
    const sch = new FakeScheduler();
    const reg = mkReg(p);
    let top = 100;
    const el = { isConnected: true, getBoundingClientRect: () => ({ left: 0, top, right: 50, bottom: top + 20 }) };
    const tracker = new SecureRegionTracker({ registry: reg, scheduler: sch, measure: domMeasure });
    tracker.track(el, { surface: 's' });
    await endOfTask();
    top = 80.5;
    sch.tick();
    expect(p.last()).toEqual([[0, 80.5, 50, 100.5]]);
  });
  it('browserScheduler wires rAF, a timer, and capture-phase scroll + resize, and unwires them', () => {
    const log: string[] = [];
    const listeners = new Map<string, () => void>();
    const win = {
      setInterval: (_fn: () => void, ms: number) => { log.push(`si:${ms}`); return 7; },
      clearInterval: (h: unknown) => { log.push(`ci:${String(h)}`); },
      requestAnimationFrame: () => { log.push('raf'); return 9; },
      cancelAnimationFrame: (h: unknown) => { log.push(`caf:${String(h)}`); },
      addEventListener: (t: string, fn: () => void, o?: unknown) => { listeners.set(t, fn); log.push(`add:${t}:${JSON.stringify(o ?? null)}`); },
      removeEventListener: (t: string) => { listeners.delete(t); log.push(`rm:${t}`); },
    };
    const s = browserScheduler(win);
    s.setInterval(() => undefined, 100)();
    s.beforePaint(() => undefined)();
    s.onViewportChange!(() => undefined)();
    expect(log).toEqual([
      'si:100', 'ci:7', 'raf', 'caf:9',
      'add:scroll:{"capture":true,"passive":true}', 'add:resize:null', 'rm:scroll', 'rm:resize',
    ]);
    expect(listeners.size).toBe(0);
  });
});

describe('A15: a tracker removes ONLY its own items (MAJOR-1)', () => {
  it('manual (imperative) owner + tracker: tracker.dispose() leaves the manual rectangle published and the surface unreleased', async () => {
    const { p, reg, tracker } = setup();
    reg.set('s', 0, 'manual', [R(100, 100, 200, 200)]);
    tracker.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    await endOfTask();
    expect(p.last()).toEqual([[0, 0, 10, 10], [100, 100, 200, 200]]);
    tracker.dispose();
    expect(p.last()).toEqual([[100, 100, 200, 200]]);
    expect(p.releases).toEqual([]);
    expect(reg.union('s')).toEqual([[100, 100, 200, 200]]);
  });
  it('manual owner + tracker: tracker.releaseSurface() leaves the manual rectangle too', async () => {
    const { p, reg, tracker } = setup();
    reg.set('s', 0, 'manual', [R(100, 100, 200, 200)]);
    tracker.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    await endOfTask();
    tracker.releaseSurface('s');
    expect(p.last()).toEqual([[100, 100, 200, 200]]);
    expect(p.releases).toEqual([]);
  });
  it('two trackers on one surface: disposing one keeps the other tracker\'s rectangles', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    const mk = () => new SecureRegionTracker<El>({ registry: reg, scheduler: new FakeScheduler(), measure: (el) => el.rect });
    const t1 = mk();
    const t2 = mk();
    t1.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    t2.track({ rect: R(50, 50, 60, 60) }, { surface: 's' });
    await endOfTask();
    t1.dispose();
    expect(p.last()).toEqual([[50, 50, 60, 60]]);
    expect(p.releases).toEqual([]);
    t2.releaseSurface('s');
    expect(p.last()).toEqual([]);
  });
  it('only an explicit registry.releaseSurface releases a surface', async () => {
    const { p, reg, tracker } = setup();
    tracker.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    await endOfTask();
    reg.releaseSurface('s');
    expect(p.releases).toEqual(['s']);
    tracker.dispose();
    expect(p.releases).toEqual(['s']);
  });
});

describe('retry keeps going while something is unconfirmed (MAJOR-6)', () => {
  it('the final all-clear that native rejects keeps the timer alive and is retried until accepted, then the timer stops', async () => {
    const { p, sch, tracker } = setup();
    const h = tracker.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    await endOfTask();
    await flush();
    p.rejectNext = 1;
    h.dispose(); // the empty union is sent and rejected
    await flush();
    expect(sch.intervals.size).toBe(1); // timer kept although no element is tracked
    const before = p.publishes.length;
    sch.tick();
    expect(p.publishes.length).toBe(before + 1);
    expect(p.last()).toEqual([]);
    await flush();
    sch.tick();
    expect(sch.intervals.size).toBe(0);
    expect(sch.viewport.size).toBe(0);
  });
  it('a failed release is retried by the tracker timer after the tracker is disposed', async () => {
    const { p, reg, sch, tracker } = setup();
    tracker.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    await endOfTask();
    await flush();
    p.releaseRejects = 1;
    reg.releaseSurface('s');
    await flush();
    tracker.dispose();
    await flush();
    expect(sch.intervals.size).toBe(1);
    sch.tick();
    expect(p.releases).toEqual(['s', 's']);
    await flush();
    sch.tick();
    expect(sch.intervals.size).toBe(0);
  });
  it('an unconfirmed lane keeps the timer even when nothing else is pending (sync throw on the all-clear)', async () => {
    const { p, sch, tracker } = setup();
    const h = tracker.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    await endOfTask();
    p.throwNext = 1;
    h.dispose();
    expect(sch.intervals.size).toBe(1);
    sch.tick();
    expect(p.last()).toEqual([]);
    await flush();
    sch.tick();
    expect(sch.intervals.size).toBe(0);
  });
  it('registry.retry() does not re-send a release that is still in flight, but does re-send a failed one', async () => {
    const releases: string[] = [];
    let rejectIt: (e: unknown) => void = () => undefined;
    const reg = mkReg({
      publishSecureRectangles: () => Promise.resolve(),
      releaseSecureSurface: (a) => {
        releases.push(a.surface);
        return new Promise((_ok, no) => { rejectIt = no; });
      },
    });
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.releaseSurface('s');
    reg.retry();
    reg.retry();
    expect(releases).toEqual(['s']); // in flight: not duplicated
    expect(reg.needsRetry()).toBe(true);
    rejectIt(new Error('x'));
    await flush();
    reg.retry();
    expect(releases).toEqual(['s', 's']);
  });
  it('a release that failed is NOT re-sent after the surface was re-created (it would kill the new lane natively)', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    p.releaseRejects = 1;
    reg.releaseSurface('s');
    await flush();
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]); // surface is back
    reg.retry();
    reg.retry();
    expect(p.releases).toEqual(['s']);
    await flush();
    expect(reg.needsRetry()).toBe(false);
  });
  it('a late failure of an old release does not resurrect a pending release after re-creation', async () => {
    let rejectIt: (e: unknown) => void = () => undefined;
    const releases: string[] = [];
    const reg = mkReg({
      publishSecureRectangles: () => Promise.resolve(),
      releaseSecureSurface: (a) => { releases.push(a.surface); return new Promise((_ok, no) => { rejectIt = no; }); },
    });
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.releaseSurface('s');
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    rejectIt(new Error('late'));
    await flush();
    reg.retry();
    expect(releases).toEqual(['s']);
  });
});

describe('A15: invalidateAll and confirmed', () => {
  it('invalidateAll makes the next retry re-publish every lane, unchanged and empty ones too', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.set('t', 1, 'a', []);
    await flush();
    reg.retry();
    expect(p.publishes).toHaveLength(2);
    reg.invalidateAll();
    expect(p.publishes).toHaveLength(4); // flushed at once: there may be no tracker tick to wait for
    expect(reg.needsRetry()).toBe(true); // in flight until native answers
    expect(p.last('t', 1)).toEqual([]);
    await flush();
    expect(reg.needsRetry()).toBe(false);
    reg.retry();
    expect(p.publishes).toHaveLength(4);
  });
  it('invalidateAll: a rejection of the pre-invalidation send does not matter', async () => {
    const rejectors: ((e: unknown) => void)[] = [];
    const sent: string[] = [];
    const reg = mkReg({
      publishSecureRectangles: (a) => { sent.push(a.json); return new Promise((_ok, no) => rejectors.push(no)); },
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.invalidateAll();
    reg.retry();
    expect(sent).toHaveLength(2);
    rejectors[0]!(new Error('old'));
    await flush();
    reg.retry();
    expect(sent).toHaveLength(2);
  });
  it('the tracker timer re-publishes after invalidateAll', async () => {
    const { p, reg, sch, tracker } = setup();
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    await endOfTask();
    await flush();
    sch.tick();
    const n = p.publishes.length;
    reg.invalidateAll();
    sch.tick();
    expect(p.publishes).toHaveLength(n + 1);
  });
  it('confirmed(): resolves once native accepted the current union; pending while rejected; resolves after the retry', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    p.rejectNext = 1;
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    let done = false;
    void reg.confirmed('s').then(() => { done = true; });
    await flush();
    expect(done).toBe(false);
    reg.retry();
    await flush();
    expect(done).toBe(true);
    await expect(reg.confirmed('s')).resolves.toBeUndefined(); // already confirmed: immediate
  });
  it('confirmed(): a surface with no lane waits for its first accepted publish (an empty one counts)', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    let done = false;
    void reg.confirmed('main').then(() => { done = true; });
    await flush();
    expect(done).toBe(false);
    reg.set('main', 0, 'o', []);
    await flush();
    expect(done).toBe(true);
  });
  it('confirmed(): waits for EVERY display lane of the surface, and for the CURRENT union after a change', async () => {
    const resolvers: (() => void)[] = [];
    const reg = mkReg({
      publishSecureRectangles: () => new Promise<void>((r) => resolvers.push(r)),
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.set('s', 1, 'a', [R(0, 0, 2, 2)]);
    let done = false;
    void reg.confirmed('s').then(() => { done = true; });
    resolvers[0]!();
    await flush();
    expect(done).toBe(false);
    reg.set('s', 0, 'a', [R(0, 0, 3, 3)]); // union changed while waiting
    resolvers[1]!();
    await flush();
    expect(done).toBe(false);
    resolvers[2]!();
    await flush();
    expect(done).toBe(true);
  });
  it('confirmed(): a stale acceptance (older send) does not confirm a newer union', async () => {
    const resolvers: (() => void)[] = [];
    const reg = mkReg({
      publishSecureRectangles: () => new Promise<void>((r) => resolvers.push(r)),
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'a', [R(0, 0, 1, 1)]);
    reg.set('s', 0, 'a', [R(0, 0, 2, 2)]);
    let done = false;
    void reg.confirmed('s').then(() => { done = true; });
    resolvers[0]!();
    await flush();
    expect(done).toBe(false);
    resolvers[1]!();
    await flush();
    expect(done).toBe(true);
  });
  it('confirmed(): a synchronous publisher confirms at once', async () => {
    const reg = mkReg({ publishSecureRectangles: () => undefined, releaseSecureSurface: () => undefined });
    reg.set('s', 0, 'a', []);
    await expect(reg.confirmed('s')).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------------------- A21

class CodeError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

/** A native that models A21: page generation (starts at 1, ++ on page start / renderer loss), accepts only page === generation. */
class A21Native implements SecurePublisher {
  generation = 1;
  /** surface -> rects currently served (the lane). Absent = no lane. */
  lanes = new Map<string, Rect[]>();
  unknown = new Set<string>();
  accepted: { surface: string; page: number; rects: Rect[] }[] = [];
  rejected: { code: string; surface?: string }[] = [];
  releases: string[] = [];
  /** When true, publishes are queued and handled by deliver() (a message in flight across a reload). */
  queueing = false;
  private queue: { args: { json: string }; settle: (v: unknown, ok: boolean) => void }[] = [];

  pageStart(): void {
    this.generation++;
    for (const k of this.lanes.keys()) this.unknown.add(k);
  }
  getStatus(): { page: number } {
    return { page: this.generation };
  }
  publishSecureRectangles(args: { json: string }): unknown {
    if (!this.queueing) return this.handle(args);
    return new Promise((resolve, reject) => this.queue.push({ args, settle: (v, ok) => (ok ? resolve(v) : reject(v)) }));
  }
  deliver(): void {
    const q = this.queue;
    this.queue = [];
    for (const m of q) {
      try {
        void (this.handle(m.args) as Promise<unknown>).then((v) => m.settle(v, true), (e) => m.settle(e, false));
      } catch (e) {
        m.settle(e, false);
      }
    }
  }
  private handle(args: { json: string }): Promise<unknown> {
    const m = JSON.parse(args.json) as Record<string, unknown>;
    const surface = String(m.surface);
    if ('claim' in m || typeof m.page !== 'number' || !Number.isInteger(m.page)) {
      this.rejected.push({ code: 'bugsee.publishSecureRectangles.invalid', surface });
      return Promise.reject(new CodeError('bugsee.publishSecureRectangles.invalid'));
    }
    if (m.page !== this.generation) {
      this.rejected.push({ code: STALE_CODE, surface });
      if (this.lanes.has(surface)) this.unknown.add(surface); // fail closed: unknown, contents untouched
      return Promise.reject(new CodeError(STALE_CODE));
    }
    this.lanes.set(surface, m.rects as Rect[]);
    this.unknown.delete(surface);
    this.accepted.push({ surface, page: m.page, rects: m.rects as Rect[] });
    return Promise.resolve({});
  }
  releaseSecureSurface(args: { surface: string }): unknown {
    this.releases.push(args.surface);
    this.lanes.delete(args.surface);
    this.unknown.delete(args.surface);
    return Promise.resolve({});
  }
}

/** The page token as the core package would hold it: read from getStatus at start and after every stale rejection. */
class NativePages implements PageTokenSource {
  token: number | undefined;
  refreshes = 0;
  constructor(private readonly native: A21Native, start = true) {
    if (start) this.token = native.getStatus().page;
  }
  page(): number | undefined {
    return this.token;
  }
  refreshPage(): Promise<number | undefined> {
    this.refreshes++;
    this.token = this.native.getStatus().page;
    return Promise.resolve(this.token);
  }
}

describe('A21: the page token', () => {
  it('every payload carries an integer `page` and never a `claim`', () => {
    const p = new FakePublisher();
    const calls: Record<string, unknown>[] = [];
    const reg = mkReg({ publishSecureRectangles: (a) => { calls.push(JSON.parse(a.json)); return p.publishSecureRectangles(a); }, releaseSecureSurface: () => undefined }, {}, new FixedPages(7));
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    reg.declare('t');
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.page).toBe(7);
      expect('claim' in c).toBe(false);
      expect(Object.keys(c).sort()).toEqual(['display', 'dpr', 'page', 'rects', 'surface', 'viewportScale']);
    }
  });

  it('does NOT publish while page() is undefined: it calls refreshPage() first, then publishes with the token it got', async () => {
    const p = new FakePublisher();
    const pages = new FixedPages(undefined);
    pages.next = 4;
    const reg = mkReg(p, {}, pages);
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    expect(p.publishes).toHaveLength(0);
    expect(pages.refreshes).toBe(1);
    await flush();
    expect(p.publishes).toHaveLength(1);
    expect(p.pages).toEqual([4]);
  });

  it('if the token still cannot be read, nothing is published, it is retried with back-off by elapsed time, and confirmed() stays pending', async () => {
    const p = new FakePublisher();
    const pages = new FixedPages(undefined);
    pages.next = undefined;
    const reg = mkReg(p, {}, pages);
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    let done = false;
    void reg.confirmed('s').then(() => { done = true; });
    await flush();
    expect(reg.needsRetry()).toBe(true);
    const seen: number[] = [];
    for (let i = 0; i < 40; i++) {
      reg.retry();
      await flush();
      seen.push(pages.refreshes);
    }
    expect(p.publishes).toHaveLength(0);
    expect(done).toBe(false);
    expect(pages.refreshes).toBeGreaterThan(2);
    expect(pages.refreshes).toBeLessThan(12); // back-off, not one refresh per tick
    pages.next = 3;
    for (let i = 0; i < 20 && p.publishes.length === 0; i++) {
      reg.retry();
      await flush();
    }
    expect(p.pages).toEqual([3]);
    await flush();
    expect(done).toBe(true);
  });

  it('a refresh that throws or rejects is treated as "unavailable" (no publish, no throw)', async () => {
    const p = new FakePublisher();
    const bad: PageTokenSource = { page: () => undefined, refreshPage: () => { throw new Error('SECRET'); } };
    const reg = mkReg(p, {}, bad);
    expect(() => reg.set('s', 0, 'o', [])).not.toThrow();
    const rej: PageTokenSource = { page: () => undefined, refreshPage: () => Promise.reject(new Error('SECRET')) };
    const reg2 = mkReg(p, {}, rej);
    expect(() => reg2.set('s', 0, 'o', [])).not.toThrow();
    await flush();
    expect(p.publishes).toHaveLength(0);
    const weird: PageTokenSource = { page: () => 1.5, refreshPage: () => Promise.resolve(NaN) };
    mkReg(p, {}, weird).set('s', 0, 'o', []);
    await flush();
    expect(p.publishes).toHaveLength(0); // a non-integer token is not a token
  });

  it('late page-start notification: published with the OLD token, gets stale, refreshes, invalidates, republishes and only then confirms', async () => {
    const native = new A21Native();
    const pages = new NativePages(native);
    const reg = mkReg(native, {}, pages);
    native.pageStart(); // the page started natively; JS has not heard yet (token 1, generation 2)
    reg.set('main', 0, 'o', [R(0, 0, 5, 5)]);
    let confirmed = false;
    void reg.confirmed('main').then(() => { confirmed = true; });
    await flush();
    await flush();
    expect(native.rejected.map((r) => r.code)).toEqual([STALE_CODE]);
    expect(pages.refreshes).toBe(1);
    expect(native.accepted).toEqual([]); // the re-assert is deferred to the timer, never done from a promise callback
    reg.retry(); // the registry's timer (a macrotask) re-asserts once the back-off window is over
    await flush();
    await flush();
    expect(native.accepted).toEqual([{ surface: 'main', page: 2, rects: [[0, 0, 5, 5]] }]);
    expect(native.unknown.has('main')).toBe(false);
    expect(confirmed).toBe(true);
  });

  it('confirmed() does not resolve for a stale publish (it resolves only after the republish is accepted)', async () => {
    const native = new A21Native();
    const pages = new NativePages(native);
    const reg = mkReg(native, {}, pages);
    native.pageStart();
    native.queueing = true;
    reg.set('main', 0, 'o', [R(0, 0, 5, 5)]);
    let confirmed = false;
    void reg.confirmed('main').then(() => { confirmed = true; });
    native.deliver(); // handled: stale
    await flush();
    expect(confirmed).toBe(false);
    reg.retry(); // timer tick: the re-assert
    native.deliver(); // the republish
    await flush();
    await flush();
    expect(native.accepted).toHaveLength(1);
    expect(confirmed).toBe(true);
  });

  it('the stale code is matched on `code`, never on a message', async () => {
    const native = new A21Native();
    const pages = new NativePages(native);
    const calls: number[] = [];
    const reg = mkReg({
      publishSecureRectangles: () => { calls.push(1); return Promise.reject(new Error(STALE_CODE)); }, // message only, no code
      releaseSecureSurface: () => undefined,
    }, {}, pages);
    reg.set('s', 0, 'o', []);
    await flush();
    expect(pages.refreshes).toBe(0);
    const reg2 = mkReg({ publishSecureRectangles: () => Promise.reject({ code: STALE_CODE }), releaseSecureSurface: () => undefined }, {}, pages);
    reg2.set('s', 0, 'o', []);
    await flush();
    await flush();
    expect(pages.refreshes).toBe(1);
    const reg3 = mkReg({ publishSecureRectangles: () => Promise.reject({ code: 'bugsee.publishSecureRectangles.invalid' }), releaseSecureSurface: () => undefined }, {}, pages);
    reg3.set('s', 0, 'o', []);
    await flush();
    expect(pages.refreshes).toBe(1); // invalid is not stale
    const throwing = { get code(): never { throw new Error('x'); } };
    const reg4 = mkReg({ publishSecureRectangles: () => Promise.reject(throwing), releaseSecureSurface: () => undefined }, {}, pages);
    expect(() => reg4.set('s', 0, 'o', [])).not.toThrow();
    await flush();
  });

  it('reviewer scenario 1: an old page\'s publish IN FLIGHT across the reload is stale, and the new page keeps its lane contents', async () => {
    const native = new A21Native();
    const oldPage = mkReg(native, {}, new NativePages(native));
    native.queueing = true;
    oldPage.set('main', 0, 'o', [R(1, 1, 2, 2)]); // in flight (page 1)
    native.pageStart(); // reload: generation 2
    const newPages = new NativePages(native);
    const newPage = mkReg(native, {}, newPages);
    newPage.set('main', 0, 'o', [R(5, 5, 6, 6)]);
    native.deliver(); // old (stale) and new (accepted), in send order
    await flush();
    await flush();
    expect(native.rejected.map((r) => r.code)).toEqual([STALE_CODE]);
    expect(native.lanes.get('main')).toEqual([[5, 5, 6, 6]]); // never the old page's rectangles
    let oldConfirmed = false;
    void oldPage.confirmed('main').then(() => { oldConfirmed = true; });
    await flush();
    expect(oldConfirmed).toBe(false);
    await expect(newPage.confirmed('main')).resolves.toBeUndefined();
  });

  it('reviewer scenario 1b: if the stale message lands AFTER the new page was accepted, native marks the lane unknown (fail closed); the new page recovers by invalidateAll()', async () => {
    const native = new A21Native();
    const oldPage = mkReg(native, {}, new NativePages(native));
    native.queueing = true;
    oldPage.set('main', 0, 'o', [R(1, 1, 2, 2)]);
    native.pageStart();
    const newPage = mkReg(native, {}, new NativePages(native));
    native.queueing = false;
    newPage.set('main', 0, 'o', [R(5, 5, 6, 6)]);
    await flush();
    expect(native.unknown.has('main')).toBe(false);
    native.queueing = true;
    native.deliver(); // the old page's queued message now lands: stale
    await flush();
    expect(native.lanes.get('main')).toEqual([[5, 5, 6, 6]]);
    expect(native.unknown.has('main')).toBe(true); // masked, never the old data
    newPage.invalidateAll(); // the integrator's recovery (e.g. after a status poll)
    native.queueing = false;
    native.deliver();
    await flush();
    expect(native.unknown.has('main')).toBe(false);
  });

  it('reviewer scenario 3: release followed by a stale old-page publish does NOT resurrect the lane', async () => {
    const native = new A21Native();
    const oldPage = mkReg(native, {}, new NativePages(native));
    oldPage.set('modal', 0, 'o', [R(1, 1, 2, 2)]);
    await flush();
    native.pageStart();
    const newPage = mkReg(native, {}, new NativePages(native));
    newPage.set('modal', 0, 'o', [R(3, 3, 4, 4)]);
    await flush();
    newPage.releaseSurface('modal');
    await flush();
    expect(native.lanes.has('modal')).toBe(false);
    native.queueing = true;
    oldPage.set('modal', 0, 'o', [R(9, 9, 10, 10)]); // the old page's late publish (token 1)
    native.deliver();
    await flush();
    expect(native.lanes.has('modal')).toBe(false); // not resurrected
    expect(native.rejected.at(-1)!.code).toBe(STALE_CODE);
    // a legitimate re-claim by the CURRENT page is fine
    newPage.set('modal', 0, 'o', [R(3, 3, 4, 4)]);
    native.deliver();
    await flush();
    expect(native.lanes.get('modal')).toEqual([[3, 3, 4, 4]]);
  });

  it('every stale rejection refreshes at most once at a time, and the republish carries the new token on every lane', async () => {
    const native = new A21Native();
    const pages = new NativePages(native);
    const reg = mkReg(native, {}, pages);
    reg.set('a', 0, 'o', [R(0, 0, 1, 1)]);
    reg.set('a', 1, 'o', [R(0, 0, 2, 2)]);
    reg.set('b', 0, 'o', []);
    await flush();
    native.pageStart();
    reg.invalidateAll(); // old token everywhere: all three go stale together
    await flush();
    await flush();
    expect(pages.refreshes).toBeLessThanOrEqual(3);
    for (let i = 0; i < 6; i++) { reg.retry(); await flush(); }
    expect([...native.lanes.keys()].sort()).toEqual(['a', 'b']);
    expect(native.accepted.filter((a) => a.page === 2)).toHaveLength(3);
    expect(native.unknown.size).toBe(0);
    await expect(reg.confirmed('a')).resolves.toBeUndefined();
  });

  it('the fake native enforces what the registry must never trigger: a claim field, a missing or non-integer page', async () => {
    const native = new A21Native();
    for (const body of [{ surface: 's', display: 0, claim: 1, page: 1, rects: [] }, { surface: 's', display: 0, rects: [] }, { surface: 's', display: 0, page: 1.5, rects: [] }, { surface: 's', display: 0, page: '1', rects: [] }]) {
      await expect(native.publishSecureRectangles({ json: JSON.stringify(body) })).rejects.toMatchObject({ code: 'bugsee.publishSecureRectangles.invalid' });
    }
    const reg = mkReg(native, {}, new NativePages(native));
    reg.set('s', 0, 'o', []);
    reg.invalidateAll();
    reg.releaseSurface('s');
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    expect(native.rejected.filter((r) => r.code.endsWith('invalid'))).toHaveLength(4);
  });
});

describe('retry timing is elapsed time, not the number of retry() calls (reviewer minor 2)', () => {
  it('five trackers ticking at once do not shorten the unsettled-send timeout (it is ~5 s, not ~1.1 s)', async () => {
    const clock = { t: 0 };
    let sends = 0;
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => { sends++; return new Promise(() => undefined); }, releaseSecureSurface: () => undefined }, new FixedPages(1), { now: () => clock.t });
    const schs = Array.from({ length: 5 }, () => new FakeScheduler());
    const trackers = schs.map((sch) => new SecureRegionTracker<El>({ registry: reg, scheduler: sch, measure: (e) => e.rect }));
    trackers.forEach((t, i) => t.track({ rect: R(0, 0, i + 1, 1) }, { surface: `s${i}` }));
    await endOfTask();
    expect(sends).toBe(5);
    for (let i = 0; i < 11; i++) {
      clock.t += 100; // ~1.1 s
      schs.forEach((s) => s.tick());
    }
    expect(sends).toBe(5); // nothing abandoned yet
    for (let i = 0; i < 45; i++) {
      clock.t += 100;
      schs.forEach((s) => s.tick());
    }
    expect(sends).toBe(10); // abandoned once, after > 5 s, and re-sent once per lane
  });
  it('five tickers do not multiply the back-off either: a failing union is re-sent on the elapsed-time schedule 100, 200, 400, 800, 1600 ms', async () => {
    const clock = { t: 0 };
    const at: number[] = [];
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => { at.push(clock.t); return Promise.reject(new Error('no')); }, releaseSecureSurface: () => undefined }, new FixedPages(1), { now: () => clock.t });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    for (let i = 0; i < 40; i++) {
      clock.t += 100;
      for (let k = 0; k < 5; k++) reg.retry(); // five callers per 100 ms
      await flush();
    }
    expect(at).toEqual([0, 100, 300, 700, 1500, 3100]);
  });
});


describe('retry back-off and unsettled sends (A20, round 3)', () => {
  it('a failing union is retried with capped exponential back-off: ticks 1, 2, 4, 8, 16, 16, ...', async () => {
    const sentAt: number[] = [];
    let tick = 0;
    const reg = mkReg({
      publishSecureRectangles: () => { sentAt.push(tick); return Promise.reject(new Error('no')); },
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    for (tick = 1; tick <= 80; tick++) {
      reg.retry();
      await flush();
    }
    expect(sentAt).toEqual([0, 1, 3, 7, 15, 31, 47, 63, 79]);
  });
  it('a REAL change goes out immediately even during back-off, and resets it', async () => {
    const sent: string[] = [];
    let fail = true;
    const reg = mkReg({
      publishSecureRectangles: (a) => { sent.push(a.json); return fail ? Promise.reject(new Error('no')) : Promise.resolve(); },
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    reg.retry(); await flush(); reg.retry(); await flush(); // build up some back-off
    const n = sent.length;
    reg.set('s', 0, 'o', [R(0, 0, 2, 2)]);
    expect(sent.length).toBe(n + 1);
    fail = false;
    await flush();
    reg.retry();
    await flush();
    await expect(reg.confirmed('s')).resolves.toBeUndefined();
  });
  it('a send unsettled for more than UNSETTLED_TICKS counts as failed: it is re-sent, and a late answer to the abandoned one confirms nothing', async () => {
    const resolvers: (() => void)[] = [];
    const reg = mkReg({
      publishSecureRectangles: () => new Promise<void>((r) => resolvers.push(r)),
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    let done = false;
    void reg.confirmed('s').then(() => { done = true; });
    for (let i = 0; i < UNSETTLED_TICKS; i++) reg.retry();
    expect(resolvers).toHaveLength(1); // still waiting
    reg.retry();
    expect(resolvers).toHaveLength(2); // abandoned and re-sent
    resolvers[0]!(); // the abandoned send finally answers
    await flush();
    expect(done).toBe(false);
    expect(reg.needsRetry()).toBe(true); // the re-send is still in flight: inflight count is not corrupted (not negative / zero)
    resolvers[1]!();
    await flush();
    expect(done).toBe(true);
    expect(reg.needsRetry()).toBe(false);
  });
  it('a failed release backs off too, and an unanswered release is retried after UNSETTLED_TICKS', async () => {
    const releases: number[] = [];
    let tick = 0;
    let mode: 'reject' | 'hang' = 'reject';
    const reg = mkReg({
      publishSecureRectangles: () => Promise.resolve(),
      releaseSecureSurface: () => { releases.push(tick); return mode === 'reject' ? Promise.reject(new Error('no')) : new Promise(() => undefined); },
    });
    reg.set('s', 0, 'o', []);
    reg.releaseSurface('s');
    await flush();
    for (tick = 1; tick <= 8; tick++) { reg.retry(); await flush(); }
    expect(releases).toEqual([0, 1, 3, 7]);
    mode = 'hang';
    for (tick = 9; tick <= 15; tick++) { reg.retry(); await flush(); }
    expect(releases).toEqual([0, 1, 3, 7, 15]);
    for (tick = 16; tick <= 15 + UNSETTLED_TICKS; tick++) { reg.retry(); await flush(); }
    expect(releases.length).toBe(5);
    reg.retry();
    expect(releases.length).toBe(6);
  });
});

describe('stale sends and invalidation (kills seq-guard mutants)', () => {
  it('after invalidateAll, a LATE acceptance of the pre-invalidation send confirms nothing', async () => {
    const resolvers: (() => void)[] = [];
    const reg = mkReg({
      publishSecureRectangles: () => new Promise<void>((r) => resolvers.push(r)),
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    reg.invalidateAll(); // native may have reset its epoch: the first send says nothing about the new one
    let done = false;
    void reg.confirmed('s').then(() => { done = true; });
    resolvers[0]!();
    await flush();
    expect(done).toBe(false);
    resolvers[1]!();
    await flush();
    expect(done).toBe(true);
  });
  it('an OLD send of the same union does not confirm while a newer send of that union is still pending', async () => {
    const resolvers: (() => void)[] = [];
    const reg = mkReg({
      publishSecureRectangles: () => new Promise<void>((r) => resolvers.push(r)),
      releaseSecureSurface: () => undefined,
    });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]); // A
    reg.set('s', 0, 'o', [R(0, 0, 2, 2)]); // B
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]); // A again
    let done = false;
    void reg.confirmed('s').then(() => { done = true; });
    resolvers[0]!();
    await flush();
    expect(done).toBe(false);
    resolvers[2]!();
    await flush();
    expect(done).toBe(true);
  });
});

describe('declare, own retry timer, tracker timer lifetime', () => {
  it('declare(surface) creates an empty lane so confirmed() resolves on a page without secure elements; idempotent', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    let done = false;
    void reg.confirmed('main').then(() => { done = true; });
    reg.declare('main');
    reg.declare('main');
    await flush();
    expect(done).toBe(true);
    expect(p.publishes).toMatchObject([{ surface: 'main', display: 0, rects: [] }]);
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    reg.declare('main'); // an existing lane is untouched
    expect(reg.union('main')).toEqual([[0, 0, 1, 1]]);
    expect(() => reg.declare('', 0)).toThrow(CodeOnlyError);
    reg.declare('main', 1);
    expect(p.publishes.map((c) => c.display)).toEqual([0, 0, 1]);
  });
  it('a registry with its own scheduler retries a failed publish without any tracker, and stops its timer when confirmed', async () => {
    const sch = new FakeScheduler();
    const p = new FakePublisher();
    const reg = mkReg(p, { scheduler: sch });
    p.rejectNext = 1;
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    expect(sch.intervals.size).toBe(1);
    sch.tick();
    await flush();
    expect(p.publishes).toHaveLength(2);
    sch.tick();
    expect(sch.intervals.size).toBe(0);
  });
  it('invalidateAll with no tracker re-publishes at once and keeps retrying a rejection on the registry timer', async () => {
    const sch = new FakeScheduler();
    const p = new FakePublisher();
    const reg = mkReg(p, { scheduler: sch });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    p.rejectNext = 1;
    reg.invalidateAll();
    expect(p.publishes).toHaveLength(2);
    await flush();
    expect(sch.intervals.size).toBe(1);
    sch.tick();
    await flush();
    expect(p.publishes).toHaveLength(3);
    sch.tick();
    expect(sch.intervals.size).toBe(0);
  });
  it('after a full tracker.dispose() the tracker\'s own timer and listeners are gone; the REGISTRY timer (the tracker\'s adopted scheduler) takes over only while something is unconfirmed', async () => {
    const sch = new FakeScheduler();
    const resolvers: (() => void)[] = [];
    const reg = mkReg({ publishSecureRectangles: () => new Promise<void>((r) => resolvers.push(r)), releaseSecureSurface: () => undefined });
    const tracker = new SecureRegionTracker<El>({ registry: reg, scheduler: sch, measure: (e) => e.rect });
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    await endOfTask();
    tracker.dispose();
    expect(sch.viewport.size).toBe(0);
    expect(sch.intervals.size).toBe(1); // the registry's, because a send is in flight
    resolvers.forEach((r) => r());
    await flush();
    sch.tick();
    expect(sch.intervals.size).toBe(0);
  });
  it('Q1: a failed all-clear after a FULL dispose() is still retried (timers were 0 while needsRetry was true)', async () => {
    const sch = new FakeScheduler();
    const p = new FakePublisher();
    const reg = mkReg(p);
    const tracker = new SecureRegionTracker<El>({ registry: reg, scheduler: sch, measure: (e) => e.rect });
    tracker.track({ rect: R(0, 0, 10, 10) }, { surface: 's' });
    await endOfTask();
    await flush();
    p.rejectNext = 1;
    tracker.dispose();
    await flush();
    expect(reg.needsRetry()).toBe(true);
    expect(sch.intervals.size).toBe(1); // not 0
    sch.tick();
    await flush();
    expect(p.last()).toEqual([]);
    expect(p.publishes.at(-1)!.rects).toEqual([]);
    sch.tick();
    expect(sch.intervals.size).toBe(0);
    expect(reg.needsRetry()).toBe(false);
  });
  it('a registry given its own scheduler wins over an adopted one; only one timer runs when a tracker is active', async () => {
    const own = new FakeScheduler();
    const trackerSch = new FakeScheduler();
    const reg = mkReg({ publishSecureRectangles: () => new Promise(() => undefined), releaseSecureSurface: () => undefined }, { scheduler: own });
    const tracker = new SecureRegionTracker<El>({ registry: reg, scheduler: trackerSch, measure: (e) => e.rect });
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    await endOfTask();
    expect(trackerSch.intervals.size).toBe(1);
    expect(own.intervals.size).toBe(0); // the tracker's timer retries; the registry does not double it
    tracker.dispose();
    expect(trackerSch.intervals.size).toBe(0);
    expect(own.intervals.size).toBe(1); // handed back to the registry's own timer
  });
  it('a scheduler that runs beforePaint synchronously does not leave the scroll handler stuck', async () => {
    const p = new FakePublisher();
    const viewport = new Set<() => void>();
    let measures = 0;
    const tracker = new SecureRegionTracker<El>({
      registry: mkReg(p),
      measure: () => { measures++; return R(0, 0, 1, 1); },
      scheduler: {
        setInterval: () => () => undefined,
        beforePaint: (fn) => { fn(); return () => undefined; }, // synchronous
        onViewportChange: (fn) => { viewport.add(fn); return () => viewport.delete(fn); },
      },
    });
    tracker.track({ rect: null }, { surface: 's' });
    await endOfTask();
    const base = measures;
    viewport.forEach((f) => f());
    expect(measures).toBe(base + 1);
    viewport.forEach((f) => f());
    expect(measures).toBe(base + 2); // not stuck after the first
  });
});

describe('registry own timer with a send that never answers', () => {
  it('counts unsettled ticks on its own timer (no tracker) and re-sends after UNSETTLED_TICKS', () => {
    const sch = new FakeScheduler();
    let sends = 0;
    const reg = mkReg({ publishSecureRectangles: () => { sends++; return new Promise(() => undefined); }, releaseSecureSurface: () => undefined }, { scheduler: sch });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    expect(sch.intervals.size).toBe(1); // started because a send is in flight
    for (let i = 0; i <= UNSETTLED_TICKS; i++) sch.tick();
    expect(sends).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------------------- R4-1 (reviewer probes)

const staleReject = (): Promise<never> => Promise.reject(Object.assign(new Error('x'), { code: STALE_CODE }));
/** Real-time bridge hop: one macrotask. */
const later = <T,>(f: () => T): Promise<T> => new Promise<T>((res, rej) => setTimeout(() => { try { res(f()); } catch (e) { rej(e); } }, 1));
const CAP = 2000; // hard iteration cap: a looping regression ends here and FAILS the assertion instead of hanging the suite

describe('R4-1: no microtask/macrotask loops on stale or an unreadable token (reviewer probes 5b/6b)', () => {
  it('S1 always stale with the SAME token, 10 s: bounded by the lane back-off', async () => {
    const clock = { t: 0 };
    let pubs = 0;
    let refreshes = 0;
    const sch = new FakeScheduler();
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => (++pubs > CAP ? Promise.resolve() : staleReject()), releaseSecureSurface: () => Promise.resolve() },
      { page: () => 1, refreshPage: async () => { refreshes++; return 1; } }, { scheduler: sch, now: () => clock.t });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 100; i++) { clock.t += 100; sch.tick(); await flush(); }
    expect(pubs).toBeLessThan(15);
    expect(pubs).toBeGreaterThan(3);
    expect(refreshes).toBeLessThan(15);
  });
  it('S2 stale with a NEW token every time, clock frozen, 200 macrotasks: one publish, not a loop', async () => {
    let pubs = 0;
    let refreshes = 0;
    let p = 1;
    const sch = new FakeScheduler();
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => (++pubs > CAP ? Promise.resolve() : staleReject()), releaseSecureSurface: () => Promise.resolve() },
      { page: () => p, refreshPage: async () => { refreshes++; return ++p; } }, { scheduler: sch, now: () => 0 });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 200; i++) await flush();
    expect(pubs).toBe(1);
    expect(refreshes).toBe(1);
    expect(reg.needsRetry()).toBe(true); // the re-assert is queued for the timer
  });
  it('S2b the same with the clock advancing 10 s: publishes grow on the back-off schedule (about 8), never per macrotask', async () => {
    const clock = { t: 0 };
    let pubs = 0;
    let p = 1;
    const sch = new FakeScheduler();
    const times: number[] = [];
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => { times.push(clock.t); return ++pubs > CAP ? Promise.resolve() : staleReject(); }, releaseSecureSurface: () => Promise.resolve() },
      { page: () => p, refreshPage: async () => ++p }, { scheduler: sch, now: () => clock.t });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 100; i++) { clock.t += 100; sch.tick(); await flush(); await flush(); }
    expect(times.length).toBeGreaterThan(5);
    expect(times.length).toBeLessThan(25); // paced by the back-off windows (the lane's own and the re-assert's), never per macrotask
    const gaps = times.slice(1).map((t, i) => t - times[i]!);
    expect(Math.max(...gaps)).toBeGreaterThanOrEqual(800); // the window has grown
    expect(Math.max(...gaps)).toBeLessThanOrEqual(1700); // and is capped
  });
  it('Sa stale + new token over a MACROTASK bridge, frozen clock, 400 ms of wall time: at most one publish', async () => {
    let pubs = 0;
    let refreshes = 0;
    let p = 1;
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => { pubs++; return later(() => { throw Object.assign(new Error('x'), { code: STALE_CODE }); }); }, releaseSecureSurface: () => Promise.resolve() },
      { page: () => p, refreshPage: () => later(() => { refreshes++; return ++p; }) }, { now: () => 0 });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await new Promise((r) => setTimeout(r, 400));
    expect(pubs).toBeLessThanOrEqual(1);
    expect(refreshes).toBeLessThanOrEqual(1);
  });
  it('S4 refreshPage() resolves a number while page() stays undefined, clock frozen: it backs off instead of re-asking at once', async () => {
    let refreshes = 0;
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => Promise.resolve(), releaseSecureSurface: () => Promise.resolve() },
      { page: () => (refreshes > CAP ? 1 : undefined), refreshPage: async () => { refreshes++; return 7; } }, { now: () => 0 });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 200; i++) await flush();
    expect(refreshes).toBe(1);
  });
  it('S4b ...and with the clock advancing 10 s the asks follow the back-off schedule', async () => {
    const clock = { t: 0 };
    let refreshes = 0;
    const sch = new FakeScheduler();
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => Promise.resolve(), releaseSecureSurface: () => Promise.resolve() },
      { page: () => (refreshes > CAP ? 1 : undefined), refreshPage: async () => { refreshes++; return 7; } }, { scheduler: sch, now: () => clock.t });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 100; i++) { clock.t += 100; sch.tick(); await flush(); }
    expect(refreshes).toBeGreaterThan(3);
    expect(refreshes).toBeLessThan(14);
  });
  it('Sb the same inconsistent source over a macrotask bridge, 400 ms wall, no clock: at most one call', async () => {
    let refreshes = 0;
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => Promise.resolve(), releaseSecureSurface: () => Promise.resolve() },
      { page: () => (refreshes > CAP ? 1 : undefined), refreshPage: () => later(() => { refreshes++; return 7; }) }, { now: () => 0 });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await new Promise((r) => setTimeout(r, 400));
    expect(refreshes).toBeLessThanOrEqual(1);
  });
  it('S3 a refreshPage() that never resolves is abandoned after UNSETTLED_MS and asked again with back-off; nothing is published meanwhile (fail closed)', async () => {
    const clock = { t: 0 };
    let refreshes = 0;
    let pubs = 0;
    const sch = new FakeScheduler();
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => { pubs++; return Promise.resolve(); }, releaseSecureSurface: () => Promise.resolve() },
      { page: () => undefined, refreshPage: () => { refreshes++; return new Promise(() => undefined); } }, { scheduler: sch, now: () => clock.t });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 600; i++) { clock.t += 100; sch.tick(); await flush(); }
    expect(pubs).toBe(0);
    expect(refreshes).toBeGreaterThan(5); // not blocked forever
    expect(refreshes).toBeLessThan(15);
  });
  it('S3b a late answer of an ABANDONED refresh is ignored', async () => {
    const clock = { t: 0 };
    const resolvers: ((v: number) => void)[] = [];
    let page: number | undefined;
    const sch = new FakeScheduler();
    let pubs = 0;
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => { pubs++; return Promise.resolve(); }, releaseSecureSurface: () => Promise.resolve() },
      { page: () => page, refreshPage: () => new Promise<number>((r) => resolvers.push(r)) }, { scheduler: sch, now: () => clock.t });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 52; i++) { clock.t += 100; sch.tick(); await flush(); }
    for (let i = 0; i < 30 && resolvers.length < 2; i++) { clock.t += 100; sch.tick(); await flush(); }
    expect(resolvers.length).toBe(2);
    page = 5;
    resolvers[0]!(5); // the abandoned one finally answers
    await flush();
    expect(pubs).toBe(0);
    resolvers[1]!(5);
    await flush();
    expect(pubs).toBe(1);
  });
  it('S5 refreshPage() throws synchronously: bounded by back-off, timer-paced', async () => {
    const clock = { t: 0 };
    let refreshes = 0;
    const sch = new FakeScheduler();
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => Promise.resolve(), releaseSecureSurface: () => Promise.resolve() },
      { page: () => undefined, refreshPage: () => { refreshes++; throw new Error('boom'); } }, { scheduler: sch, now: () => clock.t });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 100; i++) { clock.t += 100; sch.tick(); await flush(); }
    expect(refreshes).toBeLessThan(14);
    expect(refreshes).toBeGreaterThan(3);
  });
  it('S6 a clock that steps BACKWARDS an hour after a failure does not hold the failed union: it is resent on the next tick', async () => {
    const clock = { t: 10_000_000 };
    let fail = true;
    const sent: string[] = [];
    const sch = new FakeScheduler();
    const reg = new SecureRegionRegistry({ publishSecureRectangles: ({ json }) => { sent.push(json); return fail ? Promise.reject(new Error('x')) : Promise.resolve(); }, releaseSecureSurface: () => Promise.resolve() },
      { page: () => 1, refreshPage: async () => 1 }, { scheduler: sch, now: () => clock.t });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    fail = false;
    clock.t -= 3_600_000;
    clock.t += 100;
    sch.tick();
    await flush();
    expect(sent.length).toBe(2);
    expect(reg.needsRetry()).toBe(false);
  });
  it('S7 a NaN clock: every tick may resend, but it is timer-paced (one publish per tick), never a loop', async () => {
    let pubs = 0;
    const sch = new FakeScheduler();
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => (++pubs > CAP ? Promise.resolve() : Promise.reject(new Error('x'))), releaseSecureSurface: () => Promise.resolve() },
      { page: () => 1, refreshPage: async () => 1 }, { scheduler: sch, now: () => NaN });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    for (let i = 0; i < 50; i++) { sch.tick(); await flush(); }
    expect(pubs).toBeGreaterThanOrEqual(45);
    expect(pubs).toBeLessThanOrEqual(51); // at most one per timer tick
  });
  it('the default clock is monotonic (performance.now) when the platform has one', () => {
    const spy: number[] = [];
    const g = globalThis as { performance?: { now?: () => number } };
    const orig = g.performance?.now;
    let n = 100;
    g.performance!.now = () => { spy.push(1); return n++; };
    try {
      const reg = new SecureRegionRegistry({ publishSecureRectangles: () => Promise.reject(new Error('x')), releaseSecureSurface: () => undefined }, new FixedPages(1));
      reg.set('s', 0, 'o', []);
      expect(spy.length).toBeGreaterThan(0);
    } finally {
      g.performance!.now = orig;
    }
  });
});

describe('R4 minors: handlePageChanged, adoptScheduler hygiene', () => {
  it('handlePageChanged() refreshes the token FIRST and then invalidates: the republish carries the NEW token with no stale round trip', async () => {
    const native = new A21Native();
    const pages = new NativePages(native);
    const reg = mkReg(native, {}, pages);
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    native.pageStart();
    await reg.handlePageChanged();
    await flush();
    expect(native.rejected).toEqual([]); // no wasted stale round trip
    expect(pages.refreshes).toBe(1);
    expect(native.accepted.at(-1)).toMatchObject({ surface: 'main', page: 2 });
    expect(native.unknown.size).toBe(0);
  });
  it('handlePageChanged() never rejects, even if the refresh throws or rejects', async () => {
    const p = new FakePublisher();
    await expect(mkReg(p, {}, { page: () => 1, refreshPage: () => { throw new Error('x'); } }).handlePageChanged()).resolves.toBeUndefined();
    await expect(mkReg(p, {}, { page: () => 1, refreshPage: () => Promise.reject(new Error('x')) }).handlePageChanged()).resolves.toBeUndefined();
  });
  it('a page-change refresh that never answers is abandoned after the unsettled window: the next page change refreshes again', async () => {
    let calls = 0;
    const pages: PageTokenSource = { page: () => 1, refreshPage: () => { calls++; return calls === 1 ? new Promise<number | undefined>(() => undefined) : Promise.resolve(1); } };
    const reg = mkReg(new FakePublisher(), {}, pages);
    void reg.handlePageChanged(); // hangs: getStatus never settles
    await flush();
    void reg.handlePageChanged(); // coalesced into the hung one while inside the window
    expect(calls).toBe(1);
    for (let i = 0; i <= UNSETTLED_TICKS; i++) reg.retry(); // past the unsettled window
    await reg.handlePageChanged();
    expect(calls).toBe(2); // not swallowed forever by the hung refresh
  });
  it('a hung page-change refresh is abandoned by the registry\'s OWN timer: the caller\'s promise settles with nothing else ticking', async () => {
    const sch = new FakeScheduler();
    const pages: PageTokenSource = { page: () => 1, refreshPage: () => new Promise<number | undefined>(() => undefined) };
    const reg = mkReg(new FakePublisher(), { scheduler: sch }, pages);
    let settled = false;
    void reg.handlePageChanged().then(() => (settled = true));
    await flush();
    expect(sch.intervals.size).toBe(1); // a pending refresh needs the timer
    expect(settled).toBe(false);
    for (let i = 0; i <= UNSETTLED_TICKS + 1; i++) { sch.tick(); await flush(); }
    expect(settled).toBe(true);
  });
  it('abandoning a hung page-change refresh re-asserts the lanes with no further page change', async () => {
    const pub = new FakePublisher();
    let calls = 0;
    const pages: PageTokenSource = { page: () => 1, refreshPage: () => { calls++; return new Promise<number | undefined>(() => undefined); } };
    const reg = mkReg(pub, {}, pages);
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    const before = pub.publishes.length;
    void reg.handlePageChanged(); // the one event: its getStatus never answers
    for (let i = 0; i <= UNSETTLED_TICKS + 1; i++) { reg.retry(); await flush(); }
    expect(calls).toBe(1);
    expect(pub.publishes.length).toBeGreaterThan(before); // re-published by the abandon itself, not left masked forever
  });
  it('dispose() releases a handlePageChanged() awaiter whose refresh never settled', async () => {
    const pages: PageTokenSource = { page: () => 1, refreshPage: () => new Promise<number | undefined>(() => undefined) };
    const reg = mkReg(new FakePublisher(), {}, pages);
    const waiter = reg.handlePageChanged();
    reg.dispose();
    await expect(waiter).resolves.toBeUndefined();
  });
  it('a release carries the page token it was issued under, so native can ignore a late release from an old page', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p, {}, new FixedPages(7));
    reg.set('modal', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    reg.releaseSurface('modal');
    await flush();
    expect(p.releases).toEqual(['modal']);
    expect(p.releasePages).toEqual([7]);
  });
  it('a RETRIED release is re-sent with the page token of the original release, not the current one', async () => {
    const p = new FakePublisher();
    const pages = new FixedPages(7);
    const reg = mkReg(p, {}, pages);
    reg.set('modal', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    p.releaseRejects = 1;
    reg.releaseSurface('modal');
    await flush();
    pages.token = 8; // the page moved on before the retry
    for (let i = 0; i < 40; i++) { reg.retry(); await flush(); }
    expect(p.releases.length).toBeGreaterThanOrEqual(2);
    expect(p.releasePages).toEqual(p.releases.map(() => 7));
  });
  it('adoptScheduler does not write into the caller\'s options object (the REAL class, the caller\'s own object)', () => {
    const frozen = Object.freeze({}) as { scheduler?: unknown };
    const reg = new SecureRegionRegistry({ publishSecureRectangles: () => undefined, releaseSecureSurface: () => undefined }, new FixedPages(1), frozen);
    const sch = new FakeScheduler();
    expect(() => reg.adoptScheduler(sch)).not.toThrow();
    expect(frozen.scheduler).toBeUndefined();
    const plain: { scheduler?: unknown } = {};
    const reg2 = new SecureRegionRegistry({ publishSecureRectangles: () => Promise.reject(new Error('x')), releaseSecureSurface: () => undefined }, new FixedPages(1), plain);
    reg2.adoptScheduler(sch);
    reg2.set('s', 0, 'o', []);
    expect(Object.keys(plain)).toEqual([]);
    expect(sch.intervals.size).toBe(1); // the adopted scheduler is in use
  });
});

// ------------------------------------------------------------------------------------------------------- A8 viewport

class FakeViewport implements ViewportProvider {
  constructor(public d = 2, public s = 1) {}
  dpr(): number { return this.d; }
  viewportScale(): number { return this.s; }
}

describe('A8: dpr and viewportScale on every publish; a change of either is a change of the lane', () => {
  const setupV = (vp: ViewportProvider | undefined) => {
    const p = new FakePublisher();
    const calls: Record<string, unknown>[] = [];
    const reg = mkReg({ publishSecureRectangles: (a) => { calls.push(JSON.parse(a.json)); return p.publishSecureRectangles(a); }, releaseSecureSurface: () => undefined }, { viewport: vp });
    return { reg, calls, p };
  };
  it('the payload is {surface, display, page, dpr, viewportScale, rects}', () => {
    const { reg, calls } = setupV(new FakeViewport(3, 1));
    reg.set('main', 0, 'o', [R(1, 2, 3, 4)]);
    expect(calls).toEqual([{ surface: 'main', display: 0, page: 1, dpr: 3, viewportScale: 1, rects: [[1, 2, 3, 4]] }]);
  });
  it('is read at measurement time: the values current at each publish go out', () => {
    const vp = new FakeViewport(2, 1);
    const { reg, calls } = setupV(vp);
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    vp.d = 3;
    reg.set('main', 0, 'o', [R(0, 0, 2, 2)]);
    expect(calls.map((c) => [c.dpr, c.viewportScale])).toEqual([[2, 1], [3, 1]]);
  });
  it('a missing provider, a throwing one and a non-number all cross as null (native fails closed), never an invented 1', () => {
    for (const vp of [undefined, { dpr: () => { throw new Error('SECRET'); }, viewportScale: () => { throw new Error('SECRET'); } }, { dpr: () => '2' as never, viewportScale: () => undefined as never }, new FakeViewport(NaN, NaN)]) {
      const { reg, calls } = setupV(vp);
      expect(() => reg.set('main', 0, 'o', [R(0, 0, 1, 1)])).not.toThrow();
      expect(calls[0]).toMatchObject({ dpr: null, viewportScale: null });
    }
  });
  it('a change of dpr republishes even when the rectangles are equal', () => {
    const vp = new FakeViewport(2, 1);
    const { reg, calls } = setupV(vp);
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    vp.d = 3;
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ dpr: 3, rects: [[0, 0, 1, 1]] });
  });
  it('a change of viewportScale (pinch zoom) republishes even when the rectangles are equal, and back again', () => {
    const vp = new FakeViewport(2, 1);
    const { reg, calls } = setupV(vp);
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    vp.s = 1.5;
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    vp.s = 1;
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    expect(calls.map((c) => c.viewportScale)).toEqual([1, 1.5, 1]);
  });
  it('the timer notices a dpr/scale change with NO set() call (a tick re-reads the provider)', async () => {
    const vp = new FakeViewport(2, 1);
    const { reg, calls } = setupV(vp);
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    reg.retry();
    expect(calls).toHaveLength(1);
    vp.d = 2.5;
    reg.retry();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ dpr: 2.5 });
  });
  it('a no-op with identical dpr, scale and rectangles does NOT republish', async () => {
    const { reg, calls } = setupV(new FakeViewport(2, 1));
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    reg.set('main', 0, 'p', [R(0, 0, 1, 1)]);
    await flush();
    reg.retry();
    reg.retry();
    expect(calls).toHaveLength(1);
  });
  it('NaN dpr is stable (NaN !== NaN must not republish every pass)', async () => {
    const { reg, calls } = setupV(new FakeViewport(NaN, 1));
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    reg.retry();
    reg.retry();
    expect(calls).toHaveLength(1);
  });
  it('confirmed() waits for the CURRENT scale: a dpr change after acceptance makes it pending until the republish is accepted', async () => {
    const resolvers: (() => void)[] = [];
    const vp = new FakeViewport(2, 1);
    const reg = mkReg({ publishSecureRectangles: () => new Promise<void>((r) => resolvers.push(r)), releaseSecureSurface: () => undefined }, { viewport: vp });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    resolvers[0]!();
    await flush();
    await expect(reg.confirmed('main')).resolves.toBeUndefined();
    vp.d = 3;
    let done = false;
    void reg.confirmed('main').then(() => { done = true; });
    await flush();
    expect(done).toBe(false);
    reg.retry();
    resolvers[1]!();
    await flush();
    expect(done).toBe(true);
  });
  it('browserViewport: devicePixelRatio and visualViewport.scale ?? 1; never throws', () => {
    expect(browserViewport({ devicePixelRatio: 3, visualViewport: { scale: 1.25 } })).toMatchObject({});
    const a = browserViewport({ devicePixelRatio: 3, visualViewport: { scale: 1.25 } });
    expect([a.dpr(), a.viewportScale()]).toEqual([3, 1.25]);
    const b = browserViewport({ devicePixelRatio: 2 });
    expect([b.dpr(), b.viewportScale()]).toEqual([2, 1]);
    const c = browserViewport({ devicePixelRatio: 2, visualViewport: null });
    expect(c.viewportScale()).toBe(1);
    const d = browserViewport({ devicePixelRatio: 2, visualViewport: {} });
    expect(d.viewportScale()).toBe(1);
    const hostile = browserViewport({ get devicePixelRatio(): number { throw new Error('x'); }, get visualViewport(): never { throw new Error('y'); } });
    expect(hostile.dpr()).toBeNaN();
    expect(hostile.viewportScale()).toBeNaN();
    expect(browserViewport({}).dpr()).toBeNaN();
    expect(browserViewport({ devicePixelRatio: '2' as never }).dpr()).toBeNaN();
  });
});

describe('round 6: handlePageChanged coalescing and the stale-streak reset', () => {
  it('20 handlePageChanged() calls while the refresh is in flight cost ONE refresh and ONE republish per lane', async () => {
    let refreshes = 0;
    let release: (v: number) => void = () => undefined;
    const pubs: string[] = [];
    const reg = mkReg({ publishSecureRectangles: (a) => { pubs.push(a.json); return Promise.resolve(); }, releaseSecureSurface: () => undefined }, {},
      { page: () => 1, refreshPage: () => { refreshes++; return new Promise<number>((r) => { release = r; }); } });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    const n = pubs.length;
    const ps = Array.from({ length: 20 }, () => reg.handlePageChanged());
    expect(refreshes).toBe(1);
    release(1);
    await Promise.all(ps);
    await flush();
    expect(refreshes).toBe(1);
    expect(pubs.length).toBe(n + 1);
    // a later page change starts a new refresh
    reg.handlePageChanged();
    expect(refreshes).toBe(2);
  });
  it('20 calls with a FAILING token source do not publish more than once per lane', async () => {
    let refreshes = 0;
    let pubs = 0;
    const reg = mkReg({ publishSecureRectangles: () => { pubs++; return Promise.resolve(); }, releaseSecureSurface: () => undefined }, {},
      { page: () => 1, refreshPage: () => { refreshes++; return Promise.reject(new Error('x')); } });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    const n = pubs;
    await Promise.all(Array.from({ length: 20 }, () => reg.handlePageChanged()));
    await flush();
    expect(refreshes).toBe(1);
    expect(pubs).toBe(n + 1);
  });
  it('Q2: the stale streak resets on an ACCEPTED publish: after a run of stales and one success, the next stale waits only the first window', async () => {
    let mode: 'stale' | 'ok' = 'stale';
    let token = 1;
    const sent: number[] = [];
    const reg = mkReg({ publishSecureRectangles: (a) => { sent.push(JSON.parse(a.json).page); return mode === 'stale' ? staleReject() : Promise.resolve(); }, releaseSecureSurface: () => undefined }, {},
      { page: () => token, refreshPage: async () => ++token });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]); // stale #1 (window 100)
    await flush(); await flush();
    for (let i = 0; i < 40 && sent.length < 3; i++) { reg.retry(); await flush(); await flush(); } // stale #2 (window 200), #3 is next
    expect(sent.length).toBeGreaterThanOrEqual(3);
    mode = 'ok';
    for (let i = 0; i < 60 && !(await Promise.race([reg.confirmed('main').then(() => true), flush().then(() => false)])); i++) { reg.retry(); await flush(); }
    await expect(reg.confirmed('main')).resolves.toBeUndefined(); // an ACCEPTED publish happened: the streak is 0
    mode = 'stale';
    reg.set('main', 0, 'o', [R(0, 0, 2, 2)]); // stale again: streak 1 -> window 100 ms
    await flush(); await flush();
    const before = sent.length;
    reg.retry(); // exactly 100 ms
    await flush();
    expect(sent.length).toBe(before + 1); // with a streak that was never reset the window would be >= 400 ms and nothing would go out
  });
});

describe('per-publish rectangle cap (native MAX_RECTS_PER_PUBLISH = 4096; over it native rejects and keeps the OLD lane = fail open)', () => {
  /** deterministic pseudo-random rectangles */
  const many = (n: number, seed = 1): Rect[] => {
    let x = seed;
    const rnd = (): number => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296; };
    return Array.from({ length: n }, () => { const l = rnd() * 1000; const t = rnd() * 3000; return [l, t, l + 1 + rnd() * 30, t + 1 + rnd() * 30] as Rect; });
  };
  const covered = (orig: Rect, pub: Rect[]): boolean => pub.some((q) => q[0] <= orig[0] && q[1] <= orig[1] && q[2] >= orig[2] && q[3] >= orig[3]);

  it('the constant equals the native cap', () => {
    expect(MAX_RECTS_PER_PUBLISH).toBe(4096);
  });
  it('at or below the cap nothing is touched', () => {
    const r = canonicalRects(many(4096));
    expect(r.length).toBe(4096);
    expect(capRects(r)).toEqual(r);
  });
  it('more than 4096 rectangles publish (<= 4096 per publish) with EVERY original rectangle covered', async () => {
    for (const n of [4097, 5000, 10000, 30000]) {
      const p = new FakePublisher();
      const reg = mkReg(p);
      const input = many(n, n);
      reg.set('s', 0, 'o', input);
      await flush();
      const pub = p.publishes.at(-1)!.rects;
      expect(pub.length, `n=${n}`).toBeLessThanOrEqual(MAX_RECTS_PER_PUBLISH);
      expect(pub.length).toBeGreaterThan(0);
      for (const o of canonicalRects(input)) if (!covered(o, pub)) throw new Error(`rect not covered at n=${n}`);
      for (const q of pub) expect(q.every(Number.isFinite) && q[2] > q[0] && q[3] > q[1]).toBe(true);
    }
  });
  it('rectangles spread over several owners are capped as ONE union', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'a', many(3000, 1));
    reg.set('s', 0, 'b', many(3000, 2));
    await flush();
    expect(p.publishes.at(-1)!.rects.length).toBeLessThanOrEqual(MAX_RECTS_PER_PUBLISH);
  });
  it('a single huge set collapses at worst to its bounding box (a cap of 1)', () => {
    const r = canonicalRects(many(500, 9));
    const [bb] = capRects(r, 1);
    for (const o of r) expect(bb![0] <= o[0] && bb![1] <= o[1] && bb![2] >= o[2] && bb![3] >= o[3]).toBe(true);
    expect(capRects(r, 1)).toHaveLength(1);
  });
  it('deterministic and order-independent: the same set in any owner/order gives the same publish', async () => {
    const input = many(6000, 3);
    const out: string[] = [];
    for (const rects of [input, [...input].reverse(), [...input.slice(3000), ...input.slice(0, 3000)]]) {
      const p = new FakePublisher();
      const reg = mkReg(p);
      reg.set('s', 0, 'o', rects);
      await flush();
      out.push(JSON.stringify(p.publishes.at(-1)!.rects));
    }
    expect(out[1]).toBe(out[0]);
    expect(out[2]).toBe(out[0]);
  });
  it('no oscillation: the same input again, or on every tick, never republishes', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    const input = many(9000, 5);
    reg.set('s', 0, 'o', input);
    await flush();
    for (let i = 0; i < 5; i++) { reg.set('s', 0, 'o', [...input]); reg.retry(); await flush(); }
    expect(p.publishes).toHaveLength(1);
  });
  it('a real change above the cap still republishes (and stays within the cap)', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    const input = many(9000, 5);
    reg.set('s', 0, 'o', input);
    reg.set('s', 0, 'o', [...input, [5000, 5000, 5001, 5001]]);
    await flush();
    expect(p.publishes).toHaveLength(2);
    expect(p.publishes[1]!.rects.length).toBeLessThanOrEqual(MAX_RECTS_PER_PUBLISH);
    expect(covered([5000, 5000, 5001, 5001], p.publishes[1]!.rects)).toBe(true);
  });
});

describe('registry.dispose() (runtime teardown)', () => {
  const rejected = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (thrown) { return thrown; } return undefined; };

  it('cancels the registry\'s own timer and never leaves one running, whatever was pending', async () => {
    const sch = new FakeScheduler();
    const reg = mkReg({ publishSecureRectangles: () => Promise.reject(new Error('x')), releaseSecureSurface: () => Promise.reject(new Error('x')) }, { scheduler: sch });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    reg.releaseSurface('t');
    reg.set('t', 0, 'o', [R(0, 0, 1, 1)]);
    reg.releaseSurface('t');
    await flush();
    expect(sch.intervals.size).toBe(1);
    reg.dispose();
    expect(sch.intervals.size).toBe(0);
    for (let i = 0; i < 5; i++) { reg.set('s', 0, 'o', [R(0, 0, i + 1, 1)]); reg.invalidateAll(); await reg.handlePageChanged(); await flush(); }
    expect(sch.intervals.size).toBe(0);
  });
  it('also stops a timer the registry adopted from a tracker', async () => {
    const sch = new FakeScheduler();
    const reg = mkReg({ publishSecureRectangles: () => new Promise(() => undefined), releaseSecureSurface: () => undefined });
    const tracker = new SecureRegionTracker<El>({ registry: reg, scheduler: sch, measure: (e) => e.rect });
    tracker.track({ rect: R(0, 0, 1, 1) }, { surface: 's' });
    await endOfTask();
    tracker.dispose(); // hands the timer over to the registry (a send is in flight)
    expect(sch.intervals.size).toBe(1);
    reg.dispose();
    expect(sch.intervals.size).toBe(0);
  });
  it('settles confirmed() waiters by REJECTING with the code-only bugsee.registry.disposed (pending and later calls alike)', async () => {
    const reg = mkReg({ publishSecureRectangles: () => new Promise(() => undefined), releaseSecureSurface: () => undefined });
    reg.set('main', 0, 'o', [R(0, 0, 1, 1)]);
    const w1 = reg.confirmed('main');
    const w2 = reg.confirmed('other');
    reg.dispose();
    for (const w of [w1, w2, reg.confirmed('main'), reg.confirmed('never')]) {
      const e = await rejected(w);
      expect(e).toBeInstanceOf(CodeOnlyError);
      expect((e as CodeOnlyError).code).toBe('bugsee.registry.disposed');
      expect((e as CodeOnlyError).message).toBe('bugsee.registry.disposed');
    }
  });
  it('is idempotent and never throws', () => {
    const reg = mkReg({ publishSecureRectangles: () => undefined, releaseSecureSurface: () => undefined });
    reg.set('s', 0, 'o', []);
    expect(() => { reg.dispose(); reg.dispose(); reg.dispose(); }).not.toThrow();
  });
  it('later set / removeOwner / releaseSurface / declare / invalidateAll / retry / batch are silent no-ops that send NOTHING to native', async () => {
    const p = new FakePublisher();
    const reg = mkReg(p);
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    await flush();
    const n = p.publishes.length;
    reg.dispose();
    expect(() => {
      reg.set('s', 0, 'o', [R(0, 0, 9, 9)]);
      reg.set('', -1, 'o', [[NaN, 0, 0, 0]] as never); // even malformed input does not throw once disposed
      reg.removeOwner('s', 'o');
      reg.releaseSurface('s');
      reg.declare('x');
      reg.invalidateAll();
      reg.retry();
      reg.adoptScheduler(new FakeScheduler());
      reg.trackerTimer(true);
    }).not.toThrow();
    expect(reg.batch(() => { reg.set('s', 0, 'o', [R(0, 0, 2, 2)]); return 5; })).toBeUndefined();
    await flush();
    expect(p.publishes).toHaveLength(n);
    expect(p.releases).toEqual([]); // dispose itself sends no release either
    expect(reg.needsRetry()).toBe(false);
    expect(reg.union('s')).toEqual([]);
  });
  it('handlePageChanged() after dispose resolves without refreshing the token', async () => {
    let refreshes = 0;
    const reg = mkReg({ publishSecureRectangles: () => undefined, releaseSecureSurface: () => undefined }, {}, { page: () => 1, refreshPage: async () => { refreshes++; return 1; } });
    reg.dispose();
    await expect(reg.handlePageChanged()).resolves.toBeUndefined();
    expect(refreshes).toBe(0);
  });
  it('a LATE answer of something in flight at dispose changes nothing and starts nothing (no timer, no retry, no confirm)', async () => {
    const sch = new FakeScheduler();
    let rejectPublish: (e: unknown) => void = () => undefined;
    let resolveRefresh: (v: number) => void = () => undefined;
    let pubs = 0;
    const reg = mkReg({ publishSecureRectangles: () => { pubs++; return new Promise((_ok, no) => { rejectPublish = no; }); }, releaseSecureSurface: () => undefined }, { scheduler: sch },
      { page: () => undefined, refreshPage: () => new Promise<number>((r) => { resolveRefresh = r; }) });
    reg.set('s', 0, 'o', [R(0, 0, 1, 1)]); // asks for the token first
    reg.dispose();
    resolveRefresh(1);
    await flush();
    expect(pubs).toBe(0);
    expect(sch.intervals.size).toBe(0);

    const sch2 = new FakeScheduler();
    const reg2 = mkReg({ publishSecureRectangles: () => new Promise((_ok, no) => { rejectPublish = no; }), releaseSecureSurface: () => undefined }, { scheduler: sch2 });
    reg2.set('s', 0, 'o', [R(0, 0, 1, 1)]);
    reg2.dispose();
    rejectPublish(Object.assign(new Error('x'), { code: STALE_CODE }));
    await flush();
    expect(sch2.intervals.size).toBe(0);
    expect(reg2.needsRetry()).toBe(false);
  });
  it('a tracker that outlives the registry does not throw or publish (tick, measureAll, dispose)', async () => {
    const sch = new FakeScheduler();
    const p = new FakePublisher();
    const reg = mkReg(p);
    const tracker = new SecureRegionTracker<El>({ registry: reg, scheduler: sch, measure: (e) => e.rect });
    const el: El = { rect: R(0, 0, 1, 1) };
    const h = tracker.track(el, { surface: 's' });
    await endOfTask();
    await flush();
    const n = p.publishes.length;
    reg.dispose();
    el.rect = R(5, 5, 6, 6);
    expect(() => { sch.tick(); sch.scroll(); sch.paint(); tracker.measureAll(); h.remeasure(); h.dispose(); tracker.dispose(); }).not.toThrow();
    expect(p.publishes).toHaveLength(n);
  });
});
