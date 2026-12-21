// Customer reports (contract A31): upload and showReportDialog. Validation before the bridge, the not-launched and web no-ops, codes only.
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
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

describe('Bugsee.upload', () => {
  it('sends summary, description, no severity, no labels and the video by default', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.upload('crash on pay', 'steps');
    expect(mock.named('upload').map((c) => c.args)).toEqual([
      { summary: 'crash on pay', description: 'steps', severity: null, labelsJson: null, videoIncluded: true },
    ]);
  });
  it('defaults the description to an empty string and accepts an empty summary', async () => {
    const { mock, bugsee } = await launched('ios');
    await bugsee.upload('');
    expect(mock.named('upload')[0]!.args).toMatchObject({ summary: '', description: '' });
  });
  it('sends severity, labels as JSON text and videoIncluded false', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.upload('s', 'd', { severity: 5, labels: ['a', 'b c'], videoIncluded: false });
    expect(mock.named('upload')[0]!.args).toEqual({ summary: 's', description: 'd', severity: 5, labelsJson: '["a","b c"]', videoIncluded: false });
  });
  it('accepts an empty label list and both ends of the severity range', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.upload('s', 'd', { severity: 1, labels: [] });
    await bugsee.upload('s', 'd', { severity: 5 });
    const sent = mock.named('upload').map((c) => c.args as { severity: number; labelsJson: string | null });
    expect(sent.map((a) => a.severity)).toEqual([1, 5]);
    expect(sent[0]!.labelsJson).toBe('[]');
  });
  it('replaces lone surrogates in the text before it crosses', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.upload('a\ud800b', 'c\udc00d', { labels: ['x\ud800'] });
    expect(mock.named('upload')[0]!.args).toMatchObject({ summary: 'a\ufffdb', description: 'c\ufffdd', labelsJson: '["x\ufffd"]' });
  });
  it.each([
    ['a number summary', () => [5 as never]],
    ['a missing summary', () => [undefined as never]],
    ['a null description', () => ['s', null as never]],
    ['a numeric description', () => ['s', 3 as never]],
    ['a null options object', () => ['s', 'd', null as never]],
    ['an array as options', () => ['s', 'd', [] as never]],
    ['a fractional severity', () => ['s', 'd', { severity: 2.5 }]],
    ['severity 0', () => ['s', 'd', { severity: 0 }]],
    ['severity 6', () => ['s', 'd', { severity: 6 }]],
    ['a string severity', () => ['s', 'd', { severity: '3' as never }]],
    ['null severity', () => ['s', 'd', { severity: null as never }]],
    ['labels that are not an array', () => ['s', 'd', { labels: 'a' as never }]],
    ['a non-string label', () => ['s', 'd', { labels: [1 as never] }]],
    ['an empty label', () => ['s', 'd', { labels: [''] }]],
    ['too many labels', () => ['s', 'd', { labels: Array.from({ length: 101 }, (_, i) => `l${i}`) }]],
    ['a non-boolean videoIncluded', () => ['s', 'd', { videoIncluded: 0 as never }]],
  ] as Array<[string, () => unknown[]]>)('rejects %s with bugsee.upload.invalid and never calls native', async (_name, args) => {
    const { mock, bugsee } = await launched();
    await expect((bugsee.upload as (...a: unknown[]) => Promise<void>)(...args())).rejects.toMatchObject({ code: 'bugsee.upload.invalid' });
    expect(mock.named('upload')).toHaveLength(0);
  });
  it('a throwing options getter is invalid and its message is never read', async () => {
    const { mock, bugsee } = await launched();
    const hostile = {
      get severity(): number {
        throw new Error('secret-token-123');
      },
    };
    const err = await bugsee.upload('s', 'd', hostile).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'bugsee.upload.invalid' });
    expect(String((err as Error).message)).not.toContain('secret');
    expect(mock.named('upload')).toHaveLength(0);
  });
  it('the diagnostic for a bad argument names the field, never the value', async () => {
    const lines: string[] = [];
    const { bugsee } = await launched('android', (l) => lines.push(l));
    await bugsee.upload('s', 'd', { severity: 77 }).catch(() => undefined);
    await bugsee.upload('s', 'd', { labels: ['ok', 'sensitive-value', 5 as never] }).catch(() => undefined);
    expect(lines).toEqual(['bugsee: upload invalid severity', 'bugsee: upload invalid labels']);
    expect(lines.join('\n')).not.toMatch(/77|sensitive-value/);
  });
  it('passes a native reject on as its code only', async () => {
    const { mock, bugsee } = await launched();
    mock.rejects['upload'] = Object.assign(new Error('native text with a secret'), { code: 'bugsee.upload.failed' });
    const err = await bugsee.upload('s', 'd').catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'bugsee.upload.failed' });
    expect((err as Error).message).toBe('bugsee.upload.failed');
  });
  it('turns an unreadable native reject into bugsee.upload.failed', async () => {
    const { mock, bugsee } = await launched();
    mock.rejects['upload'] = new Error('boom');
    await expect(bugsee.upload('s', 'd')).rejects.toMatchObject({ code: 'bugsee.upload.failed' });
  });
  it('before launch, and after stop, validates then resolves without calling native (one diagnostic)', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', sink: (l) => lines.push(l) });
    await bugsee.upload('s', 'd');
    expect(mock.calls).toHaveLength(0);
    expect(lines).toEqual(['bugsee: upload skipped: not launched']);
    await expect(bugsee.upload('s', 'd', { severity: 9 })).rejects.toMatchObject({ code: 'bugsee.upload.invalid' });
    const afterLines: string[] = [];
    const l = await launched('android', (line) => afterLines.push(line));
    await l.bugsee.stop();
    await l.bugsee.upload('s', 'd');
    expect(l.mock.named('upload')).toHaveLength(0);
    expect(afterLines).toEqual(['bugsee: upload skipped: not launched']);
  });
  it('on a platform without a native SDK it validates, then does nothing with one diagnostic', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'web', sink: (l) => lines.push(l) });
    await bugsee.upload('s', 'd', { severity: 3 });
    expect(mock.calls).toHaveLength(0);
    expect(lines).toEqual(['bugsee: upload unsupported on this platform']);
    await expect(bugsee.upload(1 as never)).rejects.toMatchObject({ code: 'bugsee.upload.invalid' });
  });
});

