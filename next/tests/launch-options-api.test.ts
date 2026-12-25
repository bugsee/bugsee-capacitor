// Launch options (contract A42): relaunch, getLaunchOptions and getHostLaunchOptions on the facade.
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { optionEntry } from '../packages/plugin/src/privacy/options-registry';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';
const OTHER = '11111111-1111-4111-8111-111111111111';
const K = 'com.bugsee.option.';
const MASK = `${K}capture.crash-signals`;

function setup(platform = 'android', ready: () => Promise<unknown> = () => Promise.resolve()) {
  const mock = new MockBridge();
  const lines: string[] = [];
  const bugsee = createBugsee({
    bridge: mock.bridge,
    platform,
    sink: (l) => lines.push(l),
    window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
    ready,
    eventTarget: { addEventListener() {}, removeEventListener() {} },
  });
  return { mock, bugsee, lines };
}
const launchOptions = (mock: MockBridge, n: number): Record<string, unknown> =>
  JSON.parse((mock.named('launch')[n]!.args as { optionsJson: string }).optionsJson) as Record<string, unknown>;
const order = (mock: MockBridge): string[] => mock.calls.map((c) => c.method).filter((m) => m === 'launch' || m === 'stop');

describe('getLaunchOptions', () => {
  it('after the SDK stopped on its own, getLaunchOptions still asks native', async () => {
    const { mock, bugsee } = setup();
    mock.launchOptionsJson = '{"a":1}';
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.emitLifecycle({ name: 'Stopped', data: null });
    await flushMicrotasks();
    expect(await bugsee.getLaunchOptions()).toEqual({ a: 1 });
    expect(mock.named('getLaunchOptions')).toHaveLength(1);
  });
  it('is null (one diagnostic) until a native launch has succeeded, and does not call native', async () => {
    const { mock, bugsee, lines } = setup();
    expect(await bugsee.getLaunchOptions()).toBeNull();
    expect(lines.filter((l) => l === 'bugsee: getLaunchOptions skipped: not launched')).toHaveLength(1);
    expect(mock.named('getLaunchOptions')).toHaveLength(0);
  });

  it('is null again once a native stop has succeeded', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.launchOptionsJson = '{"a":1}';
    expect(await bugsee.getLaunchOptions()).toEqual({ a: 1 });
    await bugsee.stop();
    expect(await bugsee.getLaunchOptions()).toBeNull();
    expect(mock.named('getLaunchOptions')).toHaveLength(1);
  });

  it('is still readable while a failed stop leaves the SDK running', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(await bugsee.getLaunchOptions()).toEqual({});
  });

  it('returns the parsed object with nested values, as a frozen snapshot', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.launchOptionsJson = JSON.stringify({ [`${K}capture.logs`]: true, [`${K}x.list`]: [1, 'a', { b: 2 }], [`${K}x.map`]: { c: 1.5 } });
    const first = (await bugsee.getLaunchOptions())!;
    expect(first).toEqual({ [`${K}capture.logs`]: true, [`${K}x.list`]: [1, 'a', { b: 2 }], [`${K}x.map`]: { c: 1.5 } });
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first[`${K}x.map`])).toBe(true);
    expect(Object.isFrozen((first[`${K}x.list`] as unknown[])[2])).toBe(true);
    expect(await bugsee.getLaunchOptions()).not.toBe(first); // a fresh snapshot each call
    expect(mock.named('getLaunchOptions')[0]!.args).toEqual({});
  });

  it('leaves out internal keys (bare or prefixed, wherever the marker is) and the iOS wrapper map, on both platforms', async () => {
    for (const platform of ['android', 'ios']) {
      const { mock, bugsee } = setup(platform);
      await bugsee.launch(TOKEN, { [MASK]: 128 });
      mock.launchOptionsJson = JSON.stringify({ [`${K}$$ENDPOINT`]: 'u', $$WRAPPER: {}, [`${K}a$$b`]: 1, wrapper_info: { n: 1 }, [`${K}capture.logs`]: false });
      expect(await bugsee.getLaunchOptions(), platform).toEqual({ [`${K}capture.logs`]: false });
    }
  });

  it('reads an enum option as the constant name on both platforms', async () => {
    const ios = setup('ios');
    await ios.bugsee.launch(TOKEN, { [MASK]: 128 });
    ios.mock.launchOptionsJson = JSON.stringify({ [`${K}capture.video.quality`]: 2, [`${K}reporting.defaults.bug-priority`]: 1, [`${K}capture.logs.level`]: 'Info', [`${K}capture.video.frame-rate`]: 99 });
    expect(await ios.bugsee.getLaunchOptions()).toEqual({
      [`${K}capture.video.quality`]: 'High',
      [`${K}reporting.defaults.bug-priority`]: 'Low',
      [`${K}capture.logs.level`]: 'Info',
      [`${K}capture.video.frame-rate`]: 99, // no constant has it: reported as the SDK said
    });
    const android = setup('android');
    await android.bugsee.launch(TOKEN, { [MASK]: 128 });
    android.mock.launchOptionsJson = JSON.stringify({
      [`${K}capture.video.quality`]: 'High',
      [`${K}reporting.defaults.bug-priority`]: 1,
      [`${K}capture.video.mode`]: 'v2',
      [`${K}detect.memory_leaks.mode`]: 'Fast',
      [`${K}capture.crash-signals`]: 128,
    });
    expect(await android.bugsee.getLaunchOptions()).toEqual({
      [`${K}capture.video.quality`]: 'High',
      [`${K}reporting.defaults.bug-priority`]: 'VeryLow',
      [`${K}capture.video.mode`]: 'V2',
      [`${K}detect.memory_leaks.mode`]: 'FAST',
      [`${K}capture.crash-signals`]: 128, // not an enum option: a number stays a number
    });
  });

  it('does not turn a key named __proto__ into a prototype', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.launchOptionsJson = '{"__proto__":{"polluted":true},"a":1}';
    const got = (await bugsee.getLaunchOptions())!;
    expect(Object.keys(got).sort()).toEqual(['__proto__', 'a']);
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it.each([['malformed text', 'nope'], ['an array', '[1]'], ['null', 'null'], ['a number', '3'], ['not text', 5 as unknown as string]])('rejects failed for %s from native', async (_n, json) => {
    const { mock, bugsee, lines } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.launchOptionsJson = json;
    await expect(bugsee.getLaunchOptions()).rejects.toMatchObject({ code: 'bugsee.getLaunchOptions.failed' });
    expect(lines).toContain('bugsee: getLaunchOptions bugsee.getLaunchOptions.failed');
  });

  it('passes a native code through and never native text', async () => {
    const { mock, bugsee, lines } = setup('ios');
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.rejects['getLaunchOptions'] = { code: 'bugsee.getLaunchOptions.failed', message: 'secret native text' };
    const caught = await bugsee.getLaunchOptions().catch((c: unknown) => c as Error);
    expect(caught).toMatchObject({ code: 'bugsee.getLaunchOptions.failed', message: 'bugsee.getLaunchOptions.failed' });
    mock.rejects['getLaunchOptions'] = new Error('secret native text');
    await expect(bugsee.getLaunchOptions()).rejects.toMatchObject({ code: 'bugsee.getLaunchOptions.failed', message: 'bugsee.getLaunchOptions.failed' });
    expect(lines.join('\n')).not.toContain('secret');
  });

  it('on a platform without a native SDK resolves null with one diagnostic per call, without native', async () => {
    const { mock, bugsee, lines } = setup('web');
    expect(await bugsee.getLaunchOptions()).toBeNull();
    expect(await bugsee.getLaunchOptions()).toBeNull();
    expect(lines).toEqual(['bugsee: getLaunchOptions unsupported on web', 'bugsee: getLaunchOptions unsupported on web']);
    expect(mock.calls).toHaveLength(0);
  });
});

