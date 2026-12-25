// Automatic navigation breadcrumbs (contract A47): the History wrapper on its own, then the facade switch.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_URL_LENGTH, createNavigationCapture, describeLocation } from '../packages/plugin/src/navigation-capture';
import type { NavigationEnv, NavigationRecord } from '../packages/plugin/src/navigation-capture';
import { NAVIGATION_MAX_OUTSTANDING, createBugsee } from '../packages/plugin/src/bugsee';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';

interface FakeHost {
  env: NavigationEnv;
  loc: { pathname: string; search: string; hash: string };
  originals: { pushState: (...a: unknown[]) => unknown; replaceState: (...a: unknown[]) => unknown };
  history: { pushState: (...a: unknown[]) => unknown; replaceState: (...a: unknown[]) => unknown };
  calls: unknown[][];
  fire(type: 'popstate' | 'hashchange'): void;
  listeners(type: string): number;
}

/** A history whose methods set `location` from their third argument (`/p?q=1#h`), as the browser does. */
function fakeHost(start = '/home'): FakeHost {
  const loc = { pathname: '/home', search: '', hash: '' };
  const set = (url: string): void => {
    const u = new URL(url, 'https://app.example');
    loc.pathname = u.pathname;
    loc.search = u.search;
    loc.hash = u.hash;
  };
  set(start);
  const calls: unknown[][] = [];
  const history = {
    pushState(...args: unknown[]) {
      calls.push(['push', ...args]);
      if (args[2] === 'throw') throw new Error('SecurityError');
      if (typeof args[2] === 'string') set(args[2]);
      return 'pushed';
    },
    replaceState(...args: unknown[]) {
      calls.push(['replace', ...args]);
      if (typeof args[2] === 'string') set(args[2]);
      return undefined;
    },
  };
  const originals = { pushState: history.pushState, replaceState: history.replaceState };
  const registry = new Map<string, Set<() => void>>();
  const target = {
    addEventListener(type: string, fn: () => void) {
      if (!registry.has(type)) registry.set(type, new Set());
      registry.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      registry.get(type)?.delete(fn);
    },
  };
  return {
    env: { history, location: loc, target },
    loc,
    originals,
    history,
    calls,
    fire: (type) => registry.get(type)?.forEach((fn) => fn()),
    listeners: (type) => registry.get(type)?.size ?? 0,
  };
}

function capture(host: FakeHost, options = {}, admit?: () => boolean) {
  const records: NavigationRecord[] = [];
  const restore = createNavigationCapture(() => host.env).install(options, (r) => records.push(r), admit);
  return { records, restore };
}

describe('describeLocation', () => {
  it('is the path only by default, and adds the query and the fragment only when asked', () => {
    const loc = { pathname: '/a/b', search: '?token=1', hash: '#/x' };
    expect(describeLocation(loc)).toBe('/a/b');
    expect(describeLocation(loc, { includeQuery: true })).toBe('/a/b?token=1');
    expect(describeLocation(loc, { includeFragment: true })).toBe('/a/b#/x');
    expect(describeLocation(loc, { includeQuery: true, includeFragment: true })).toBe('/a/b?token=1#/x');
    const hashRoute = { pathname: '/', search: '', hash: '#/reset?token=abc' };
    expect(describeLocation(hashRoute, { includeFragment: true })).toBe('/#/reset');
    expect(describeLocation(hashRoute, { includeFragment: true, includeQuery: true })).toBe('/#/reset?token=abc');
  });
  it('is undefined for an unreadable location and cuts a long address without splitting a surrogate pair', () => {
    expect(describeLocation(undefined)).toBeUndefined();
    expect(describeLocation({ pathname: 5 })).toBeUndefined();
    expect(describeLocation({ get pathname(): string { throw new Error('x'); } })).toBeUndefined();
    expect(describeLocation({ pathname: '/' + 'a'.repeat(2000) })!.length).toBe(MAX_URL_LENGTH);
    const emoji = '/' + 'a'.repeat(MAX_URL_LENGTH - 2) + '\u{1F600}';
    const cut = describeLocation({ pathname: emoji })!;
    expect(cut.length).toBe(MAX_URL_LENGTH - 1);
    expect(cut.endsWith('a')).toBe(true);
  });
});

