// Customer secure-region API (contract A36): Bugsee.secure(), the data-bugsee-secure attribute, Bugsee.setSecureRectangles().
// A tiny fake DOM (elements with attributes and rectangles, a document, a MutationObserver delivered by hand) stands in for a page.
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import type { SecureDom, SecureMutationRecord } from '../packages/plugin/src/secure';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';
const win = { devicePixelRatio: 3, visualViewport: { scale: 1 } };

class FakeEl {
  nodeType = 1;
  isConnected = true;
  ownerDocument: unknown;
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  measured = 0;
  display = 'block';
  box: [number, number, number, number];
  contentsBox: [number, number, number, number] = [0, 0, 0, 0];
  constructor(public doc: FakeDoc, box: [number, number, number, number] = [10, 20, 110, 70], attrs: Record<string, string> = {}) {
    this.ownerDocument = doc;
    this.box = box;
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
  }
  getBoundingClientRect() {
    this.measured++;
    const [left, top, right, bottom] = this.display === 'contents' ? [0, 0, 0, 0] : this.box;
    return { left, top, right, bottom };
  }
  parentElement: FakeEl | undefined;
  /** A browser answers null for every element that no slot receives, which is nearly every element. */
  assignedSlot: unknown = null;
  /** What a browser answers: nothing for an element that is not displayed or has a hidden ancestor, one rect for a box, none for display: contents. */
  getClientRects() {
    for (let e: FakeEl | undefined = this; e; e = e.parentElement) if (e.display === 'none') return [];
    return this.display === 'contents' ? [] : [this.box];
  }
  getAttribute(n: string) {
    return this.attrs.has(n) ? this.attrs.get(n)! : null;
  }
  querySelectorAll(sel: string) {
    this.doc.queries++;
    const attr = /^\[([^\]]+)\]$/.exec(sel)![1]!;
    const out: FakeEl[] = [];
    const walk = (e: FakeEl) => {
      for (const c of e.children) {
        if (c.attrs.has(attr)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

class FakeDoc extends FakeEl {
  queries = 0;
  observers: FakeObserver[] = [];
  contents = this;
  defaultView = { getComputedStyle: (e: FakeEl) => ({ display: e.display }) };
  constructor() {
    super(undefined as never);
    this.doc = this;
    this.ownerDocument = undefined;
    this.nodeType = 9;
  }
  createRange() {
    let node: FakeEl;
    return {
      selectNodeContents: (n: FakeEl) => void (node = n),
      getBoundingClientRect: () => {
        const [left, top, right, bottom] = node!.contentsBox;
        return { left, top, right, bottom };
      },
    };
  }
  make(box?: [number, number, number, number], attrs?: Record<string, string>): FakeEl {
    return new FakeEl(this, box, attrs);
  }
  /** Adds children and sets their parent, the way a browser would. */
  adopt(parent: FakeEl, ...kids: FakeEl[]): void {
    for (const k of kids) {
      k.parentElement = parent;
      parent.children.push(k);
    }
  }
  attach(el: FakeEl, parent: FakeEl = this): void {
    parent.children.push(el);
    el.isConnected = true;
    this.deliver({ type: 'childList', target: parent, addedNodes: [el], removedNodes: [] });
  }
  detach(el: FakeEl, parent: FakeEl = this): void {
    parent.children = parent.children.filter((c) => c !== el);
    const mark = (e: FakeEl) => { e.isConnected = false; e.children.forEach(mark); };
    mark(el);
    this.deliver({ type: 'childList', target: parent, addedNodes: [], removedNodes: [el] });
  }
  setAttr(el: FakeEl, name: string, value: string | null): void {
    if (value === null) el.attrs.delete(name);
    else el.attrs.set(name, value);
    this.deliver({ type: 'attributes', target: el, addedNodes: [], removedNodes: [] });
  }
  pending: SecureMutationRecord[] = [];
  deliver(r: SecureMutationRecord): void {
    this.pending.push(r);
  }
  /** Runs the observers' callbacks once, as the browser would at the end of the task. */
  flushObservers(): void {
    const records = this.pending;
    this.pending = [];
    if (records.length > 0) for (const o of this.observers) if (o.live) o.cb(records);
  }
}

class FakeObserver {
  live = false;
  options: unknown;
  constructor(public cb: (r: SecureMutationRecord[]) => void) {}
}

function setup(platform = 'android', extra: { ready?: () => Promise<void> } = {}) {
  const mock = new MockBridge();
  const lines: string[] = [];
  const doc = new FakeDoc();
  const intervals = new Set<() => void>();
  let frames: Array<() => void> = [];
  const viewport = new Set<() => void>();
  const Observer = class {
    o: FakeObserver;
    constructor(cb: (r: SecureMutationRecord[]) => void) {
      this.o = new FakeObserver(cb);
      doc.observers.push(this.o);
    }
    observe(target: unknown, options: unknown) {
      expect(target).toBe(doc);
      this.o.live = true;
      this.o.options = options;
    }
    disconnect() {
      this.o.live = false;
    }
  };
  const dom: SecureDom = {
    document: doc as never,
    MutationObserver: Observer as never,
    scheduler: {
      setInterval: (fn) => (intervals.add(fn), () => intervals.delete(fn)),
      beforePaint: (fn) => {
        frames.push(fn);
        return () => void (frames = frames.filter((f) => f !== fn));
      },
      onViewportChange: (fn) => (viewport.add(fn), () => viewport.delete(fn)),
    },
  };
  const bugsee = createBugsee({ bridge: mock.bridge, platform, window: win, sink: (l) => lines.push(l), dom, ...extra });
  const tick = () => [...intervals].forEach((f) => f());
  const runFrames = () => {
    const f = frames;
    frames = [];
    f.forEach((fn) => fn());
  };
  return { mock, bugsee, lines, doc, tick, runFrames, intervals, viewport, observers: doc.observers };
}

const publishes = (mock: MockBridge) => mock.named('publishSecureRectangles').map((c) => JSON.parse((c.args as { json: string }).json) as { surface: string; display: number; rects: number[][] });
/** The `main` publishes of a relaunch's NEW runtime before its native launch: after the new runtime's `setWrapperInfo` (which follows the native stop) and before `launch`. */
const mainBetweenStopAndLaunch = (mock: MockBridge) => {
  const stop = mock.calls.findIndex((c) => c.method === 'stop');
  const start = mock.calls.findIndex((c, i) => i > stop && c.method === 'setWrapperInfo');
  const launch = mock.calls.findIndex((c) => c.method === 'launch');
  return mock.calls
    .slice(start + 1, launch)
    .filter((c) => c.method === 'publishSecureRectangles')
    .map((c) => JSON.parse((c.args as { json: string }).json) as { surface: string; rects: number[][] })
    .filter((p) => p.surface === 'main');
};
const lastMain = (mock: MockBridge) => publishes(mock).filter((p) => p.surface === 'main').at(-1);

async function launched(s: ReturnType<typeof setup>) {
  await s.bugsee.launch(TOKEN);
  await flushMicrotasks();
}

describe('Bugsee.secure()', () => {
  it('an element secured before launch is in the first main publish, before the startup hold is lifted', async () => {
    const s = setup();
    const el = s.doc.make([10, 20, 110, 70]);
    s.bugsee.secure(el as never);
    expect(s.mock.calls).toHaveLength(0);
    await launched(s);
    const order = s.mock.calls.map((c) => c.method);
    expect(order.indexOf('publishSecureRectangles')).toBeGreaterThan(-1);
    expect(order.indexOf('publishSecureRectangles')).toBeLessThan(order.indexOf('launch'));
    expect(order.indexOf('publishSecureRectangles')).toBeLessThan(order.indexOf('wrapperReady'));
    expect(publishes(s.mock)[0]).toMatchObject({ surface: 'main', rects: [[10, 20, 110, 70]] });
  });

  it('measures every element once more after the page settled, before the hold is lifted (a late layout is not published late)', async () => {
    let settle!: () => void;
    const gate = new Promise<void>((resolve) => (settle = resolve));
    const s = setup('android', { ready: () => gate });
    const el = s.doc.make([10, 20, 110, 70]);
    s.bugsee.secure(el as never);
    const launching = s.bugsee.launch(TOKEN);
    await flushMicrotasks();
    s.runFrames(); // the pre-paint measurement happens while the page is still settling
    el.box = [10, 300, 110, 350]; // layout moved after that, before DOM ready
    settle();
    await launching;
    await flushMicrotasks();
    const order = s.mock.calls.map((c) => c.method);
    const hold = order.indexOf('wrapperReady');
    const before = s.mock.calls.slice(0, hold).filter((c) => c.method === 'publishSecureRectangles');
    expect(JSON.parse((before.at(-1)!.args as { json: string }).json).rects).toEqual([[10, 300, 110, 350]]);
  });

  it('secures at once while launched, and release() republishes without it on the spot', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([1, 2, 3, 4]);
    const handle = s.bugsee.secure(el as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 2, 3, 4]]);
    handle.release();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
  });

  it('release() is idempotent and a second handle on the same element keeps it secure', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make();
    const a = s.bugsee.secure(el as never);
    const b = s.bugsee.secure(el as never);
    await flushMicrotasks();
    a.release();
    a.release();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[10, 20, 110, 70]]);
    b.release();
    b.release();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
  });

  it('follows the element: a move is republished on the next tick', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([0, 0, 10, 10]);
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    el.box = [0, 100, 10, 110];
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[0, 100, 10, 110]]);
  });

  it('a detached element contributes nothing and comes back when re-attached', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([5, 5, 15, 15]);
    s.doc.attach(el);
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    el.isConnected = false;
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
    el.isConnected = true;
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[5, 5, 15, 15]]);
  });

  it('the tracker still measures all of a boxless secure element with far more children than the hierarchy budget', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make();
    el.display = 'contents';
    for (let i = 0; i < 3000; i++) el.children.push(s.doc.make([0, i, 10, i + 1]));
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    const rects = lastMain(s.mock)!.rects;
    expect(rects.length).toBeGreaterThan(0);
    expect(Math.max(...rects.map((r) => r[3]!))).toBe(3000); // the last child's bottom edge
  });

  it('a display: contents element is measured through its content, not dropped for having no box', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make();
    el.display = 'contents';
    el.contentsBox = [7, 8, 70, 80];
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[7, 8, 70, 80]]);
    // a hidden element (zero box, not contents) is nothing to protect
    const hidden = s.doc.make([0, 0, 0, 0]);
    s.bugsee.secure(hidden as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[7, 8, 70, 80]]);
  });

  it('a zero-height wrapper is measured through its floated children and overflowing text; a display: none element is not', async () => {
    const s = setup();
    await launched(s);
    const wrapper = s.doc.make([0, 0, 300, 0]);
    wrapper.contentsBox = [0, 0, 120, 30]; // overflowing text
    wrapper.children.push(s.doc.make([200, 0, 260, 40]));
    s.bugsee.secure(wrapper as never);
    const none = s.doc.make([0, 0, 0, 0]);
    none.display = 'none';
    none.children.push(s.doc.make([500, 500, 600, 600])); // would be a box if it were laid out
    s.bugsee.secure(none as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[0, 0, 120, 30], [200, 0, 260, 40]]);
  });

  it('zero-height wrappers nested inside a zero-height wrapper are followed to the floated content, and not-displayed ones are skipped', async () => {
    const s = setup();
    await launched(s);
    const outer = s.doc.make([0, 0, 300, 0]);
    const row = s.doc.make([0, 0, 300, 0]);
    const floated = s.doc.make([10, 0, 60, 40]);
    const hiddenRow = s.doc.make([0, 0, 0, 0]);
    hiddenRow.display = 'none';
    hiddenRow.children.push(s.doc.make([700, 700, 800, 800]));
    row.children.push(floated);
    outer.children.push(row, hiddenRow);
    s.bugsee.secure(outer as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[10, 0, 60, 40]]);
  });

  it('a child whose style cannot be read fails the measurement (last rectangle kept)', async () => {
    const s = setup();
    await launched(s);
    const outer = s.doc.make([0, 0, 300, 20]);
    s.bugsee.secure(outer as never);
    await flushMicrotasks();
    outer.box = [0, 0, 300, 0];
    outer.children.push(s.doc.make([0, 0, 0, 0]));
    const real = s.doc.defaultView.getComputedStyle;
    s.doc.defaultView.getComputedStyle = (e: FakeEl) => (e === outer ? { display: 'block' } : ({} as { display?: string })) as never;
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[0, 0, 300, 20]]);
    s.doc.defaultView.getComputedStyle = real;
  });

  it('an element under a display: none ancestor is not walked: nothing is measured below it and its old mask is cleared', async () => {
    const s = setup();
    await launched(s);
    const page = s.doc.make([0, 0, 400, 800]);
    let node = page;
    const chain: FakeEl[] = [];
    for (let i = 0; i < 40; i++) {
      const next = s.doc.make([0, 0, 400, 800]);
      s.doc.adopt(node, next);
      chain.push(next);
      node = next;
    }
    const secured = chain[0]!;
    const kids = Array.from({ length: 200 }, () => s.doc.make([0, 0, 0, 0]));
    s.doc.adopt(secured, ...kids);
    s.bugsee.secure(secured as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[0, 0, 400, 800]]);
    // the page is hidden (an inactive tab kept in the DOM): the element and everything below get an empty box
    page.display = 'none';
    secured.box = [0, 0, 0, 0];
    kids.forEach((k) => (k.measured = 0));
    let styleReads = 0;
    const real = s.doc.defaultView.getComputedStyle;
    s.doc.defaultView.getComputedStyle = (e: FakeEl) => (styleReads++, real(e));
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
    expect(kids.every((k) => k.measured === 0)).toBe(true);
    expect(styleReads).toBeLessThan(10);
    expect(s.lines.filter((l) => l.includes('nesting too deep'))).toEqual([]);
  });

  it('a display: contents element under a hidden ancestor is not walked either', async () => {
    const s = setup();
    await launched(s);
    const hidden = s.doc.make([0, 0, 0, 0]);
    hidden.display = 'none';
    const wrapper = s.doc.make();
    wrapper.display = 'contents';
    const inner = s.doc.make([5, 5, 50, 50]);
    s.doc.adopt(hidden, wrapper);
    s.doc.adopt(wrapper, inner);
    s.bugsee.secure(wrapper as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
    expect(inner.measured).toBe(0);
  });

  it('a host without getClientRects still measures an empty-box element through its content (fail closed), and still skips display: none', async () => {
    const s = setup();
    await launched(s);
    const wrapper = s.doc.make([0, 0, 300, 0]);
    s.doc.adopt(wrapper, s.doc.make([10, 0, 60, 40]));
    const none = s.doc.make([0, 0, 0, 0]);
    none.display = 'none';
    s.doc.adopt(none, s.doc.make([700, 700, 800, 800]));
    for (const e of [wrapper, none]) (e as { getClientRects?: unknown }).getClientRects = undefined;
    s.bugsee.secure(wrapper as never);
    s.bugsee.secure(none as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[10, 0, 60, 40]]);
  });

  it('an element adopted into another document keeps its last rectangle instead of publishing the other document\'s coordinates', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([1, 1, 9, 9]);
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    el.ownerDocument = new FakeDoc();
    el.box = [100, 100, 200, 200];
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 9, 9]]);
  });

  it('a display: contents element inside a display: contents parent is judged by the first ancestor that has a box', async () => {
    const s = setup();
    await launched(s);
    const page = s.doc.make([0, 0, 400, 800]);
    const outer = s.doc.make();
    outer.display = 'contents';
    const inner = s.doc.make();
    inner.display = 'contents';
    s.doc.adopt(page, outer);
    s.doc.adopt(outer, inner);
    s.doc.adopt(inner, s.doc.make([5, 5, 50, 50]));
    s.bugsee.secure(inner as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[5, 5, 50, 50]]);
  });

  it('a zero-width child with height inside an empty-box wrapper is descended into, not taken for a box', async () => {
    const s = setup();
    await launched(s);
    const outer = s.doc.make([0, 0, 300, 0]);
    const narrow = s.doc.make([0, 0, 0, 40]);
    s.doc.adopt(outer, narrow);
    s.doc.adopt(narrow, s.doc.make([10, 0, 60, 40]));
    s.bugsee.secure(outer as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[10, 0, 60, 40]]);
  });

  it('light children of a shadow host that no slot receives are not walked; slotted ones are', async () => {
    const s = setup();
    await launched(s);
    const host = s.doc.make();
    host.display = 'contents';
    (host as unknown as { shadowRoot: unknown }).shadowRoot = { children: [], contentsBox: [0, 0, 0, 0] };
    const unslotted = s.doc.make([0, 0, 0, 0]);
    (unslotted as unknown as { assignedSlot: unknown }).assignedSlot = null;
    const deepKid = s.doc.make([900, 900, 950, 950]);
    s.doc.adopt(unslotted, deepKid);
    const slotted = s.doc.make([5, 5, 50, 50]);
    (slotted as unknown as { assignedSlot: unknown }).assignedSlot = {};
    s.doc.adopt(host, unslotted, slotted);
    s.bugsee.secure(host as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[5, 5, 50, 50]]);
    expect(deepKid.measured).toBe(0);
  });

  it('bare text inside a height-0 child of an empty-box wrapper is measured through that child\'s own Range', async () => {
    const s = setup();
    await launched(s);
    const outer = s.doc.make([0, 0, 300, 0]);
    const row = s.doc.make([0, 0, 300, 0]);
    row.contentsBox = [0, 0, 90, 14];
    s.doc.adopt(outer, row);
    s.bugsee.secure(outer as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[0, 0, 90, 14]]);
  });

  it('children of a shadow root that have no box are walked too (they are not unslotted light children)', async () => {
    const s = setup();
    await launched(s);
    const host = s.doc.make();
    host.display = 'contents';
    const wrapper = s.doc.make([0, 0, 0, 0]);
    s.doc.adopt(wrapper, s.doc.make([20, 20, 70, 60]));
    (host as unknown as { shadowRoot: unknown }).shadowRoot = { children: [wrapper], contentsBox: [0, 0, 0, 0] };
    s.bugsee.secure(host as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[20, 20, 70, 60]]);
  });

  it('points the shared Range back at the document after measuring (it must not keep a removed subtree alive)', async () => {
    const s = setup();
    await launched(s);
    const selected: unknown[] = [];
    const real = s.doc.createRange.bind(s.doc);
    s.doc.createRange = () => {
      const r = real();
      return { selectNodeContents: (n: never) => (selected.push(n), r.selectNodeContents(n)), getBoundingClientRect: () => r.getBoundingClientRect() };
    };
    const el = s.doc.make([0, 0, 0, 0]);
    el.display = 'contents';
    el.contentsBox = [1, 1, 5, 5];
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    expect(selected.at(0)).toBe(el);
    expect(selected.at(-1)).toBe(s.doc);
  });

  it('a Range that cannot be reset does not fail the measurement', async () => {
    const s = setup();
    await launched(s);
    const real = s.doc.createRange.bind(s.doc);
    s.doc.createRange = () => {
      const r = real();
      return { selectNodeContents: (n: never) => { if (n === (s.doc as never)) throw new Error('boom'); r.selectNodeContents(n); }, getBoundingClientRect: () => r.getBoundingClientRect() };
    };
    const el = s.doc.make([0, 0, 0, 0]);
    el.display = 'contents';
    el.contentsBox = [1, 1, 5, 5];
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 5, 5]]);
  });

  it('uses one Range for all measurements, however many elements and ticks', async () => {
    const s = setup();
    await launched(s);
    let created = 0;
    const real = s.doc.createRange.bind(s.doc);
    s.doc.createRange = () => (created++, real());
    for (let i = 0; i < 3; i++) {
      const el = s.doc.make([0, 0, 0, 0]);
      el.display = 'contents';
      el.contentsBox = [i, i, i + 5, i + 5];
      s.bugsee.secure(el as never);
    }
    await flushMicrotasks();
    s.tick();
    s.tick();
    expect(created).toBe(1);
    expect(lastMain(s.mock)!.rects).toHaveLength(3);
  });

  it('a zero-width wrapper with height is measured through its overflowing content', async () => {
    const s = setup();
    await launched(s);
    const wrapper = s.doc.make([0, 0, 0, 40]);
    s.doc.adopt(wrapper, s.doc.make([10, 0, 60, 40]));
    s.bugsee.secure(wrapper as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[10, 0, 60, 40]]);
  });

  it('display: contents is followed 32 levels down and fails closed one level deeper', async () => {
    for (const [levels, ok] of [[32, true], [33, false]] as const) {
      const s = setup();
      await launched(s);
      const top = s.doc.make([50, 50, 60, 60]);
      s.bugsee.secure(top as never);
      await flushMicrotasks();
      top.display = 'contents';
      let node = top;
      for (let i = 0; i < levels; i++) {
        const next = s.doc.make();
        next.display = 'contents';
        node.children.push(next);
        node = next;
      }
      node.children.push(s.doc.make([1, 1, 2, 2]));
      s.tick();
      await flushMicrotasks();
      expect(lastMain(s.mock)!.rects, String(levels)).toEqual(ok ? [[1, 1, 2, 2]] : [[50, 50, 60, 60]]);
    }
  });

  it('text in nested display: contents children and in open shadow roots is measured too, and nothing leaks into the next measurement', async () => {
    const s = setup();
    await launched(s);
    const host = s.doc.make();
    host.display = 'contents';
    const nested = s.doc.make();
    nested.display = 'contents';
    nested.contentsBox = [400, 400, 440, 420]; // bare text inside the nested wrapper (an engine may not count it in the host's own Range)
    const input = s.doc.make([30, 30, 60, 50]);
    nested.children.push(input);
    const plain = s.doc.make([100, 100, 120, 120]);
    const shadowChild = s.doc.make([200, 200, 230, 230]);
    host.children.push(nested, plain);
    nested.assignedSlot = {}; // the host has a shadow root: its light children render only when a slot receives them
    plain.assignedSlot = {};
    (host as unknown as { shadowRoot: unknown }).shadowRoot = { children: [shadowChild], contentsBox: [300, 300, 340, 320] }; // bare text in the shadow root
    s.bugsee.secure(host as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[30, 30, 60, 50], [100, 100, 120, 120], [200, 200, 230, 230], [300, 300, 340, 320], [400, 400, 440, 420]]);
  });

  it('a display: contents element whose style cannot be read keeps its last rectangle (fail closed) and is not dropped', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([1, 1, 9, 9]);
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    el.display = 'contents';
    s.doc.defaultView.getComputedStyle = () => {
      throw new Error('boom');
    };
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 9, 9]]);
  });

  it('a host that cannot read styles keeps the last rectangle of an element with an empty box', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([1, 1, 9, 9]);
    s.bugsee.secure(el as never);
    await flushMicrotasks();
    el.box = [0, 0, 0, 0];
    (s.doc as { defaultView: unknown }).defaultView = null;
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 9, 9]]);
  });

  it('display: contents nested deeper than the cap fails the measurement (last rectangle kept) and says so once', async () => {
    const s = setup();
    await launched(s);
    const top = s.doc.make([50, 50, 60, 60]);
    s.bugsee.secure(top as never);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[50, 50, 60, 60]]);
    top.display = 'contents';
    let node = top;
    for (let i = 0; i < 40; i++) {
      const next = s.doc.make();
      next.display = 'contents';
      node.children.push(next);
      node = next;
    }
    node.children.push(s.doc.make([1, 1, 2, 2]));
    s.tick();
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[50, 50, 60, 60]]);
    expect(s.lines.filter((l) => l.includes('nesting too deep'))).toHaveLength(1);
  });

  it('a display: contents element keeps its last rectangle when the host has no Range or the Range answers nonsense', async () => {
    for (const mode of ['no-range', 'nan-range']) {
      const s = setup();
      await launched(s);
      const el = s.doc.make([1, 1, 9, 9]);
      s.bugsee.secure(el as never);
      await flushMicrotasks();
      el.display = 'contents';
      if (mode === 'no-range') (s.doc as { createRange?: unknown }).createRange = undefined;
      else s.doc.createRange = () => ({ selectNodeContents: () => undefined, getBoundingClientRect: () => ({ left: NaN, top: 0, right: 1, bottom: 1 }) });
      s.tick();
      await flushMicrotasks();
      expect(lastMain(s.mock)!.rects, mode).toEqual([[1, 1, 9, 9]]);
    }
  });

  it('a request made while stop() is running applies to the next launch', async () => {
    const s = setup();
    await launched(s);
    const stopping = s.bugsee.stop();
    const handle = s.bugsee.secure(s.doc.make([1, 1, 2, 2]) as never);
    s.bugsee.setSecureRectangles([{ x: 5, y: 5, width: 1, height: 1 }]);
    await stopping;
    s.mock.calls.length = 0;
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2], [5, 5, 6, 6]]);
    handle.release();
  });

  it('a relaunch applies the elements and rectangles to the new runtime after its stop and before its native launch (A42)', async () => {
    const s = setup();
    const handle = s.bugsee.secure(s.doc.make([1, 1, 2, 2]) as never);
    s.bugsee.setSecureRectangles([{ x: 5, y: 5, width: 1, height: 1 }]);
    await s.bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    await flushMicrotasks();
    s.mock.calls.length = 0;
    await s.bugsee.relaunch();
    await flushMicrotasks();
    const methods = s.mock.calls.map((c) => c.method);
    const stop = methods.indexOf('stop');
    const launch = methods.indexOf('launch');
    const firstPublish = methods.indexOf('publishSecureRectangles');
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(firstPublish).toBeGreaterThan(stop);
    expect(firstPublish).toBeLessThan(launch);
    expect(mainBetweenStopAndLaunch(s.mock).at(-1)!.rects).toEqual([[1, 1, 2, 2], [5, 5, 6, 6]]);
    expect(methods.indexOf('wrapperReady')).toBeGreaterThan(launch);
    handle.release();
  });
  it('a secure() and a release() made while a relaunch stop runs are in or out of what the new runtime publishes before its native launch', async () => {
    const s = setup();
    const kept = s.bugsee.secure(s.doc.make([1, 1, 2, 2]) as never);
    await s.bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    await flushMicrotasks();
    s.mock.calls.length = 0;
    // Hold the native stop open: the requests below are made while it is pending, with the old runtime still attached.
    const gate = deferred<void>();
    const nativeStop = s.mock.bridge.stop.bind(s.mock.bridge);
    s.mock.bridge.stop = (args) => nativeStop(args).then(() => gate.promise).then(() => ({}));
    const re = s.bugsee.relaunch();
    await flushMicrotasks();
    expect(s.mock.named('stop')).toHaveLength(1);
    const added = s.bugsee.secure(s.doc.make([7, 7, 8, 8]) as never);
    kept.release();
    gate.resolve();
    await re;
    await flushMicrotasks();
    expect(mainBetweenStopAndLaunch(s.mock).at(-1)!.rects).toEqual([[7, 7, 8, 8]]);
    expect(lastMain(s.mock)!.rects).toEqual([[7, 7, 8, 8]]);
    added.release();
  });

  it('after a failed launch the next successful launch applies the elements and rectangles again', async () => {
    const s = setup();
    s.bugsee.secure(s.doc.make([1, 1, 2, 2]) as never);
    s.bugsee.setSecureRectangles([{ x: 5, y: 5, width: 1, height: 1 }]);
    s.mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(s.bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    delete s.mock.rejects['launch'];
    s.mock.calls.length = 0;
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2], [5, 5, 6, 6]]);
  });

  it('survives stop and relaunch: the next launch secures the element again; release between launches stays released', async () => {
    const s = setup();
    const kept = s.doc.make([1, 1, 2, 2]);
    const gone = s.doc.make([5, 5, 6, 6]);
    s.bugsee.secure(kept as never);
    const handle = s.bugsee.secure(gone as never);
    await launched(s);
    await s.bugsee.stop();
    handle.release();
    s.mock.calls.length = 0;
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
  });

  it('stop() sends no publish of its own (no window between "cleared" and "stopped")', async () => {
    const s = setup();
    await launched(s);
    s.bugsee.secure(s.doc.make() as never);
    await flushMicrotasks();
    const before = publishes(s.mock).length;
    await s.bugsee.stop();
    await flushMicrotasks();
    expect(publishes(s.mock).length).toBe(before);
    expect(s.intervals.size).toBe(0); // the tracker's timer is gone
    expect(s.observers.every((o) => !o.live)).toBe(true);
  });

  it('release() after stop() is harmless and sends nothing', async () => {
    const s = setup();
    const handle = s.bugsee.secure(s.doc.make() as never);
    await launched(s);
    await s.bugsee.stop();
    s.mock.calls.length = 0;
    handle.release();
    await flushMicrotasks();
    expect(s.mock.calls).toHaveLength(0);
  });

  it('a failed launch detaches: timers and the observer are gone', async () => {
    const s = setup();
    s.bugsee.secure(s.doc.make() as never);
    s.mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(s.bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(s.intervals.size).toBe(0);
    expect(s.observers.every((o) => !o.live)).toBe(true);
  });

  it('a failure after the native launch (the hold cannot be released) tears the attachment down too', async () => {
    const s = setup();
    s.bugsee.secure(s.doc.make() as never);
    s.mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(s.bugsee.launch(TOKEN)).rejects.toBeDefined();
    expect(s.intervals.size).toBe(0);
    expect(s.observers.every((o) => !o.live)).toBe(true);
    expect(s.mock.named('stop')).toHaveLength(1);
  });

  it('a failure after the native launch publishes no "all clear" before the clean-up stop', async () => {
    const s = setup();
    s.bugsee.secure(s.doc.make([1, 1, 2, 2]) as never);
    s.mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(s.bugsee.launch(TOKEN)).rejects.toBeDefined();
    await flushMicrotasks();
    expect(publishes(s.mock).every((p) => p.rects.length === 1)).toBe(true);
    const order = s.mock.calls.map((c) => c.method);
    expect(order.lastIndexOf('publishSecureRectangles')).toBeLessThan(order.indexOf('stop'));
  });

  it('after a failed native stop the secure requests stay followed: nothing is unmasked, and later changes reach the SDK', async () => {
    const s = setup();
    const kept = s.doc.make([1, 1, 2, 2]);
    const dropped = s.doc.make([5, 5, 6, 6]);
    s.bugsee.secure(kept as never);
    const handle = s.bugsee.secure(dropped as never);
    await launched(s);
    s.mock.calls.length = 0;
    s.mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(s.bugsee.stop()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    await flushMicrotasks();
    // the failed stop itself published nothing that shrinks the set (no "all clear" while the SDK still records)
    expect(publishes(s.mock).every((p) => p.rects.length === 2)).toBe(true);
    handle.release();
    s.bugsee.secure(s.doc.make([9, 9, 10, 10]) as never);
    s.bugsee.setSecureRectangles([{ x: 20, y: 20, width: 1, height: 1 }]);
    s.doc.attach(s.doc.make([30, 30, 31, 31], { 'data-bugsee-secure': '' }));
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2], [9, 9, 10, 10], [20, 20, 21, 21], [30, 30, 31, 31]]);
    delete s.mock.rejects['stop'];
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2], [9, 9, 10, 10], [20, 20, 21, 21], [30, 30, 31, 31]]);
  });

  it('a failed clean-up stop of a failed launch does not publish an empty set either', async () => {
    const s = setup();
    s.bugsee.secure(s.doc.make([1, 1, 2, 2]) as never);
    s.mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    s.mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(s.bugsee.launch(TOKEN)).rejects.toBeDefined();
    await flushMicrotasks();
    expect(publishes(s.mock).length).toBeGreaterThan(0);
    expect(publishes(s.mock).every((p) => p.rects.length === 1)).toBe(true);
    // the kept runtime still follows the requests
    s.bugsee.secure(s.doc.make([9, 9, 10, 10]) as never);
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2], [9, 9, 10, 10]]);
  });

  it('rejects what it cannot measure with a code only, and logs the code only', () => {
    const s = setup();
    for (const bad of [null, undefined, 5, 'div', {}, { getBoundingClientRect: 1 }, { getBoundingClientRect() { return {}; }, nodeType: 3 }]) {
      expect(() => s.bugsee.secure(bad as never), String(bad)).toThrowError(expect.objectContaining({ code: 'bugsee.secure.invalid' }));
    }
    expect(s.lines).toEqual([]);
  });

  it('rejects an element of another document (an iframe body is measured in the iframe, not in the page)', () => {
    const s = setup();
    const other = new FakeDoc();
    expect(() => s.bugsee.secure(other.make() as never)).toThrowError(expect.objectContaining({ code: 'bugsee.secure.invalid' }));
  });

  it('a throwing property getter is the same code-only rejection', () => {
    const s = setup();
    const hostile = new Proxy({}, { get() { throw new Error('secret'); } });
    expect(() => s.bugsee.secure(hostile as never)).toThrowError(expect.objectContaining({ code: 'bugsee.secure.invalid' }));
    expect(s.lines.join('\n')).not.toContain('secret');
  });

  it('on web it validates, does nothing and says so once', async () => {
    const s = setup('web');
    const h = s.bugsee.secure(s.doc.make() as never);
    s.bugsee.secure(s.doc.make() as never);
    h.release();
    s.bugsee.setSecureRectangles([{ x: 0, y: 0, width: 1, height: 1 }]);
    expect(() => s.bugsee.secure(null as never)).toThrowError(expect.objectContaining({ code: 'bugsee.secure.invalid' }));
    await s.bugsee.launch(TOKEN);
    expect(s.mock.calls).toHaveLength(0);
    expect(s.lines.filter((l) => l.includes('secure unsupported on web'))).toHaveLength(1);
  });

  it('on web, each call alone gives the one diagnostic', () => {
    const a = setup('web');
    a.bugsee.setSecureRectangles([{ x: 0, y: 0, width: 1, height: 1 }]);
    a.bugsee.setSecureRectangles([]);
    expect(a.lines.filter((l) => l.includes('secure unsupported on web'))).toHaveLength(1);
    const b = setup('web');
    b.bugsee.secure(b.doc.make() as never);
    expect(b.lines.filter((l) => l.includes('secure unsupported on web'))).toHaveLength(1);
  });

  it('without a DOM scheduler it says so once and fails nothing', async () => {
    const mock = new MockBridge();
    const lines: string[] = [];
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', window: win, sink: (l) => lines.push(l), dom: {} });
    bugsee.secure({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 1, bottom: 1 }) } as never);
    await bugsee.launch(TOKEN);
    expect(lines.filter((l) => l.includes('no DOM'))).toHaveLength(1);
  });
});