describe('Bugsee.showReportDialog', () => {
  it('with no options sends only nulls', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.showReportDialog();
    expect(mock.named('showReportDialog').map((c) => c.args)).toEqual([{ summary: null, description: null, severity: null, labelsJson: null }]);
  });
  it('sends what it is given, and an empty string stays an empty string', async () => {
    const { mock, bugsee } = await launched('ios');
    await bugsee.showReportDialog({ summary: '', description: 'd', severity: 2, labels: ['x'] });
    expect(mock.named('showReportDialog')[0]!.args).toEqual({ summary: '', description: 'd', severity: 2, labelsJson: '["x"]' });
  });
  it.each([
    ['a numeric summary', { summary: 1 }],
    ['a null description', { description: null }],
    ['severity 0', { severity: 0 }],
    ['severity 6', { severity: 6 }],
    ['a fractional severity', { severity: 1.5 }],
    ['labels as a string', { labels: 'x' }],
    ['an empty label', { labels: [''] }],
  ])('rejects %s with bugsee.showReportDialog.invalid', async (_name, options) => {
    const { mock, bugsee } = await launched();
    await expect(bugsee.showReportDialog(options as never)).rejects.toMatchObject({ code: 'bugsee.showReportDialog.invalid' });
    expect(mock.named('showReportDialog')).toHaveLength(0);
  });
  it('rejects a non-object options argument', async () => {
    const { bugsee } = await launched();
    await expect(bugsee.showReportDialog(null as never)).rejects.toMatchObject({ code: 'bugsee.showReportDialog.invalid' });
    await expect(bugsee.showReportDialog('x' as never)).rejects.toMatchObject({ code: 'bugsee.showReportDialog.invalid' });
  });
  it('passes a native reject on as its code only', async () => {
    const { mock, bugsee } = await launched();
    mock.rejects['showReportDialog'] = Object.assign(new Error('text'), { code: 'bugsee.showReportDialog.failed' });
    await expect(bugsee.showReportDialog()).rejects.toMatchObject({ code: 'bugsee.showReportDialog.failed' });
  });
  it('before launch it resolves without calling native (one diagnostic); on web too', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const early = createBugsee({ bridge: mock.bridge, platform: 'ios', sink: (l) => lines.push(l) });
    await early.showReportDialog({ summary: 's' });
    const web = createBugsee({ bridge: mock.bridge, platform: 'web', sink: (l) => lines.push(l) });
    await web.showReportDialog();
    expect(mock.calls).toHaveLength(0);
    expect(lines).toEqual(['bugsee: showReportDialog skipped: not launched', 'bugsee: showReportDialog unsupported on this platform']);
  });
  it('while a launch is still in flight it is skipped, and it works as soon as native has launched', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const gate = deferred<void>();
    const real = mock.bridge.launch.bind(mock.bridge);
    mock.bridge.launch = async (o) => {
      await gate.promise;
      return real(o);
    };
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', sink: (l) => lines.push(l), window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => Promise.resolve(), eventTarget: { addEventListener() {}, removeEventListener() {} } });
    const launching = bugsee.launch(TOKEN);
    await flushMicrotasks();
    await bugsee.upload('s', 'd');
    await bugsee.showReportDialog();
    expect(mock.named('upload')).toHaveLength(0);
    expect(mock.named('showReportDialog')).toHaveLength(0);
    expect(lines).toEqual(['bugsee: upload skipped: not launched', 'bugsee: showReportDialog skipped: not launched']);
    gate.resolve();
    await launching;
    await bugsee.upload('s', 'd');
    expect(mock.named('upload')).toHaveLength(1);
  });
  it('after a stop that failed natively (the SDK still runs) it still reaches native', async () => {
    const { mock, bugsee } = await launched();
    mock.rejects['stop'] = new Error('x');
    await expect(bugsee.stop()).rejects.toBeTruthy();
    await bugsee.upload('s', 'd');
    expect(mock.named('upload')).toHaveLength(1);
  });
  it('while a stop is in flight it still reaches native; once the stop succeeded it is skipped; a relaunch re-enables it', async () => {
    const { mock, bugsee } = await launched();
    const gate = deferred<void>();
    const realStop = mock.bridge.stop.bind(mock.bridge);
    mock.bridge.stop = async (o) => {
      await gate.promise;
      return realStop(o);
    };
    const stopping = bugsee.stop();
    await flushMicrotasks();
    await bugsee.upload('during', 'd');
    expect(mock.named('upload')).toHaveLength(1);
    gate.resolve();
    await stopping;
    await bugsee.upload('after', 'd');
    expect(mock.named('upload')).toHaveLength(1);
    mock.bridge.stop = realStop;
    await bugsee.launch(TOKEN);
    await bugsee.upload('again', 'd');
    expect(mock.named('upload')).toHaveLength(2);
  });
  it('a launch that fails after native launched: skipped when the cleanup stop succeeds, forwarded when it fails', async () => {
    for (const stopFails of [false, true]) {
      const mock = new MockBridge();
      if (stopFails) mock.rejects['stop'] = new Error('x');
      const bugsee = createBugsee({
        bridge: mock.bridge,
        platform: 'android',
        window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
        ready: () => Promise.reject(new Error('page never settled')),
        eventTarget: { addEventListener() {}, removeEventListener() {} },
      });
      await expect(bugsee.launch(TOKEN)).rejects.toBeTruthy();
      expect(mock.named('launch'), `stopFails=${stopFails}`).toHaveLength(1);
      expect(mock.named('stop'), `stopFails=${stopFails}`).toHaveLength(1);
      await bugsee.upload('s', 'd');
      expect(mock.named('upload'), `stopFails=${stopFails}`).toHaveLength(stopFails ? 1 : 0);
    }
  });
  it('a call that lands after native launched but before launch() resolves is forwarded', async () => {
    const mock = new MockBridge();
    const gate = deferred<void>();
    const bugsee = createBugsee({
      bridge: mock.bridge,
      platform: 'ios',
      window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
      ready: () => gate.promise,
      eventTarget: { addEventListener() {}, removeEventListener() {} },
    });
    const launching = bugsee.launch(TOKEN);
    await flushMicrotasks();
    await bugsee.upload('s', 'd');
    expect(mock.named('upload')).toHaveLength(1);
    gate.resolve();
    await launching;
  });
});
