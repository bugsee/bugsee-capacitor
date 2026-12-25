// Created reports (contract A37): Bugsee.createReport() and the handle. Validation before the bridge, ordering, the attachment budget,
// stale and spent handles, the inert report where there is no native SDK, codes only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { CLOSING_WAIT_MAX_MS } from '../packages/plugin/src/reports';
import { BugseeError } from '../packages/plugin/src/core/index';
import type { CreatedReport } from '../packages/plugin/src/created-report';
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

const b64 = (bytes: number): string => Buffer.alloc(bytes, 1).toString('base64');

async function report(platform = 'android') {
  const ctx = await launched(platform);
  const created = await ctx.bugsee.createReport();
  return { ...ctx, created };
}

describe('a discard or upload that was not awaited', () => {
  it('reaches native before the next createReport does', async () => {
    const { mock, bugsee, created } = await report();
    const gate = deferred<void>();
    mock.holds['updateReport'] = gate.promise;
    const pending = created.setSummary('s'); // holds the handle's queue: the discard below is not yet made
    const discarded = created.discard();
    const next = bugsee.createReport();
    await flushMicrotasks();
    expect(mock.named('createReport')).toHaveLength(1); // only the closing hook keeps the create back
    gate.resolve();
    await Promise.all([pending, discarded, next]);
    expect(mock.calls.map((c) => c.method).filter((m) => m === 'discardReport' || m === 'createReport')).toEqual([
      'createReport',
      'discardReport',
      'createReport',
    ]);
  });
  it('waits only until the upload call is made, not until it answers (native frees the slot when it takes the report)', async () => {
    const { mock, bugsee, created } = await report();
    const gate = deferred<void>();
    mock.holds['uploadReport'] = gate.promise;
    const uploaded = created.upload();
    const next = bugsee.createReport();
    await next;
    expect(mock.calls.map((c) => c.method).filter((m) => m === 'uploadReport' || m === 'createReport')).toEqual([
      'createReport',
      'uploadReport',
      'createReport',
    ]);
    gate.resolve();
    await uploaded;
  });
});

