// Performance spans (contract A40): Bugsee.startTransaction() and the span handle. Validation before the bridge, ordering, stale and
// spent handles, the inert span where there is no native SDK or no span, codes only.
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { BugseeError } from '../packages/plugin/src/core/index';
import { SPAN_STATUS_CODES, SPAN_TEXT_MAX_UNITS, trackedChildren } from '../packages/plugin/src/apm';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';

async function launched(platform = 'android', sink?: (line: string) => void) {
  const mock = new MockBridge();
  const bugsee = createBugsee({
    bridge: mock.bridge,
    platform,
    ...(sink ? { sink } : {}),
    window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
    ready: () => Promise.resolve(),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
  });
  await bugsee.launch(TOKEN);
  mock.emitLifecycle({ name: 'Launching', data: null });
  mock.emitLifecycle({ name: 'Launched', data: null });
  await flushMicrotasks();
  return { mock, bugsee };
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (caught) {
    expect(caught).toBeInstanceOf(BugseeError);
    return (caught as BugseeError).code;
  }
  throw new Error('expected a rejection');
}

const args = (mock: MockBridge, method: string): unknown[] => mock.named(method).map((c) => c.args);

describe('startTransaction', () => {
  it('sends the validated fields and returns a live transaction with the native ids', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('checkout', 'ui.action', { step: 2, ok: true, who: 'a' });
    expect(tx.spanId).toBe('s1');
    expect(tx.traceId).toBe('t1');
    expect(tx.sampled).toBe(true);
    expect(args(mock, 'startTransaction')).toEqual([
      { name: 'checkout', operation: 'ui.action', attributesJson: '{"step":2,"ok":true,"who":"a"}' },
    ]);
  });
  it('sends null attributes when none are given', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.startTransaction('n', 'o');
    expect(args(mock, 'startTransaction')).toEqual([{ name: 'n', operation: 'o', attributesJson: null }]);
  });
  it.each([
    ['name', ['', 'o']],
    ['name type', [1, 'o']],
    ['operation', ['n', '']],
    ['operation type', ['n', undefined]],
    ['long name', ['x'.repeat(SPAN_TEXT_MAX_UNITS + 1), 'o']],
    ['attributes null', ['n', 'o', null]],
    ['attributes array', ['n', 'o', []]],
    ['attribute value', ['n', 'o', { a: {} }]],
    ['attribute NaN', ['n', 'o', { a: Number.NaN }]],
  ])('rejects an invalid %s before the bridge', async (_what, args) => {
    const { mock, bugsee } = await launched();
    const call = (bugsee.startTransaction as (...a: unknown[]) => Promise<unknown>)(...(args as unknown[]));
    expect(await rejection(call)).toBe('bugsee.startTransaction.invalid');
    expect(mock.named('startTransaction')).toHaveLength(0);
  });
  it('accepts a name of exactly the limit and replaces lone surrogates', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.startTransaction('x'.repeat(SPAN_TEXT_MAX_UNITS), 'a\ud800b');
    const sent = args(mock, 'startTransaction')[0] as { name: string; operation: string };
    expect(sent.name).toHaveLength(SPAN_TEXT_MAX_UNITS);
    expect(sent.operation).toBe('a\ufffdb');
  });
  it('passes a native failure on as a code only', async () => {
    const { mock, bugsee } = await launched();
    mock.rejects['startTransaction'] = new BugseeError('bugsee.startTransaction.failed');
    expect(await rejection(bugsee.startTransaction('n', 'o'))).toBe('bugsee.startTransaction.failed');
    mock.rejects['startTransaction'] = new Error('native text with /private/path');
    expect(await rejection(bugsee.startTransaction('n', 'o'))).toBe('bugsee.startTransaction.failed');
  });
  it('fails when native answers without a handle', async () => {
    const { mock, bugsee } = await launched();
    mock.spanAnswer = { handle: '' };
    expect(await rejection(bugsee.startTransaction('n', 'o'))).toBe('bugsee.startTransaction.failed');
    mock.spanAnswer = undefined;
    expect(await rejection(bugsee.startTransaction('n', 'o'))).toBe('bugsee.startTransaction.failed');
  });
  it('returns an inert transaction when the SDK gives no span (unavailable)', async () => {
    const lines: string[] = [];
    const { mock, bugsee } = await launched('android', (l) => lines.push(l));
    mock.rejects['startTransaction'] = new BugseeError('bugsee.startTransaction.unavailable');
    const tx = await bugsee.startTransaction('n', 'o');
    expect(tx.spanId).toBe('');
    expect(tx.sampled).toBe(false);
    await tx.setAttribute('a', 1);
    await tx.finish();
    expect(mock.named('updateSpan')).toHaveLength(0);
    expect(mock.named('finishSpan')).toHaveLength(0);
    expect(lines.filter((l) => l.includes('startTransaction unavailable'))).toHaveLength(1);
  });
});

