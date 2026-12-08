// The customer-facing launch path (phase 2, P2-1): option gate, startup hold, stop/relaunch, platforms without a native SDK.
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';
const win = { devicePixelRatio: 3, visualViewport: { scale: 1 } };

function setup(platform: string = 'android', extra: { ready?: () => Promise<void> } = {}) {
  const mock = new MockBridge();
  const lines: string[] = [];
  const bugsee = createBugsee({ bridge: mock.bridge, platform, window: win, sink: (l) => lines.push(l), ...extra });
  return { mock, bugsee, lines };
}
const order = (mock: MockBridge) => mock.calls.map((c) => c.method);

describe('Bugsee.launch', () => {
  it('sends the token and the gated options as JSON, after the runtime is wired', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { 'com.bugsee.option.capture.logs': false });
    const call = mock.named('launch')[0]!.args as { token: string; optionsJson: string };
    expect(call.token).toBe(TOKEN);
    expect(JSON.parse(call.optionsJson)).toEqual({ 'com.bugsee.option.capture.logs': false });
    expect(order(mock).indexOf('setWrapperInfo')).toBeLessThan(order(mock).indexOf('launch'));
    expect(order(mock).indexOf('addListener')).toBeLessThan(order(mock).indexOf('launch'));
  });

  it('rejects an empty or non-string token without touching native', async () => {
    const { mock, bugsee } = setup();
    for (const bad of ['', '   ', 5, null, undefined]) {
      await expect(bugsee.launch(bad as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    }
    expect(mock.calls).toHaveLength(0);
  });

  it('rejects a wrong-typed option and never calls native launch', async () => {
    const { mock, bugsee } = setup();
    await expect(bugsee.launch(TOKEN, { 'com.bugsee.option.capture.logs': 'yes' })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(mock.named('launch')).toHaveLength(0);
  });

  it('drops unknown keys, names them (never their values) in one diagnostic, and still launches', async () => {
    const { mock, bugsee, lines } = setup();
    await bugsee.launch(TOKEN, { ShakeToReport: 'secret-value', 'com.bugsee.option.capture.logs': true });
    expect(JSON.parse((mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson)).toEqual({ 'com.bugsee.option.capture.logs': true });
    const line = lines.find((l) => l.includes('ShakeToReport'));
    expect(line).toBeDefined();
    expect(lines.join('\n')).not.toContain('secret-value');
  });

  it('does not release the Android startup hold until the page has settled, and not before native launch', async () => {
    const gate = deferred<void>();
    const { mock, bugsee } = setup('android', { ready: () => gate.promise });
    const done = bugsee.launch(TOKEN);
    await flushMicrotasks();
    expect(mock.named('launch')).toHaveLength(1);
    expect(mock.named('wrapperReady')).toHaveLength(0);
    gate.resolve();
    await flushMicrotasks();
    await done;
    expect(mock.named('wrapperReady')).toHaveLength(1);
    expect(order(mock).indexOf('launch')).toBeLessThan(order(mock).indexOf('wrapperReady'));
  });

  it('a native launch failure rejects with its code, releases no hold, and can be retried', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['launch'] = { code: 'bugsee.launch.failed', message: 'native text that must not leak' };
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(mock.named('wrapperReady')).toHaveLength(0);
    delete mock.rejects['launch'];
    await bugsee.launch(TOKEN);
    expect(mock.named('wrapperReady')).toHaveLength(1);
  });

  it('concurrent launches share one native launch', async () => {
    const { mock, bugsee } = setup();
    await Promise.all([bugsee.launch(TOKEN), bugsee.launch(TOKEN)]);
    expect(mock.named('launch')).toHaveLength(1);
  });

  it('on a platform without a native SDK it resolves without touching native and warns once', async () => {
    const { mock, bugsee, lines } = setup('web');
    await bugsee.launch(TOKEN);
    await bugsee.launch(TOKEN);
    expect(mock.calls).toHaveLength(0);
    expect(lines.filter((l) => l.includes('unsupported'))).toHaveLength(1);
  });
});

describe('Bugsee.stop and relaunch', () => {
  it('stop calls native stop, and a later launch gets a fresh runtime', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    await bugsee.stop();
    expect(mock.named('stop')).toHaveLength(1);
    await bugsee.launch(TOKEN);
    expect(mock.named('launch')).toHaveLength(2);
    expect(mock.named('wrapperReady')).toHaveLength(2);
  });

  it('stop before any launch is a no-op', async () => {
    const { mock, bugsee } = setup();
    await bugsee.stop();
    expect(mock.calls).toHaveLength(0);
  });
});

describe('Bugsee.deleteCollectedDataOnDevice', () => {
  const sent = (mock: MockBridge) => mock.named('deleteCollectedDataOnDevice').map((c) => c.args);

  it('defaults to keeping intermediate data and bundles, and works without a running SDK', async () => {
    const { mock, bugsee } = setup();
    await bugsee.deleteCollectedDataOnDevice();
    expect(sent(mock)).toEqual([{ includingIntermediate: false, includingBundles: false }]);
  });
  it('passes both flags', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.deleteCollectedDataOnDevice({ includingIntermediate: true, includingBundles: true });
    expect(sent(mock)).toEqual([{ includingIntermediate: true, includingBundles: true }]);
  });
  it('rejects a non-boolean flag before native', async () => {
    const { mock, bugsee } = setup();
    for (const bad of [{ includingIntermediate: 'yes' }, { includingBundles: 1 }, null]) {
      await expect(bugsee.deleteCollectedDataOnDevice(bad as never)).rejects.toMatchObject({ code: 'bugsee.deleteCollectedData.invalid' });
    }
    expect(sent(mock)).toHaveLength(0);
  });
  it('a refusal by the SDK (still running, a bundle in use) rejects with the code only', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['deleteCollectedDataOnDevice'] = { code: 'bugsee.deleteCollectedData.failed', message: 'native text' };
    await expect(bugsee.deleteCollectedDataOnDevice()).rejects.toMatchObject({ code: 'bugsee.deleteCollectedData.failed' });
  });
  it('after stop() it still reaches native', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    await bugsee.stop();
    await bugsee.deleteCollectedDataOnDevice({ includingBundles: true });
    expect(sent(mock)).toEqual([{ includingIntermediate: false, includingBundles: true }]);
  });
  it('on a platform without a native SDK it resolves without touching native', async () => {
    const { mock, bugsee } = setup('web');
    await bugsee.deleteCollectedDataOnDevice();
    expect(mock.calls).toHaveLength(0);
  });
});