describe('a create that waits for an upload or discard that was not awaited', () => {
  afterEach(() => vi.useRealTimers());

  it('waits at most the bounded time when an earlier call on that handle is never answered, then goes on and says so once', async () => {
    const lines: string[] = [];
    const { mock, bugsee, created } = await (async () => {
      const ctx = await launched('android', (l) => lines.push(l));
      return { ...ctx, created: await ctx.bugsee.createReport() };
    })();
    vi.useFakeTimers();
    mock.holds['updateReport'] = new Promise<void>(() => undefined); // native never answers it
    void created.setSummary('s').catch(() => undefined);
    void created.discard().catch(() => undefined);
    let made = false;
    const next = bugsee.createReport().then((h) => ((made = true), h));
    await vi.advanceTimersByTimeAsync(CLOSING_WAIT_MAX_MS - 1);
    expect(made).toBe(false);
    expect(mock.named('createReport')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(mock.named('createReport')).toHaveLength(2);
    expect(lines.filter((l) => l.includes('closing wait expired'))).toHaveLength(1);
    // a later create does not wait that long again for the same stuck call
    const again = bugsee.createReport();
    await flushMicrotasks();
    await again;
    expect(mock.named('createReport')).toHaveLength(3);
  });

  it('does not wait the bound, and leaves no timer, when the call is made in time', async () => {
    vi.useFakeTimers();
    const ctx = await launched();
    const created = await ctx.bugsee.createReport();
    const before = vi.getTimerCount(); // whatever the facade itself keeps
    await created.discard();
    await ctx.bugsee.createReport();
    expect(vi.getTimerCount()).toBe(before);
    expect(ctx.mock.named('createReport')).toHaveLength(2);
  });
});

describe('a file whose own name has a control character', () => {
  it('is attached under a fixed name when the caller gave none', async () => {
    const { mock, created } = await report();
    await created.addFileAttachment('/tmp/a\tb.txt');
    expect(mock.named('addAttachment')).toHaveLength(1);
    expect(JSON.stringify(mock.named('addAttachment')[0])).toContain('"attachment"');
  });
});

describe('a file whose own name is too long', () => {
  it('is attached under a fixed name when the caller gave none, and refused when the caller gave that name', async () => {
    const { mock, created } = await report();
    await created.addFileAttachment('/tmp/' + 'a'.repeat(300));
    expect(JSON.stringify(mock.named('addAttachment')[0])).toContain('"attachment"');
    expect(await rejection(created.addFileAttachment('/tmp/x', { name: 'a'.repeat(256) }))).toBe('bugsee.addAttachment.invalid');
  });
});

describe('a handle that native reports stale', () => {
  it('is spent: later calls reject stale without crossing, and discard does nothing', async () => {
    const { mock, created } = await report();
    mock.rejects['readReport'] = { code: 'bugsee.readReport.stale' };
    expect(await rejection(created.read())).toBe('bugsee.readReport.stale');
    const crossed = mock.calls.length;
    expect(await rejection(created.addDataAttachment('aGk=', { name: 'x' }))).toBe('bugsee.addAttachment.stale');
    await created.discard();
    expect(mock.calls.length).toBe(crossed);
  });
});

describe('read', () => {
  it('keeps an attribute named __proto__', async () => {
    const { mock, created } = await report();
    mock.reportJson = '{"attributes":{"__proto__":"x","a":1}}';
    const snapshot = await created.read();
    expect(Object.keys(snapshot.attributes).sort()).toEqual(['__proto__', 'a']);
  });
});

describe('Bugsee.createReport', () => {
  it('asks native for a report with the default time to live (ten minutes)', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.createReport();
    expect(mock.named('createReport').map((c) => c.args)).toEqual([{ timeToLiveMs: 600000 }]);
  });
  it('sends an explicit time to live, both ends of the range included', async () => {
    const { mock, bugsee } = await launched('ios');
    await bugsee.createReport({ timeToLiveMs: 1000 });
    mock.createdHandle = 'cr-2';
    await bugsee.createReport({ timeToLiveMs: 3600000 });
    expect(mock.named('createReport').map((c) => (c.args as { timeToLiveMs: number }).timeToLiveMs)).toEqual([1000, 3600000]);
  });
  it.each([
    ['zero', 0],
    ['below a second', 999],
    ['above an hour', 3600001],
    ['a fraction', 1500.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a string', '5000'],
    ['null', null],
  ])('rejects %s as a time to live with bugsee.createReport.invalid and sends nothing', async (_name, ttl) => {
    const { mock, bugsee } = await launched();
    expect(await rejection(bugsee.createReport({ timeToLiveMs: ttl as never }))).toBe('bugsee.createReport.invalid');
    expect(mock.named('createReport')).toEqual([]);
  });
  it.each([['null', null], ['an array', []], ['a string', 'x']])('rejects %s as the options', async (_name, options) => {
    const { bugsee } = await launched();
    expect(await rejection(bugsee.createReport(options as never))).toBe('bugsee.createReport.invalid');
  });
  it('rejects a throwing options getter without reading its error', async () => {
    const { bugsee } = await launched();
    const options = {
      get timeToLiveMs(): number {
        throw new Error('secret');
      },
    };
    expect(await rejection(bugsee.createReport(options))).toBe('bugsee.createReport.invalid');
  });
  it('passes native codes through: unavailable (busy), failed', async () => {
    const { mock, bugsee } = await launched();
    mock.rejects['createReport'] = { code: 'bugsee.createReport.unavailable' };
    expect(await rejection(bugsee.createReport())).toBe('bugsee.createReport.unavailable');
    mock.rejects['createReport'] = { code: 'bugsee.createReport.failed', message: 'secret native text' };
    expect(await rejection(bugsee.createReport())).toBe('bugsee.createReport.failed');
    mock.rejects['createReport'] = new Error('secret native text');
    expect(await rejection(bugsee.createReport())).toBe('bugsee.createReport.failed');
  });
  it('rejects failed when native answers no handle', async () => {
    const { mock, bugsee } = await launched();
    for (const bad of [undefined, null, '', 5]) {
      mock.createdHandle = bad;
      expect(await rejection(bugsee.createReport())).toBe('bugsee.createReport.failed');
    }
  });
  it('returns an inert report before a native launch, with one diagnostic, and sends nothing', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', sink: (l) => lines.push(l) });
    const created = await bugsee.createReport();
    await created.setSummary('x');
    await created.addDataAttachment(b64(3), { name: 'a.bin' });
    await created.upload();
    expect(mock.calls).toEqual([]);
    expect(lines).toEqual(['bugsee: createReport skipped: not launched']);
  });
  it('returns an inert report on the web: validated, nothing native, reads as empty', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'web', sink: (l) => lines.push(l) });
    const created = await bugsee.createReport({ timeToLiveMs: 2000 });
    expect(await rejection(bugsee.createReport({ timeToLiveMs: 1 }))).toBe('bugsee.createReport.invalid');
    expect(await rejection(created.setSeverity(9))).toBe('bugsee.updateReport.invalid');
    await created.setSummary('s');
    expect(await created.read()).toEqual({ summary: null, description: null, severity: null, labels: [], attributes: {}, attachmentNames: [], videoIncluded: true });
    await created.discard();
    expect(mock.calls).toEqual([]);
    expect(lines.filter((l) => l.includes('unsupported'))).toHaveLength(1);
  });
  it('returns an inert report after a native stop', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.stop();
    const before = mock.calls.length;
    const created = await bugsee.createReport();
    await created.setSummary('x');
    expect(mock.calls.length).toBe(before);
  });
});

