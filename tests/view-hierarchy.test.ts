// The view hierarchy of the web UI (contract A41): `captureViewHierarchy()` and the answer to the SDK's `vh` request, through the facade.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { createViewHierarchyHandler } from '../packages/plugin/src/view-hierarchy';
import type { BugseeDeps } from '../packages/plugin/src/bugsee';
import { ROOT_CLASS_NAME, SECURE_CLASS_NAME, VT_MAX_NODES } from '../packages/plugin/src/privacy/view-tree';
import type { ViewTreeNode } from '../packages/plugin/src/privacy/view-tree';
import { FakeElement, box, wide } from '../packages/plugin/test/privacy/fake-dom';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';
const placement = { originX: 0, originY: 120, unit: 1, density: 2, tolerance: 0.005, decimals: 0 };
const page = { devicePixelRatio: 2, visualViewport: { scale: 1 }, innerWidth: 400, innerHeight: 800 };

// The walk's clock is frozen for the whole file, so a stalled CI runner can never end a walk early and change what is asserted.
const NOW = 1_700_000_000_000;
beforeEach(() => {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  vi.spyOn(Date, 'now').mockReturnValue(NOW); // the deadline arithmetic runs on a fixed clock too
});
afterEach(() => {
  vi.restoreAllMocks();
});

const all = (n: ViewTreeNode): ViewTreeNode[] => [n, ...(n.subitems ?? []).flatMap(all)];

function pageOf(root: FakeElement): NonNullable<BugseeDeps['dom']> {
  return { document: { documentElement: root, nodeType: 9, defaultView: { getComputedStyle: () => ({ display: 'block' }) } } as never };
}

async function launched(opts: { root?: FakeElement; platform?: string; window?: BugseeDeps['window']; sink?: (l: string) => void } = {}) {
  const mock = new MockBridge();
  const root = opts.root ?? new FakeElement('html', box(0, 0, 400, 800)).add(new FakeElement('body', box(0, 0, 400, 800)));
  const bugsee = createBugsee({
    bridge: mock.bridge,
    platform: opts.platform ?? 'android',
    ...(opts.sink ? { sink: opts.sink } : {}),
    window: opts.window ?? page,
    dom: pageOf(root),
    ready: () => Promise.resolve(),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
  });
  await bugsee.launch(TOKEN);
  mock.emitLifecycle({ name: 'Launching', data: null });
  mock.emitLifecycle({ name: 'Launched', data: null });
  await flushMicrotasks();
  return { mock, bugsee, root };
}

const replies = (m: MockBridge) => m.named('dataReply').map((c) => c.args as { id: string; hasPayload: boolean; payload: string });
let askSeq = 0;
const ask = async (m: MockBridge, extra: Record<string, unknown> = placement) => {
  const id = `ask${++askSeq}`;
  m.emitDataRequest({ id, type: 'vh', emittedAt: NOW, ...extra });
  await flushMicrotasks();
  const own = replies(m).filter((r) => r.id === id); // never an earlier request's reply
  expect(own).toHaveLength(1);
  return own[0]!;
};