describe('getHostLaunchOptions', () => {
  it('asks native even before a launch (the SDK may restore the previous run) and after a stop', async () => {
    const { mock, bugsee } = setup('ios');
    mock.hostLaunchOptionsJson = JSON.stringify({ [`${K}capture.logs`]: false });
    expect(await bugsee.getHostLaunchOptions()).toEqual({ [`${K}capture.logs`]: false });
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.stop();
    mock.hostLaunchOptionsJson = '{}';
    expect(await bugsee.getHostLaunchOptions()).toEqual({});
    expect(mock.named('getHostLaunchOptions')).toHaveLength(2);
    expect(mock.named('getLaunchOptions')).toHaveLength(0);
  });

  it('applies the same left-out keys and enum names, and freezes', async () => {
    const { mock, bugsee } = setup('ios');
    mock.hostLaunchOptionsJson = JSON.stringify({ [`${K}$$ENDPOINT`]: 'u', wrapper_info: {}, [`${K}capture.video.quality`]: 1 });
    const got = await bugsee.getHostLaunchOptions();
    expect(got).toEqual({ [`${K}capture.video.quality`]: 'Medium' });
    expect(Object.isFrozen(got)).toBe(true);
  });

  it('rejects failed for an unreadable answer and passes a native code', async () => {
    const { mock, bugsee, lines } = setup();
    mock.hostLaunchOptionsJson = '[]';
    await expect(bugsee.getHostLaunchOptions()).rejects.toMatchObject({ code: 'bugsee.getHostLaunchOptions.failed' });
    mock.rejects['getHostLaunchOptions'] = { code: 'bugsee.getHostLaunchOptions.unavailable' };
    await expect(bugsee.getHostLaunchOptions()).rejects.toMatchObject({ code: 'bugsee.getHostLaunchOptions.unavailable' });
    expect(lines).toContain('bugsee: getHostLaunchOptions bugsee.getHostLaunchOptions.unavailable'); // the native-reject branch logs the code too
  });

  it('on a platform without a native SDK resolves an empty frozen object with a diagnostic', async () => {
    const { mock, bugsee, lines } = setup('web');
    const got = await bugsee.getHostLaunchOptions();
    expect(got).toEqual({});
    expect(Object.isFrozen(got)).toBe(true);
    await bugsee.getHostLaunchOptions();
    expect(lines).toEqual(['bugsee: getHostLaunchOptions unsupported on web', 'bugsee: getHostLaunchOptions unsupported on web']);
    expect(mock.calls).toHaveLength(0);
  });
});

describe('launch keeps working for a dropped key whose value is not JSON', () => {
  it('a key of the other platform holding a cyclic object is dropped, not a launch failure; a bare relaunch still works', async () => {
    const { mock, bugsee } = setup('android');
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    await bugsee.launch(TOKEN, { [MASK]: 128, [`${K}capture.avplayer`]: cyclic });
    expect(mock.named('launch')).toHaveLength(1);
    await bugsee.relaunch();
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 128 });
  });
});

describe('relaunch keeps the filters and names the failing operation', () => {
  it('the network and breadcrumb filters are re-applied to the new runtime too', async () => {
    const { mock, bugsee } = setup();
    bugsee.setNetworkFilter((e) => (e.url.includes('secret') ? { drop: true } : { drop: false, event: e }));
    bugsee.setBreadcrumbFilter((e) => (e.message.includes('secret') ? { drop: true } : { drop: false, event: e }));
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.relaunch({ [MASK]: 2 });
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    await bugsee.addBreadcrumb({ message: 'secret b', level: 'info' } as never);
    await bugsee.addNetworkEvent({ stage: 'request', url: 'https://api.example.test/secret', method: 'GET', id: 'r1' });
    expect(mock.named('channelBreadcrumb')).toHaveLength(0);
    expect(mock.named('channelNetworkEvent')).toHaveLength(0);
    await bugsee.addBreadcrumb({ message: 'fine', level: 'info' } as never);
    await bugsee.addNetworkEvent({ stage: 'request', url: 'https://api.example.test/ok', method: 'GET', id: 'r2' });
    expect(mock.named('channelBreadcrumb')).toHaveLength(1);
    expect(mock.named('channelNetworkEvent')).toHaveLength(1);
  });
  it('a log filter still runs on the new runtime after a relaunch', async () => {
    const { mock, bugsee } = setup();
    bugsee.setLogFilter((e) => (e.message.includes('secret') ? { drop: true } : { drop: false, event: e }));
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.relaunch({ [MASK]: 2 });
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    await bugsee.log('secret');
    await bugsee.log('fine');
    expect(mock.named('channelLog').map((c) => (c.args as { message: string }).message)).toEqual(['fine']);
  });
  it('a launch failure inside a relaunch is logged as a relaunch', async () => {
    const { mock, bugsee, lines } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(lines).toContain('bugsee: relaunch bugsee.launch.failed');
  });
});