describe('a create that waited for an earlier call', () => {
  it('re-checks the launch state after the wait: a stop that succeeded meanwhile gives an inert report', async () => {
    const { mock, bugsee, created } = await report();
    const gate = deferred<void>();
    mock.holds['updateReport'] = gate.promise;
    const pending = created.setSummary('s'); // holds the handle's queue, so the upload below is not yet made
    const uploaded = created.upload();
    const next = bugsee.createReport();
    await flushMicrotasks();
    await bugsee.stop();
    gate.resolve();
    await Promise.all([pending, uploaded]);
    const inert = await next;
    expect(mock.named('createReport')).toHaveLength(1);
    expect((await inert.read()).attachmentNames).toEqual([]);
  });
});

describe('CreatedReport setters', () => {
  it('send one patch per call, as JSON text, with the handle', async () => {
    const { mock, created } = await report();
    await created.setSummary('sum');
    await created.setDescription('desc');
    await created.setSummary(null);
    await created.setSeverity(4);
    await created.setLabels(['a', 'b c']);
    await created.setVideoIncluded(false);
    await created.setAttribute('plan', 'pro');
    await created.setAttribute('seats', 3);
    await created.setAttribute('ok', true);
    await created.removeAttribute('plan');
    await created.clearAttributes();
    const sent = mock.named('updateReport').map((c) => {
      const a = c.args as { handle: string; json: string };
      return [a.handle, JSON.parse(a.json)];
    });
    expect(sent).toEqual([
      ['cr-1', { summary: 'sum' }],
      ['cr-1', { description: 'desc' }],
      ['cr-1', { summary: null }],
      ['cr-1', { severity: 4 }],
      ['cr-1', { labels: ['a', 'b c'] }],
      ['cr-1', { videoIncluded: false }],
      ['cr-1', { attributeName: 'plan', attributeJson: '"pro"' }],
      ['cr-1', { attributeName: 'seats', attributeJson: '3' }],
      ['cr-1', { attributeName: 'ok', attributeJson: 'true' }],
      ['cr-1', { removeAttribute: 'plan' }],
      ['cr-1', { clearAttributes: true }],
    ]);
  });
  it('accepts both ends of the severity range and an empty label list', async () => {
    const { mock, created } = await report();
    await created.setSeverity(1);
    await created.setSeverity(5);
    await created.setLabels([]);
    expect(mock.named('updateReport')).toHaveLength(3);
  });
  it('replaces lone surrogates before the text crosses', async () => {
    const { mock, created } = await report();
    await created.setSummary('a\ud800b');
    await created.setLabels(['x\udc00']);
    await created.setAttribute('k\ud800', 'v\udc00');
    const texts = mock.named('updateReport').map((c) => (c.args as { json: string }).json);
    expect(texts).toEqual(['{"summary":"a\ufffdb"}', '{"labels":["x\ufffd"]}', '{"attributeName":"k\ufffd","attributeJson":"\\"v\ufffd\\""}']);
  });
  it.each([
    ['a number summary', (r: CreatedReport) => r.setSummary(5 as never)],
    ['an undefined summary', (r: CreatedReport) => r.setSummary(undefined as never)],
    ['an object description', (r: CreatedReport) => r.setDescription({} as never)],
    ['severity 0', (r: CreatedReport) => r.setSeverity(0)],
    ['severity 6', (r: CreatedReport) => r.setSeverity(6)],
    ['a fractional severity', (r: CreatedReport) => r.setSeverity(2.5)],
    ['a string severity', (r: CreatedReport) => r.setSeverity('3' as never)],
    ['labels that are not an array', (r: CreatedReport) => r.setLabels('a' as never)],
    ['an empty label', (r: CreatedReport) => r.setLabels([''])],
    ['a non-string label', (r: CreatedReport) => r.setLabels([1 as never])],
    ['videoIncluded as a string', (r: CreatedReport) => r.setVideoIncluded('no' as never)],
    ['an empty attribute name', (r: CreatedReport) => r.setAttribute('', 1)],
    ['an object attribute value', (r: CreatedReport) => r.setAttribute('a', {} as never)],
    ['a NaN attribute value', (r: CreatedReport) => r.setAttribute('a', Number.NaN)],
    ['an overlong attribute string', (r: CreatedReport) => r.setAttribute('a', 'x'.repeat(1025))],
    ['an empty name to remove', (r: CreatedReport) => r.removeAttribute('')],
  ])('rejects %s with bugsee.updateReport.invalid and sends nothing', async (_name, call) => {
    const { mock, created } = await report();
    expect(await rejection(call(created))).toBe('bugsee.updateReport.invalid');
    expect(mock.named('updateReport')).toEqual([]);
  });
  it('names the field in the diagnostic, never the value', async () => {
    const lines: string[] = [];
    const { created } = await (async () => {
      const ctx = await launched('android', (l) => lines.push(l));
      return { created: await ctx.bugsee.createReport() };
    })();
    await rejection(created.setSummary('ok').then(() => created.setSeverity(77)));
    expect(lines).toContain('bugsee: updateReport invalid severity');
    expect(lines.join('\n')).not.toContain('77');
  });
});