describe('Bugsee.captureViewHierarchy', () => {
  it('asks native for a pass once launched', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.captureViewHierarchy();
    expect(mock.named('captureViewHierarchy').map((c) => c.args)).toEqual([{}]);
  });

  it('resolves and does nothing before launch and after stop, with one diagnostic each', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', sink: (l) => lines.push(l), window: page, ready: () => Promise.resolve(), eventTarget: { addEventListener() {}, removeEventListener() {} } });
    await bugsee.captureViewHierarchy();
    expect(mock.named('captureViewHierarchy')).toHaveLength(0);
    expect(lines).toEqual(['bugsee: captureViewHierarchy skipped: not launched']);
    await bugsee.launch(TOKEN);
    await bugsee.captureViewHierarchy();
    expect(mock.named('captureViewHierarchy')).toHaveLength(1);
    await bugsee.stop();
    lines.length = 0;
    await bugsee.captureViewHierarchy();
    expect(mock.named('captureViewHierarchy')).toHaveLength(1);
    expect(lines).toEqual(['bugsee: captureViewHierarchy skipped: not launched']);
  });

  it('is not answered while the app has a blackout on (through the facade)', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.startBlackout();
    expect((await ask(mock)).hasPayload).toBe(false);
    await bugsee.endBlackout();
    expect((await ask(mock)).hasPayload).toBe(true);
  });

  it('is not answered while a blackout start is still in flight (asked for, not yet confirmed)', async () => {
    const { mock, bugsee } = await launched();
    let release!: () => void;
    (mock.bridge as { startBlackout: unknown }).startBlackout = () => new Promise<void>((resolve) => { release = resolve; });
    const pending = bugsee.startBlackout();
    expect((await ask(mock)).hasPayload).toBe(false);
    release();
    await pending;
    expect((await ask(mock)).hasPayload).toBe(false);
  });

  it('is not answered while native reports a blackout the app never asked for (a read before any start or end call)', async () => {
    const { mock, bugsee } = await launched();
    mock.blackoutAnswer = true;
    expect(await bugsee.isBlackout()).toBe(true);
    expect((await ask(mock)).hasPayload).toBe(false);
    mock.blackoutAnswer = false;
    expect(await bugsee.isBlackout()).toBe(false);
    expect((await ask(mock)).hasPayload).toBe(true);
  });

  it('a blackout read after a stop is honoured, one that started before the stop is not', async () => {
    const { mock, bugsee } = await launched();
    // started before the stop, answers after it: stale
    let release!: (v: { blackout: boolean }) => void;
    const real = mock.bridge.isBlackout;
    (mock.bridge as { isBlackout: unknown }).isBlackout = () => new Promise((resolve) => { release = resolve as never; });
    const stale = bugsee.isBlackout();
    await bugsee.stop();
    release({ blackout: true });
    await stale;
    (mock.bridge as { isBlackout: unknown }).isBlackout = real;
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    expect((await ask(mock)).hasPayload).toBe(true); // the stale answer was not adopted
    // started after the stop: fresh
    await bugsee.stop();
    mock.blackoutAnswer = true;
    expect(await bugsee.isBlackout()).toBe(true);
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    expect((await ask(mock)).hasPayload).toBe(false);
  });

  it('a blackout read made while a stop is running waits for it and is honoured', async () => {
    const { mock, bugsee } = await launched();
    let releaseStop!: () => void;
    const realStop = mock.bridge.stop;
    (mock.bridge as { stop: unknown }).stop = () => new Promise<void>((resolve) => { releaseStop = () => resolve(); }).then(() => realStop({}));
    const stopping = bugsee.stop();
    await flushMicrotasks();
    mock.blackoutAnswer = true;
    const read = bugsee.isBlackout();
    await flushMicrotasks();
    releaseStop();
    await stopping;
    expect(await read).toBe(true);
    (mock.bridge as { stop: unknown }).stop = realStop;
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    expect((await ask(mock)).hasPayload).toBe(false);
  });

  it('is answered again after a stop and a new launch (the handler follows each runtime)', async () => {
    const { mock, bugsee } = await launched();
    expect((await ask(mock)).hasPayload).toBe(true);
    await bugsee.stop();
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    const again = await ask(mock);
    expect(again.hasPayload).toBe(true);
    expect(JSON.parse(again.payload)).toMatchObject({ class_name: ROOT_CLASS_NAME });
  });

  it('with no window or document injected, reads the host globals (what a real web view gives)', async () => {
    const hidden = new FakeElement('section', box(0, 0, 0, 0)).add(new FakeElement('p', box(0, 0, 50, 50)));
    const shown = new FakeElement('main', box(0, 0, 100, 100));
    const root = new FakeElement('html', box(0, 0, 400, 800)).add(hidden, shown);
    vi.stubGlobal('devicePixelRatio', 2);
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 800);
    vi.stubGlobal('visualViewport', { scale: 1 });
    vi.stubGlobal('document', { documentElement: root, nodeType: 9 });
    vi.stubGlobal('getComputedStyle', (e: unknown) => ({ display: e === hidden ? 'none' : 'block' }));
    try {
      const mock = new MockBridge();
      const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', ready: () => Promise.resolve(), eventTarget: { addEventListener() {}, removeEventListener() {} } });
      await bugsee.launch(TOKEN);
      mock.emitLifecycle({ name: 'Launching', data: null });
      mock.emitLifecycle({ name: 'Launched', data: null });
      await flushMicrotasks();
      const reply = await ask(mock);
      expect(all(JSON.parse(reply.payload) as ViewTreeNode).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'html', 'main']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('on the web it resolves and does nothing, with one diagnostic', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'web', sink: (l) => lines.push(l) });
    await bugsee.captureViewHierarchy();
    await bugsee.captureViewHierarchy();
    expect(mock.calls).toEqual([]);
    expect(lines).toEqual(['bugsee: captureViewHierarchy unsupported on this platform', 'bugsee: captureViewHierarchy unsupported on this platform']);
  });

  it('rejects with a code only, whatever native says', async () => {
    const lines: string[] = [];
    const { mock, bugsee } = await launched({ sink: (l) => lines.push(l) });
    mock.rejects['captureViewHierarchy'] = { code: 'bugsee.captureViewHierarchy.failed', message: '/private/path SECRET' };
    await expect(bugsee.captureViewHierarchy()).rejects.toMatchObject({ code: 'bugsee.captureViewHierarchy.failed', message: 'bugsee.captureViewHierarchy.failed' });
    mock.rejects['captureViewHierarchy'] = new Error('SECRET');
    await expect(bugsee.captureViewHierarchy()).rejects.toMatchObject({ code: 'bugsee.captureViewHierarchy.failed' });
    mock.rejects['captureViewHierarchy'] = { code: 'bugsee.other.failed' };
    await expect(bugsee.captureViewHierarchy()).rejects.toMatchObject({ code: 'bugsee.other.failed' }); // a well formed code is passed on as the bridge gave it
    expect(lines.join('\n')).not.toMatch(/SECRET|private/);
  });
});