describe('navigation capture (History wrapper)', () => {
  it('records pushState and replaceState after the original ran, with the original result and arguments untouched', () => {
    const host = fakeHost();
    const { records } = capture(host);
    expect(host.history.pushState({ s: 1 }, '', '/list')).toBe('pushed');
    host.history.replaceState(null, '', '/detail');
    expect(host.calls).toEqual([['push', { s: 1 }, '', '/list'], ['replace', null, '', '/detail']]);
    expect(records).toEqual([
      { from: '/home', to: '/list', method: 'pushState' },
      { from: '/list', to: '/detail', method: 'replaceState' },
    ]);
  });
  it('keeps `this` for the original', () => {
    const host = fakeHost();
    let seen: unknown;
    const h = host.history as { pushState: (...a: unknown[]) => unknown };
    const orig = h.pushState;
    h.pushState = function (this: unknown, ...args: unknown[]) {
      seen = this;
      return orig.apply(this, args);
    };
    capture(host);
    host.history.pushState(null, '', '/x');
    expect(seen).toBe(host.history);
  });
  it('a pushState that throws records nothing and the error reaches the app', () => {
    const host = fakeHost();
    const { records } = capture(host);
    expect(() => host.history.pushState(null, '', 'throw')).toThrow('SecurityError');
    expect(records).toEqual([]);
  });
  it('records popstate and hashchange, and a back step that fires both is one record', () => {
    const host = fakeHost('/home');
    const { records } = capture(host, { includeFragment: true });
    host.loc.hash = '#/a';
    host.fire('hashchange');
    host.loc.pathname = '/other';
    host.loc.hash = '';
    host.fire('popstate');
    host.fire('hashchange');
    expect(records).toEqual([
      { from: '/home', to: '/home#/a', method: 'hashchange' },
      { from: '/home#/a', to: '/other', method: 'popstate' },
    ]);
  });
  it('strips the query and the fragment by default and does not record a change that only touches them', () => {
    const host = fakeHost('/home');
    const { records } = capture(host);
    host.history.pushState(null, '', '/home?token=secret');
    host.history.replaceState(null, '', '/home#frag');
    host.loc.hash = '#other';
    host.fire('hashchange');
    expect(records).toEqual([]);
    host.history.pushState(null, '', '/next?token=secret#frag');
    expect(records).toEqual([{ from: '/home', to: '/next', method: 'pushState' }]);
    expect(JSON.stringify(records)).not.toContain('secret');
  });
  it('a replaceState that only changes the state object records nothing', () => {
    const host = fakeHost('/home');
    const { records } = capture(host);
    host.history.replaceState({ scroll: 10 }, '');
    host.history.replaceState({ scroll: 20 }, '', '/home');
    expect(records).toEqual([]);
  });
  it('includeQuery keeps the query', () => {
    const host = fakeHost('/home');
    const { records } = capture(host, { includeQuery: true });
    host.history.pushState(null, '', '/s?q=1#f');
    expect(records).toEqual([{ from: '/home', to: '/s?q=1', method: 'pushState' }]);
  });
  it('restore puts the originals back and removes the listeners, and is idempotent', () => {
    const host = fakeHost();
    const { records, restore } = capture(host);
    expect(host.history.pushState).not.toBe(host.originals.pushState);
    expect(host.listeners('popstate')).toBe(1);
    restore();
    restore();
    expect(host.history.pushState).toBe(host.originals.pushState);
    expect(host.history.replaceState).toBe(host.originals.replaceState);
    expect(host.listeners('popstate')).toBe(0);
    expect(host.listeners('hashchange')).toBe(0);
    host.history.pushState(null, '', '/after');
    expect(records).toEqual([]);
  });
  it('a restore while another patch sits on top leaves our wrapper as a pass-through that records nothing', () => {
    const host = fakeHost();
    const { records, restore } = capture(host);
    const ours = host.history.pushState;
    const other: string[] = [];
    host.history.pushState = function (...args: unknown[]) {
      other.push('other');
      return ours.apply(host.history, args);
    };
    restore();
    expect(host.history.pushState).not.toBe(host.originals.pushState);
    expect(host.history.pushState(null, '', '/x')).toBe('pushed');
    expect(other).toEqual(['other']);
    expect(host.loc.pathname).toBe('/x');
    expect(records).toEqual([]);
  });
  it('a method that lives on the prototype is restored by removing our own property', () => {
    const host = fakeHost();
    const proto = { pushState: host.originals.pushState, replaceState: host.originals.replaceState };
    const history = Object.create(proto) as typeof proto;
    const records: NavigationRecord[] = [];
    const restore = createNavigationCapture(() => ({ history, location: host.loc, target: host.env.target! })).install({}, (r) => records.push(r));
    expect(Object.prototype.hasOwnProperty.call(history, 'pushState')).toBe(true);
    restore();
    expect(Object.prototype.hasOwnProperty.call(history, 'pushState')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(history, 'replaceState')).toBe(false);
    const later = (): string => 'patched later';
    proto.pushState = later;
    expect(history.pushState()).toBe('patched later');
  });
  it('a prototype patched after install still runs through the wrapper', () => {
    const host = fakeHost();
    const proto = { pushState: host.originals.pushState, replaceState: host.originals.replaceState };
    const history = Object.create(proto) as typeof proto;
    const records: NavigationRecord[] = [];
    createNavigationCapture(() => ({ history, location: host.loc, target: host.env.target! })).install({}, (r) => records.push(r));
    const seen: unknown[] = [];
    const before = proto.pushState;
    proto.pushState = function (...args: unknown[]) {
      seen.push('tracked');
      return before.apply(this, args);
    };
    history.pushState(null, '', '/t');
    expect(seen).toEqual(['tracked']);
    expect(records).toEqual([{ from: '/home', to: '/t', method: 'pushState' }]);
  });
  it('a prototype patch that saved our wrapper and calls it back does not loop', () => {
    const host = fakeHost();
    const proto = { pushState: host.originals.pushState, replaceState: host.originals.replaceState };
    const history = Object.create(proto) as typeof proto;
    const records: NavigationRecord[] = [];
    const restore = createNavigationCapture(() => ({ history, location: host.loc, target: host.env.target! })).install({}, (r) => records.push(r));
    const saved = history.pushState; // our wrapper, read from the instance
    proto.pushState = function (...args: unknown[]) {
      return saved.apply(this, args);
    };
    expect(history.pushState(null, '', '/loop')).toBe('pushed');
    expect(host.loc.pathname).toBe('/loop');
    expect(records).toEqual([{ from: '/home', to: '/loop', method: 'pushState' }]);
    let patchRuns = 0;
    const patch = proto.pushState;
    proto.pushState = function (...args: unknown[]) {
      patchRuns += 1;
      return patch.apply(this, args);
    };
    restore();
    expect(history.pushState(null, '', '/after')).toBe('pushed'); // the patch calls the dead wrapper: no loop, no record
    expect(records).toHaveLength(1);
    expect(patchRuns).toBe(1); // the dead wrapper calls its saved original, not the patch again
  });
  it('a hostile history accessor is skipped, not thrown from install', () => {
    const host = fakeHost();
    const history = { get pushState(): never { throw new Error('x'); }, replaceState: host.originals.replaceState };
    const { records } = (() => {
      const records: NavigationRecord[] = [];
      createNavigationCapture(() => ({ history: history as never, location: host.loc, target: host.env.target! })).install({}, (r) => records.push(r));
      return { records };
    })();
    host.fire('popstate');
    host.loc.pathname = '/z';
    host.fire('popstate');
    expect(records).toEqual([{ from: '/home', to: '/z', method: 'popstate' }]);
  });
  it('installs nothing without a location, tolerates a missing history or target, and a frozen history', () => {
    expect(createNavigationCapture(() => ({}))
      .install({}, () => undefined)()).toBeUndefined();
    const host = fakeHost();
    const only = createNavigationCapture(() => ({ location: host.loc }));
    expect(only.install({}, () => undefined)()).toBeUndefined();
    const frozen = Object.freeze({ pushState: host.originals.pushState });
    const records: NavigationRecord[] = [];
    const restore = createNavigationCapture(() => ({ history: frozen, location: host.loc, target: host.env.target! })).install({}, (r) => records.push(r));
    host.fire('popstate');
    expect(records).toEqual([]);
    expect(restore()).toBeUndefined();
  });
  it('a throwing location or forward never reaches the app', () => {
    const host = fakeHost();
    const bad = createNavigationCapture(() => ({ ...host.env, location: { get pathname(): string { throw new Error('x'); } } }));
    bad.install({}, () => undefined);
    expect(host.history.pushState(null, '', '/x')).toBe('pushed');
    const host2 = fakeHost();
    createNavigationCapture(() => host2.env).install({}, () => { throw new Error('forward'); });
    expect(host2.history.pushState(null, '', '/y')).toBe('pushed');
    host2.history.pushState(null, '', '/z');
  });
  it('admit false skips the record but the next one still has the right `from`', () => {
    const host = fakeHost();
    let ok = false;
    const { records } = capture(host, {}, () => ok);
    host.history.pushState(null, '', '/a');
    ok = true;
    host.history.pushState(null, '', '/b');
    expect(records).toEqual([{ from: '/a', to: '/b', method: 'pushState' }]);
  });
});