describe('CreatedReport.read', () => {
  it('parses the snapshot', async () => {
    const { mock, created } = await report();
    mock.reportJson = JSON.stringify({
      summary: 's',
      description: 'd',
      severity: 3,
      labels: ['a'],
      attributes: { n: 1, s: 'x', b: false },
      attachmentNames: ['f.txt'],
      videoIncluded: false,
    });
    expect(await created.read()).toEqual({
      summary: 's',
      description: 'd',
      severity: 3,
      labels: ['a'],
      attributes: { n: 1, s: 'x', b: false },
      attachmentNames: ['f.txt'],
      videoIncluded: false,
    });
    expect(mock.named('readReport').map((c) => c.args)).toEqual([{ handle: 'cr-1' }]);
  });
  it('reads iOS severity 0 as unset and Android 0 as unknown, both null', async () => {
    for (const platform of ['ios', 'android']) {
      const { mock, created } = await report(platform);
      mock.reportJson = JSON.stringify({ severity: 0 });
      expect((await created.read()).severity).toBeNull();
    }
  });
  it('leaves a field of the wrong shape at its default and drops non-scalar attributes', async () => {
    const { mock, created } = await report();
    mock.reportJson = JSON.stringify({ summary: 5, description: [], severity: 'high', labels: 'x', attributes: { a: {}, b: 1, c: null }, attachmentNames: [1, 'f'], videoIncluded: 'no' });
    expect(await created.read()).toEqual({
      summary: null,
      description: null,
      severity: null,
      labels: [],
      attributes: { b: 1 },
      attachmentNames: ['f'],
      videoIncluded: true,
    });
  });
  it.each([['not JSON', 'nope'], ['an array', '[]'], ['null', 'null'], ['a number', 5], ['nothing', undefined]])('rejects bugsee.readReport.failed for %s', async (_n, json) => {
    const { mock, created } = await report();
    mock.reportJson = json;
    expect(await rejection(created.read())).toBe('bugsee.readReport.failed');
  });
});

