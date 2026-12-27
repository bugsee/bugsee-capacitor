// The version of Capacitor itself in the wrapper context (contract A12): what JS reads, what it sends and what it never sends.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import {
  CONTEXT_CAPACITOR_CORE,
  CONTEXT_CAPACITOR_NATIVE,
  CORE_VERSION_TIMEOUT_MS,
  capacitorContext,
  capacitorCoreVersion,
  createCoreVersionReader,
  versionFact,
  versionOfModule,
} from '../packages/plugin/src/capacitor-version';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = 'BGSAPT:11111111-2222-3333-4444-555555555555';

function setup(coreModule?: () => Promise<unknown>) {
  const mock = new MockBridge();
  const bugsee = createBugsee({
    bridge: mock.bridge,
    platform: 'android',
    window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
    ready: () => Promise.resolve(),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
    ...(coreModule ? { coreModule } : {}),
  });
  return { mock, bugsee };
}

const sentContext = (mock: MockBridge): Record<string, string> =>
  JSON.parse((mock.named('setWrapperInfo')[0]!.args as { json: string }).json).context;

describe('versionFact', () => {
  it('accepts release, pre-release and build versions', () => {
    for (const v of ['6.2.4', '8.7.1', '10.0.0', '8.0.0-rc.1', '7.0.0-alpha.3+build.5', '9.2.1-nightly-20260101T000000']) expect(versionFact(v)).toBe(v);
    expect(versionFact(' 8.7.1\n')).toBe('8.7.1');
  });
  it('turns anything else into unknown', () => {
    for (const bad of [undefined, null, 8, {}, ['8.7.1'], '', '  ', '8', '8.7', 'v8.7.1', '8.7.1 beta', '8.7.x', '8.7.1-', '8.7.1+', 'latest', '8.7.1\n9.0.0', `1.2.3-${'a'.repeat(70)}`]) expect(versionFact(bad)).toBe('unknown');
  });
});

describe('versionOfModule', () => {
  it('reads a namespace, a default export, and prefers the namespace', () => {
    expect(versionOfModule({ version: '8.7.1' })).toBe('8.7.1');
    expect(versionOfModule({ default: { version: '6.2.4' } })).toBe('6.2.4');
    expect(versionOfModule({ version: '8.7.1', default: { version: '6.2.4' } })).toBe('8.7.1');
  });
  it('is unknown for anything that is not a package.json with a version, and for a throwing getter', () => {
    for (const bad of [undefined, null, 5, 'x', {}, { default: null }, { default: 'x' }, { version: 8 }, { default: { version: {} } }]) expect(versionOfModule(bad)).toBe('unknown');
    expect(versionOfModule({ get version(): string { throw new Error('no'); } })).toBe('unknown');
  });
});