describe('data-bugsee-secure', () => {
  const ATTR = 'data-bugsee-secure';

  it('elements present at launch, added later, and nested in an added subtree are secured', async () => {
    const s = setup();
    const present = s.doc.make([1, 1, 2, 2], { [ATTR]: '' });
    s.doc.attach(present);
    s.doc.flushObservers();
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
    const wrapper = s.doc.make([0, 0, 500, 500]);
    const inner = s.doc.make([30, 30, 40, 40], { [ATTR]: 'true' });
    wrapper.children.push(inner);
    s.doc.attach(wrapper);
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2], [30, 30, 40, 40]]);
  });

  it('adding the attribute secures, removing it releases, "false" releases', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([4, 4, 8, 8]);
    s.doc.attach(el);
    s.doc.flushObservers();
    s.doc.setAttr(el, ATTR, '');
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[4, 4, 8, 8]]);
    s.doc.setAttr(el, ATTR, null);
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
    s.doc.setAttr(el, ATTR, ' False ');
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
    s.doc.setAttr(el, ATTR, 'yes');
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[4, 4, 8, 8]]);
  });

  it('only a removal sweeps the tracked elements: an add-only or attribute-only batch does not read them', async () => {
    const s = setup();
    await launched(s);
    const tracked = s.doc.make([1, 1, 2, 2], { [ATTR]: '' });
    s.doc.attach(tracked);
    s.doc.flushObservers();
    let reads = 0;
    Object.defineProperty(tracked, 'isConnected', { get() { reads++; return true; } });
    s.doc.attach(s.doc.make([5, 5, 6, 6]));
    s.doc.setAttr(s.doc.make(), 'class', 'x');
    s.doc.setAttr(s.doc.make([7, 7, 8, 8]), ATTR, '');
    s.doc.flushObservers();
    expect(reads).toBe(0);
    s.doc.detach(s.doc.make());
    s.doc.flushObservers();
    expect(reads).toBeGreaterThan(0);
  });

  it('removing the element from the page (or its ancestor) releases it', async () => {
    const s = setup();
    await launched(s);
    const wrapper = s.doc.make([0, 0, 500, 500]);
    const inner = s.doc.make([30, 30, 40, 40], { [ATTR]: '' });
    wrapper.children.push(inner);
    s.doc.attach(wrapper);
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[30, 30, 40, 40]]);
    s.doc.detach(wrapper);
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
  });

  it('an element moved within one task (removed and added again) stays secured', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([4, 4, 8, 8], { [ATTR]: '' });
    s.doc.attach(el);
    s.doc.flushObservers();
    await flushMicrotasks();
    const before = publishes(s.mock).length;
    s.doc.detach(el);
    s.doc.attach(el);
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[4, 4, 8, 8]]);
    expect(publishes(s.mock).length).toBe(before);
  });

  it('an observer callback reads layout only for newly secured elements, with one query per added root', async () => {
    const s = setup();
    await launched(s);
    const root = s.doc.make([0, 0, 1000, 1000]);
    const kids = Array.from({ length: 2000 }, () => s.doc.make());
    const marked = s.doc.make([1, 1, 2, 2], { [ATTR]: '' });
    root.children.push(...kids, marked);
    s.doc.attach(root);
    const q = s.doc.queries;
    s.doc.flushObservers();
    expect(s.doc.queries - q).toBe(1);
    expect(kids.every((k) => k.measured === 0)).toBe(true);
    expect(root.measured).toBe(0);
    expect(marked.measured).toBe(1); // the first measurement of the newly secured element
    // removing the subtree sweeps the tracked element (no layout read for any other node)
    s.doc.detach(root);
    s.doc.flushObservers();
    expect(kids.every((k) => k.measured === 0)).toBe(true);
  });

  it('the observer exists only while a runtime does, and watches the attribute and the tree only', async () => {
    const s = setup();
    expect(s.observers).toHaveLength(0);
    await launched(s);
    expect(s.observers).toHaveLength(1);
    expect(s.observers[0]!.options).toEqual({ subtree: true, childList: true, attributes: true, attributeFilter: [ATTR] });
    await s.bugsee.stop();
    expect(s.observers[0]!.live).toBe(false);
    await launched(s);
    expect(s.observers).toHaveLength(2);
    expect(s.observers[1]!.live).toBe(true);
  });

  it('a mutation after stop() is ignored, even if the observer kept delivering', async () => {
    const s = setup();
    await launched(s);
    await s.bugsee.stop();
    s.observers[0]!.live = true; // a disconnect that did not take effect
    s.mock.calls.length = 0;
    s.doc.attach(s.doc.make([1, 1, 2, 2], { [ATTR]: '' }));
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(s.mock.calls).toHaveLength(0);
  });

  it('an element that already says "false" at launch is not secured', async () => {
    const s = setup();
    s.doc.attach(s.doc.make([1, 1, 2, 2], { [ATTR]: 'false' }));
    s.doc.attach(s.doc.make([3, 3, 4, 4], { [ATTR]: 'False' }));
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([]);
  });

  it('one mutation record that cannot be handled does not drop the rest of the batch, and is reported without the observer being called missing', async () => {
    const s = setup();
    await launched(s);
    const hostile = { get nodeType(): number { throw new Error('secret'); } };
    s.doc.deliver({ type: 'childList', target: s.doc, addedNodes: [hostile as never], removedNodes: [] });
    s.doc.attach(s.doc.make([3, 3, 4, 4], { [ATTR]: '' }));
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[3, 3, 4, 4]]);
    expect(s.lines.filter((l) => l.includes('secure attribute update failed'))).toHaveLength(1);
    expect(s.lines.join('\n')).not.toContain('observer failed');
    expect(s.lines.join('\n')).not.toContain('secret');
  });

  it('elements that carry the attribute are secured again by the next launch', async () => {
    const s = setup();
    s.doc.attach(s.doc.make([1, 1, 2, 2], { [ATTR]: '' }));
    await launched(s);
    await s.bugsee.stop();
    s.mock.calls.length = 0;
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
  });

  it('a failing query in the initial scan is a scan failure, and later mutations are still followed', async () => {
    const s = setup();
    s.doc.querySelectorAll = () => {
      throw new Error('secret');
    };
    await launched(s);
    expect(s.lines.filter((l) => l.includes('secure attribute scan failed'))).toHaveLength(1);
    expect(s.lines.join('\n')).not.toContain('observer failed');
    expect(s.lines.join('\n')).not.toContain('secret');
    s.doc.attach(s.doc.make([5, 5, 6, 6], { [ATTR]: '' }));
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[5, 5, 6, 6]]);
  });

  it('a page with a document but no scheduler says so even when only the attribute is used', async () => {
    const s = setup();
    const mock = new MockBridge();
    const lines: string[] = [];
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', window: win, sink: (l) => lines.push(l), dom: { document: s.doc as never } });
    await bugsee.launch(TOKEN);
    expect(lines.filter((l) => l.includes('secure elements unavailable (no DOM)'))).toHaveLength(1);
  });

  it('an element whose connection state throws once is still tracked (fail closed)', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([1, 1, 2, 2]);
    let reads = 0;
    Object.defineProperty(el, 'isConnected', { get() { if (reads++ === 0) throw new Error('boom'); return true; } });
    s.doc.setAttr(el, ATTR, '');
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
  });

  it('an attribute change on a detached element does not track it', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([1, 1, 2, 2]);
    el.isConnected = false;
    s.doc.setAttr(el, ATTR, '');
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(el.measured).toBe(0);
    expect(s.intervals.size).toBe(0); // nothing is tracked, so the tracker's timer never started
  });

  it('an element on a host that cannot say whether it is connected counts as connected (fail closed)', async () => {
    const s = setup();
    const el = s.doc.make([1, 1, 2, 2], { [ATTR]: '' });
    s.doc.attach(el);
    (el as { isConnected?: boolean }).isConnected = undefined;
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
    // and the sweep after a removal does not drop it either
    s.doc.detach(s.doc.make());
    s.doc.flushObservers();
    s.tick();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
  });

  it('an unreadable attribute is secure (fail closed)', async () => {
    const s = setup();
    const el = s.doc.make([1, 1, 2, 2], { [ATTR]: '' });
    el.getAttribute = () => {
      throw new Error('boom');
    };
    s.doc.attach(el);
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
  });

  it('without a MutationObserver it says so once; the API still works', async () => {
    const s = setup();
    const mock = new MockBridge();
    const lines: string[] = [];
    const dom: SecureDom = { document: s.doc as never, scheduler: { setInterval: () => () => undefined, beforePaint: () => () => undefined } };
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, sink: (l) => lines.push(l), dom });
    bugsee.secure(s.doc.make([1, 1, 2, 2]) as never);
    await bugsee.launch(TOKEN);
    await flushMicrotasks();
    expect(lines.filter((l) => l.includes('secure attribute unavailable'))).toHaveLength(1);
    expect(lastMain(mock)!.rects).toEqual([[1, 1, 2, 2]]);
  });

  it('the API and the attribute are independent owners of one element', async () => {
    const s = setup();
    await launched(s);
    const el = s.doc.make([4, 4, 8, 8], { [ATTR]: '' });
    s.doc.attach(el);
    s.doc.flushObservers();
    const h = s.bugsee.secure(el as never);
    await flushMicrotasks();
    h.release();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[4, 4, 8, 8]]);
    s.doc.setAttr(el, ATTR, null);
    s.doc.flushObservers();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
  });
});