describe('relaunch bookkeeping and interleaving', () => {
  it('a relaunch whose stop failed does not change what a bare relaunch replays', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.relaunch({ [MASK]: 2 })).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    delete mock.rejects['stop'];
    await bugsee.relaunch();
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 128 });
  });
  it('after the SDK stopped on its own, relaunch still calls native stop first and a failed stop launches nothing', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.emitLifecycle({ name: 'Stopped', data: null });
    await flushMicrotasks();
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(order(mock)).toEqual(['launch', 'stop']);
    delete mock.rejects['stop'];
    await bugsee.relaunch();
    expect(order(mock)).toEqual(['launch', 'stop', 'stop', 'launch']);
  });
  it('relaunch takes typed names and sections like launch; a set without a crash-signals mask is fine (the SDK default applies)', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.relaunch({ captureCrashSignals: 63, captureLogs: false, ios: { captureBluetoothStatus: true } });
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 63, [`${K}capture.logs`]: false });
    const before = mock.calls.length;
    await expect(bugsee.relaunch({ captureLogs: 'no' } as never)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    expect(mock.calls).toHaveLength(before);
    await bugsee.relaunch();
    expect(launchOptions(mock, 2)).toEqual({ [MASK]: 63, [`${K}capture.logs`]: false });
    await bugsee.relaunch({ captureLogs: false });
    expect(launchOptions(mock, 3)).toEqual({ [`${K}capture.logs`]: false }); // no mask sent: native applies the SDK default
  });
  it('a relaunch asks again for a blackout the app made, before the new native launch', async () => {
    const { mock, bugsee } = setup();
    const seq = (): string[] => mock.calls.map((c) => c.method).filter((m) => m === 'launch' || m === 'stop' || m === 'startBlackout' || m === 'endBlackout');
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.startBlackout();
    await bugsee.relaunch();
    expect(seq()).toEqual(['launch', 'startBlackout', 'stop', 'startBlackout', 'launch']);
  });
  it('a relaunch does not bring back a blackout the app ended, and a blackout asked for during it still lands before the new launch', async () => {
    const { mock, bugsee } = setup();
    const seq = (): string[] => mock.calls.map((c) => c.method).filter((m) => m === 'launch' || m === 'stop' || m === 'startBlackout' || m === 'endBlackout');
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.startBlackout();
    await bugsee.endBlackout();
    await bugsee.relaunch();
    expect(seq()).toEqual(['launch', 'startBlackout', 'endBlackout', 'stop', 'launch']);
    const re = bugsee.relaunch();
    await bugsee.startBlackout();
    await re;
    expect(seq().slice(5)).toEqual(['stop', 'startBlackout', 'launch']);
  });
  it('blackout across relaunch: a failed app stop, a stop during the relaunch, two relaunches and a failed relaunch stop', async () => {
    const { mock, bugsee } = setup();
    const seq = (): string[] => mock.calls.map((c) => c.method).filter((m) => m === 'launch' || m === 'stop' || m === 'startBlackout');
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.startBlackout();
    // a failed app stop leaves the wanted blackout; the relaunch asks for it again
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(seq()).toEqual(['launch', 'startBlackout', 'stop', 'stop']);
    delete mock.rejects['stop'];
    await bugsee.relaunch();
    expect(seq().slice(4)).toEqual(['stop', 'startBlackout', 'launch']);
    // two relaunches in a row each ask again
    await Promise.all([bugsee.relaunch(), bugsee.relaunch()]);
    expect(seq().slice(7)).toEqual(['stop', 'startBlackout', 'launch', 'stop', 'startBlackout', 'launch']);
    // an app stop() during a relaunch wins and ends the blackout: a later launch does not ask again
    const re = bugsee.relaunch();
    const st = bugsee.stop();
    await Promise.all([re, st]);
    const n = seq().length;
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    expect(seq().slice(n)).toEqual(['launch']);
  });
  it('an app stop() before a relaunch ends the blackout for good, and an endBlackout() during a relaunch is respected', async () => {
    const { mock, bugsee } = setup();
    const seq = (): string[] => mock.calls.map((c) => c.method).filter((m) => m === 'launch' || m === 'stop' || m === 'startBlackout' || m === 'endBlackout');
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.startBlackout();
    await bugsee.stop();
    await bugsee.relaunch();
    expect(seq()).toEqual(['launch', 'startBlackout', 'stop', 'launch']);
    await bugsee.startBlackout();
    const re = bugsee.relaunch();
    await bugsee.endBlackout();
    await re;
    expect(seq().slice(4)).toEqual(['startBlackout', 'stop', 'endBlackout', 'launch']);
  });
  // Characterisation of the owner decision of 2026-12-25 (status.md "Owner decisions made", #110): pins the accepted behaviour.
  it('Android: an endBlackout refused after the relaunch decided leaves the new session unblacked, and the next relaunch asks for the blackout again', async () => {
    const { mock, bugsee } = setup();
    const seq = (): string[] => mock.calls.map((c) => c.method).filter((m) => m === 'launch' || m === 'stop' || m === 'startBlackout' || m === 'endBlackout');
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.startBlackout();
    const gate = deferred<unknown>();
    (mock.bridge as { endBlackout: (a: unknown) => Promise<unknown> }).endBlackout = (a) => (mock.calls.push({ method: 'endBlackout', args: a }), gate.promise);
    const re = bugsee.relaunch();
    const ended = bugsee.endBlackout().then(() => 'ok', (e: { code: string }) => e.code);
    await re;
    gate.reject({ code: 'bugsee.endBlackout.failed' });
    expect(await ended).toBe('bugsee.endBlackout.failed');
    expect(seq()).toEqual(['launch', 'startBlackout', 'stop', 'endBlackout', 'launch']); // no re-ask: the call counted as the app's choice
    await bugsee.relaunch(); // before any read of the state, which would restore the choice too
    expect(seq().slice(5)).toEqual(['stop', 'startBlackout', 'launch']); // the remembered choice went back to the confirmed start
    mock.blackoutAnswer = false;
    expect(await bugsee.isBlackout()).toBe(false); // asks native
  });
  it('a relaunch whose blackout cannot be asked for again rejects startBlackout.failed, launches nothing, leaves the SDK stopped and asks again next time', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.startBlackout();
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed' };
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.startBlackout.failed' });
    expect(mock.named('launch')).toHaveLength(1);
    expect(await bugsee.getLaunchOptions()).toBeNull();
    expect(bugsee.getStatus()).toBeUndefined();
    delete mock.rejects['startBlackout'];
    await bugsee.relaunch();
    expect(mock.named('startBlackout')).toHaveLength(3);
    expect(mock.named('launch')).toHaveLength(2);
  });
  it('a launch() during a relaunch shares its result and ignores its own arguments', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const re = bugsee.relaunch({ [MASK]: 2 });
    const during = bugsee.launch(OTHER, { [MASK]: 4 });
    await Promise.all([re, during]);
    expect(mock.named('launch')).toHaveLength(2);
    expect(mock.named('launch')[1]!.args).toMatchObject({ token: TOKEN });
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 2 });
  });
  it('a launch() while the relaunch\'s native launch is pending (its stop is done) also shares the result', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const gate = deferred<unknown>();
    let relaunched = 0;
    mock.bridge.launch = (() => { relaunched += 1; return gate.promise; }) as never;
    const re = bugsee.relaunch({ [MASK]: 2 });
    for (let i = 0; i < 10 && relaunched < 1; i += 1) await flushMicrotasks();
    expect(relaunched).toBe(1);
    const during = bugsee.launch(OTHER, { [MASK]: 4 });
    gate.resolve({});
    await Promise.all([re, during]);
    expect(relaunched).toBe(1); // no second native launch
  });
  it('a stop() during a relaunch runs after it and wins', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const re = bugsee.relaunch({ [MASK]: 2 });
    const st = bugsee.stop();
    await Promise.all([re, st]);
    expect(order(mock)).toEqual(['launch', 'stop', 'launch', 'stop']);
    expect(await bugsee.getLaunchOptions()).toBeNull();
  });
});

