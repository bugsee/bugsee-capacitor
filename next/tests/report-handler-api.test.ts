// The report handler (contract A52): Bugsee.setReportHandler(). Validation before the bridge, the phases native is told, one answer per delivery,
// failed on a throw or a reject, a proxy that dies with its callback or its deadline, codes only, nothing where there is no native SDK.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { BugseeError } from '../packages/plugin/src/core/index';
import type { HandlerReport, ReportHandler } from '../packages/plugin/src/report-handler';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

function make(platform = 'android') {
  const mock = new MockBridge();
  const lines: string[] = [];
  const bugsee = createBugsee({
    bridge: mock.bridge,
    platform,
    sink: (line) => lines.push(line),
    window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
    ready: () => Promise.resolve(),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
  });
  return { mock, bugsee, lines };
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

const event = (over: Record<string, unknown> = {}) => ({ handle: 'rh-1', phase: 'before', reportId: 'r-1', type: 'bug', deadlineMs: 20_000, ...over });
const completions = (mock: MockBridge) => mock.named('completeReportHandler').map((c) => c.args);

describe('setReportHandler validation', () => {
  it.each([[undefined], [42], ['x'], [[]], [{}], [{ onBeforeReportCreated: 1 }], [() => undefined]])('rejects %j without crossing the bridge', async (bad) => {
    const { mock, bugsee, lines } = make();
    expect(await rejection(bugsee.setReportHandler(bad as never))).toBe('bugsee.setReportHandler.invalid');
    expect(mock.named('setReportHandler')).toHaveLength(0);
    expect(mock.named('addListener')).toHaveLength(0);
    expect(lines).toContain('bugsee: setReportHandler invalid handler');
  });
  it('rejects a handler whose getter throws, without reading the error', async () => {
    const { mock, bugsee, lines } = make();
    const hostile = {
      get onBeforeReportCreated(): never {
        throw new Error('secret text');
      },
    };
    expect(await rejection(bugsee.setReportHandler(hostile as never))).toBe('bugsee.setReportHandler.invalid');
    expect(mock.named('setReportHandler')).toHaveLength(0);
    expect(lines.join('\n')).not.toContain('secret');
  });
  it('accepts null, an object with one phase, and a class instance', async () => {
    const { mock, bugsee } = make();
    await bugsee.setReportHandler(null);
    await bugsee.setReportHandler({ onAfterReportCreated: () => undefined });
    class H implements ReportHandler {
      onBeforeReportCreated(): void {}
    }
    await bugsee.setReportHandler(new H());
    expect(mock.named('setReportHandler').map((c) => c.args)).toEqual([
      { before: false, after: false },
      { before: false, after: true },
      { before: true, after: false },
    ]);
  });
});

describe('where there is no native SDK', () => {
  it('validates, does nothing, and says so once per call', async () => {
    const { mock, bugsee, lines } = make('web');
    await bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
    await bugsee.setReportHandler(null);
    expect(mock.calls).toHaveLength(0);
    expect(lines.filter((l) => l === 'bugsee: setReportHandler unsupported on this platform')).toHaveLength(2);
    expect(await rejection(bugsee.setReportHandler({} as never))).toBe('bugsee.setReportHandler.invalid');
  });
  it('reads both phase accessors on every platform: a getter that throws rejects on web too', async () => {
    const { bugsee } = make('web');
    const bad = {
      onBeforeReportCreated: () => undefined,
      get onAfterReportCreated(): () => void {
        throw new Error('x');
      },
    };
    expect(await rejection(bugsee.setReportHandler(bad as never))).toBe('bugsee.setReportHandler.invalid');
  });
});

describe('telling native', () => {
  it('subscribes to the event before the phases cross, and only once', async () => {
    const { mock, bugsee } = make();
    await bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
    await bugsee.setReportHandler({ onAfterReportCreated: () => undefined });
    const order = mock.calls.map((c) => c.method).filter((m) => m === 'addListener' || m === 'setReportHandler');
    expect(order).toEqual(['addListener', 'addListener', 'setReportHandler', 'setReportHandler']);
    expect(mock.named('addListener').map((c) => c.args)).toEqual(['pageChanged', 'reportHandler']); // each once, before the phases cross
  });
  it('works before launch and survives stop and launch', async () => {
    const { mock, bugsee } = make();
    await bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
    await bugsee.launch('00000000-0000-4000-8000-000000000000');
    await bugsee.stop();
    expect(mock.named('setReportHandler')).toHaveLength(1);
    expect(mock.listeners['reportHandler']).toHaveLength(1);
  });
  it('rejects with the code and keeps the previous handler when native refuses', async () => {
    const { mock, bugsee } = make();
    const first = vi.fn();
    await bugsee.setReportHandler({ onBeforeReportCreated: first });
    mock.rejects['setReportHandler'] = { code: 'bugsee.setReportHandler.failed', message: 'native secret' };
    const second = vi.fn();
    expect(await rejection(bugsee.setReportHandler({ onBeforeReportCreated: second }))).toBe('bugsee.setReportHandler.failed');
    mock.emitReportHandler(event());
    await flushMicrotasks();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });
  it('can subscribe again after a failed subscription', async () => {
    const { mock, bugsee } = make();
    mock.addListenerErrorFor['reportHandler'] = new Error('nope');
    expect(await rejection(bugsee.setReportHandler({ onBeforeReportCreated: () => undefined }))).toBe('bugsee.setReportHandler.failed');
    expect(mock.named('setReportHandler')).toHaveLength(0);
    delete mock.addListenerErrorFor['reportHandler'];
    await bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
    expect(mock.named('setReportHandler')).toHaveLength(1);
  });
  it('keeps calls in the order they were made', async () => {
    const { mock, bugsee } = make();
    const gate = deferred<void>();
    mock.holds['setReportHandler'] = gate.promise;
    const a = bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
    const b = bugsee.setReportHandler(null);
    await flushMicrotasks();
    expect(mock.named('setReportHandler')).toHaveLength(1);
    gate.resolve();
    await Promise.all([a, b]);
    expect(mock.named('setReportHandler').map((c) => c.args)).toEqual([
      { before: true, after: false },
      { before: false, after: false },
    ]);
  });
});

describe('a delivery', () => {
  let timers = false;
  beforeEach(() => {
    timers = false;
  });
  afterEach(() => {
    if (timers) vi.useRealTimers();
  });

  it('runs the phase callback on the handler with a live report and answers once, not failed', async () => {
    const { mock, bugsee } = make();
    const seen: HandlerReport[] = [];
    const self: unknown[] = [];
    const handler = {
      onBeforeReportCreated(this: unknown, report: HandlerReport) {
        self.push(this);
        seen.push(report);
      },
      onAfterReportCreated: vi.fn(),
    };
    await bugsee.setReportHandler(handler);
    mock.emitReportHandler(event({ type: 'crash' }));
    await flushMicrotasks();
    expect(self).toEqual([handler]);
    expect(seen[0]?.id).toBe('r-1');
    expect(seen[0]?.type).toBe('crash');
    expect(handler.onAfterReportCreated).not.toHaveBeenCalled();
    expect(completions(mock)).toEqual([{ handle: 'rh-1', failed: false }]);
  });
  it('maps a kind it does not know to unknown', async () => {
    const { mock, bugsee } = make();
    let type = '';
    await bugsee.setReportHandler({ onBeforeReportCreated: (r) => void (type = r.type) });
    mock.emitReportHandler(event({ type: 'hang' }));
    await flushMicrotasks();
    expect(type).toBe('unknown');
  });
  it('runs the after phase for an after event', async () => {
    const { mock, bugsee } = make();
    const after = vi.fn();
    await bugsee.setReportHandler({ onBeforeReportCreated: vi.fn(), onAfterReportCreated: after });
    mock.emitReportHandler(event({ phase: 'after' }));
    await flushMicrotasks();
    expect(after).toHaveBeenCalledTimes(1);
  });
  it('waits for an async callback before answering', async () => {
    const { mock, bugsee } = make();
    const gate = deferred<void>();
    await bugsee.setReportHandler({ onBeforeReportCreated: () => gate.promise });
    mock.emitReportHandler(event());
    await flushMicrotasks();
    expect(completions(mock)).toEqual([]);
    gate.resolve();
    await flushMicrotasks();
    expect(completions(mock)).toEqual([{ handle: 'rh-1', failed: false }]);
  });
  it.each([
    ['a sync throw', () => { throw new Error('SECRET'); }],
    ['an async reject', () => Promise.reject(new TypeError('SECRET'))],
    ['a thrown string', () => { throw 'SECRET'; }],
  ])('answers failed after %s and never prints what was thrown', async (_name, body) => {
    const { mock, bugsee, lines } = make();
    await bugsee.setReportHandler({ onBeforeReportCreated: body as () => void });
    mock.emitReportHandler(event());
    await flushMicrotasks();
    expect(completions(mock)).toEqual([{ handle: 'rh-1', failed: true }]);
    expect(lines.join('\n')).not.toContain('SECRET');
  });
  it('answers failed when the phase getter throws', async () => {
    const { mock, bugsee } = make();
    let armed = false;
    const handler = {
      get onBeforeReportCreated(): () => void {
        if (armed) throw new Error('x');
        return () => undefined;
      },
    };
    await bugsee.setReportHandler(handler);
    armed = true;
    mock.emitReportHandler(event());
    await flushMicrotasks();
    expect(completions(mock)).toEqual([{ handle: 'rh-1', failed: true }]);
  });
  it('fails the delivery (the report is stripped) when the handler was removed or replaced meanwhile and has no function for the phase', async () => {
    const { mock, bugsee, lines } = make();
    await bugsee.setReportHandler({ onBeforeReportCreated: vi.fn() });
    mock.emitReportHandler(event({ handle: 'rh-2', phase: 'after' })); // no after function
    await bugsee.setReportHandler(null);
    mock.emitReportHandler(event({ handle: 'rh-3' }));
    await flushMicrotasks();
    expect(completions(mock)).toEqual([
      { handle: 'rh-2', failed: true },
      { handle: 'rh-3', failed: true },
    ]);
    expect(lines.filter((l) => l === 'bugsee: reportHandler no function for the phase')).toHaveLength(2);
  });
  it('treats a malformed event: no handle is ignored, a bad phase, report id or deadline is failed', async () => {
    const { mock, bugsee, lines } = make();
    const run = vi.fn();
    await bugsee.setReportHandler({ onBeforeReportCreated: run, onAfterReportCreated: run });
    for (const bad of [null, {}, { handle: '' }, { handle: 5 }]) mock.emitReportHandler(bad);
    expect(completions(mock)).toEqual([]);
    expect(lines.filter((l) => l === 'bugsee: reportHandler invalid event')).toHaveLength(4);
    mock.emitReportHandler(event({ handle: 'a', phase: 'during' }));
    mock.emitReportHandler(event({ handle: 'b', reportId: 7 }));
    mock.emitReportHandler(event({ handle: 'c', deadlineMs: 0 }));
    mock.emitReportHandler(event({ handle: 'd', deadlineMs: Infinity }));
    await flushMicrotasks();
    expect(run).not.toHaveBeenCalled();
    expect(completions(mock)).toEqual([
      { handle: 'a', failed: true },
      { handle: 'b', failed: true },
      { handle: 'c', failed: true },
      { handle: 'd', failed: true },
    ]);
  });
  it('answers each of two deliveries on its own handle, in the order they settle', async () => {
    const { mock, bugsee } = make();
    const slow = deferred<void>();
    let n = 0;
    await bugsee.setReportHandler({ onBeforeReportCreated: () => (++n === 1 ? slow.promise : undefined) });
    mock.emitReportHandler(event({ handle: 'rh-1' }));
    mock.emitReportHandler(event({ handle: 'rh-2' }));
    await flushMicrotasks();
    expect(completions(mock)).toEqual([{ handle: 'rh-2', failed: false }]);
    slow.resolve();
    await flushMicrotasks();
    expect(completions(mock)).toEqual([
      { handle: 'rh-2', failed: false },
      { handle: 'rh-1', failed: false },
    ]);
  });
  it('a completion that native refuses is a diagnostic, never an unhandled rejection', async () => {
    const { mock, bugsee, lines } = make();
    mock.rejects['completeReportHandler'] = { code: 'bugsee.completeReportHandler.invalid', message: 'secret' };
    await bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
    mock.emitReportHandler(event());
    await flushMicrotasks();
    expect(lines).toContain('bugsee: completeReportHandler bugsee.completeReportHandler.invalid');
    expect(lines.join('\n')).not.toContain('secret');
  });
  it('a bridge that throws at once from the completion is a diagnostic too', async () => {
    const { mock, bugsee, lines } = make();
    mock.throws['completeReportHandler'] = new Error('secret');
    await bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
    mock.emitReportHandler(event());
    await flushMicrotasks();
    expect(lines).toContain('bugsee: completeReportHandler Error');
  });

  describe('the proxy', () => {
    it('edits the live report through the handle native gave, and refuses a bad value before the bridge', async () => {
      const { mock, bugsee } = make();
      let outcome = '';
      await bugsee.setReportHandler({
        async onBeforeReportCreated(report) {
          await report.setSummary('s');
          await report.setVideoIncluded(false);
          await report.setLabels(['a']);
          await report.addDataAttachment(Buffer.from('hi').toString('base64'), { name: 'n.txt' });
          await report.read();
          try {
            await report.setSeverity(9);
          } catch (caught) {
            outcome = (caught as BugseeError).code;
          }
        },
      });
      mock.emitReportHandler(event({ handle: 'rh-7' }));
      await flushMicrotasks(200);
      expect(mock.named('updateReport').map((c) => c.args)).toEqual([
        { handle: 'rh-7', json: '{"summary":"s"}' },
        { handle: 'rh-7', json: '{"videoIncluded":false}' },
        { handle: 'rh-7', json: '{"labels":["a"]}' },
      ]);
      expect(mock.named('addAttachment').map((c) => (c.args as { handle: string }).handle)).toEqual(['rh-7']);
      expect(mock.named('readReport').map((c) => c.args)).toEqual([{ handle: 'rh-7' }]);
      expect(outcome).toBe('bugsee.updateReport.invalid');
      // the handler caught the refusal itself, but it cannot know the redaction it wanted landed: native strips
      expect(completions(mock)).toEqual([{ handle: 'rh-7', failed: true }]);
    });
    it('holds the report until every edit the handler started has crossed, even when the handler did not await them', async () => {
      const { mock, bugsee } = make();
      await bugsee.setReportHandler({
        onBeforeReportCreated(report) {
          void report.setSummary('x'); // not awaited: the second crosses only after the first has been answered
          void report.setVideoIncluded(false);
          void report.setAttribute('k', 'v');
        },
      });
      mock.emitReportHandler(event({ handle: 'rh-8' }));
      await flushMicrotasks(200);
      expect(mock.calls.map((c) => c.method).filter((m) => m === 'updateReport' || m === 'completeReportHandler')).toEqual([
        'updateReport',
        'updateReport',
        'updateReport',
        'completeReportHandler',
      ]);
      expect(completions(mock)).toEqual([{ handle: 'rh-8', failed: false }]);
    });
    it('fails the delivery when an edit is refused, whether or not the handler awaited or caught it', async () => {
      const { mock, bugsee } = make();
      await bugsee.setReportHandler({
        onBeforeReportCreated(report) {
          void report.setSeverity(9).catch(() => undefined); // refused before the bridge, and swallowed
        },
        async onAfterReportCreated(report) {
          await report.setSeverity(9).catch(() => undefined);
        },
      });
      mock.emitReportHandler(event({ handle: 'rh-9' }));
      mock.emitReportHandler(event({ handle: 'rh-10', phase: 'after' }));
      await flushMicrotasks(200);
      expect(completions(mock)).toEqual([
        { handle: 'rh-9', failed: true },
        { handle: 'rh-10', failed: true },
      ]);
    });
    it('does not count an edit that arrives after the deadline as a failure', async () => {
      vi.useFakeTimers();
      try {
        const { mock, bugsee } = make();
        let report: HandlerReport | undefined;
        await bugsee.setReportHandler({
          onBeforeReportCreated(r) {
            report = r;
            return new Promise<void>(() => undefined); // never settles
          },
        });
        mock.emitReportHandler(event({ handle: 'rh-11', deadlineMs: 1000 }));
        await vi.advanceTimersByTimeAsync(1500);
        await expect(report!.setSummary('late')).rejects.toMatchObject({ code: 'bugsee.updateReport.stale' });
        expect(completions(mock)).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
    it('never resends an older handler\'s flags when the page number moves during a handler switch', async () => {
      const { mock, bugsee } = make();
      await bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
      const gate = deferred<void>();
      mock.holds['setReportHandler'] = gate.promise;
      const switched = bugsee.setReportHandler({ onAfterReportCreated: () => undefined });
      await flushMicrotasks(20);
      mock.emitPageChanged({ page: 2 });
      delete mock.holds['setReportHandler'];
      gate.resolve();
      await switched;
      await flushMicrotasks(50);
      const sent = mock.named('setReportHandler').map((c) => c.args);
      expect(sent[sent.length - 1]).toEqual({ before: false, after: true });
    });
    it('tells native again when the page number moves while the same page is still running', async () => {
      const { mock, bugsee } = make();
      await bugsee.setReportHandler({ onBeforeReportCreated: () => undefined });
      expect(mock.named('setReportHandler')).toHaveLength(1);
      mock.emitPageChanged({ page: 2 });
      await flushMicrotasks(50);
      expect(mock.named('setReportHandler').map((c) => c.args)).toEqual([
        { before: true, after: false },
        { before: true, after: false },
      ]);
      await bugsee.setReportHandler(null);
      mock.emitPageChanged({ page: 3 });
      await flushMicrotasks(50);
      expect(mock.named('setReportHandler')).toHaveLength(3); // the removal; nothing is resent for a handler that is gone
    });
    it('has no upload and no discard', async () => {
      const { mock, bugsee } = make();
      let keys: string[] = [];
      await bugsee.setReportHandler({ onBeforeReportCreated: (r) => void (keys = Object.keys(r).sort()) });
      mock.emitReportHandler(event());
      await flushMicrotasks();
      expect(keys).toEqual(['addDataAttachment', 'addFileAttachment', 'clearAttributes', 'id', 'read', 'removeAttribute', 'setAttribute', 'setDescription', 'setLabels', 'setSeverity', 'setSummary', 'setVideoIncluded', 'type']);
    });
    it('rejects stale without crossing the bridge once the callback has settled', async () => {
      const { mock, bugsee } = make();
      let kept: HandlerReport | undefined;
      await bugsee.setReportHandler({ onBeforeReportCreated: (r) => void (kept = r) });
      mock.emitReportHandler(event());
      await flushMicrotasks();
      expect(await rejection(kept!.setSummary('late'))).toBe('bugsee.updateReport.stale');
      expect(await rejection(kept!.read())).toBe('bugsee.readReport.stale');
      expect(mock.named('updateReport')).toHaveLength(0);
    });
    it('refuses a new call as soon as the callback has returned, while a call it already made is still drained', async () => {
      const { mock, bugsee } = make();
      const gate = deferred<void>();
      mock.holds['updateReport'] = gate.promise; // the call the callback made has not crossed yet
      let kept: HandlerReport | undefined;
      let first: Promise<void> | undefined;
      await bugsee.setReportHandler({
        onBeforeReportCreated: (r) => {
          kept = r;
          first = r.setSummary('first'); // not awaited
        },
      });
      mock.emitReportHandler(event());
      await flushMicrotasks();
      expect(completions(mock)).toEqual([]); // still draining
      expect(await rejection(kept!.setSummary('second'))).toBe('bugsee.updateReport.stale'); // before the drain has finished
      gate.resolve();
      await first;
      await flushMicrotasks();
      expect(mock.named('updateReport')).toHaveLength(1);
      // a call refused while native still waits cannot be said to have landed: the report is kept, stripped
      expect(completions(mock)).toEqual([{ handle: 'rh-1', failed: true }]);
    });
    it('strips instead of uploading as is when an edit is made after the callback returned', async () => {
      const { mock, bugsee } = make();
      await bugsee.setReportHandler({
        onBeforeReportCreated: (r) => {
          void r.read().then(() => r.setVideoIncluded(false)).catch(() => undefined); // made after the callback returned (and refused)
        },
      });
      mock.emitReportHandler(event());
      await flushMicrotasks();
      expect(mock.named('updateReport')).toHaveLength(0);
      expect(completions(mock)).toEqual([{ handle: 'rh-1', failed: true }]); // the redaction did not cross: stripped, not uploaded as is
    });
    it('strips when an edit is refused in the step between the last check and the completion', async () => {
      const { mock, bugsee } = make();
      await bugsee.setReportHandler({
        onBeforeReportCreated: (r) => {
          let chain: Promise<void> = Promise.resolve();
          for (let i = 0; i < 6; i++) chain = chain.then(() => undefined); // lands just as the delivery completes
          void chain.then(() => r.setVideoIncluded(false)).catch(() => undefined);
        },
      });
      mock.emitReportHandler(event());
      await flushMicrotasks();
      expect(mock.named('updateReport')).toHaveLength(0);
      expect(completions(mock)).toEqual([{ handle: 'rh-1', failed: true }]);
    });
    it('is stale from the deadline on, and a callback that settles after it answers nothing (native already uploaded)', async () => {
      vi.useFakeTimers();
      timers = true;
      const { mock, bugsee } = make();
      const gate = deferred<void>();
      let kept: HandlerReport | undefined;
      await bugsee.setReportHandler({
        onBeforeReportCreated: (r) => {
          kept = r;
          return gate.promise;
        },
      });
      mock.emitReportHandler(event({ deadlineMs: 5000 }));
      await vi.advanceTimersByTimeAsync(4999);
      await kept!.setSummary('in time');
      expect(mock.named('updateReport')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2);
      expect(await rejection(kept!.setSummary('late'))).toBe('bugsee.updateReport.stale');
      expect(mock.named('updateReport')).toHaveLength(1);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(completions(mock)).toEqual([]);
    });
    it('a stale answer from native ends the handle here too', async () => {
      const { mock, bugsee } = make();
      let code = '';
      let second = '';
      await bugsee.setReportHandler({
        async onBeforeReportCreated(report) {
          mock.rejects['updateReport'] = { code: 'bugsee.updateReport.stale' };
          code = await rejection(report.setSummary('x'));
          delete mock.rejects['updateReport'];
          second = await rejection(report.setSummary('y'));
        },
      });
      mock.emitReportHandler(event());
      await flushMicrotasks();
      expect(code).toBe('bugsee.updateReport.stale');
      expect(second).toBe('bugsee.updateReport.stale');
      expect(mock.named('updateReport')).toHaveLength(1);
    });
  });
});
