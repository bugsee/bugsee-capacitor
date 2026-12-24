import { describe, expect, it } from 'vitest';
import { captureActions, type CaptureHarness } from './capture';
import { checkCatalogue } from './types';

function fake() {
  const calls: unknown[][] = [];
  const rec = (name: string) => (...a: unknown[]) => (calls.push([name, ...a]), Promise.resolve());
  const api: CaptureHarness = {
    log: rec('log') as never,
    addBreadcrumb: rec('addBreadcrumb') as never,
    addNetworkEvent: rec('addNetworkEvent') as never,
    setLogFilter: (f) => void calls.push(['setLogFilter', f === null ? null : 'fn']),
    setNetworkFilter: () => undefined,
    setBreadcrumbFilter: () => undefined,
    setConsoleCapture: (on) => void calls.push(['setConsoleCapture', on]),
    setNetworkCapture: () => undefined,
    setNavigationCapture: (on) => void calls.push(['setNavigationCapture', on]),
    setGlobalErrorsAsCrash: () => undefined,
    history: { pushState: (...a) => void calls.push(['pushState', ...a]), back: () => void calls.push(['back']) },
    console: { log: (...a) => void calls.push(['console.log', ...a]), error: (...a) => void calls.push(['console.error', ...a]) },
    fetchDemo: () => (calls.push(['fetchDemo']), Promise.resolve(200)),
  };
  return { api, calls };
}
const byId = (id: string) => captureActions.find((a) => a.id === id)!;

describe('capture actions', () => {
  it('are a well-formed catalogue and each call text names what it calls', async () => {
    expect(checkCatalogue(captureActions)).toEqual([]);
    for (const action of captureActions) {
      const { api, calls } = fake();
      await action.run(api);
      const first = calls[0]![0] as string;
      expect(action.call, action.id).toContain(first === 'fetchDemo' ? 'fetch(' : `${first}(`);
    }
  });
  it('the network event uses a stage from the contract wire set (native rejects anything else)', async () => {
    const STAGES = ['before', 'complete', 'redirect', 'error', 'abort', 'timing', 'websocket'];
    const { api, calls } = fake();
    await byId('network').run(api);
    const event = calls[0]![1] as { stage: string };
    expect(STAGES).toContain(event.stage);
    expect(byId('network').call).toContain(`stage: '${event.stage}'`);
  });
  it('sends one log line per level', async () => {
    const { api, calls } = fake();
    for (const id of ['log-error', 'log-warning', 'log-info', 'log-debug']) await byId(id).run(api);
    expect(calls.map((c) => c[2])).toEqual([1, 2, 3, 4]);
  });
  it('the console actions print through the harness console and flip the switch', async () => {
    const { api, calls } = fake();
    for (const id of ['console-log', 'console-error', 'console-off', 'console-on']) await byId(id).run(api);
    expect(calls.map((c) => c[0])).toEqual(['console.log', 'console.error', 'setConsoleCapture', 'setConsoleCapture']);
    expect(calls.slice(2).map((c) => c[1])).toEqual([false, true]);
    expect(calls[1]![2]).toBeInstanceOf(Error);
  });
  it('the navigation actions flip the switch and push one address with a query and a fragment', async () => {
    const { api, calls } = fake();
    for (const id of ['navigation-on', 'navigation-push', 'navigation-push-other', 'navigation-back', 'navigation-off']) await byId(id).run(api);
    expect(calls).toEqual([['setNavigationCapture', true], ['pushState', null, '', '/playground/cart?email=a@b.c#top'], ['pushState', null, '', '/playground/orders'], ['back'], ['setNavigationCapture', false]]);
  });
  it('the redaction filter action installs a filter, and the clear action removes it', async () => {
    const { api, calls } = fake();
    await byId('filter-on').run(api);
    await byId('filter-off').run(api);
    expect(calls).toEqual([['setLogFilter', 'fn'], ['setLogFilter', null]]);
  });
  it('the redaction filter masks the word it promises to mask and keeps other lines', async () => {
    const { redactFilter } = await import('./capture');
    const hidden = redactFilter({ tag: '', message: 'card 4111 secret', level: 3 });
    expect(hidden).toEqual({ drop: false, event: { tag: '', message: 'card 4111 ******', level: 3 } });
    expect(redactFilter({ tag: '', message: 'plain', level: 3 })).toEqual({ drop: false, event: { tag: '', message: 'plain', level: 3 } });
  });
});
