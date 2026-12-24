// The customer-facing launch path (phase 2, P2-1): option gate, startup hold, stop/relaunch, platforms without a native SDK.
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { BugseeError } from '../packages/plugin/src/core/index';
import { optionEntry } from '../packages/plugin/src/privacy/options-registry';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';
import type { Deferred } from '../packages/plugin/test/core/mock-bridge';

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

  it('rejects a key no platform registers or an internal key, on both platforms, before native launch; never names a value', async () => {
    for (const platform of ['android', 'ios']) {
      for (const bad of ['ShakeToReport', 'com.bugsee.option.not-a-real-key', 'com.bugsee.option.$$internal-example']) {
        const { mock, bugsee, lines } = setup(platform);
        await expect(bugsee.launch(TOKEN, { [bad]: 'secret-value', 'com.bugsee.option.capture.logs': true })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
        expect(mock.named('launch'), `${platform} ${bad}`).toHaveLength(0);
        await expect(bugsee.launch(TOKEN, { [bad]: 1 })).rejects.toBeInstanceOf(BugseeError);
        expect(lines.some((l) => l.includes('launch.options rejected') && l.includes(bad))).toBe(true);
        expect(lines.join('\n')).not.toContain('secret-value');
      }
    }
  });

  it('the Android leak-detection options are forwarded as given', async () => {
    const { mock, bugsee, lines } = setup('android');
    const leaks = { 'com.bugsee.option.detect.memory_leaks': true, 'com.bugsee.option.detect.memory_leaks.mode': 'DEEP_EVERYWHERE', 'com.bugsee.option.detect.thread_leaks': true };
    await bugsee.launch(TOKEN, { ...leaks, 'com.bugsee.option.capture.logs': true });
    expect(JSON.parse((mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson)).toEqual({ ...leaks, 'com.bugsee.option.capture.logs': true });
    expect(lines.some((l) => l.includes('dropped'))).toBe(false);
  });

  it('an Android enum value string the gate accepts reaches native as its constant name', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN, { android: { detectMemoryLeaksMode: 'DeepEverywhere' }, 'com.bugsee.option.detect.memory_leaks.mode': 'DeepEverywhere' } as never);
    expect(JSON.parse((mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson)).toEqual({ 'com.bugsee.option.detect.memory_leaks.mode': 'DEEP_EVERYWHERE' });
    for (const [given, sent] of [['DeepDebugOnly', 'DEEP_DEBUG_ONLY'], ['Fast', 'FAST'], ['fast', 'FAST'], ['FAST', 'FAST']] as const) {
      const r = setup('android');
      await r.bugsee.launch(TOKEN, { 'com.bugsee.option.detect.memory_leaks.mode': given });
      expect(JSON.parse((r.mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson)).toEqual({ 'com.bugsee.option.detect.memory_leaks.mode': sent });
    }
  });

  it('an Android key the native list lacks is value-checked, named in the diagnostic and not forwarded (no option is flagged today: the entry is flagged for the test)', async () => {
    const key = 'com.bugsee.option.detect.thread_leaks';
    const entry = optionEntry('android', key) as { nativeUnsupported?: true } | undefined;
    entry!.nativeUnsupported = true;
    try {
      const { mock, bugsee, lines } = setup('android');
      await bugsee.launch(TOKEN, { [key]: true, 'com.bugsee.option.capture.logs': true });
      expect(JSON.parse((mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson)).toEqual({ 'com.bugsee.option.capture.logs': true });
      expect(lines.some((l) => l.includes('dropped') && l.includes(key))).toBe(true);
    } finally {
      delete entry!.nativeUnsupported;
    }
  });

  it('a throwing getter or Proxy in the options rejects code-only as bugsee.launch.invalid', async () => {
    const { mock, bugsee } = setup('android');
    const getter = { get 'com.bugsee.option.capture.logs'(): boolean { throw new Error('native-looking text'); } };
    await expect(bugsee.launch(TOKEN, getter)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    const crash = { get 'com.bugsee.option.detect.crash'(): boolean { throw new Error('x'); } };
    await expect(bugsee.launch(TOKEN, crash)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(mock.named('launch')).toHaveLength(0);
  });

  it('drops a key of the other platform, names it (never its value) in one diagnostic, and still launches', async () => {
    const android = setup('android');
    await android.bugsee.launch(TOKEN, { 'com.bugsee.option.capture.video.privacy-blur': 'secret-value', 'com.bugsee.option.capture.logs': true });
    expect(JSON.parse((android.mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson)).toEqual({ 'com.bugsee.option.capture.logs': true });
    expect(android.lines.find((l) => l.includes('com.bugsee.option.capture.video.privacy-blur'))).toBeDefined();
    expect(android.lines.join('\n')).not.toContain('secret-value');
    const ios = setup('ios');
    await ios.bugsee.launch(TOKEN, { 'com.bugsee.option.detect.exit.low_memory': true, 'com.bugsee.option.capture.logs': true });
    expect(JSON.parse((ios.mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson)).toEqual({ 'com.bugsee.option.capture.logs': true });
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

describe('user identifier', () => {
  it('sets, reads and clears through native, with the identifier as given', async () => {
    const { mock, bugsee } = setup();
    await bugsee.setUserIdentifier('user@example.test');
    expect(mock.named('setUserIdentifier')[0]!.args).toEqual({ identifier: 'user@example.test' });
    mock.userIdentifier = 'user@example.test';
    expect(await bugsee.getUserIdentifier()).toBe('user@example.test');
    await bugsee.clearUserIdentifier();
    expect(mock.named('clearUserIdentifier')).toHaveLength(1);
  });
  it('reads null when none is set', async () => {
    const { bugsee } = setup();
    expect(await bugsee.getUserIdentifier()).toBeNull();
  });
  it('rejects an empty or non-string identifier before native', async () => {
    const { mock, bugsee } = setup();
    for (const bad of ['', 5, null, undefined]) {
      await expect(bugsee.setUserIdentifier(bad as never)).rejects.toMatchObject({ code: 'bugsee.setUserIdentifier.invalid' });
    }
    expect(mock.named('setUserIdentifier')).toHaveLength(0);
  });
});

describe('attributes', () => {
  it('sends the name and the value as JSON text, for each scalar type', async () => {
    const { mock, bugsee } = setup();
    await bugsee.setAttribute('plan', 'pro');
    await bugsee.setAttribute('seats', 12);
    await bugsee.setAttribute('beta', false);
    expect(mock.named('setAttribute').map((c) => c.args)).toEqual([
      { name: 'plan', json: '"pro"' },
      { name: 'seats', json: '12' },
      { name: 'beta', json: 'false' },
    ]);
  });
  it('sends a number at full double precision (#159: the text parses back to the same value)', async () => {
    const { mock, bugsee } = setup();
    const values = [0.1, 3.141592653589793, 1e-7, 1e20, 3.4e38, 123456789, Number.MAX_SAFE_INTEGER];
    for (const v of values) await bugsee.setAttribute('n', v);
    const sent = mock.named('setAttribute').map((c) => JSON.parse((c.args as { json: string }).json) as number);
    expect(sent).toEqual(values);
  });
  it('rejects a bad name or a value that is not a string, finite number or boolean', async () => {
    const { mock, bugsee } = setup();
    for (const [name, value] of [['', 'x'], [5, 'x'], ['n', NaN], ['n', Infinity], ['n', null], ['n', {}], ['n', [1]], ['n', undefined]] as const) {
      await expect(bugsee.setAttribute(name as never, value as never)).rejects.toMatchObject({ code: 'bugsee.setAttribute.invalid' });
    }
    expect(mock.named('setAttribute')).toHaveLength(0);
  });
  it('reads one attribute or null, and all of them', async () => {
    const { mock, bugsee } = setup();
    mock.attributeJson = '12';
    expect(await bugsee.getAttribute('seats')).toBe(12);
    expect(mock.named('getAttribute')[0]!.args).toEqual({ name: 'seats' });
    mock.attributeJson = null;
    expect(await bugsee.getAttribute('seats')).toBeNull();
    mock.allAttributesJson = '{"plan":"pro","beta":true}';
    expect(await bugsee.getAllAttributes()).toEqual({ plan: 'pro', beta: true });
  });
  it('treats an unreadable or non-scalar native answer as absent, never as data', async () => {
    const { mock, bugsee } = setup();
    mock.attributeJson = '{"a":1}';
    expect(await bugsee.getAttribute('x')).toBeNull();
    mock.attributeJson = 'not json';
    expect(await bugsee.getAttribute('x')).toBeNull();
    mock.allAttributesJson = '[1]';
    expect(await bugsee.getAllAttributes()).toEqual({});
    mock.allAttributesJson = '{"ok":1,"bad":{"x":1}}';
    expect(await bugsee.getAllAttributes()).toEqual({ ok: 1 });
  });
  it('clears one or all', async () => {
    const { mock, bugsee } = setup();
    await bugsee.clearAttribute('plan');
    await bugsee.clearAllAttributes();
    expect(mock.named('clearAttribute')[0]!.args).toEqual({ name: 'plan' });
    expect(mock.named('clearAllAttributes')).toHaveLength(1);
    await expect(bugsee.clearAttribute('')).rejects.toMatchObject({ code: 'bugsee.clearAttribute.invalid' });
  });
});

describe('events and traces', () => {
  it('sends an event with and without parameters', async () => {
    const { mock, bugsee } = setup();
    await bugsee.event('checkout');
    await bugsee.event('purchase', { sku: 'a1', qty: 2, gift: true });
    expect(mock.named('event').map((c) => c.args)).toEqual([
      { name: 'checkout', paramsJson: null },
      { name: 'purchase', paramsJson: '{"sku":"a1","qty":2,"gift":true}' },
    ]);
  });
  it('rejects a bad event name or parameters that are not flat scalars', async () => {
    const { mock, bugsee } = setup();
    await expect(bugsee.event('')).rejects.toMatchObject({ code: 'bugsee.event.invalid' });
    for (const bad of [{ a: { b: 1 } }, { a: [1] }, { a: null }, { a: NaN }, [1], 'x']) {
      await expect(bugsee.event('e', bad as never)).rejects.toMatchObject({ code: 'bugsee.event.invalid' });
    }
    expect(mock.named('event')).toHaveLength(0);
  });
  it('sends a trace value as JSON text and rejects a non-scalar', async () => {
    const { mock, bugsee } = setup();
    await bugsee.trace('memory', 120.5);
    await bugsee.trace('screen', 'home');
    expect(mock.named('trace').map((c) => c.args)).toEqual([{ name: 'memory', json: '120.5' }, { name: 'screen', json: '"home"' }]);
    await expect(bugsee.trace('x', {} as never)).rejects.toMatchObject({ code: 'bugsee.trace.invalid' });
    await expect(bugsee.trace('', 1)).rejects.toMatchObject({ code: 'bugsee.trace.invalid' });
  });
});

describe('data calls on every path', () => {
  it('a native failure rejects with its code only', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['setAttribute'] = { code: 'bugsee.setAttribute.failed', message: 'native text' };
    await expect(bugsee.setAttribute('a', 'b')).rejects.toMatchObject({ code: 'bugsee.setAttribute.failed', message: 'bugsee.setAttribute.failed' });
  });
  it('on a platform without a native SDK every call resolves without touching native (getters answer empty)', async () => {
    const { mock, bugsee } = setup('web');
    await bugsee.setUserIdentifier('u');
    await bugsee.setAttribute('a', 1);
    await bugsee.event('e');
    await bugsee.trace('t', 1);
    expect(await bugsee.getUserIdentifier()).toBeNull();
    expect(await bugsee.getAttribute('a')).toBeNull();
    expect(await bugsee.getAllAttributes()).toEqual({});
    expect(mock.calls).toHaveLength(0);
  });
  it('validation still applies on a platform without a native SDK', async () => {
    const { bugsee } = setup('web');
    await expect(bugsee.setAttribute('', 1)).rejects.toMatchObject({ code: 'bugsee.setAttribute.invalid' });
  });
});

describe('Bugsee lifecycle: native state survives JS failures', () => {
  const holdStop = (mock: MockBridge) => {
    const gates: Array<Deferred<void>> = [];
    const b = mock.bridge as unknown as { stop: (a: unknown) => Promise<unknown> };
    b.stop = (args: unknown) => {
      mock.calls.push({ method: 'stop', args });
      const g = deferred<void>();
      gates.push(g);
      return g.promise.then(() => ({}));
    };
    return gates;
  };

  it('a failure after native launch (ready() rejects) stops native and stays retryable', async () => {
    let fail = true;
    const { mock, bugsee } = setup('android', { ready: () => (fail ? Promise.reject(new Error('x')) : Promise.resolve()) });
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    expect(mock.named('stop')).toHaveLength(1);
    fail = false;
    await bugsee.launch(TOKEN);
    expect(mock.named('launch')).toHaveLength(2);
    const o = order(mock);
    expect(o.indexOf('stop')).toBeLessThan(o.lastIndexOf('launch'));
  });

  it('a failed startup-hold release after native launch stops native; a retry launches once more', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.wrapperReady.failed' });
    expect(mock.named('stop')).toHaveLength(1);
    delete mock.rejects['wrapperReady'];
    await bugsee.launch(TOKEN);
    expect(mock.named('launch')).toHaveLength(2);
  });

  it('when both the hold release and the cleanup stop fail, a later stop() still reaches native', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.wrapperReady.failed' });
    delete mock.rejects['stop'];
    await bugsee.stop();
    expect(mock.named('stop')).toHaveLength(2);
  });

  it('a failed launch whose cleanup stop succeeded does not give the hold up: nothing is recording, the retry is held again (A15)', async () => {
    const { mock, bugsee } = setup('android', { ready: () => Promise.reject(new Error('x')) });
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    expect(mock.named('stop')).toHaveLength(1);
    expect(mock.named('wrapperReady').filter((c) => (c.args as { failed?: boolean }).failed)).toHaveLength(0);
  });

  it('a failed launch whose cleanup stop also fails gives the hold up, after the stop, with the launch error unchanged (A15)', async () => {
    const { mock, bugsee } = setup('android', { ready: () => Promise.reject(new Error('x')) });
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    const given = mock.named('wrapperReady');
    expect(given).toHaveLength(1);
    expect(given[0]!.args).toEqual({ failed: true });
    expect(order(mock).indexOf('stop')).toBeLessThan(order(mock).indexOf('wrapperReady'));
  });

  it('a give-up the bridge refuses changes nothing: the launch still rejects with its own code and a later stop() reaches native', async () => {
    const { mock, bugsee } = setup('android', { ready: () => Promise.reject(new Error('x')) });
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    delete mock.rejects['stop'];
    await bugsee.stop();
    expect(mock.named('stop')).toHaveLength(2);
  });

  it('a normal launch never sends the give-up', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    expect(mock.named('wrapperReady')).toHaveLength(1);
    expect(mock.named('wrapperReady')[0]!.args).toEqual({});
  });

  it('a native launch failure does not call native stop', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    await bugsee.stop();
    expect(mock.named('stop')).toHaveLength(0);
  });

  it('launch during a pending stop waits for native stop', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    const gates = holdStop(mock);
    const s = bugsee.stop();
    await flushMicrotasks();
    const l = bugsee.launch(TOKEN);
    await flushMicrotasks();
    expect(mock.named('launch')).toHaveLength(1);
    gates[0]!.resolve();
    await s;
    await l;
    expect(mock.named('launch')).toHaveLength(2);
    const o = order(mock);
    expect(o.indexOf('stop')).toBeLessThan(o.lastIndexOf('launch'));
  });

  it('launch called while stop() waits on an earlier pending launch starts again after that stop', async () => {
    const gate = deferred<void>();
    let holdReady = true;
    const { mock, bugsee } = setup('android', { ready: () => (holdReady ? gate.promise : Promise.resolve()) });
    const l1 = bugsee.launch(TOKEN);
    await flushMicrotasks();
    const s = bugsee.stop();
    const l2 = bugsee.launch(TOKEN);
    expect(l2).not.toBe(l1);
    holdReady = false;
    gate.resolve();
    await l1;
    await s;
    await l2;
    expect(order(mock).filter((m) => m === 'launch' || m === 'stop')).toEqual(['launch', 'stop', 'launch']);
    // the SDK is running: a later launch() shares the result, a later stop() reaches native
    await bugsee.launch(TOKEN);
    expect(mock.named('launch')).toHaveLength(2);
    await bugsee.stop();
    expect(mock.named('stop')).toHaveLength(2);
  });

  it('two launches during one stop share one native launch after it', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    const gates = holdStop(mock);
    const s = bugsee.stop();
    const a = bugsee.launch(TOKEN);
    const b = bugsee.launch(TOKEN);
    expect(b).toBe(a);
    await flushMicrotasks();
    expect(mock.named('launch')).toHaveLength(1);
    gates[0]!.resolve();
    await s;
    await a;
    expect(mock.named('launch')).toHaveLength(2);
  });

  it('concurrent stops share one native stop and both resolve only after it', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    const gates = holdStop(mock);
    let s2Done = false;
    const s1 = bugsee.stop();
    await flushMicrotasks();
    const s2 = bugsee.stop().then(() => {
      s2Done = true;
    });
    await flushMicrotasks();
    expect(s2Done).toBe(false);
    gates[0]!.resolve();
    await Promise.all([s1, s2]);
    expect(s2Done).toBe(true);
    expect(mock.named('stop')).toHaveLength(1);
  });

  it('a failed native stop leaves the SDK stoppable: the next stop() calls native again', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    delete mock.rejects['stop'];
    await bugsee.stop();
    expect(mock.named('stop')).toHaveLength(2);
  });

  it('launch after a failed stop stops native again first; if that stop fails too, launch rejects without a native launch', async () => {
    const { mock, bugsee, lines } = setup();
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    // native still runs: launch(B) must retry the stop and not launch over it
    await expect(bugsee.launch('11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(mock.named('stop')).toHaveLength(2);
    expect(mock.named('launch')).toHaveLength(1);
    expect(lines).toContain('bugsee: launch bugsee.stop.failed');
    // once the stop goes through, the launch goes ahead, after it
    delete mock.rejects['stop'];
    await bugsee.launch('11111111-1111-4111-8111-111111111111');
    expect(mock.named('stop')).toHaveLength(3);
    expect(mock.named('launch')).toHaveLength(2);
    const o = order(mock);
    expect(o.lastIndexOf('stop')).toBeLessThan(o.lastIndexOf('launch'));
    // running again: a further launch shares the result, no extra stop
    await bugsee.launch(TOKEN);
    expect(mock.named('stop')).toHaveLength(3);
    expect(mock.named('launch')).toHaveLength(2);
  });

  it('a launch queued behind a stop that fails rejects instead of launching over the running SDK', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    const s = bugsee.stop();
    const l = bugsee.launch(TOKEN);
    await expect(s).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    await expect(l).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(mock.named('launch')).toHaveLength(1);
  });

  it('reads detect.crash once, before any await, so a later mutation does not change the decision', async () => {
    const gate = deferred<void>();
    const added: string[] = [];
    const eventTarget = { addEventListener: (n: string) => void added.push(n), removeEventListener: () => undefined };
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, eventTarget, ready: () => gate.promise });
    const options: Record<string, unknown> = { 'com.bugsee.option.detect.crash': true };
    const done = bugsee.launch(TOKEN, options);
    await flushMicrotasks();
    options['com.bugsee.option.detect.crash'] = false;
    gate.resolve();
    await done;
    expect(added.length).toBeGreaterThan(0);
  });
});