describe('inert spans', () => {
  it('on the web: validates, calls nothing native, never throws, one diagnostic when made', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'web', sink: (l) => lines.push(l) });
    const tx = await bugsee.startTransaction('n', 'o');
    expect(tx.spanId).toBe('');
    expect(tx.traceId).toBe('');
    expect(tx.sampled).toBe(false);
    const child = await tx.startChild('c', 'd');
    await child.setName('x');
    await child.setDescription(null);
    await child.setAttribute('k', 'v');
    await child.setStatus('error');
    await child.finish('cancelled');
    await tx.finish();
    expect(mock.calls.filter((c) => /Span|Transaction/.test(c.method))).toEqual([]);
    expect(lines.filter((l) => l.includes('startTransaction unsupported'))).toHaveLength(1);
    expect(await rejection(bugsee.startTransaction('', 'o'))).toBe('bugsee.startTransaction.invalid');
    expect(await rejection(child.setStatus('nope' as never))).toBe('bugsee.updateSpan.invalid');
  });
  it('before a native launch: an inert transaction, nothing native', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', sink: (l) => lines.push(l) });
    const tx = await bugsee.startTransaction('n', 'o');
    await tx.setStatus('ok');
    expect(mock.named('startTransaction')).toHaveLength(0);
    expect(lines).toContain('bugsee: startTransaction skipped: not launched');
  });
  it('after a native stop: an inert transaction again', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.stop();
    await bugsee.startTransaction('n', 'o');
    expect(mock.named('startTransaction')).toHaveLength(0);
  });
  it('an inert span is spent by finish like a live one', async () => {
    const { bugsee } = await launched('web');
    const tx = await bugsee.startTransaction('n', 'o');
    await tx.finish();
    await tx.finish(); // resolves
    expect(await rejection(tx.setName('x'))).toBe('bugsee.updateSpan.stale');
    expect(await rejection(tx.startChild('c'))).toBe('bugsee.startChildSpan.stale');
  });
});

