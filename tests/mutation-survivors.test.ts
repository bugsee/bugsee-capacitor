// Tests added by the retroactive TDD evidence pass (see docs/tdd-evidence.md). Each one pins a behaviour that a
// deliberate mutation of the production code left undetected. They use the real units, no mocks of the unit under test.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WrapperChannel, JsFilters, buildIdentity, type StatusSource, type SdkStatus } from '../packages/plugin/src/core';
import * as core from '../packages/plugin/src/core';
import { diag, errorClass } from '../packages/plugin/src/core/errors';
import { createRuntime } from '../packages/plugin/src/runtime';
import { SecureRegionRegistry, STALE_CODE, toJsonText } from '../packages/plugin/src/privacy';
import type { PageTokenSource, Rect } from '../packages/plugin/src/privacy';
import { LexError, lex } from '../tools/privacy/raw-messages.mjs';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flushMicrotasks();
}

describe('identity: context is a prototype-less record', () => {
  it('a "__proto__" key from JSON survives as plain data and the record has no prototype', () => {
    const ctx = buildIdentity({ context: JSON.parse('{"__proto__":"x","a":"b"}') }).context;
    expect(Object.getPrototypeOf(ctx)).toBeNull();
    expect(Object.keys(ctx).sort()).toEqual(['__proto__', 'a']);
  });
});

describe('toJsonText: cycle detection is by identity, not only by depth', () => {
  it('a self-referencing object is refused after ONE visit of the cycle edge', () => {
    let reads = 0;
    const a: Record<string, unknown> = {};
    Object.defineProperty(a, 'self', { enumerable: true, get: () => (reads++, a) });
    expect(() => toJsonText(a)).toThrow(expect.objectContaining({ code: 'bugsee.toJsonText.invalid' }));
    expect(reads).toBe(1);
  });
});

describe('WrapperChannel: held output is flushed in bounded chunks', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('at most FLUSH_CHUNK (64) filter decisions are in flight at once while a backlog drains', async () => {
    const mock = new MockBridge();
    const filters = new JsFilters();
    const listeners: Array<(s: SdkStatus) => void> = [];
    const status: StatusSource & { status: SdkStatus | undefined } = {
      status: undefined,
      onStatus: (l) => (listeners.push(l), () => undefined),
    };
    const channel = new WrapperChannel(mock.bridge, status, filters, { toJsonText }, { maxQueue: 200 });
    filters.set('log', () => new Promise(() => undefined)); // a filter that never answers: decisions stay in flight
    for (let i = 0; i < 100; i++) void channel.log({ message: `m${i}`, level: 3 });
    await settle();
    expect(channel.stats().queued.log).toBe(100);
    status.status = 'launched';
    listeners.forEach((l) => l('launched'));
    await settle();
    expect(filters.pending).toBe(64);
  });
});

describe('createRuntime: seams the integration suite did not pin', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stop() while the identity refine is pending: start() rejects and NOTHING is subscribed afterwards', async () => {
    const mock = new MockBridge();
    const gate = deferred<Record<string, never>>();
    const bridge = { ...mock.bridge, setWrapperInfo: () => gate.promise };
    const rt = createRuntime({ bridge });
    const started = rt.start().then(() => 'resolved', (e: { code?: string }) => e.code);
    await settle();
    await rt.stop();
    gate.resolve({});
    await settle();
    expect(await started).toBe('bugsee.runtime.invalid');
    expect(mock.named('addListener')).toHaveLength(0);
  });

  it('stop() disposes the channel: a later log is dropped-disposed and never crosses', async () => {
    const mock = new MockBridge();
    const rt = createRuntime({ bridge: mock.bridge });
    await rt.start();
    mock.emitLifecycle({ name: 'Launched', data: null });
    await settle();
    await rt.stop();
    expect(await rt.channel.log({ message: 'late', level: 3 })).toBe('dropped-disposed');
    expect(mock.named('channelLog')).toHaveLength(0);
  });

  it('releaseStartupHold() declares the main surface itself: an empty first publish, then wrapperReady', async () => {
    const mock = new MockBridge();
    const rt = createRuntime({ bridge: mock.bridge });
    await rt.start();
    const hold = rt.releaseStartupHold();
    await settle(300);
    await hold;
    const sent = mock.named('publishSecureRectangles').map((c) => JSON.parse((c.args as { json: string }).json));
    expect(sent[0]).toMatchObject({ surface: 'main', rects: [] });
    expect(mock.named('wrapperReady')).toHaveLength(1);
    await rt.stop();
  });

  it('the diagnostic sink is wired to the registry: a failed publish is reported (class only)', async () => {
    const mock = new MockBridge();
    mock.rejects['publishSecureRectangles'] = new Error('secret native text');
    const lines: string[] = [];
    const rt = createRuntime({ bridge: mock.bridge, sink: (l) => lines.push(l) });
    await rt.start();
    rt.registry.set('main', 0, 'owner', [[0, 0, 10, 10]]);
    await settle(300);
    expect(lines.some((l) => l.includes('secure region publish failed (Error)'))).toBe(true);
    expect(lines.join('\n')).not.toContain('secret');
    await rt.stop();
  });
});