describe('navigation capture (nested history calls)', () => {
  it('a router whose pushState calls replaceState inside is reported as pushState, once', () => {
    const host = fakeHost();
    const nativePush = host.history.pushState;
    // the app's own patch, installed before ours: its pushState calls the (live) history.replaceState inside
    host.history.pushState = function (this: unknown, ...args: unknown[]) {
      nativePush.apply(this, args);
      return host.history.replaceState(null, '', `${String(args[2])}?x=1`);
    };
    const { records } = capture(host);
    host.history.pushState(null, '', '/next');
    expect(records).toEqual([{ from: '/home', to: '/next', method: 'pushState' }]);
  });
  it('reports each plain call under its own method', () => {
    const host = fakeHost();
    const { records } = capture(host);
    host.history.replaceState(null, '', '/r');
    host.history.pushState(null, '', '/p');
    expect(records.map((r) => r.method)).toEqual(['replaceState', 'pushState']);
  });
  it('an outer call that throws keeps the nested navigation\'s own address, even if it then moves on through an unpatched call', () => {
    const host = fakeHost();
    const nativePush = host.history.pushState;
    host.history.pushState = function (this: unknown, ...args: unknown[]) {
      host.history.replaceState(null, '', '/inner');
      nativePush.call(this, null, '', '/outer'); // a saved reference to the original: not seen
      throw new Error('after');
    };
    const { records } = capture(host);
    expect(() => host.history.pushState(null, '', '/a')).toThrow('after');
    expect(records).toEqual([{ from: '/home', to: '/inner', method: 'replaceState' }]);
  });
  it('a later nested call that leaves the address as it was does not take the attribution over', () => {
    const host = fakeHost();
    const nativePush = host.history.pushState;
    host.history.pushState = function (this: unknown, ...args: unknown[]) {
      nativePush.apply(this, args);
      host.history.replaceState(null, '', '/y');
      host.fire('popstate'); // no change: the replaceState stays the attribution
      throw new Error('after');
    };
    const { records } = capture(host);
    expect(() => host.history.pushState(null, '', '/a')).toThrow('after');
    expect(records).toEqual([{ from: '/home', to: '/y', method: 'replaceState' }]);
  });
  it('a popstate dispatched from inside a router\'s own pushState is reported as the pushState', () => {
    const host = fakeHost();
    const nativePush = host.history.pushState;
    host.history.pushState = function (this: unknown, ...args: unknown[]) {
      nativePush.apply(this, args);
      host.fire('popstate');
    };
    const { records } = capture(host);
    host.history.pushState(null, '', '/next');
    expect(records).toEqual([{ from: '/home', to: '/next', method: 'pushState' }]);
    host.loc.pathname = '/back';
    host.fire('popstate'); // outside any call: reported as popstate, and the nesting state is clean
    expect(records.map((r) => r.method)).toEqual(['pushState', 'popstate']);
  });
  it('an outer call that throws after a nested navigation still reports the navigation that happened', () => {
    const host = fakeHost();
    const nativePush = host.history.pushState;
    host.history.pushState = function (this: unknown, ...args: unknown[]) {
      nativePush.apply(this, args);
      host.history.replaceState(null, '', '/moved');
      throw new Error('after');
    };
    const { records } = capture(host);
    expect(() => host.history.pushState(null, '', '/a')).toThrow('after');
    expect(records).toEqual([{ from: '/home', to: '/moved', method: 'replaceState' }]);
    host.history.replaceState(null, '', '/again'); // the nesting state was reset
    expect(records.map((r) => r.method)).toEqual(['replaceState', 'replaceState']);
  });
});

