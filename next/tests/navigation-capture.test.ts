// Automatic navigation breadcrumbs (contract A47): the History wrapper on its own, then the facade switch.
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_URL_LENGTH, createNavigationCapture, describeLocation } from '../packages/plugin/src/navigation-capture';
import type { NavigationEnv, NavigationRecord } from '../packages/plugin/src/navigation-capture';
import { createBugsee } from '../packages/plugin/src/bugsee';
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
});