describe('the vh request', () => {
  it('is answered with the DOM tree as JSON text, boxes placed at the web view', async () => {
    const button = new FakeElement('button', box(10, 20, 110, 60), { 'data-testid': 'pay', type: 'submit' });
    const root = new FakeElement('html', box(0, 0, 400, 800)).add(new FakeElement('body', box(0, 0, 400, 800)).add(button));
    const { mock } = await launched({ root });
    const reply = await ask(mock);
    expect(reply.hasPayload).toBe(true);
    const tree = JSON.parse(reply.payload) as ViewTreeNode;
    expect(tree).toMatchObject({ id: '0', class_name: ROOT_CLASS_NAME, bounds: [0, 120, 800, 1600], options: { kind: 'root' } });
    const nodes = all(tree);
    expect(nodes.map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'html', 'body', 'button']);
    expect(nodes[3]).toEqual({ id: '3', class_name: 'button', bounds: [20, 160, 200, 80], options: { kind: 'element', tag: 'pay', input_type: 'submit' } });
  });

  it('uses the platform unit native sent: iOS points with two digits', async () => {
    const { mock } = await launched({ platform: 'ios', window: { ...page, devicePixelRatio: 3 } });
    const reply = await ask(mock, { originX: 0, originY: 59, unit: 1 / 3, density: 3, tolerance: 0.05, decimals: 2 });
    const tree = JSON.parse(reply.payload) as ViewTreeNode;
    expect(tree.bounds).toEqual([0, 59, 400, 800]);
  });

  it('collapses an element with data-bugsee-secure or secured by Bugsee.secure() into one opaque node, and says nothing of what it holds', async () => {
    const declared = new FakeElement('section', box(0, 100, 400, 200), { 'data-bugsee-secure': '', id: 'declared-card' }).add(new FakeElement('input', box(0, 100, 400, 140), { id: 'declared-pan' }));
    const imperative = new FakeElement('div', box(0, 300, 400, 400), { id: 'imperative-card' }).add(new FakeElement('span', box(0, 300, 10, 310), { id: 'imperative-inner' }));
    const disabled = new FakeElement('div', box(0, 500, 400, 560), { 'data-bugsee-secure': 'false', id: 'not-secure' });
    const body = new FakeElement('body', box(0, 0, 400, 800)).add(declared, imperative, disabled);
    FakeElement.forbiddenReads = [];
    FakeElement.attributeReads = [];
    const { mock, bugsee } = await launched({ root: new FakeElement('html', box(0, 0, 400, 800)).add(body) });
    const handle = bugsee.secure(imperative as never);
    const text = (await ask(mock)).payload;
    expect(text).not.toMatch(/declared-|imperative-|input|section/);
    const nodes = all(JSON.parse(text) as ViewTreeNode);
    expect(nodes.map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'html', 'body', SECURE_CLASS_NAME, SECURE_CLASS_NAME, 'div']);
    expect(nodes[3]!.bounds).toEqual([0, 320, 800, 200]);
    expect(nodes[5]!.options).toMatchObject({ native_id: 'not-secure' });
    // The real secure test and measurement ran: nothing outside the allow-list was read for any element, secure or not.
    expect(FakeElement.forbiddenReads).toEqual([]);
    for (const name of FakeElement.attributeReads) expect(['id', 'data-testid', 'role', 'type', 'data-bugsee-secure'], name).toContain(name);
    expect(FakeElement.attributeReads).toContain('data-bugsee-secure');
    handle.release();
    const after = all(JSON.parse((await ask(mock)).payload) as ViewTreeNode).map((n) => n.options?.native_id);
    expect(after).toContain('imperative-card');
    expect(after).not.toContain('declared-card');
  });

  it('two handles on one element keep it secure until both are released, and a handle released twice counts once', async () => {
    const el = new FakeElement('div', box(0, 0, 100, 100), { id: 'twice' });
    const { mock, bugsee } = await launched({ root: new FakeElement('html', box(0, 0, 400, 800)).add(el) });
    const a = bugsee.secure(el as never);
    const b = bugsee.secure(el as never);
    a.release();
    a.release();
    expect((await ask(mock)).payload).not.toContain('twice');
    b.release();
    expect((await ask(mock)).payload).toContain('twice');
  });

  describe('answers no payload (and names why in one diagnostic) when it cannot place boxes safely', () => {
    const cases: Array<[string, Record<string, unknown>, BugseeDeps['window'] | undefined, string]> = [
      ['native sent no placement', {}, undefined, 'vh skipped: no placement'],
      ['the page is pinch zoomed', placement, { ...page, visualViewport: { scale: 1.5 } }, 'vh skipped: page scale'],
      ['devicePixelRatio is not a number', placement, { ...page, devicePixelRatio: undefined }, 'vh skipped: page scale'],
      ['devicePixelRatio is zero', placement, { ...page, devicePixelRatio: 0 }, 'vh skipped: page scale'],
      ['the ratio is off the sampled density by more than the tolerance', placement, { ...page, devicePixelRatio: 2.02 }, 'vh skipped: density mismatch'],
    ];
    it.each(cases)('%s', async (_name, extra, window, line) => {
      const lines: string[] = [];
      const { mock } = await launched({ sink: (l) => lines.push(l), ...(window ? { window } : {}) });
      mock.emitDataRequest({ id: 'r1', type: 'vh', emittedAt: NOW, ...extra });
      await flushMicrotasks();
      expect(replies(mock)).toEqual([{ id: 'r1', hasPayload: false, payload: '' }]);
      expect(lines.filter((l) => l.includes('vh'))).toEqual([`bugsee: ${line}`]);
    });

    it('does not enter an element the window says is display: none (default hidden test)', async () => {
      const hiddenKid = new FakeElement('p', box(0, 0, 50, 50));
      const hidden = new FakeElement('section', box(0, 0, 0, 0)).add(hiddenKid);
      const shown = new FakeElement('main', box(0, 0, 100, 100));
      const body = new FakeElement('body', box(0, 0, 400, 800)).add(hidden, shown);
      const root = new FakeElement('html', box(0, 0, 400, 800)).add(body);
      const win = { ...page, getComputedStyle: (e: unknown) => ({ display: e === hidden ? 'none' : 'block' }) };
      const { mock } = await launched({ root, window: win as never });
      const reply = await ask(mock);
      const tree = JSON.parse(reply.payload) as ViewTreeNode;
      expect(all(tree).map((n) => n.class_name)).toEqual(['WebView', 'html', 'body', 'main']);
      expect(hiddenKid.rects).toBe(0);
    });

    it('says each reason once, however often the SDK asks', async () => {
      const lines: string[] = [];
      const { mock } = await launched({ sink: (l) => lines.push(l), window: { ...page, devicePixelRatio: 2.5 } });
      for (let i = 0; i < 5; i++) await ask(mock);
      expect(replies(mock).every((r) => !r.hasPayload)).toBe(true);
      expect(lines.filter((l) => l.includes('density mismatch'))).toHaveLength(1);
    });

    it('the tolerance is native\'s: a ratio inside it is placed', async () => {
      const { mock } = await launched({ window: { ...page, devicePixelRatio: 2.005 } });
      expect((await ask(mock, { ...placement, tolerance: 0.01 })).hasPayload).toBe(true);
    });

    it('there is no document', async () => {
      const lines: string[] = [];
      const mock = new MockBridge();
      const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', sink: (l) => lines.push(l), window: page, dom: {}, ready: () => Promise.resolve(), eventTarget: { addEventListener() {}, removeEventListener() {} } });
      await bugsee.launch(TOKEN);
      await flushMicrotasks();
      const reply = await ask(mock);
      expect(reply.hasPayload).toBe(false);
      expect(lines).toContain('bugsee: vh skipped: no document');
      expect(lines.filter((l) => l.includes('no document'))).toHaveLength(1);
    });

    it('little time is left of the deadline', async () => {
      const lines: string[] = [];
      const { mock } = await launched({ sink: (l) => lines.push(l) });
      mock.emitDataRequest({ id: 'late', type: 'vh', emittedAt: NOW - 350, ...placement });
      await flushMicrotasks();
      expect(replies(mock)).toEqual([{ id: 'late', hasPayload: false, payload: '' }]);
      expect(lines).toContain('bugsee: vh skipped: no time');
    });
  });

  it('is not answered after stop', async () => {
    const { mock, bugsee } = await launched();
    expect((await ask(mock)).hasPayload).toBe(true);
    await bugsee.stop();
    mock.emitDataRequest({ id: 'after', type: 'vh', ...placement });
    await flushMicrotasks();
    expect(replies(mock).filter((r) => r.id === 'after')).toEqual([]); // the listener is gone with the runtime
  });

  describe('the handler itself', () => {
    const request = (remainingMs: number) => ({ id: 'h', type: 'vh', remainingMs, placement: { ...placement } });
    const handlerOver = (root: FakeElement, extra: Record<string, unknown> = {}) => {
      let clock = 0;
      const handler = createViewHierarchyHandler({
        root: () => root,
        window: () => page,
        isSecure: () => false,
        secureBoxes: () => null,
        now: () => (clock += 1), // every read is one millisecond
        ...extra,
      });
      return handler;
    };
    const many = () => {
      const root = new FakeElement('html', box(0, 0, 400, 800));
      for (let i = 0; i < 300; i++) root.add(new FakeElement('p', box(0, 0, 10, 10)));
      return root;
    };
    const count = (payload: string | undefined): number => all(JSON.parse(payload!) as ViewTreeNode).length;

    it('walks for the time the deadline leaves, less the margin, and no more than the walk budget', async () => {
      const short = count(await handlerOver(many())(request(100))); // 40 ms of walk
      const long = count(await handlerOver(many())(request(400))); // the 100 ms cap
      const shorter = count(await handlerOver(many())(request(101))); // one more millisecond of deadline, one more element
      expect([short, shorter, long]).toEqual([short, short + 1, long]);
      expect(short).toBe(41); // the synthetic root, html and 39 paragraphs: 40 ms of walk at 1 ms per clock read
      expect(long).toBe(101); // the 100 ms walk cap, not the 340 ms the deadline would leave
    });

    it('answers no payload while a blackout is on or asked for', () => {
      const lines: string[] = [];
      let blackout = true;
      const handler = createViewHierarchyHandler({
        root: () => new FakeElement('html', box(0, 0, 400, 800)),
        window: () => page,
        isSecure: () => false,
        secureBoxes: () => null,
        isBlackout: () => blackout,
        sink: (l) => lines.push(l),
      });
      expect(handler(request(400))).toBeUndefined();
      expect(lines).toEqual(['bugsee: vh skipped: blackout']);
      blackout = false;
      expect(handler(request(400))).toBeTypeOf('string');
    });

    it('a window whose getters throw costs the answer, with the handler\'s own diagnostic', () => {
      const lines: string[] = [];
      const hostile = new Proxy({}, { get: () => { throw new Error('SECRET'); } });
      const handler = createViewHierarchyHandler({
        root: () => new FakeElement('html', box(0, 0, 400, 800)),
        window: () => hostile as never,
        isSecure: () => false,
        secureBoxes: () => null,
        sink: (l) => lines.push(l),
      });
      expect(handler(request(400))).toBeUndefined();
      const lateThrow = createViewHierarchyHandler({
        root: () => new FakeElement('html', box(0, 0, 400, 800)),
        window: () => ({ ...page, get innerWidth(): number { throw new Error('SECRET'); } }),
        isSecure: () => false,
        secureBoxes: () => null,
        sink: (l) => lines.push(l),
      });
      expect(lateThrow(request(400))).toBeUndefined();
      expect(lines.join('\n')).not.toContain('SECRET');
      expect(lines).toContain('bugsee: vh failed');
    });

    it('reads only the display of the computed style, and only for an element with no box', async () => {
      const reads: string[] = [];
      const style = new Proxy({}, { get: (_t, k) => (reads.push(String(k)), 'block') });
      const root = new FakeElement('html', box(0, 0, 400, 800)).add(new FakeElement('div', box(0, 0, 0, 0)).add(new FakeElement('p', box(0, 0, 10, 10))));
      const handler = createViewHierarchyHandler({
        root: () => root,
        window: () => ({ ...page, getComputedStyle: () => style }) as never,
        isSecure: () => false,
        secureBoxes: () => null,
        now: () => 0,
      });
      await handler(request(400));
      expect(reads).toEqual(['display']);
    });
  });

  it('a DOM whose reads throw costs the element its tag name, never the answer or the app', async () => {
    const lines: string[] = [];
    const root = new FakeElement('html', box(0, 0, 400, 800));
    Object.defineProperty(root, 'localName', { get() { throw new Error('SECRET'); } });
    const { mock } = await launched({ root, sink: (l) => lines.push(l) });
    const reply = await ask(mock);
    const tree = JSON.parse(reply.payload) as ViewTreeNode;
    expect(tree).toMatchObject({ class_name: ROOT_CLASS_NAME });
    expect(tree.subitems![0]).toMatchObject({ class_name: 'element' }); // the tag name could not be read: the generic name goes out
    expect(lines.join('\n')).not.toContain('SECRET');
  });
});