describe('Bugsee.setNavigationCapture (facade)', () => {
  const facades: Array<{ stop(): Promise<void> }> = [];
  afterEach(async () => {
    for (const f of facades.splice(0)) await f.stop().catch(() => undefined);
  });
  function make(host: FakeHost, extra: { sink?: (l: string) => void } = {}) {
    const mock = new MockBridge();
    const bugsee = createBugsee({
      bridge: mock.bridge,
      platform: 'android',
      window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
      ready: () => Promise.resolve(),
      eventTarget: { addEventListener() {}, removeEventListener() {} },
      navigation: () => host.env,
      ...extra,
    });
    facades.push(bugsee);
    return { mock, bugsee };
  }
  async function up(bugsee: ReturnType<typeof make>['bugsee'], mock: MockBridge) {
    await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
  }
  const crumbs = (mock: MockBridge) =>
    mock.named('channelBreadcrumb').map((c) => JSON.parse((c.args as { json: string }).json) as { category: string; type: string; level: string; message: string; data: Record<string, unknown> });

  it('is off by default: nothing is patched and nothing is recorded', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    expect(host.history.pushState).toBe(host.originals.pushState);
    host.history.pushState(null, '', '/x');
    await flushMicrotasks();
    expect(crumbs(mock)).toEqual([]);
  });
  it('on: a navigation after launch is one navigation breadcrumb with the path only', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    bugsee.setNavigationCapture(true);
    expect(host.history.pushState).toBe(host.originals.pushState); // not before launch
    await up(bugsee, mock);
    host.history.pushState(null, '', '/orders/7?email=a@b.c#top');
    await flushMicrotasks();
    expect(crumbs(mock)).toEqual([
      { category: 'navigation', type: 'navigation', level: 'info', message: '/orders/7', data: { from: '/home', to: '/orders/7', method: 'pushState' } },
    ]);
    expect(JSON.stringify(mock.named('channelBreadcrumb'))).not.toContain('a@b.c');
  });
  it('the breadcrumb filter sees it and can drop or rewrite it', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    bugsee.setNavigationCapture(true);
    await up(bugsee, mock);
    const seen: string[] = [];
    bugsee.setBreadcrumbFilter((e) => (seen.push(e.category), e.message === '/drop' ? { drop: true } : { drop: false, event: { ...e, message: e.message.replace(/\d+/g, ':id') } }));
    host.history.pushState(null, '', '/drop');
    host.history.pushState(null, '', '/orders/7');
    await flushMicrotasks();
    expect(seen).toEqual(['navigation', 'navigation']);
    expect(crumbs(mock).map((c) => c.message)).toEqual(['/orders/:id']);
  });
  it('options keep the query and the fragment; a second call replaces the options; off restores history', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    bugsee.setNavigationCapture(true, { includeQuery: true, includeFragment: true });
    host.history.pushState(null, '', '/s?q=1#h');
    bugsee.setNavigationCapture(true);
    host.history.pushState(null, '', '/t?q=2#h');
    await flushMicrotasks();
    expect(crumbs(mock).map((c) => c.message)).toEqual(['/s?q=1#h', '/t']);
    bugsee.setNavigationCapture(false);
    expect(host.history.pushState).toBe(host.originals.pushState);
    host.history.pushState(null, '', '/u');
    await flushMicrotasks();
    expect(crumbs(mock)).toHaveLength(2);
  });
  it('stop restores history; the choice survives relaunch and applies again after the new launch', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    bugsee.setNavigationCapture(true);
    await up(bugsee, mock);
    await bugsee.stop();
    expect(host.history.pushState).toBe(host.originals.pushState);
    expect(host.listeners('popstate')).toBe(0);
    await up(bugsee, mock);
    host.history.pushState(null, '', '/again');
    await flushMicrotasks();
    expect(crumbs(mock).map((c) => c.message)).toEqual(['/again']);
    await bugsee.relaunch();
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    host.history.pushState(null, '', '/third');
    await flushMicrotasks();
    expect(crumbs(mock).map((c) => c.message)).toEqual(['/again', '/third']);
  });
  it('a failed launch never patches history, and an unsupported platform validates and does nothing', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    bugsee.setNavigationCapture(true);
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 128 })).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(host.history.pushState).toBe(host.originals.pushState);
    expect(host.listeners('popstate')).toBe(0);
    const web = createBugsee({ platform: 'web', navigation: () => host.env });
    web.setNavigationCapture(true);
    await web.launch(TOKEN);
    expect(host.history.pushState).toBe(host.originals.pushState);
    expect(() => web.setNavigationCapture('x' as never)).toThrow('bugsee.setNavigationCapture.invalid');
  });
  it('a burst is rate limited and the drop is counted in one diagnostic', async () => {
    const host = fakeHost();
    const lines: string[] = [];
    const { mock, bugsee } = make(host, { sink: (l) => lines.push(l) });
    bugsee.setNavigationCapture(true);
    await up(bugsee, mock);
    for (let i = 0; i < 200; i++) host.history.pushState(null, '', `/p${i}`);
    await flushMicrotasks();
    const n = crumbs(mock).length;
    expect(n).toBeGreaterThanOrEqual(50);
    expect(n).toBeLessThan(80);
    // a later navigation, after the limiter refilled, names the drop count
    await new Promise((r) => setTimeout(r, 1100));
    host.history.pushState(null, '', '/later');
    await flushMicrotasks();
    expect(lines.some((l) => /navigationCapture dropped \d+/.test(l))).toBe(true);
  });
  it('leaves the app\'s own breadcrumbs room: navigation stops at half of the shared filter budget', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    bugsee.setNavigationCapture(true);
    await up(bugsee, mock);
    const seen: string[] = [];
    bugsee.setBreadcrumbFilter((e) => (seen.push(e.message), new Promise(() => undefined)));
    for (let i = 0; i < 130; i++) void bugsee.addBreadcrumb({ message: `app${i}`, level: 'info' });
    await flushMicrotasks();
    host.history.pushState(null, '', '/blocked');
    await flushMicrotasks();
    expect(seen.filter((m) => m.startsWith('app')).length).toBeGreaterThanOrEqual(128);
    expect(seen).not.toContain('/blocked');
  });
  it('navigation also stops at half of the held-breadcrumb queue (before the SDK reports its first status)', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    bugsee.setNavigationCapture(true);
    await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
    for (let i = 0; i < 130; i++) void bugsee.addBreadcrumb({ message: `app${i}`, level: 'info' });
    await flushMicrotasks();
    host.history.pushState(null, '', '/blocked');
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    const sent = crumbs(mock).map((c) => c.message);
    expect(sent.filter((m) => m.startsWith('app')).length).toBeGreaterThan(100);
    expect(sent).not.toContain('/blocked');
  });
  it('a bad call while the capture is on leaves it on with its options', async () => {
    const host = fakeHost();
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    bugsee.setNavigationCapture(true, { includeQuery: true });
    expect(() => bugsee.setNavigationCapture(false, { includeQuery: 'no' } as never)).toThrow('bugsee.setNavigationCapture.invalid');
    host.history.pushState(null, '', '/q?a=1');
    await flushMicrotasks();
    expect(crumbs(mock).map((c) => c.message)).toEqual(['/q?a=1']);
  });
  const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  const drops = (lines: string[]) => lines.filter((l) => /navigationCapture dropped \d+/.test(l));
  it('names the dropped navigations on a timer, without a later navigation', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      const lines: string[] = [];
      const { mock, bugsee } = make(host, { sink: (l) => lines.push(l) });
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      for (let i = 0; i < 80; i++) host.history.pushState(null, '', `/p${i}`);
      expect(drops(lines)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1100);
      expect(drops(lines)).toEqual(['bugsee: navigationCapture dropped 30']);
      await vi.advanceTimersByTimeAsync(5000);
      expect(drops(lines)).toHaveLength(1); // nothing more to name
    } finally {
      vi.useRealTimers();
    }
  });
  it('a relaunch does not carry the dropped count of the earlier launch into the new one', async () => {
    // The count does not survive into the next launch (today it is cleared when the stop reports it). Only the stop path is covered here.
    fakeTimers();
    try {
      const host = fakeHost();
      const lines: string[] = [];
      const { mock, bugsee } = make(host, { sink: (l) => lines.push(l) });
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      for (let i = 0; i < 55; i++) host.history.pushState(null, '', `/a${i}`); // 5 refused
      await bugsee.stop(); // names them
      expect(drops(lines)).toEqual(['bugsee: navigationCapture dropped 5']);
      await vi.advanceTimersByTimeAsync(1500); // past the one-second window; it refills only 15 of the bucket's 50 tokens, so the 5 below relies on the new launch renewing it
      expect(drops(lines)).toHaveLength(1); // nothing is left pending after the stop
      await up(bugsee, mock);
      for (let i = 0; i < 55; i++) host.history.pushState(null, '', `/b${i}`); // 5 refused in the new launch, not 10
      await vi.advanceTimersByTimeAsync(0);
      expect(drops(lines)).toEqual(['bugsee: navigationCapture dropped 5', 'bugsee: navigationCapture dropped 5']);
      await bugsee.stop();
      expect(drops(lines)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('the timer diagnostic goes out at most once a second', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      const lines: string[] = [];
      const { mock, bugsee } = make(host, { sink: (l) => lines.push(l) });
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      for (let i = 0; i < 55; i++) host.history.pushState(null, '', `/a${i}`); // 5 refused
      await vi.advanceTimersByTimeAsync(10);
      expect(drops(lines)).toEqual(['bugsee: navigationCapture dropped 5']); // the first one is not delayed
      for (let i = 0; i < 20; i++) host.history.pushState(null, '', `/b${i}`); // refused: the bucket is empty
      await vi.advanceTimersByTimeAsync(500);
      expect(drops(lines)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(600);
      expect(drops(lines)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('names the dropped navigations when the switch is turned off and at stop', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      const lines: string[] = [];
      const { mock, bugsee } = make(host, { sink: (l) => lines.push(l) });
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      for (let i = 0; i < 60; i++) host.history.pushState(null, '', `/a${i}`);
      bugsee.setNavigationCapture(false);
      expect(drops(lines)).toEqual(['bugsee: navigationCapture dropped 10']);
      bugsee.setNavigationCapture(true);
      for (let i = 0; i < 60; i++) host.history.pushState(null, '', `/b${i}`);
      await bugsee.stop();
      expect(drops(lines)).toEqual(['bugsee: navigationCapture dropped 10', 'bugsee: navigationCapture dropped 10']);
      await vi.advanceTimersByTimeAsync(5000);
      expect(drops(lines)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a diagnostic sink that calls the switch while the capture is replaced leaves exactly one installation', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      let bugsee!: ReturnType<typeof make>['bugsee'];
      let reenter = false;
      const made = make(host, { sink: (l) => { if (reenter && /navigationCapture dropped/.test(l)) bugsee.setNavigationCapture(true); } });
      bugsee = made.bugsee;
      bugsee.setNavigationCapture(true);
      await up(bugsee, made.mock);
      for (let i = 0; i < 60; i++) host.history.pushState(null, '', `/a${i}`);
      reenter = true;
      bugsee.setNavigationCapture(true, { includeQuery: true }); // flushes the drops, the sink calls the switch again
      reenter = false;
      bugsee.setNavigationCapture(false);
      expect(host.history.pushState).toBe(host.originals.pushState);
      expect(host.listeners('popstate')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('names the dropped navigations when a call replaces the options', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      const lines: string[] = [];
      const { mock, bugsee } = make(host, { sink: (l) => lines.push(l) });
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      for (let i = 0; i < 60; i++) host.history.pushState(null, '', `/a${i}`);
      bugsee.setNavigationCapture(true, { includeQuery: true });
      expect(drops(lines)).toEqual(['bugsee: navigationCapture dropped 10']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a second call to the switch starts with a full token bucket', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      const { mock, bugsee } = make(host);
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      for (let i = 0; i < 60; i++) host.history.pushState(null, '', `/a${i}`);
      await flushMicrotasks();
      expect(crumbs(mock)).toHaveLength(50);
      bugsee.setNavigationCapture(true, { includeQuery: true });
      for (let i = 0; i < 60; i++) host.history.pushState(null, '', `/b${i}`);
      await flushMicrotasks();
      expect(crumbs(mock)).toHaveLength(100);
    } finally {
      vi.useRealTimers();
    }
  });
  it('the circuit breaker pauses forwarding after consecutive failed submits and resumes on a success', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      const { mock, bugsee } = make(host);
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      mock.rejects['channelBreadcrumb'] = new Error('native');
      for (let i = 0; i < 10; i++) {
        host.history.pushState(null, '', `/f${i}`);
        await flushMicrotasks();
      }
      expect(mock.named('channelBreadcrumb')).toHaveLength(3); // the breaker opened after the third failure
      delete mock.rejects['channelBreadcrumb'];
      await vi.advanceTimersByTimeAsync(1100);
      host.history.pushState(null, '', '/ok');
      await flushMicrotasks();
      expect(mock.named('channelBreadcrumb')).toHaveLength(4);
      host.history.pushState(null, '', '/ok2');
      await flushMicrotasks();
      expect(mock.named('channelBreadcrumb')).toHaveLength(5); // closed again by the success
    } finally {
      vi.useRealTimers();
    }
  });
  it('a relaunch starts with a closed breaker and an empty outstanding count', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      const { mock, bugsee } = make(host);
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      mock.rejects['channelBreadcrumb'] = new Error('native');
      for (let i = 0; i < 5; i++) {
        host.history.pushState(null, '', `/f${i}`);
        await flushMicrotasks();
      }
      expect(mock.named('channelBreadcrumb')).toHaveLength(3); // the breaker is open
      delete mock.rejects['channelBreadcrumb'];
      mock.hangs.add('channelBreadcrumb');
      await vi.advanceTimersByTimeAsync(1100); // the pause is over
      host.history.pushState(null, '', '/pending'); // one submit that never answers, left outstanding across the relaunch
      await flushMicrotasks();
      expect(mock.named('channelBreadcrumb')).toHaveLength(4);
      await bugsee.relaunch();
      mock.emitLifecycle({ name: 'Launching', data: null });
      mock.emitLifecycle({ name: 'Launched', data: null });
      await flushMicrotasks();
      const before = mock.named('channelBreadcrumb').length;
      for (let batch = 0; batch < 8; batch++) {
        for (let i = 0; i < 50; i++) host.history.pushState(null, '', `/r${batch}-${i}`);
        await vi.advanceTimersByTimeAsync(6000);
      }
      expect(mock.named('channelBreadcrumb').length - before).toBe(100); // not 0 (open breaker), not less (old count)
    } finally {
      vi.useRealTimers();
    }
  });
  it('a native call that never answers cannot make navigation submits pile up without bound', async () => {
    fakeTimers();
    try {
      const host = fakeHost();
      const { mock, bugsee } = make(host);
      bugsee.setNavigationCapture(true);
      await up(bugsee, mock);
      mock.hangs.add('channelBreadcrumb');
      for (let batch = 0; batch < 8; batch++) {
        for (let i = 0; i < 50; i++) host.history.pushState(null, '', `/h${batch}-${i}`);
        await vi.advanceTimersByTimeAsync(6000); // the bucket refills; the answers never come
      }
      expect(mock.named('channelBreadcrumb')).toHaveLength(100);
    } finally {
      vi.useRealTimers();
    }
  });
  it('rejects a bad enabled value or bad options synchronously, and changes nothing', () => {
    const host = fakeHost();
    const { bugsee } = make(host);
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const bad: Array<[unknown, unknown?]> = [[true, revoked.proxy], ['yes'], [1], [undefined], [true, null], [true, 'x'], [true, []], [true, { includeQuery: 'y' }], [true, { other: true }], [true, { includeFragment: 1 }]];
    for (const [i, [a, b]] of bad.entries()) {
      expect(() => (bugsee.setNavigationCapture as (a: unknown, b?: unknown) => void)(a, b), `case ${i}`).toThrow('bugsee.setNavigationCapture.invalid');
    }
    expect(() => bugsee.setNavigationCapture(true, { get includeQuery(): boolean { throw new Error('x'); } })).toThrow('bugsee.setNavigationCapture.invalid');
    expect(host.history.pushState).toBe(host.originals.pushState);
  });
  describe('held breadcrumbs (before the SDK reports its first status) and the breaker and the cap', () => {
    const open = async (mock: MockBridge) => {
      mock.emitLifecycle({ name: 'Launching', data: null });
      mock.emitLifecycle({ name: 'Launched', data: null });
      await flushMicrotasks();
    };
    it('held breadcrumbs whose flush fails open the breaker', async () => {
      fakeTimers();
      try {
        const host = fakeHost();
        const { mock, bugsee } = make(host);
        bugsee.setNavigationCapture(true);
        await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
        for (let i = 0; i < 5; i++) host.history.pushState(null, '', `/held${i}`);
        await flushMicrotasks();
        mock.rejects['channelBreadcrumb'] = new Error('native');
        await open(mock);
        expect(mock.named('channelBreadcrumb')).toHaveLength(5);
        host.history.pushState(null, '', '/after');
        await flushMicrotasks();
        expect(mock.named('channelBreadcrumb')).toHaveLength(5); // the breaker is open
        delete mock.rejects['channelBreadcrumb'];
        await vi.advanceTimersByTimeAsync(1100);
        host.history.pushState(null, '', '/resumed');
        await flushMicrotasks();
        expect(mock.named('channelBreadcrumb')).toHaveLength(6);
      } finally {
        vi.useRealTimers();
      }
    });
    it('held breadcrumbs put back by a status that closes mid-flush give back their outstanding count once they are sent (the full cap is available afterwards)', async () => {
      // Begin and settled stay balanced here; that each is reported exactly once is asserted in the channel tests (FlushWatch).
      fakeTimers();
      try {
        const host = fakeHost();
        const { mock, bugsee } = make(host);
        bugsee.setNavigationCapture(true);
        await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
        let slow = true;
        const late: Array<() => void> = [];
        bugsee.setBreadcrumbFilter(((e: unknown) => (slow ? new Promise((resolve) => late.push(() => resolve({ drop: false, event: e }))) : { drop: false, event: e })) as never);
        for (let i = 0; i < 3; i++) host.history.pushState(null, '', `/held${i}`);
        await flushMicrotasks();
        mock.emitLifecycle({ name: 'Launching', data: null });
        await flushMicrotasks(50);
        expect(late).toHaveLength(3); // all three filters have started
        slow = false;
        mock.emitLifecycle({ name: 'Stopping', data: null }); // closes while all three decisions are pending
        await flushMicrotasks(20);
        for (const release of late) release();
        await flushMicrotasks(50);
        expect(mock.named('channelBreadcrumb')).toHaveLength(0);
        mock.emitLifecycle({ name: 'Stopped', data: null });
        await open(mock);
        await flushMicrotasks(100);
        expect(mock.named('channelBreadcrumb')).toHaveLength(3); // each once
        // The cap is exact only if every held crumb gave its count back.
        mock.hangs.add('channelBreadcrumb');
        for (let batch = 0; batch < 8; batch++) {
          for (let i = 0; i < 50; i++) host.history.pushState(null, '', `/h${batch}-${i}`);
          await vi.advanceTimersByTimeAsync(6000);
        }
        expect(mock.named('channelBreadcrumb')).toHaveLength(3 + NAVIGATION_MAX_OUTSTANDING); // 3 held, then the cap while the native answers hang
      } finally {
        vi.useRealTimers();
      }
    });
    it('held breadcrumbs that wait for a native answer count toward the outstanding cap', async () => {
      fakeTimers();
      try {
        const host = fakeHost();
        const { mock, bugsee } = make(host);
        bugsee.setNavigationCapture(true);
        await bugsee.launch(TOKEN, { captureCrashSignals: 128 });
        for (let i = 0; i < 50; i++) host.history.pushState(null, '', `/held${i}`);
        await flushMicrotasks();
        mock.hangs.add('channelBreadcrumb');
        await open(mock);
        expect(mock.named('channelBreadcrumb')).toHaveLength(50);
        for (let batch = 0; batch < 8; batch++) {
          for (let i = 0; i < 50; i++) host.history.pushState(null, '', `/h${batch}-${i}`);
          await vi.advanceTimersByTimeAsync(6000);
        }
        expect(mock.named('channelBreadcrumb')).toHaveLength(100); // 50 held + 50 live; without the held ones 150 would go
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