describe('relaunch diagnostics', () => {
  it('names both kinds of unforwarded key in one line, and nothing for a relaunch that is refused', async () => {
    // No option is flagged nativeUnsupported today (the leak options are forwarded): flag one entry for this test.
    const flagged = optionEntry('android', `${K}detect.thread_leaks`) as { nativeUnsupported?: true };
    flagged.nativeUnsupported = true;
    try {
      const { bugsee, lines } = setup('android');
      await bugsee.launch(TOKEN, { [MASK]: 128 });
      lines.length = 0;
      await bugsee.relaunch({ [MASK]: 128, [`${K}capture.avplayer`]: true, [`${K}detect.thread_leaks`]: true });
      expect(lines.filter((l) => l.includes('dropped'))).toEqual([`bugsee: relaunch.options dropped ${K}capture.avplayer,${K}detect.thread_leaks`]);
      lines.length = 0;
      await expect(bugsee.relaunch({ [`${K}capture.avplayer`]: true, [`${K}capture.logz`]: true })).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
      expect(lines.filter((l) => l.includes('dropped'))).toEqual([]);
    } finally {
      delete flagged.nativeUnsupported;
    }
  });
});

describe('relaunch queued behind a launch that has not settled, or with no launch to replay', () => {
  it('has nothing to replay: rejects unavailable, never reaches native launch, one diagnostic', async () => {
    const { mock, bugsee, lines } = setup();
    const stopped = bugsee.stop(); // the first launch of the session is genuinely queued behind this stop
    const first = bugsee.launch(TOKEN, { [`${K}capture.logs`]: 'yes' });
    const re = bugsee.relaunch({ [MASK]: 1 });
    await expect(first).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(re).rejects.toMatchObject({ code: 'bugsee.relaunch.unavailable' });
    await stopped;
    expect(mock.named('launch')).toHaveLength(0);
    expect(lines.filter((l) => l === 'bugsee: relaunch skipped: no earlier launch')).toHaveLength(1);
  });
  it('a relaunch with no launch at all does nothing: a launch() made in the same tick still launches', async () => {
    const { mock, bugsee } = setup();
    const re = bugsee.relaunch();
    const first = bugsee.launch(TOKEN, { [MASK]: 128 });
    await expect(re).rejects.toMatchObject({ code: 'bugsee.relaunch.unavailable' });
    await first;
    expect(mock.named('launch')).toHaveLength(1);
  });
  it('a relaunch called while the first launch of the session is still queued waits for it and then launches its own options', async () => {
    const { mock, bugsee } = setup();
    const stopped = bugsee.stop();
    const first = bugsee.launch(TOKEN, { [MASK]: 128 });
    const re = bugsee.relaunch({ [MASK]: 2 });
    await Promise.all([stopped, first, re]);
    expect(mock.named('launch')).toHaveLength(2);
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 2 });
  });
  it('a launch the SDK refused still counts as the launch to repeat: a later bare relaunch replays its token and (empty) options', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    delete mock.rejects['launch'];
    await bugsee.relaunch();
    expect(mock.named('launch')).toHaveLength(2);
    expect(mock.named('launch')[1]!.args).toMatchObject({ token: TOKEN });
    expect(launchOptions(mock, 1)).toEqual({});
  });
});