describe('the span handle', () => {
  it('a relaunch ends with the plain native stop; a call on a span opened before it is passed to native, and native\'s stale answer comes back as it is', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    await bugsee.relaunch({ 'com.bugsee.option.capture.crash-signals': 128 });
    expect(mock.named('stop')).toHaveLength(1); // the one native stop that releases the spans
    mock.rejects['updateSpan'] = { code: 'bugsee.updateSpan.stale' }; // what native answers for a released handle
    expect(await rejection(tx.setName('x'))).toBe('bugsee.updateSpan.stale');
    expect(mock.named('updateSpan')).toHaveLength(1); // it was native that refused, not the facade
  });
  async function tx() {
    const ctx = await launched();
    const span = await ctx.bugsee.startTransaction('n', 'o');
    return { ...ctx, span };
  }
  it('setters send one patch each with the handle', async () => {
    const { mock, span } = await tx();
    await span.setName('renamed');
    await span.setDescription('desc');
    await span.setDescription(null);
    await span.setAttribute('k', 1.5);
    await span.setAttribute('s', 'x');
    await span.setStatus('deadlineExceeded');
    expect(args(mock, 'updateSpan')).toEqual([
      { handle: 'sp-1', json: '{"name":"renamed"}' },
      { handle: 'sp-1', json: '{"description":"desc"}' },
      { handle: 'sp-1', json: '{"description":null}' },
      { handle: 'sp-1', json: '{"attributeName":"k","attributeJson":"1.5"}' },
      { handle: 'sp-1', json: '{"attributeName":"s","attributeJson":"\\"x\\""}' },
      { handle: 'sp-1', json: '{"status":4}' },
    ]);
  });
  it('every status maps to the SDK integer', async () => {
    const { mock, span } = await tx();
    for (const status of Object.keys(SPAN_STATUS_CODES)) await span.setStatus(status as never);
    expect(args(mock, 'updateSpan').map((c) => (JSON.parse((c as { json: string }).json) as { status: number }).status)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it.each([
    ['empty name', (s: any) => s.setName('')],
    ['name type', (s: any) => s.setName(5)],
    ['description type', (s: any) => s.setDescription(5)],
    ['description undefined', (s: any) => s.setDescription(undefined)],
    ['long description', (s: any) => s.setDescription('x'.repeat(SPAN_TEXT_MAX_UNITS + 1))],
    ['attribute name', (s: any) => s.setAttribute('', 1)],
    ['attribute value', (s: any) => s.setAttribute('a', null)],
    ['attribute infinity', (s: any) => s.setAttribute('a', Infinity)],
    ['status', (s: any) => s.setStatus('fine')],
    ['status number', (s: any) => s.setStatus(0)],
    ['status __proto__', (s: any) => s.setStatus('__proto__')],
  ])('rejects invalid %s before the bridge', async (_what, call) => {
    const { mock, span } = await tx();
    expect(await rejection(call(span))).toBe('bugsee.updateSpan.invalid');
    expect(mock.named('updateSpan')).toHaveLength(0);
  });
  it('invalid wins over stale', async () => {
    const { span } = await tx();
    await span.finish();
    expect(await rejection(span.setName(''))).toBe('bugsee.updateSpan.invalid');
    expect(await rejection(span.setName('ok'))).toBe('bugsee.updateSpan.stale');
  });
  it('calls reach native in the order they were made', async () => {
    const { mock, span } = await tx();
    const gate = deferred<void>();
    mock.holds['updateSpan'] = gate.promise;
    const a = span.setName('a');
    const b = span.setStatus('error');
    const f = span.finish('timeout');
    await flushMicrotasks();
    expect(mock.calls.map((c) => c.method).filter((m) => /Span/.test(m) && m !== 'startTransaction')).toEqual(['updateSpan']);
    delete mock.holds['updateSpan'];
    gate.resolve();
    await Promise.all([a, b, f]);
    expect(mock.calls.map((c) => c.method).filter((m) => /Span/.test(m) && m !== 'startTransaction')).toEqual(['updateSpan', 'updateSpan', 'finishSpan']);
    expect(args(mock, 'finishSpan')).toEqual([{ handle: 'sp-1', status: 2 }]);
  });
  it('a parent finish goes after what was already asked of its children', async () => {
    const { mock, span } = await tx();
    mock.spanAnswer = { handle: 'sp-2', spanId: 's2', traceId: 't1' };
    const child = await span.startChild('db');
    const gate = deferred<void>();
    mock.holds['updateSpan'] = gate.promise;
    const a = child.setStatus('error');
    const b = child.finish();
    const c = span.finish();
    await flushMicrotasks();
    expect(mock.calls.map((x) => x.method).filter((m) => m === 'finishSpan')).toEqual([]);
    delete mock.holds['updateSpan'];
    gate.resolve();
    await Promise.all([a, b, c]);
    expect(args(mock, 'finishSpan').map((x) => (x as { handle: string }).handle)).toEqual(['sp-2', 'sp-1']);
  });
  it('a parent forgets a child once it is finished or native dropped it', async () => {
    const { mock, span } = await tx();
    const open: Awaited<ReturnType<typeof span.startChild>>[] = [];
    for (let i = 0; i < 3; i++) {
      mock.spanAnswer = { handle: `sp-${i + 2}`, spanId: `s${i + 2}`, traceId: 't1' };
      open.push(await span.startChild('c'));
    }
    expect(trackedChildren(span)).toBe(3);
    await open[0]!.finish();
    expect(trackedChildren(span)).toBe(2);
    mock.rejects['updateSpan'] = new BugseeError('bugsee.updateSpan.stale');
    expect(await rejection(open[1]!.setName('x'))).toBe('bugsee.updateSpan.stale');
    expect(trackedChildren(span)).toBe(1);
    delete mock.rejects['updateSpan'];
    await span.finish();
    expect(trackedChildren(span)).toBe(0);
    expect(args(mock, 'finishSpan').map((x) => (x as { handle: string }).handle)).toEqual(['sp-2', 'sp-1']);
  });
  it('an unavailable answer to a setter (an SDK without it) is passed on and the span stays usable', async () => {
    const { mock, span } = await tx();
    mock.rejects['updateSpan'] = new BugseeError('bugsee.updateSpan.unavailable');
    expect(await rejection(span.setDescription('d'))).toBe('bugsee.updateSpan.unavailable');
    delete mock.rejects['updateSpan'];
    await span.setName('n');
    expect(mock.named('updateSpan')).toHaveLength(2);
  });
  it('a parent finish also waits for its grandchildren', async () => {
    const { mock, span } = await tx();
    mock.spanAnswer = { handle: 'sp-2', spanId: 's2', traceId: 't1' };
    const child = await span.startChild('a');
    mock.spanAnswer = { handle: 'sp-3', spanId: 's3', traceId: 't1' };
    const grand = await child.startChild('b');
    const gate = deferred<void>();
    mock.holds['updateSpan'] = gate.promise;
    const a = grand.setStatus('error');
    const b = grand.finish();
    const c = span.finish();
    await flushMicrotasks();
    expect(args(mock, 'finishSpan')).toEqual([]);
    delete mock.holds['updateSpan'];
    gate.resolve();
    await Promise.all([a, b, c]);
    expect(args(mock, 'finishSpan').map((x) => (x as { handle: string }).handle)).toEqual(['sp-3', 'sp-1']);
  });
  it('finish without a status sends null; a second finish resolves and sends nothing', async () => {
    const { mock, span } = await tx();
    await span.finish();
    await span.finish('error');
    expect(args(mock, 'finishSpan')).toEqual([{ handle: 'sp-1', status: null }]);
  });
  it('after finish every other call is stale and sends nothing', async () => {
    const { mock, span } = await tx();
    await span.finish();
    expect(await rejection(span.setName('x'))).toBe('bugsee.updateSpan.stale');
    expect(await rejection(span.setDescription('x'))).toBe('bugsee.updateSpan.stale');
    expect(await rejection(span.setAttribute('a', 1))).toBe('bugsee.updateSpan.stale');
    expect(await rejection(span.setStatus('ok'))).toBe('bugsee.updateSpan.stale');
    expect(await rejection(span.startChild('c'))).toBe('bugsee.startChildSpan.stale');
    expect(mock.named('updateSpan')).toHaveLength(0);
    expect(mock.named('startChildSpan')).toHaveLength(0);
  });
  it('a native stale answer spends the handle; finish then resolves', async () => {
    const { mock, span } = await tx();
    mock.rejects['updateSpan'] = new BugseeError('bugsee.updateSpan.stale');
    expect(await rejection(span.setName('x'))).toBe('bugsee.updateSpan.stale');
    delete mock.rejects['updateSpan'];
    expect(await rejection(span.setName('y'))).toBe('bugsee.updateSpan.stale');
    expect(mock.named('updateSpan')).toHaveLength(1); // the second was refused in JS
    await span.finish();
    expect(mock.named('finishSpan')).toHaveLength(0);
  });
  it('finish resolves when native says the handle is already gone', async () => {
    const { mock, span } = await tx();
    mock.rejects['finishSpan'] = new BugseeError('bugsee.finishSpan.stale');
    await span.finish();
  });
  it('a failed finish rejects with the code and the span stays spent', async () => {
    const { mock, span } = await tx();
    mock.rejects['finishSpan'] = new BugseeError('bugsee.finishSpan.failed');
    expect(await rejection(span.finish())).toBe('bugsee.finishSpan.failed');
    expect(await rejection(span.setName('x'))).toBe('bugsee.updateSpan.stale');
  });
  it('a hostile native reject becomes a code only', async () => {
    const { mock, span } = await tx();
    mock.rejects['updateSpan'] = { get code(): string { throw new Error('boom /secret'); } };
    const c = await rejection(span.setName('x'));
    expect(c).toBe('bugsee.updateSpan.failed');
  });
});

describe('child spans', () => {
  it('starts a child under the parent handle and gives it its own handle', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    mock.spanAnswer = { handle: 'sp-2', spanId: 's2', traceId: 't1' };
    const child = await tx.startChild('db', 'select');
    expect(child.spanId).toBe('s2');
    expect(args(mock, 'startChildSpan')).toEqual([{ handle: 'sp-1', operation: 'db', description: 'select' }]);
    await child.setStatus('error');
    await child.finish();
    expect(args(mock, 'updateSpan')).toEqual([{ handle: 'sp-2', json: '{"status":1}' }]);
    expect(args(mock, 'finishSpan')).toEqual([{ handle: 'sp-2', status: null }]);
  });
  it('sends a null description when none is given', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    await tx.startChild('db');
    expect(args(mock, 'startChildSpan')).toEqual([{ handle: 'sp-1', operation: 'db', description: null }]);
  });
  it('rejects bad arguments before the bridge', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    expect(await rejection(tx.startChild(''))).toBe('bugsee.startChildSpan.invalid');
    expect(await rejection(tx.startChild('c', 5 as never))).toBe('bugsee.startChildSpan.invalid');
    expect(mock.named('startChildSpan')).toHaveLength(0);
  });
  it('a child start waits behind the parent calls made before it', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    const gate = deferred<void>();
    mock.holds['updateSpan'] = gate.promise;
    const set = tx.setName('a');
    const child = tx.startChild('c');
    await flushMicrotasks();
    expect(mock.named('startChildSpan')).toHaveLength(0);
    delete mock.holds['updateSpan'];
    gate.resolve();
    await Promise.all([set, child]);
    expect(mock.named('startChildSpan')).toHaveLength(1);
  });
  it('a child whose parent native dropped is stale on the first call, and the child start rejects stale', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    mock.rejects['startChildSpan'] = new BugseeError('bugsee.startChildSpan.stale');
    expect(await rejection(tx.startChild('c'))).toBe('bugsee.startChildSpan.stale');
    expect(await rejection(tx.setName('x'))).toBe('bugsee.updateSpan.stale');
  });
  it('an unavailable child start gives an inert child', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    mock.rejects['startChildSpan'] = new BugseeError('bugsee.startChildSpan.unavailable');
    const child = await tx.startChild('c');
    expect(child.spanId).toBe('');
    await child.setName('x');
    expect(mock.named('updateSpan')).toHaveLength(0);
    await tx.setName('still live');
    expect(mock.named('updateSpan')).toHaveLength(1);
  });
  it('a failed child start rejects with the code and leaves the parent usable', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    mock.rejects['startChildSpan'] = new BugseeError('bugsee.startChildSpan.failed');
    expect(await rejection(tx.startChild('c'))).toBe('bugsee.startChildSpan.failed');
    await tx.setName('x');
    expect(mock.named('updateSpan')).toHaveLength(1);
  });
  it('a child answer without a handle fails', async () => {
    const { mock, bugsee } = await launched();
    const tx = await bugsee.startTransaction('n', 'o');
    mock.spanAnswer = {};
    expect(await rejection(tx.startChild('c'))).toBe('bugsee.startChildSpan.failed');
  });
});