describe('Bugsee.setSecureRectangles()', () => {
  const r = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

  it('publishes CSS-pixel rectangles as [left, top, right, bottom] with replace semantics', async () => {
    const s = setup();
    await launched(s);
    s.bugsee.setSecureRectangles([r(10, 20, 30, 40), r(0.5, 0.25, 1, 1)]);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[0.5, 0.25, 1.5, 1.25], [10, 20, 40, 60]]);
    s.bugsee.setSecureRectangles([r(1, 1, 1, 1)]);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
    s.bugsee.setSecureRectangles([]);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
  });

  it('applies before launch, ahead of the hold release, and survives stop and relaunch until cleared', async () => {
    const s = setup();
    s.bugsee.setSecureRectangles([r(1, 2, 3, 4)]);
    await launched(s);
    const order = s.mock.calls.map((c) => c.method);
    expect(order.indexOf('publishSecureRectangles')).toBeLessThan(order.indexOf('launch'));
    expect(order.indexOf('publishSecureRectangles')).toBeLessThan(order.indexOf('wrapperReady'));
    expect(publishes(s.mock)[0]).toMatchObject({ surface: 'main', rects: [[1, 2, 4, 6]] });
    await s.bugsee.stop();
    s.mock.calls.length = 0;
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 2, 4, 6]]);
    s.bugsee.setSecureRectangles([]);
    await s.bugsee.stop();
    s.mock.calls.length = 0;
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([]);
  });

  it('accepts a DOMRect-shaped object, including getters on a prototype', async () => {
    const s = setup();
    await launched(s);
    class FakeDomRect {
      get x() { return 5; }
      get y() { return 6; }
      get width() { return 7; }
      get height() { return 8; }
    }
    s.bugsee.setSecureRectangles([new FakeDomRect()]);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[5, 6, 12, 14]]);
  });

  it('rejects the whole call when any entry is malformed, and keeps the previous regions', async () => {
    const s = setup();
    await launched(s);
    s.bugsee.setSecureRectangles([r(1, 1, 1, 1)]);
    await flushMicrotasks();
    const bad: unknown[] = [
      null,
      'x',
      [null],
      [r(NaN, 0, 1, 1)],
      [r(0, Infinity, 1, 1)],
      [r(0, 0, -1, 1)],
      [r(0, 0, 1, -1)],
      [{ x: '1', y: 0, width: 1, height: 1 }],
      [{ x: 0, y: 0, width: 1 }],
      [r(1, 1, 1, 1), r(Number.MAX_VALUE, 0, Number.MAX_VALUE, 1)],
    ];
    for (const b of bad) {
      expect(() => s.bugsee.setSecureRectangles(b as never), JSON.stringify(b)).toThrowError(expect.objectContaining({ code: 'bugsee.setSecureRectangles.invalid' }));
    }
    const hostile = new Proxy({}, { get() { throw new Error('secret'); } });
    expect(() => s.bugsee.setSecureRectangles([hostile] as never)).toThrowError(expect.objectContaining({ code: 'bugsee.setSecureRectangles.invalid' }));
    expect(s.lines.join('\n')).not.toContain('secret');
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
  });

  it('keeps no reference to the caller\'s array or objects', async () => {
    const s = setup();
    const list = [r(1, 1, 1, 1)];
    s.bugsee.setSecureRectangles(list);
    list[0] = r(9, 9, 9, 9);
    list.push(r(7, 7, 7, 7));
    await launched(s);
    expect(lastMain(s.mock)!.rects).toEqual([[1, 1, 2, 2]]);
  });

  it('is kept apart from elements: clearing never uncovers an element, releasing an element never clears the rectangles', async () => {
    const s = setup();
    await launched(s);
    const h = s.bugsee.secure(s.doc.make([50, 50, 60, 60]) as never);
    s.bugsee.setSecureRectangles([r(0, 0, 10, 10)]);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[0, 0, 10, 10], [50, 50, 60, 60]]);
    s.bugsee.setSecureRectangles([]);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[50, 50, 60, 60]]);
    s.bugsee.setSecureRectangles([r(0, 0, 10, 10)]);
    h.release();
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([[0, 0, 10, 10]]);
  });

  it('a degenerate rectangle (zero width or height) is accepted and protects nothing', async () => {
    const s = setup();
    await launched(s);
    s.bugsee.setSecureRectangles([r(5, 5, 0, 10)]);
    await flushMicrotasks();
    expect(lastMain(s.mock)!.rects).toEqual([]);
  });
});

