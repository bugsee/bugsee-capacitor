// Customer capture calls (phase 2, P2-2): log, breadcrumb, network event, filters. They ride the phase 1 channel; no new native methods.
import { describe, expect, it } from 'vitest';
import { LogLevel, createBugsee } from '../packages/plugin/src/bugsee';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';

async function launched(platform = 'android') {
  const mock = new MockBridge();
  const bugsee = createBugsee({ bridge: mock.bridge, platform, window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => Promise.resolve(), eventTarget: { addEventListener() {}, removeEventListener() {} } });
  await bugsee.launch(TOKEN);
  mock.emitLifecycle({ name: 'Launching', data: null });
  mock.emitLifecycle({ name: 'Launched', data: null });
  await flushMicrotasks();
  return { mock, bugsee };
}

describe('Bugsee.log', () => {
  it('sends the message at the level, as a custom-source line', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.log('hello', LogLevel.Warning);
    const sent = mock.named('channelLog').map((c) => c.args as { message: string; level: number });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ message: 'hello', level: 2 });
  });
  it('defaults to Info', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.log('x');
    expect((mock.named('channelLog')[0]!.args as { level: number }).level).toBe(LogLevel.Info);
  });
  it('rejects a non-string message or an unknown level before the channel', async () => {
    const { mock, bugsee } = await launched();
    await expect(bugsee.log(5 as never)).rejects.toMatchObject({ code: 'bugsee.log.invalid' });
    await expect(bugsee.log('x', 99 as never)).rejects.toMatchObject({ code: 'bugsee.log.invalid' });
    expect(mock.named('channelLog')).toHaveLength(0);
  });
  it('before launch, and after stop, it does nothing and does not throw', async () => {
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android' });
    await bugsee.log('early');
    expect(mock.calls).toHaveLength(0);
    const l = await launched();
    await l.bugsee.stop();
    await l.bugsee.log('late');
    expect(l.mock.named('channelLog')).toHaveLength(0);
  });
  it('on a platform without a native SDK it resolves without touching native', async () => {
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'web' });
    await bugsee.log('x');
    expect(mock.calls).toHaveLength(0);
  });
});

describe('Bugsee.addBreadcrumb and addNetworkEvent', () => {
  it('forwards a breadcrumb as JSON', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.addBreadcrumb({ message: 'tapped', level: 'info', category: 'ui' });
    const json = JSON.parse((mock.named('channelBreadcrumb')[0]!.args as { json: string }).json);
    expect(json).toMatchObject({ message: 'tapped', level: 'info', category: 'ui' });
  });
  it('rejects a bad breadcrumb level', async () => {
    const { bugsee } = await launched();
    await expect(bugsee.addBreadcrumb({ message: 'x', level: 'loud' as never })).rejects.toMatchObject({ code: 'bugsee.addBreadcrumb.invalid' });
  });
  it('forwards a network event and rejects an unknown field', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.addNetworkEvent({ stage: 'request', url: 'https://api.example.test/x', method: 'GET', id: 'r1' });
    expect(mock.named('channelNetworkEvent')).toHaveLength(1);
    await expect(bugsee.addNetworkEvent({ stage: 'request', bogus: 1 } as never)).rejects.toMatchObject({ code: 'bugsee.addNetworkEvent.invalid' });
  });
});

describe('capture filters', () => {
  it('a log filter can drop a line or rewrite it', async () => {
    const { mock, bugsee } = await launched();
    bugsee.setLogFilter((e) => (e.message.includes('secret') ? { drop: true } : { drop: false, event: { ...e, message: e.message.toUpperCase() } }));
    await bugsee.log('secret token');
    await bugsee.log('fine');
    expect(mock.named('channelLog').map((c) => (c.args as { message: string }).message)).toEqual(['FINE']);
  });
  it('clearing the filter lets lines through again', async () => {
    const { mock, bugsee } = await launched();
    bugsee.setLogFilter(() => ({ drop: true }));
    bugsee.setLogFilter(null);
    await bugsee.log('visible');
    expect(mock.named('channelLog')).toHaveLength(1);
  });
  it('a filter set before launch applies, and survives stop and relaunch', async () => {
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: { devicePixelRatio: 1, visualViewport: { scale: 1 } }, ready: () => Promise.resolve(), eventTarget: { addEventListener() {}, removeEventListener() {} } });
    bugsee.setLogFilter(() => ({ drop: true }));
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching', data: null });
    await flushMicrotasks();
    await bugsee.log('a');
    await bugsee.stop();
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching', data: null });
    await flushMicrotasks();
    await bugsee.log('b');
    expect(mock.named('channelLog')).toHaveLength(0);
  });
  it('breadcrumb and network filters are separate slots', async () => {
    const { mock, bugsee } = await launched();
    bugsee.setBreadcrumbFilter(() => ({ drop: true }));
    bugsee.setNetworkFilter(() => ({ drop: true }));
    await bugsee.addBreadcrumb({ message: 'x', level: 'info' });
    await bugsee.addNetworkEvent({ stage: 'request', url: 'https://api.example.test/x', method: 'GET', id: 'r1' });
    await bugsee.log('still sent');
    expect(mock.named('channelBreadcrumb')).toHaveLength(0);
    expect(mock.named('channelNetworkEvent')).toHaveLength(0);
    expect(mock.named('channelLog')).toHaveLength(1);
  });
});