describe('ordering', () => {
  it('sends calls to native in the order they were made, each after the one before settled', async () => {
    const { mock, created } = await report();
    const gate = deferred<Record<string, never>>();
    const seen: string[] = [];
    mock.bridge.updateReport = (args: { json: string }) => {
      seen.push(`start ${args.json}`);
      return seen.length === 1 ? gate.promise.then(() => ({}) as never).finally(() => seen.push('end first')) : Promise.resolve({} as never);
    };
    const a = created.setSummary('one');
    const b = created.setDescription('two');
    await flushMicrotasks();
    expect(seen).toEqual(['start {"summary":"one"}']);
    gate.resolve({});
    await Promise.all([a, b]);
    expect(seen).toEqual(['start {"summary":"one"}', 'end first', 'start {"description":"two"}']);
  });
  it('keeps going after a rejected call', async () => {
    const { mock, created } = await report();
    mock.rejects['updateReport'] = { code: 'bugsee.updateReport.failed' };
    const first = created.setSummary('a');
    const second = created.setSummary('b');
    expect(await rejection(first)).toBe('bugsee.updateReport.failed');
    delete mock.rejects['updateReport'];
    await second.catch(() => undefined);
    expect(mock.named('updateReport')).toHaveLength(2);
  });
  it('sends an update made before upload() ahead of it', async () => {
    const { mock, created } = await report();
    void created.setSummary('s');
    await created.upload();
    expect(mock.calls.map((c) => c.method).filter((m) => m === 'updateReport' || m === 'uploadReport')).toEqual(['updateReport', 'uploadReport']);
  });
});