describe('the root box on a page that overflows horizontally (#160)', () => {
  // The Android case: the layout viewport is 1171 x 2415 CSS px on a 360 x 743 screen; the screen-sized values are visualViewport and clientWidth.
  const request = { id: 'o', type: 'vh', remainingMs: 400, placement: { ...placement, originY: 0, density: 1, unit: 1 } };
  const rootOf = (mode: string, client?: [number, number]) => {
    const root = new FakeElement('html', box(0, 0, 360, 743)).add(new FakeElement('main', box(0, 0, 360, 100)), new FakeElement('pre', box(0, 800, 1100, 900)));
    Object.assign(root, { ownerDocument: { compatMode: mode }, ...(client ? { clientWidth: client[0], clientHeight: client[1] } : {}) });
    return root;
  };
  const run = (root: FakeElement, win: Record<string, unknown>) => {
    const handler = createViewHierarchyHandler({ root: () => root, window: () => ({ devicePixelRatio: 1, ...win }) as never, isSecure: () => false, secureBoxes: () => null });
    return JSON.parse(handler(request)!) as ViewTreeNode;
  };
  const wideWindow = { visualViewport: { scale: 1, width: 360, height: 743 }, innerWidth: 1171, innerHeight: 743 };

  it('clips the root box to the visual viewport, not the layout viewport', () => {
    const tree = run(rootOf('CSS1Compat'), wideWindow);
    expect(tree.bounds).toEqual([0, 0, 360, 743]);
  });

  it('uses the root element\'s client size in standards mode, when there is no visual viewport', () => {
    expect(run(rootOf('CSS1Compat', [360, 743]), { innerWidth: 1171, innerHeight: 2415 }).bounds).toEqual([0, 0, 360, 743]);
  });

  it('ignores the root element\'s client size in quirks mode (it is the element\'s own size there)', () => {
    expect(run(rootOf('BackCompat', [360, 50]), { innerWidth: 400, innerHeight: 800 }).bounds).toEqual([0, 0, 400, 800]);
  });

  it('culls what lies right of the screen, which the wide layout viewport kept', () => {
    const wideBox = new FakeElement('aside', box(500, 10, 900, 60));
    const root = rootOf('CSS1Compat').add(wideBox);
    const clipped = all(run(root, wideWindow)).map((n) => n.class_name);
    expect(clipped).not.toContain('aside');
    expect(all(run(root, { innerWidth: 1171, innerHeight: 2415 })).map((n) => n.class_name)).toContain('aside');
  });

  it('keeps what is on screen when the visual viewport has been panned (the cull reaches the screen\'s far edge, never starts at the offset)', () => {
    const root = rootOf('CSS1Compat').add(new FakeElement('aside', box(700, 10, 900, 60)), new FakeElement('footer', box(1000, 10, 1100, 60)));
    const panned = { visualViewport: { scale: 1, width: 360, height: 743, offsetLeft: 600, offsetTop: 0 }, innerWidth: 1171, innerHeight: 743 };
    const names = all(run(root, panned)).map((n) => n.class_name);
    expect(names).toContain('aside'); // x 700 to 900 is on screen once panned by 600
    expect(names).toContain('main'); // not dropped: nothing is moved by the pan
    expect(names).not.toContain('footer'); // beyond the screen's far edge (960)
    expect(run(root, panned).bounds).toEqual([0, 0, 360, 743]);
  });

  it('keeps what is on screen when the visual viewport has been panned down (offsetTop widens the cull to the far bottom edge)', () => {
    const root = rootOf('CSS1Compat').add(new FakeElement('aside', box(10, 900, 100, 1000)), new FakeElement('footer', box(10, 1600, 100, 1700)));
    const panned = { visualViewport: { scale: 1, width: 360, height: 743, offsetLeft: 0, offsetTop: 500 }, innerWidth: 360, innerHeight: 743 };
    const names = all(run(root, panned)).map((n) => n.class_name);
    expect(names).toContain('aside'); // top 900 is below 743 but on screen once panned by 500
    expect(names).not.toContain('footer'); // beyond 500 + 743
  });

  it('does not take the height from the visual viewport (an open keyboard shrinks it, the page area does not change)', () => {
    const win = { visualViewport: { scale: 1, width: 400, height: 460 }, innerWidth: 400, innerHeight: 800 };
    const root = rootOf('CSS1Compat').add(new FakeElement('nav', box(0, 600, 100, 700)));
    expect(run(root, win).bounds).toEqual([0, 0, 400, 800]);
    expect(all(run(root, win)).map((n) => n.class_name)).toContain('nav');
  });

  it('the whole Android case together: layout 1171 x 2415, screen 360 x 743, every source present', () => {
    const win = { visualViewport: { scale: 1, width: 360, height: 743, offsetLeft: 0, offsetTop: 0 }, innerWidth: 1171, innerHeight: 2415 };
    expect(run(rootOf('CSS1Compat', [360, 743]), win).bounds).toEqual([0, 0, 360, 743]);
  });

  it('keeps a page that fits as it was (all sources agree)', () => {
    expect(run(rootOf('CSS1Compat', [400, 800]), { visualViewport: { scale: 1, width: 400, height: 800 }, innerWidth: 400, innerHeight: 800 }).bounds).toEqual([0, 0, 400, 800]);
  });

  it('skips a source that is not a positive finite number', () => {
    const win = { visualViewport: { scale: 1, width: 0, height: Number.NaN }, innerWidth: 400, innerHeight: 800 };
    expect(run(rootOf('CSS1Compat', [Number.NaN, -5]), win).bounds).toEqual([0, 0, 400, 800]);
  });

  it('leaves the root box out when no source gives a size', () => {
    expect(run(rootOf('CSS1Compat'), {}).bounds).toBeUndefined();
  });
});