describe('SecureRegionRegistry: teardown and invalidation edges', () => {
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  const pagesOf = (token: number | undefined): PageTokenSource & { token: number | undefined; refreshes: number } => ({
    token,
    refreshes: 0,
    page() { return this.token; },
    refreshPage() { this.refreshes++; return Promise.resolve(this.token); },
    onPageChanged: () => () => undefined,
  });
  const R: Rect = [0, 0, 1, 1];

  it('a stale rejection that lands after dispose logs nothing and asks for no page refresh', async () => {
    let reject!: (e: unknown) => void;
    const lines: string[] = [];
    const pages = pagesOf(1);
    const reg = new SecureRegionRegistry(
      { publishSecureRectangles: () => new Promise((_ok, no) => (reject = no)), releaseSecureSurface: () => undefined },
      pages,
      { log: (l) => lines.push(l) },
    );
    reg.set('s', 0, 'a', [R]);
    reg.dispose();
    reject({ code: STALE_CODE });
    await flush();
    expect(pages.refreshes).toBe(0);
    expect(lines).toEqual([]);
  });

  it('invalidateAll(): the failure of a pre-invalidation send leaves no back-off behind, so the lane resends at once', async () => {
    const sent: string[] = [];
    const rejectors: Array<(e: unknown) => void> = [];
    const pages = pagesOf(1);
    const clock = { t: 1_000_000 };
    const reg = new SecureRegionRegistry(
      { publishSecureRectangles: (a) => (sent.push(a.json), new Promise((_ok, no) => rejectors.push(no))), releaseSecureSurface: () => undefined },
      pages,
      { now: () => clock.t },
    );
    reg.set('s', 0, 'a', [R]);
    expect(sent).toHaveLength(1);
    pages.token = undefined; // the token is unknown: the invalidation cannot resend yet
    reg.invalidateAll();
    expect(sent).toHaveLength(1);
    rejectors[0]!(new Error('old')); // the answer to the PRE-invalidation send
    await flush();
    pages.token = 1;
    reg.retry(); // same instant: a leftover back-off window would hold the resend
    expect(sent).toHaveLength(2);
  });
});

describe('raw-messages scanner: fail-closed edges', () => {
  it('a newline inside a single-line string literal is a lex error, not a longer string', () => {
    expect(() => lex('String s = "abc;\nint t = 2;";', 'java')).toThrow(LexError);
  });

  it('a package where nothing was scanned says so on stderr and exits 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rawmsg-surv-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', files: ['src/'] }));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'notes.txt'), 'inert');
    const cli = resolve(__dirname, '../tools/privacy/raw-messages.mjs');
    const r = spawnSync(process.execPath, [cli, dir], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('nothing was scanned');
  });
});

describe('core/errors: diagnostics are code-and-class only', () => {
  it('errorClass refuses a constructor name that is not a plain identifier', () => {
    class Evil {}
    Object.defineProperty(Evil, 'name', { value: 'secret text with spaces' });
    expect(errorClass(new Evil())).toBe('Unknown');
    expect(errorClass(new TypeError('x'))).toBe('TypeError');
  });
  it('diag prints exactly "bugsee: <operation>" when there is no detail, and appends the detail when there is', () => {
    const lines: string[] = [];
    diag((l) => lines.push(l), 'launch');
    diag((l) => lines.push(l), 'launch', 'invalid');
    expect(lines).toEqual(['bugsee: launch', 'bugsee: launch invalid']);
  });
});

describe('core barrel: the public runtime surface is exported', () => {
  it('exposes every runtime value the plugin entry relies on', () => {
    for (const name of [
      'BugseeError', 'codeOf', 'errorClass', 'IdentityRefiner', 'buildIdentity', 'buildIdentityJson', 'cleanContext', 'refineIdentity',
      'LifecycleHub', 'statusForEvent', 'WrapperChannel', 'isNetworkEvent', 'breadcrumbTimestamp', 'JsFilters', 'DataRequests',
      'createUnavailableBridge', 'nativeBridge', 'PLUGIN_NAME',
    ]) {
      expect(typeof (core as Record<string, unknown>)[name], name).not.toBe('undefined');
    }
    expect(core.statusForEvent('Launched')).toBe('launched');
  });
});