describe('relaunch', () => {
  it('stops, then launches with the same token and the new options, replacing the whole set', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128, [`${K}capture.logs`]: false });
    await bugsee.relaunch({ [MASK]: 63 });
    expect(order(mock)).toEqual(['launch', 'stop', 'launch']);
    expect(mock.named('launch')[1]!.args).toMatchObject({ token: TOKEN });
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 63 }); // capture.logs is back to the SDK default, not merged
    expect(mock.named('wrapperReady')).toHaveLength(2);
  });

  it('a bare relaunch replays the options of the last launch, not the SDK defaults', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128, [`${K}capture.logs`]: false });
    await bugsee.relaunch();
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 128, [`${K}capture.logs`]: false });
    await bugsee.relaunch({ [MASK]: 1 });
    await bugsee.relaunch(); // now the options of the relaunch before it
    expect(launchOptions(mock, 3)).toEqual({ [MASK]: 1 });
  });

  it('a bare relaunch replays a copy taken at launch time, not the caller\'s later changes', async () => {
    const { mock, bugsee } = setup();
    const options: Record<string, unknown> = { [MASK]: 128, [`${K}capture.logs`]: false };
    await bugsee.launch(TOKEN, options);
    options[`${K}capture.logs`] = true;
    await bugsee.relaunch();
    expect(launchOptions(mock, 1)[`${K}capture.logs`]).toBe(false);
  });

  it('replays the accepted options (enum names, not numbers), so an iOS enum is translated again (names in, numbers out)', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.launch(TOKEN, { [MASK]: 128, [`${K}capture.video.quality`]: 'High' });
    await bugsee.relaunch();
    expect(launchOptions(mock, 0)[`${K}capture.video.quality`]).toBe(2);
    expect(launchOptions(mock, 1)[`${K}capture.video.quality`]).toBe(2);
  });

  it('works after stop() and after a failed launch, with the token and options of that launch', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.stop();
    await bugsee.relaunch({ [MASK]: 2 });
    expect(order(mock)).toEqual(['launch', 'stop', 'launch']);
    await bugsee.stop();
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(bugsee.launch(OTHER, { [MASK]: 4 })).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    delete mock.rejects['launch'];
    await bugsee.relaunch();
    const last = mock.named('launch').at(-1)!.args as { token: string; optionsJson: string };
    expect(last.token).toBe(OTHER);
    expect(JSON.parse(last.optionsJson)).toEqual({ [MASK]: 4 });
  });

  it('rejects unavailable before any launch and does nothing', async () => {
    const { mock, bugsee, lines } = setup();
    await expect(bugsee.relaunch({ [MASK]: 128 })).rejects.toMatchObject({ code: 'bugsee.relaunch.unavailable' });
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.relaunch.unavailable' });
    expect(mock.calls).toHaveLength(0);
    expect(lines).toContain('bugsee: relaunch skipped: no earlier launch');
  });

  it('invalid options before any launch reject invalid, not unavailable', async () => {
    const { mock, bugsee } = setup();
    await expect(bugsee.relaunch({ [`${K}no-such-key`]: 1 })).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    expect(mock.calls).toHaveLength(0);
  });

  it('a launch that never passed option validation is not a launch to repeat', async () => {
    const { mock, bugsee } = setup();
    await expect(bugsee.launch(TOKEN, { [`${K}capture.logs`]: 'yes' })).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(bugsee.relaunch()).rejects.toMatchObject({ code: 'bugsee.relaunch.unavailable' });
    expect(mock.calls).toHaveLength(0);
  });

  it('rejects invalid options before stopping anything: the running SDK is left alone', async () => {
    const { mock, bugsee, lines } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const before = mock.calls.length;
    for (const bad of [null, [], 5, 'x', { [`${K}capture.logs`]: 'secret' }, { [`${K}no-such-key`]: 1 }, { [`${K}$$ENDPOINT`]: 'u' }, { ShakeToReport: true }]) {
      await expect(bugsee.relaunch(bad as never), JSON.stringify(bad)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    }
    expect(mock.calls).toHaveLength(before);
    expect(lines.some((l) => l === `bugsee: relaunch.options rejected ${K}no-such-key`)).toBe(true);
    expect(lines.join('\n')).not.toContain('secret');
  });

  it('a set without a crash-signals mask is accepted: it replaces the whole set and sends no mask (the SDK default)', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128, [`${K}capture.logs`]: false });
    await bugsee.relaunch({});
    expect(launchOptions(mock, 1)).toEqual({});
    await bugsee.relaunch({ [`${K}capture.logs`]: true });
    expect(launchOptions(mock, 2)).toEqual({ [`${K}capture.logs`]: true });
    await bugsee.relaunch();
    expect(launchOptions(mock, 3)).toEqual({ [`${K}capture.logs`]: true });
  });

  it('a customer null for the crash-signals mask is refused by the JS gate before native (A50), typed or raw, launch and relaunch', async () => {
    const { mock, bugsee } = setup();
    for (const bad of [{ [MASK]: null }, { captureCrashSignals: null }]) {
      await expect(bugsee.launch(TOKEN, bad as never), JSON.stringify(bad)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    }
    expect(mock.named('launch')).toHaveLength(0);
    await bugsee.launch(TOKEN);
    const before = mock.calls.length;
    for (const bad of [{ [MASK]: null }, { captureCrashSignals: null }]) {
      await expect(bugsee.relaunch(bad as never), JSON.stringify(bad)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    }
    expect(mock.calls).toHaveLength(before);
  });

  it('a bare relaunch after launch(token) with no options replays that: no mask is sent', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN);
    expect(launchOptions(mock, 0)).toEqual({});
    await bugsee.relaunch();
    expect(order(mock)).toEqual(['launch', 'stop', 'launch']);
    expect(launchOptions(mock, 1)).toEqual({});
  });

  it('a bare relaunch queues behind a launch that has not settled and replays the options it set', async () => {
    const { mock, bugsee } = setup();
    const gate = deferred<unknown>();
    const real = mock.bridge.launch;
    mock.bridge.launch = ((a: never) => gate.promise.then(() => real(a))) as never;
    const first = bugsee.launch(TOKEN, { [`${K}capture.logs`]: false });
    await flushMicrotasks();
    const re = bugsee.relaunch();
    gate.resolve({});
    await first;
    await re;
    expect(order(mock)).toEqual(['launch', 'stop', 'launch']);
    expect(launchOptions(mock, 1)).toEqual({ [`${K}capture.logs`]: false });
  });

  it('a launch() that only shares a running launch is not what a bare relaunch replays', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.launch(OTHER, { [MASK]: 1 });
    await bugsee.relaunch();
    expect(mock.named('launch')[1]!.args).toMatchObject({ token: TOKEN });
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 128 });
  });

  it('treats a throwing options getter as invalid, without reading its error', async () => {
    const { mock, bugsee, lines } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const hostile = {};
    Object.defineProperty(hostile, MASK, { enumerable: true, get: () => { throw new Error('secret'); } });
    await expect(bugsee.relaunch(hostile)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    expect(mock.named('stop')).toHaveLength(0);
    expect(lines.join('\n')).not.toContain('secret');
  });

  it('drops a key of the other platform with a diagnostic, like launch', async () => {
    const { mock, bugsee, lines } = setup('ios');
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.relaunch({ [MASK]: 128, [`${K}capture.respect-flag-secure`]: true });
    expect(launchOptions(mock, 1)[`${K}capture.respect-flag-secure`]).toBeUndefined();
    expect(lines.filter((l) => l.includes('dropped'))).toEqual([`bugsee: relaunch.options dropped ${K}capture.respect-flag-secure`]);
  });

  it('copies the options when called, so changing the object while the stop runs changes nothing', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const gate = deferred<unknown>();
    mock.bridge.stop = () => gate.promise as never;
    const options: Record<string, unknown> = { [MASK]: 2 };
    const done = bugsee.relaunch(options);
    options[MASK] = 'broken';
    gate.resolve({});
    await done;
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 2 });
  });

  it('waits for a launch in progress, then stops what it started and launches again', async () => {
    const { mock, bugsee } = setup();
    const gate = deferred<unknown>();
    const real = mock.bridge.launch;
    let n = 0;
    mock.bridge.launch = ((a: never) => (n++ === 0 ? gate.promise.then(() => real(a)) : real(a))) as never;
    const first = bugsee.launch(TOKEN, { [MASK]: 128 });
    await flushMicrotasks();
    const re = bugsee.relaunch({ [MASK]: 2 });
    await flushMicrotasks();
    expect(mock.named('stop')).toHaveLength(0); // still waiting for the first launch
    gate.resolve({});
    await first;
    await re;
    expect(order(mock)).toEqual(['launch', 'stop', 'launch']);
    expect(launchOptions(mock, 1)).toEqual({ [MASK]: 2 });
  });

  it('a bare relaunch queued behind another relaunch replays that relaunch\'s options, even though they had not been launched when it was called', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const gate = deferred<unknown>();
    mock.bridge.stop = (() => gate.promise) as never;
    const re1 = bugsee.relaunch({ [MASK]: 2 });
    const re2 = bugsee.relaunch(); // asks for what re1 set
    gate.resolve({});
    mock.bridge.stop = (() => Promise.resolve({})) as never;
    await Promise.all([re1, re2]);
    expect(mock.named('launch').map((c) => JSON.parse((c.args as { optionsJson: string }).optionsJson))).toEqual([{ [MASK]: 128 }, { [MASK]: 2 }, { [MASK]: 2 }]);
  });

  it('two relaunches in a row run one after the other and the last one wins', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await Promise.all([bugsee.relaunch({ [MASK]: 2 }), bugsee.relaunch({ [MASK]: 4 })]);
    expect(order(mock)).toEqual(['launch', 'stop', 'launch', 'stop', 'launch']);
    expect(launchOptions(mock, 2)).toEqual({ [MASK]: 4 });
  });

  it('a bare relaunch queued behind a launch that native refuses replays it: native refuses again, the code comes back and the SDK is left stopped', async () => {
    const { mock, bugsee } = setup();
    const gate = deferred<unknown>();
    mock.bridge.launch = (() => gate.promise.then(() => Promise.reject({ code: 'bugsee.launch.failed' }))) as never;
    const first = bugsee.launch(TOKEN);
    await flushMicrotasks();
    const re = bugsee.relaunch();
    gate.resolve({});
    await expect(first).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    await expect(re).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(await bugsee.getLaunchOptions()).toBeNull();
  });

  it('waits for a stop in progress and does not share its result', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const gate = deferred<unknown>();
    let nativeStops = 0;
    mock.bridge.stop = (() => { nativeStops += 1; return gate.promise; }) as never;
    const stopped = bugsee.stop();
    const re = bugsee.relaunch({ [MASK]: 2 });
    await flushMicrotasks();
    expect(mock.named('launch')).toHaveLength(1);
    gate.resolve({});
    mock.bridge.stop = (() => { nativeStops += 1; return Promise.resolve({}); }) as never;
    await Promise.all([stopped, re]);
    expect(mock.named('launch')).toHaveLength(2);
    expect(nativeStops).toBe(1); // the relaunch's own stop found nothing left to stop
  });

  it('a failed stop leaves the SDK running: nothing is launched and the stop code is returned; a later relaunch retries', async () => {
    const { mock, bugsee, lines } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.relaunch({ [MASK]: 2 })).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    expect(mock.named('launch')).toHaveLength(1);
    expect(lines).toContain('bugsee: relaunch bugsee.stop.failed');
    delete mock.rejects['stop'];
    await bugsee.relaunch({ [MASK]: 2 });
    expect(mock.named('launch')).toHaveLength(2);
    expect(order(mock)).toEqual(['launch', 'stop', 'stop', 'launch']);
  });

  it('native refusing the launch after the stop rejects with the launch code; nothing is running and a later relaunch retries', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(bugsee.relaunch({ [MASK]: 2 })).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(bugsee.getStatus()).toBeUndefined();
    expect(await bugsee.getLaunchOptions()).toBeNull();
    delete mock.rejects['launch'];
    await bugsee.relaunch(); // retries the options of the failed relaunch
    expect(launchOptions(mock, 2)).toEqual({ [MASK]: 2 });
  });

  it('a step failing after native accepted the relaunch\'s launch: the launch code comes back and the facade stops native again', async () => {
    let calls = 0;
    const { mock, bugsee } = setup('android', () => (++calls === 2 ? Promise.reject({ code: 'bugsee.launch.failed' }) : Promise.resolve()));
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await expect(bugsee.relaunch({ [MASK]: 2 })).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(order(mock)).toEqual(['launch', 'stop', 'launch', 'stop']); // the last stop is the clean-up
    expect(await bugsee.getLaunchOptions()).toBeNull();
  });

  it('if that clean-up stop fails too, native may still run: getLaunchOptions still reads and a later stop() retries it', async () => {
    let calls = 0;
    const { mock, bugsee } = setup('android', () => (++calls === 2 ? Promise.reject({ code: 'bugsee.launch.failed' }) : Promise.resolve()));
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    let stops = 0;
    const real = mock.bridge.stop;
    mock.bridge.stop = ((a: never) => (++stops === 2 ? Promise.reject({ code: 'bugsee.stop.failed' }) : real(a))) as never;
    await expect(bugsee.relaunch({ [MASK]: 2 })).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    expect(stops).toBe(2);
    expect(await bugsee.getLaunchOptions()).toEqual({}); // native is still taken to be running
    await bugsee.stop();
    expect(stops).toBe(3);
    expect(await bugsee.getLaunchOptions()).toBeNull();
  });

  it('keeps status and lifecycle listeners across the relaunch, and rebuilds the runtime', async () => {
    const { mock, bugsee } = setup();
    const statuses: string[] = [];
    const names: string[] = [];
    bugsee.onStatusChange((s) => statuses.push(s));
    bugsee.onLifecycleEvent((e) => names.push(e.name));
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    const listenersBefore = mock.named('addListener').length;
    const realStop = mock.bridge.stop;
    mock.bridge.stop = (async (a: never) => {
      mock.emitLifecycle({ name: 'Stopping', data: null });
      const r = await realStop(a);
      mock.emitLifecycle({ name: 'Stopped', data: null });
      return r;
    }) as never;
    const realLaunch = mock.bridge.launch;
    mock.bridge.launch = (async (a: never) => {
      mock.emitLifecycle({ name: 'Launching', data: null });
      const r = await realLaunch(a);
      mock.emitLifecycle({ name: 'Launched', data: null });
      return r;
    }) as never;
    await bugsee.relaunch({ [MASK]: 2 });
    await flushMicrotasks();
    expect(statuses).toEqual(['launching', 'launched', 'stopping', 'stopped', 'launching', 'launched']);
    expect(names).toEqual(['Launching', 'Launched', 'Stopping', 'Stopped', 'Launching', 'Launched']);
    expect(mock.named('addListener').length).toBe(listenersBefore * 2); // a new runtime listens again, with the same listeners as the first
    expect(bugsee.isLaunched()).toBe(true);
  });

  it('getLaunchOptions is null while the native launch of a relaunch is still pending, and reads back once the relaunch has resolved', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const gate = deferred<unknown>();
    let relaunched = 0;
    mock.bridge.launch = (() => { relaunched += 1; return gate.promise; }) as never;
    const re = bugsee.relaunch({ [MASK]: 2 });
    for (let i = 0; i < 10 && relaunched < 1; i += 1) await flushMicrotasks();
    expect(mock.named('stop')).toHaveLength(1);
    expect(relaunched).toBe(1);
    expect(await bugsee.getLaunchOptions()).toBeNull();
    gate.resolve({});
    await re;
    mock.launchOptionsJson = JSON.stringify({ [MASK]: 2 });
    expect(await bugsee.getLaunchOptions()).toEqual({ [MASK]: 2 });
  });

  it('a revoked Proxy as the options is a code-only rejection, not a synchronous throw, and nothing is stopped', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    await expect(bugsee.relaunch(proxy as never)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    expect(mock.named('stop')).toHaveLength(0);
  });

  it('Android: an enum name accepted in another case is sent as the constant\'s own name, by launch and by relaunch', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN, { [MASK]: 128, [`${K}capture.video.quality`]: 'medium' });
    expect(launchOptions(mock, 0)[`${K}capture.video.quality`]).toBe('Medium');
    await bugsee.relaunch({ [MASK]: 128, [`${K}capture.video.quality`]: 'high' });
    expect(launchOptions(mock, 1)[`${K}capture.video.quality`]).toBe('High');
  });

  it('Android: an enum name in another case inside the android section is sent as the constant\'s own name too', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN, { [MASK]: 128, android: { captureVideoMode: 'fullscreen' as never } });
    expect(launchOptions(mock, 0)[`${K}capture.video.mode`]).toBe('Fullscreen');
  });

  it('iOS: an option text native would refuse (a lone surrogate) is rejected before the SDK is stopped', async () => {
    const { mock, bugsee, lines } = setup('ios');
    await bugsee.launch(TOKEN, { [MASK]: 63 });
    await expect(bugsee.relaunch({ [MASK]: 63, [`${K}config.build-type`]: '\uD800' })).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    expect(mock.named('stop')).toHaveLength(0);
    expect(lines).toContain(`bugsee: relaunch.options rejected ${K}config.build-type`);
    await bugsee.relaunch({ [MASK]: 63, [`${K}config.build-type`]: 'ok\uD83D\uDE00' }); // a well-formed pair is fine
    expect(mock.named('stop')).toHaveLength(1);
  });

  it('on a platform without a native SDK checks the options as launch() does, then resolves and does nothing (one diagnostic)', async () => {
    const { mock, bugsee, lines } = setup('web');
    await bugsee.relaunch({ captureLogs: false });
    await bugsee.relaunch();
    expect(mock.calls).toHaveLength(0);
    expect(lines).toEqual(['bugsee: relaunch unsupported on web']);
    await bugsee.launch(TOKEN, { [MASK]: 128 }); // the flag is the facade's, shared with launch()
    expect(lines).toEqual(['bugsee: relaunch unsupported on web']);
    for (const bad of [null, [], 5, 'x']) {
      await expect(bugsee.relaunch(bad as never)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    }
    expect(lines).toContain('bugsee: relaunch.options rejected: not an object');
  });

  it('on web relaunch refuses what web launch refuses (a typo, an internal key, a wrong value, also for a key only one platform has), naming only the key', async () => {
    const { mock, bugsee, lines } = setup('web');
    const bads = [
      { captureLogz: 1 },
      { 'com.bugsee.option.$$internal-example': 1 },
      { captureLogs: 'secret-value' },
      { 'com.bugsee.option.detect.thread_leaks': 'secret-value' }, // Android only
      { 'com.bugsee.option.capture.avplayer': 'secret-value' }, // iOS only
      { android: { detectThreadLeaks: 'secret-value' } },
      { ios: { captureAvplayer: 'secret-value' } },
    ];
    for (const bad of bads) {
      await expect(bugsee.relaunch(bad as never), JSON.stringify(bad)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
      await expect(bugsee.launch(TOKEN, bad as never), JSON.stringify(bad)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    }
    expect(lines.filter((l) => l.startsWith('bugsee: relaunch.options rejected '))).toHaveLength(bads.length);
    expect(lines.join('\n')).not.toContain('secret-value');
    await expect(bugsee.relaunch({ android: { detectThreadLeaks: true }, ios: { captureAvplayer: true } })).resolves.toBeUndefined();
    await expect(bugsee.relaunch({ 'com.bugsee.option.capture.video.frame-rate': 'Raw' })).resolves.toBeUndefined(); // right for one platform
    expect(mock.calls).toHaveLength(0);
  });
});

describe('launch options that are not an object', () => {
  it('are refused like relaunch refuses them, on android, ios and web, before native', async () => {
    for (const platform of ['android', 'ios', 'web'] as const) {
      const { mock, bugsee, lines } = setup(platform);
      const revoked = Proxy.revocable({}, {});
      revoked.revoke();
      const bads: unknown[] = [null, [], 5, 'x', true, () => 1, new Map([['captureLogs', false]]), new Set(), new Date(), /x/, Promise.resolve(), new String('x'), Object(Symbol('s')), Object(1n), revoked.proxy, new Proxy([], {})];
      for (const bad of bads) {
        await expect(bugsee.launch(TOKEN, bad as never), `${platform} #${bads.indexOf(bad)}`).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
        await expect(bugsee.relaunch(bad as never), `${platform} relaunch #${bads.indexOf(bad)}`).rejects.toMatchObject({ code: expect.stringMatching(/^bugsee\.relaunch\.(invalid|unavailable)$/) });
      }
      expect(mock.named('launch')).toHaveLength(0);
      expect(lines.filter((l) => l === 'bugsee: launch.options rejected: not an object')).toHaveLength(bads.length);
      await expect(bugsee.launch(TOKEN)).resolves.toBeUndefined();
      await expect(bugsee.launch(TOKEN, undefined)).resolves.toBeUndefined();
    }
  });

  it('relaunch after a launch refuses the same objects with exactly relaunch.invalid and never stops the running SDK', async () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const bads: unknown[] = [null, [], 5, () => 1, new Map([['captureLogs', false]]), new Set(), new Date(), /x/, Promise.resolve(), new String('x'), Object(Symbol('s')), Object(1n), revoked.proxy];
    for (const platform of ['android', 'ios'] as const) {
      const { mock, bugsee } = setup(platform);
      await bugsee.launch(TOKEN, { [MASK]: 128 });
      const before = mock.calls.length;
      for (const bad of bads) {
        await expect(bugsee.relaunch(bad as never), `${platform} #${bads.indexOf(bad)}`).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
      }
      expect(mock.calls).toHaveLength(before);
      expect(mock.named('stop')).toHaveLength(0);
    }
  });

  it('built-ins of another realm are refused too, without running a Proxy get trap', async () => {
    const other = (code: string): unknown => runInNewContext(code);
    const foreign = [
      other('new Map([["captureLogs", false]])'),
      other('new Set()'),
      other('new WeakMap()'),
      other('new WeakSet()'),
      other('new Date()'),
      other('/x/'),
      other('new String("x")'),
      other('new Number(1)'),
      other('new Boolean(false)'),
      other('Object(Symbol("s"))'),
      other('Object(1n)'),
      // not a Promise of another realm: no slot probe exists that has no side effect (`then` would make a derived promise, and an unhandled rejection of it), so it passes as an object without options
    ];
    expect(other('new Map()')).not.toBeInstanceOf(Map); // the point of the test: `instanceof` alone would miss these
    for (const platform of ['android', 'ios', 'web'] as const) {
      const { mock, bugsee } = setup(platform);
      for (const bad of foreign) {
        await expect(bugsee.launch(TOKEN, bad as never), `${platform} launch #${foreign.indexOf(bad)}`).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
        await expect(bugsee.relaunch(bad as never), `${platform} relaunch #${foreign.indexOf(bad)}`).rejects.toMatchObject({ code: expect.stringMatching(/^bugsee\.relaunch\.(invalid|unavailable)$/) });
      }
      expect(mock.named('launch')).toHaveLength(0);
      await expect(bugsee.launch(TOKEN, other('({ captureLogs: false })') as never), `${platform} plain object of another realm`).resolves.toBeUndefined();
    }
    // no probe reads a property of a Proxy (a `Symbol.toStringTag` lookup would): the get trap sees only the option key the gate reads
    const traps: string[] = [];
    const spy = new Proxy({ captureLogs: false }, { get: (t, k) => (traps.push(String(k)), Reflect.get(t, k)) });
    for (const platform of ['android', 'ios', 'web'] as const) {
      await expect(setup(platform).bugsee.launch(TOKEN, spy as never)).resolves.toBeUndefined();
    }
    expect(new Set(traps)).toEqual(new Set(['captureLogs']));
  });

  it('objects a customer can write as options are still accepted: null prototype, class instance, frozen, Proxy of an object', async () => {
    class Opts {
      captureLogs = false;
    }
    const nullProto = Object.assign(Object.create(null) as object, { captureLogs: false });
    for (const platform of ['android', 'ios', 'web'] as const) {
      for (const good of [nullProto, new Opts(), Object.freeze({ captureLogs: false }), new Proxy({ captureLogs: false }, {})]) {
        const { bugsee } = setup(platform);
        await expect(bugsee.launch(TOKEN, good as never), `${platform}`).resolves.toBeUndefined();
      }
    }
  });

  it('a call with such options never shares a running launch', async () => {
    const { mock, bugsee } = setup();
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await expect(bugsee.launch(TOKEN, null as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(mock.named('launch')).toHaveLength(1);
  });
});