describe('data payloads are surrogate-safe and code-only', () => {
  it('replaces lone surrogates in attribute, event and trace JSON', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.setAttribute('t', 'a\ud800');
    await bugsee.event('e', { ['k\udc00']: 'v\ud800' });
    await bugsee.trace('t', 'x\udfff');
    expect((mock.named('setAttribute')[0]!.args as { json: string }).json).toBe('"a\ufffd"');
    expect((mock.named('event')[0]!.args as { paramsJson: string }).paramsJson).toBe('{"k\ufffd":"v\ufffd"}');
    expect((mock.named('trace')[0]!.args as { json: string }).json).toBe('"x\ufffd"');
  });

  it('a throwing getter in event params rejects bugsee.event.invalid with nothing of the thrown error', async () => {
    const { mock, bugsee } = setup();
    const params = {
      get x(): string {
        throw new Error('secret');
      },
    };
    const err = await bugsee.event('e', params as never).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'bugsee.event.invalid' });
    expect(JSON.stringify(err) + String(err) + String((err as Error).message)).not.toContain('secret');
    expect(mock.named('event')).toHaveLength(0);
  });

  it('a throwing Proxy as event params rejects bugsee.event.invalid', async () => {
    const { mock, bugsee } = setup();
    const params = new Proxy({}, { ownKeys: () => { throw new Error('secret'); } });
    await expect(bugsee.event('e', params as never)).rejects.toMatchObject({ code: 'bugsee.event.invalid' });
    expect(mock.named('event')).toHaveLength(0);
  });
});