describe('cost on a large page (a synthetic DOM; the node, depth and visit caps bound the work, the wall time is measured by hand and recorded in the PR)', () => {
  it('a page of 2000 on-screen elements is answered whole, up to the node cap', async () => {
    const root = wide(13, 4); // 1 + 13 + 169 + 2197 elements, all on screen
    const { mock } = await launched({ root });
    mock.emitDataRequest({ id: 'big', type: 'vh', emittedAt: NOW, ...placement });
    await flushMicrotasks();
    const reply = replies(mock).find((r) => r.id === 'big')!;
    const tree = JSON.parse(reply.payload) as ViewTreeNode;
    expect(all(tree)).toHaveLength(VT_MAX_NODES);
    expect(tree.truncated).toBe(true);
    expect(reply.payload.length).toBeLessThan(600_000);
  });

  it('a page of 20000 elements, almost all off screen, stops at the visit cap (not the clock)', async () => {
    const list = new FakeElement('ul', box(0, 0, 400, 800));
    for (let i = 0; i < 20_000; i++) list.add(new FakeElement('li', box(0, 1000 + i, 400, 1010 + i)));
    const { mock } = await launched({ root: new FakeElement('html', box(0, 0, 400, 800)).add(list) });
    mock.emitDataRequest({ id: 'huge', type: 'vh', emittedAt: NOW, ...placement });
    await flushMicrotasks();
    const reply = replies(mock).find((r) => r.id === 'huge')!;
    expect(reply.hasPayload).toBe(true);
    const tree = JSON.parse(reply.payload) as ViewTreeNode;
    expect(tree.truncated).toBe(true);
    expect(list.children.filter((c) => c.rects > 0).length).toBe(VT_MAX_NODES * 8 - 2); // the visit cap: html and ul took two of the 16000 visits
  });

  it('a very deep page does not overflow the stack', async () => {
    let cur = new FakeElement('html', box(0, 0, 400, 800));
    const root = cur;
    for (let i = 0; i < 20_000; i++) {
      const next = new FakeElement('div', box(0, 0, 400, 800));
      cur.add(next);
      cur = next;
    }
    const { mock } = await launched({ root });
    const reply = await ask(mock);
    expect(reply.hasPayload).toBe(true);
    expect(JSON.parse(reply.payload)).toMatchObject({ truncated: true });
  });
});