describe('attachments', () => {
  it('sends a path attachment with the file name as its name and no data', async () => {
    const { mock, created } = await report();
    await created.addFileAttachment('/data/user/0/app/files/log.txt');
    await created.addFileAttachment('file:///tmp/a%20b.txt', { name: 'renamed.txt' });
    expect(mock.named('addAttachment').map((c) => c.args)).toEqual([
      { handle: 'cr-1', name: 'log.txt', data: null, path: '/data/user/0/app/files/log.txt' },
      { handle: 'cr-1', name: 'renamed.txt', data: null, path: '/tmp/a b.txt' },
    ]);
  });
  it('sends a data attachment with its name and no path', async () => {
    const { mock, created } = await report('ios');
    await created.addDataAttachment('aGVsbG8=', { name: 'hello.txt' });
    expect(mock.named('addAttachment').map((c) => c.args)).toEqual([{ handle: 'cr-1', name: 'hello.txt', data: 'aGVsbG8=', path: null }]);
  });
  it('accepts exactly 3 MB of data and an empty attachment', async () => {
    const { mock, created } = await report();
    await created.addDataAttachment(b64(3 * 1024 * 1024), { name: 'big' });
    await created.addDataAttachment('', { name: 'empty' });
    expect(mock.named('addAttachment')).toHaveLength(2);
  });
  it.each([
    ['data over 3 MB', (r: CreatedReport) => r.addDataAttachment(b64(3 * 1024 * 1024 + 1), { name: 'n' })],
    ['non-canonical base64', (r: CreatedReport) => r.addDataAttachment('abc', { name: 'n' })],
    ['data that is not a string', (r: CreatedReport) => r.addDataAttachment(5 as never, { name: 'n' })],
    ['data with no name', (r: CreatedReport) => r.addDataAttachment('aGk=', {} as never)],
    ['data with an empty name', (r: CreatedReport) => r.addDataAttachment('aGk=', { name: '' })],
    ['data with a name over 255 units', (r: CreatedReport) => r.addDataAttachment('aGk=', { name: 'x'.repeat(256) })],
    ['a name with a control character', (r: CreatedReport) => r.addDataAttachment('aGk=', { name: 'a\nb' })],
    ['data with no options', (r: CreatedReport) => r.addDataAttachment('aGk=', undefined as never)],
    ['a relative path', (r: CreatedReport) => r.addFileAttachment('relative/file.txt')],
    ['a content URI', (r: CreatedReport) => r.addFileAttachment('content://x/y')],
    ['a remote file URL', (r: CreatedReport) => r.addFileAttachment('file://host/etc/passwd')],
    ['a path with a NUL byte', (r: CreatedReport) => r.addFileAttachment('/tmp/a\u0000b')],
    ['a directory-looking path', (r: CreatedReport) => r.addFileAttachment('/')],
    ['a path that is not a string', (r: CreatedReport) => r.addFileAttachment(5 as never)],
    ['a file name that is empty', (r: CreatedReport) => r.addFileAttachment('/tmp/a', { name: '' })],
    ['file options that are null', (r: CreatedReport) => r.addFileAttachment('/tmp/a', null as never)],
  ])('rejects %s with bugsee.addAttachment.invalid and sends nothing', async (_name, call) => {
    const { mock, created } = await report();
    expect(await rejection(call(created))).toBe('bugsee.addAttachment.invalid');
    expect(mock.named('addAttachment')).toEqual([]);
  });
  it('allows five attachments and refuses the sixth in the wrapper', async () => {
    const { mock, created } = await report();
    for (let i = 0; i < 5; i++) await created.addFileAttachment(`/tmp/f${i}.txt`);
    expect(await rejection(created.addFileAttachment('/tmp/f5.txt'))).toBe('bugsee.addAttachment.invalid');
    expect(await rejection(created.addDataAttachment('aGk=', { name: 'x' }))).toBe('bugsee.addAttachment.invalid');
    expect(mock.named('addAttachment')).toHaveLength(5);
  });
  it('counts attachments that are still in flight, so concurrent adds cannot pass five', async () => {
    const { mock, created } = await report();
    const gate = deferred<Record<string, never>>();
    mock.bridge.addAttachment = () => gate.promise as never;
    const adds = Array.from({ length: 7 }, (_, i) => created.addFileAttachment(`/tmp/c${i}.txt`).then(() => 'ok', (e: BugseeError) => e.code));
    await flushMicrotasks();
    gate.resolve({});
    const results = await Promise.all(adds);
    expect(results.filter((r) => r === 'ok')).toHaveLength(5);
    expect(results.filter((r) => r === 'bugsee.addAttachment.invalid')).toHaveLength(2);
  });
  it('gives the slot back when native refuses the attachment', async () => {
    const { mock, created } = await report();
    mock.rejects['addAttachment'] = { code: 'bugsee.addAttachment.invalid' };
    for (let i = 0; i < 6; i++) expect(await rejection(created.addFileAttachment(`/tmp/big${i}.bin`))).toBe('bugsee.addAttachment.invalid');
    delete mock.rejects['addAttachment'];
    for (let i = 0; i < 5; i++) await created.addFileAttachment(`/tmp/ok${i}.txt`);
    expect(mock.named('addAttachment')).toHaveLength(11);
  });
  it('lets the same file be attached twice (two slots)', async () => {
    const { mock, created } = await report();
    await created.addFileAttachment('/tmp/same.txt');
    await created.addFileAttachment('/tmp/same.txt');
    expect(mock.named('addAttachment')).toHaveLength(2);
  });
});