describe('capacitorCoreVersion', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reads the version the loader gives', async () => {
    await expect(capacitorCoreVersion(() => Promise.resolve({ version: '8.7.1' }))).resolves.toBe('8.7.1');
  });
  it('is unknown when the loader rejects, throws synchronously or returns a bad module', async () => {
    await expect(capacitorCoreVersion(() => Promise.reject(new Error('no json loader')))).resolves.toBe('unknown');
    await expect(capacitorCoreVersion(() => { throw new Error('boom'); })).resolves.toBe('unknown');
    await expect(capacitorCoreVersion(() => Promise.resolve({ version: 'garbage' }))).resolves.toBe('unknown');
  });
  it('gives up on a loader that never settles, after the timeout, and clears its timer', async () => {
    const answer = capacitorCoreVersion(() => new Promise(() => {}));
    let settled = false;
    void answer.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(CORE_VERSION_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(answer).resolves.toBe('unknown');
    const ready = capacitorCoreVersion(() => Promise.resolve({ version: '8.7.1' }));
    await expect(ready).resolves.toBe('8.7.1');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('a late answer after the timeout changes nothing', async () => {
    let release!: (m: unknown) => void;
    const answer = capacitorCoreVersion(() => new Promise((r) => (release = r)), 10);
    await vi.advanceTimersByTimeAsync(10);
    release({ version: '8.7.1' });
    await expect(answer).resolves.toBe('unknown');
  });
  it('capacitorContext has the core key only: the native key is never sent by JS', async () => {
    const context = await capacitorContext(() => Promise.resolve({ version: '8.7.1' }));
    expect(context).toEqual({ 'capacitor-core': '8.7.1' });
    expect(Object.keys(context)).not.toContain(CONTEXT_CAPACITOR_NATIVE);
    expect(CONTEXT_CAPACITOR_CORE).toBe('capacitor-core');
    expect(CONTEXT_CAPACITOR_NATIVE).toBe('capacitor-native');
  });
});

describe('createCoreVersionReader', () => {
  it('calls its loader once, however many launches ask, and keeps the answer', async () => {
    vi.useRealTimers();
    const loader = vi.fn(() => Promise.resolve({ version: '8.7.1' }));
    const read = createCoreVersionReader(loader);
    await expect(read()).resolves.toBe('8.7.1');
    await expect(read()).resolves.toBe('8.7.1');
    await Promise.all([read(), read()]);
    expect(loader).toHaveBeenCalledTimes(1);
  });
});

describe('createCoreVersionReader after a failure', () => {
  it('forgets a failed load, so the next launch tries again', async () => {
    vi.useRealTimers();
    const loader = vi.fn().mockRejectedValueOnce(new Error('chunk load failed')).mockResolvedValue({ version: '8.7.1' });
    const read = createCoreVersionReader(loader);
    await expect(read()).resolves.toBe('unknown');
    await expect(read()).resolves.toBe('8.7.1');
    await expect(read()).resolves.toBe('8.7.1');
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe('the default loader', () => {
  it('reads the installed @capacitor/core package.json (the same value a bundler gives the app)', async () => {
    vi.useRealTimers();
    const installed = (createRequire(import.meta.url)('@capacitor/core/package.json') as { version: string }).version;
    expect(installed).toMatch(/^\d+\.\d+\.\d+/);
    await expect(capacitorCoreVersion()).resolves.toBe(installed);
    // kept: the second call is the same answer from the same load
    await expect(capacitorCoreVersion()).resolves.toBe(installed);
  });
  it('is the dynamic import of that package.json in the built source (a bundler follows the literal)', () => {
    const source = readFileSync(new URL('../packages/plugin/src/capacitor-version.ts', import.meta.url), 'utf8');
    expect(source).toContain("import('@capacitor/core/package.json')");
  });
});

describe('launch sends the Capacitor version in the wrapper context', () => {
  it('puts capacitor-core in setWrapperInfo before the native launch', async () => {
    const { mock, bugsee } = setup(() => Promise.resolve({ default: { version: '8.7.1' } }));
    await bugsee.launch(TOKEN);
    expect(sentContext(mock)).toEqual({ 'capacitor-core': '8.7.1' });
    const order = mock.calls.map((c) => c.method);
    expect(order.indexOf('setWrapperInfo')).toBeLessThan(order.indexOf('launch'));
    await bugsee.stop();
  });
  it('sends unknown, and still launches, when the version cannot be read', async () => {
    const { mock, bugsee } = setup(() => Promise.reject(new Error('x')));
    await bugsee.launch(TOKEN);
    expect(sentContext(mock)).toEqual({ 'capacitor-core': 'unknown' });
    expect(mock.named('launch')).toHaveLength(1);
    await bugsee.stop();
  });
  it('what the app does right after an un-awaited launch() reaches the runtime, however slow the version load is', async () => {
    let release!: (m: unknown) => void;
    const { mock, bugsee } = setup(() => new Promise((r) => (release = r)));
    const launched = bugsee.launch(TOKEN);
    await flushMicrotasks();
    bugsee.log('right after launch');
    await flushMicrotasks();
    // The runtime took the line (it asks native for the time to stamp it); it used to be dropped while the version was loading.
    expect(mock.named('channelNow').length).toBeGreaterThan(0);
    release({ version: '8.7.1' });
    await launched;
    await bugsee.stop();
  });
  it('a relaunch sends capacitor-core again', async () => {
    const loader = vi.fn(() => Promise.resolve({ version: '8.7.1' }));
    const { mock, bugsee } = setup(loader);
    await bugsee.launch(TOKEN);
    await bugsee.relaunch();
    const contexts = mock.named('setWrapperInfo').map((c) => JSON.parse((c.args as { json: string }).json).context);
    expect(contexts).toEqual([{ 'capacitor-core': '8.7.1' }, { 'capacitor-core': '8.7.1' }]);
    await bugsee.stop();
  });
  it('a stop() made while the version is still loading waits for the launch and then stops it', async () => {
    let release!: (m: unknown) => void;
    const { mock, bugsee } = setup(() => new Promise((r) => (release = r)));
    const launched = bugsee.launch(TOKEN);
    const stopped = bugsee.stop();
    await flushMicrotasks();
    expect(mock.named('launch')).toHaveLength(0);
    release({ version: '8.7.1' });
    await launched;
    await stopped;
    const order = mock.calls.map((c) => c.method);
    expect(order.indexOf('setWrapperInfo')).toBeLessThan(order.indexOf('launch'));
    expect(order.indexOf('launch')).toBeLessThan(order.indexOf('stop'));
    expect(mock.named('launch')).toHaveLength(1);
    expect(mock.named('stop')).toHaveLength(1);
  });
  it('does not read it when the options are invalid, or on a platform without a native SDK', async () => {
    const loader = vi.fn(() => Promise.resolve({ version: '8.7.1' }));
    const { bugsee } = setup(loader);
    await expect(bugsee.launch(TOKEN, { nonsense: 1 } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(loader).not.toHaveBeenCalled();
    const web = createBugsee({ bridge: new MockBridge().bridge, platform: 'web', coreModule: loader });
    await web.launch(TOKEN);
    expect(loader).not.toHaveBeenCalled();
    await flushMicrotasks();
  });
});