describe('createSecure attachments', () => {
  it('attaching again without a detach stops the earlier tracker', async () => {
    const mock = new MockBridge();
    const { SecureRegionRegistry } = await import('../packages/plugin/src/privacy/secure-regions');
    const { createSecure } = await import('../packages/plugin/src/secure');
    const doc = new FakeDoc();
    const timers = new Map<number, boolean>(); // id -> running
    let next = 0;
    const scheduler = { setInterval: () => { const id = next++; timers.set(id, true); return () => void timers.set(id, false); }, beforePaint: () => () => undefined };
    const secure = createSecure({ supported: true, platform: 'android', dom: { document: doc as never, scheduler } });
    const registry = () => new SecureRegionRegistry(mock.bridge as never, { page: () => 1, refreshPage: async () => 1 }, {});
    secure.api.secure(doc.make([1, 1, 2, 2]) as never);
    secure.attach(registry());
    expect([...timers.values()].filter(Boolean).length).toBeGreaterThan(0);
    const before = new Set([...timers].filter(([, on]) => on).map(([id]) => id));
    secure.attach(registry());
    // the first tracker's timer (the first interval created) was cancelled by the second attach
    expect(before.has(0) && timers.get(0) === false).toBe(true);
  });

  it('a stale attachment\'s detach does not tear down the newer one', async () => {
    const mock = new MockBridge();
    const { SecureRegionRegistry } = await import('../packages/plugin/src/privacy/secure-regions');
    const { createSecure } = await import('../packages/plugin/src/secure');
    const doc = new FakeDoc();
    const scheduler = { setInterval: () => () => undefined, beforePaint: () => () => undefined };
    const secure = createSecure({ supported: true, platform: 'android', dom: { document: doc as never, scheduler } });
    const registry = () => new SecureRegionRegistry(mock.bridge as never, { page: () => 1, refreshPage: async () => 1 }, {});
    secure.api.secure(doc.make([1, 1, 2, 2]) as never);
    const detachA = secure.attach(registry());
    const second = registry();
    secure.attach(second);
    mock.calls.length = 0;
    detachA(); // already replaced: must be a no-op
    secure.api.setSecureRectangles([{ x: 5, y: 5, width: 1, height: 1 }]);
    await flushMicrotasks();
    const sent = mock.named('publishSecureRectangles').map((c) => JSON.parse((c.args as { json: string }).json));
    expect(sent.at(-1)).toMatchObject({ surface: 'main', rects: [[1, 1, 2, 2], [5, 5, 6, 6]] });
  });
});

describe('secureBoxes for a view-hierarchy request is bounded', () => {
  const make = async () => {
    const { createSecure } = await import('../packages/plugin/src/secure');
    const doc = new FakeDoc();
    const scheduler = { setInterval: () => () => undefined, beforePaint: () => () => undefined };
    return { doc, secure: createSecure({ supported: true, platform: 'android', dom: { document: doc as never, scheduler } }) };
  };

  it('a display: contents element with a few children is measured', async () => {
    const { doc, secure } = await make();
    const el = doc.make();
    el.display = 'contents';
    for (let i = 0; i < 5; i++) el.children.push(doc.make([i, 0, i + 1, 10]));
    expect(secure.secureBoxes(el as never)).toHaveLength(5);
  });

  it('one with far more children than the budget gives null instead of reading them all', async () => {
    const { doc, secure } = await make();
    const el = doc.make();
    el.display = 'contents';
    const kids: FakeEl[] = [];
    for (let i = 0; i < 20_000; i++) kids.push(doc.make([0, i, 10, i + 1]));
    el.children = kids;
    expect(secure.secureBoxes(el as never)).toBeNull();
    expect(kids.reduce((n, k) => n + k.measured, 0)).toBeLessThan(5000); // it stopped early
  });
});