describe('spent and stale handles', () => {
  it('upload() sends one native upload and spends the handle', async () => {
    const { mock, created } = await report();
    await created.upload();
    expect(mock.named('uploadReport').map((c) => c.args)).toEqual([{ handle: 'cr-1' }]);
    for (const call of [
      () => created.setSummary('x'),
      () => created.read(),
      () => created.addFileAttachment('/tmp/a'),
      () => created.upload(),
    ]) {
      expect((await rejection(call())).endsWith('.stale')).toBe(true);
    }
    expect(mock.named('uploadReport')).toHaveLength(1);
    expect(mock.named('updateReport')).toEqual([]);
  });
  it('two overlapping upload() calls cross once and the second is stale', async () => {
    const { mock, created } = await report();
    const first = created.upload();
    const second = created.upload();
    expect(await rejection(second)).toBe('bugsee.uploadReport.stale');
    await first;
    expect(mock.named('uploadReport')).toHaveLength(1);
  });
  it('the handle stays spent when native rejects the upload', async () => {
    const { mock, created } = await report();
    mock.rejects['uploadReport'] = { code: 'bugsee.uploadReport.failed' };
    expect(await rejection(created.upload())).toBe('bugsee.uploadReport.failed');
    expect(await rejection(created.upload())).toBe('bugsee.uploadReport.stale');
    expect(mock.named('uploadReport')).toHaveLength(1);
  });
  it('a call made after upload() was called never reaches native, even if upload is still in flight', async () => {
    const { mock, created } = await report();
    const gate = deferred<Record<string, never>>();
    mock.bridge.uploadReport = () => gate.promise as never;
    const up = created.upload();
    expect(await rejection(created.setSummary('late'))).toBe('bugsee.updateReport.stale');
    gate.resolve({});
    await up;
    expect(mock.named('updateReport')).toEqual([]);
  });
  it('discard() releases once and is idempotent', async () => {
    const { mock, created } = await report();
    await created.discard();
    await created.discard();
    expect(mock.named('discardReport').map((c) => c.args)).toEqual([{ handle: 'cr-1' }]);
    expect(await rejection(created.setSummary('x'))).toBe('bugsee.updateReport.stale');
    expect(await rejection(created.upload())).toBe('bugsee.uploadReport.stale');
  });
  it('discard() after upload() sends nothing and resolves', async () => {
    const { mock, created } = await report();
    await created.upload();
    await created.discard();
    expect(mock.named('discardReport')).toEqual([]);
  });
  it('discard() resolves when native says the report is already gone, but not for other failures', async () => {
    const a = await report();
    a.mock.rejects['discardReport'] = { code: 'bugsee.discardReport.stale' };
    await a.created.discard();
    const b = await report();
    b.mock.rejects['discardReport'] = { code: 'bugsee.discardReport.failed' };
    expect(await rejection(b.created.discard())).toBe('bugsee.discardReport.failed');
  });
  it.each([
    ['updateReport', (r: CreatedReport) => r.setSummary('x')],
    ['readReport', (r: CreatedReport) => r.read()],
    ['addAttachment', (r: CreatedReport) => r.addFileAttachment('/tmp/a')],
    ['uploadReport', (r: CreatedReport) => r.upload()],
  ])('passes a native stale (time to live, stop, reload) of %s through with the operation named', async (operation, call) => {
    const { mock, created } = await report();
    mock.rejects[operation] = { code: `bugsee.${operation}.stale` };
    expect(await rejection(call(created))).toBe(`bugsee.${operation}.stale`);
    expect(mock.named(operation)).toHaveLength(1); // it crossed: the code came from native
  });
  it('never carries native text in a rejection or a diagnostic', async () => {
    const lines: string[] = [];
    const ctx = await launched('android', (l) => lines.push(l));
    const created = await ctx.bugsee.createReport();
    ctx.mock.rejects['updateReport'] = { code: 'bugsee.updateReport.failed', message: 'secret native text /private/path' };
    const caught = await created.setSummary('x').catch((e: unknown) => e as BugseeError);
    expect((caught as BugseeError).message).toBe('bugsee.updateReport.failed');
    ctx.mock.rejects['updateReport'] = new Error('secret native text /private/path');
    expect(await rejection(created.setSummary('y'))).toBe('bugsee.updateReport.failed');
    expect(lines.join('\n')).not.toContain('secret');
    expect(lines.join('\n')).not.toContain('/private');
  });
});
