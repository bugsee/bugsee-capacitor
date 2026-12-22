// Blackout facade (contract A34): startBlackout, endBlackout, isBlackout.
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { createUnavailableBridge } from '../packages/plugin/src/core/index';
import { MockBridge, deferred, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';
const win = { devicePixelRatio: 3, visualViewport: { scale: 1 } };

function setup(platform = 'android') {
  const mock = new MockBridge();
  const lines: string[] = [];
  const bugsee = createBugsee({ bridge: mock.bridge, platform, window: win, sink: (l) => lines.push(l) });
  return { mock, bugsee, lines };
}

describe('blackout calls', () => {
  it('start and end send one empty object each, and need no launch', async () => {
    for (const platform of ['android', 'ios']) {
      const { mock, bugsee } = setup(platform);
      await bugsee.startBlackout();
      await bugsee.endBlackout();
      expect(mock.calls.map((c) => c.method)).toEqual(['startBlackout', 'endBlackout']);
      expect(mock.calls.map((c) => c.args)).toEqual([{}, {}]);
    }
  });
  it('isBlackout answers what native says', async () => {
    const { mock, bugsee } = setup();
    expect(await bugsee.isBlackout()).toBe(false);
    mock.blackoutAnswer = true;
    expect(await bugsee.isBlackout()).toBe(true);
    expect(mock.named('isBlackout')[0]!.args).toEqual({});
  });
  it('a broken isBlackout answer rejects failed instead of claiming capture is on', async () => {
    const { mock, bugsee } = setup();
    for (const bad of [undefined, null, 'true', 1, {}]) {
      mock.blackoutAnswer = bad;
      await expect(bugsee.isBlackout()).rejects.toMatchObject({ code: 'bugsee.isBlackout.failed' });
    }
  });
  it('rejects with the native code only, and the diagnostic carries the code only', async () => {
    const { mock, bugsee, lines } = setup();
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed', message: 'secret native text' };
    await expect(bugsee.startBlackout()).rejects.toMatchObject({ code: 'bugsee.startBlackout.failed' });
    mock.rejects['endBlackout'] = new Error('secret native text');
    await expect(bugsee.endBlackout()).rejects.toMatchObject({ code: 'bugsee.endBlackout.failed' });
    mock.rejects['isBlackout'] = { code: 'bugsee.isBlackout.unavailable' };
    await expect(bugsee.isBlackout()).rejects.toMatchObject({ code: 'bugsee.isBlackout.unavailable' });
    expect(lines.join('\n')).not.toContain('secret');
  });
  it('a throwing bridge becomes a code', async () => {
    const { mock, bugsee } = setup();
    mock.throws['endBlackout'] = new Error('secret native text');
    await expect(bugsee.endBlackout()).rejects.toMatchObject({ code: 'bugsee.endBlackout.failed' });
  });
  it('a throwing sink never breaks the caller', async () => {
    const mock = new MockBridge();
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed' };
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', window: win, sink: () => { throw new Error('sink'); } });
    await expect(bugsee.startBlackout()).rejects.toMatchObject({ code: 'bugsee.startBlackout.failed' });
  });
});

describe('blackout and the SDK lifecycle', () => {
  it('the wrapper adds no blackout call to stop() or launch(): the SDKs end it on stop (contract A34)', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.startBlackout();
    await bugsee.launch(TOKEN);
    await bugsee.stop();
    await bugsee.launch(TOKEN);
    expect(mock.named('startBlackout')).toHaveLength(1);
    expect(mock.named('endBlackout')).toHaveLength(0);
    expect(mock.named('isBlackout')).toHaveLength(0);
  });
  it('a blackout made before launch reaches native before the launch call, even when neither call is awaited', async () => {
    const { mock, bugsee } = setup();
    const a = bugsee.startBlackout();
    const b = bugsee.launch(TOKEN);
    await Promise.all([a, b]);
    const order = mock.calls.map((c) => c.method);
    expect(order.indexOf('startBlackout')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('startBlackout')).toBeLessThan(order.indexOf('launch'));
  });
  for (const outcome of ['completes', 'fails'] as const) {
    it(`a blackout called while a stop is running waits for that stop, so the stop cannot end it (stop ${outcome})`, async () => {
      const { mock, bugsee } = setup('ios');
      await bugsee.launch(TOKEN);
      const gate = deferred<Record<string, never>>();
      mock.bridge.stop = (args) => {
        mock.calls.push({ method: 'stop', args });
        return gate.promise;
      };
      const stopping = bugsee.stop();
      const started = bugsee.startBlackout();
      await flushMicrotasks();
      expect(mock.named('stop')).toHaveLength(1);
      expect(mock.named('startBlackout')).toHaveLength(0);
      if (outcome === 'completes') gate.resolve({});
      else gate.reject({ code: 'bugsee.stop.failed' });
      if (outcome === 'fails') await expect(stopping).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
      else await stopping;
      await started; // a failed stop does not fail the blackout call
      const order = mock.calls.map((c) => c.method);
      expect(order.slice(-2)).toEqual(['stop', 'startBlackout']);
    });
  }
});

describe('a blackout survives the facade\'s own internal stops (contract A34)', () => {
  it('a launch that retries a failed stop puts a blackout asked for before it back', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toMatchObject({ code: 'bugsee.stop.failed' });
    await bugsee.startBlackout();
    delete mock.rejects['stop'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['stop', 'startBlackout', 'launch'].includes(m))).toEqual(['stop', 'startBlackout', 'launch']);
  });
  it('a retry stop with no blackout asked for adds none', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    await bugsee.launch(TOKEN);
    expect(mock.named('startBlackout')).toHaveLength(0);
  });
  it('a failed start after a clean-up stop keeps the blackout the app already had: the next launch still asks for it', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.startBlackout();
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    delete mock.rejects['wrapperReady'];
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed' };
    await expect(bugsee.startBlackout()).rejects.toBeDefined();
    delete mock.rejects['startBlackout'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => m === 'startBlackout' || m === 'launch')).toEqual(['startBlackout', 'launch']);
  });
  it('a start confirmed after the clean-up stop is still the app\'s choice: a later failed end leaves it wanted, so the next launch asks', async () => {
    const mock = new MockBridge();
    const gate = deferred<void>();
    let first = true;
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, ready: () => (first ? ((first = false), gate.promise) : Promise.resolve()) });
    const failed = bugsee.launch(TOKEN).catch(() => 'rejected');
    await flushMicrotasks(50);
    const held = deferred<Record<string, never>>();
    const real = mock.bridge.startBlackout;
    mock.bridge.startBlackout = (a) => { mock.calls.push({ method: 'startBlackout', args: a }); return held.promise; };
    const start = bugsee.startBlackout();
    gate.reject(new Error('not ready'));
    await failed;
    held.resolve({});
    await start;
    mock.bridge.startBlackout = real;
    mock.rejects['endBlackout'] = { code: 'bugsee.endBlackout.failed' };
    await expect(bugsee.endBlackout()).rejects.toBeDefined();
    delete mock.rejects['endBlackout'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['startBlackout', 'launch']);
  });
  it('an end confirmed after the clean-up stop is still the app\'s choice: a later failed start leaves it unwanted, so the next launch does not ask', async () => {
    const mock = new MockBridge();
    const gate = deferred<void>();
    let first = true;
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, ready: () => (first ? ((first = false), gate.promise) : Promise.resolve()) });
    await bugsee.startBlackout();
    const failed = bugsee.launch(TOKEN).catch(() => 'rejected');
    await flushMicrotasks(50);
    const held = deferred<Record<string, never>>();
    const real = mock.bridge.endBlackout;
    mock.bridge.endBlackout = (a) => { mock.calls.push({ method: 'endBlackout', args: a }); return held.promise; };
    const end = bugsee.endBlackout();
    gate.reject(new Error('not ready'));
    await failed;
    held.resolve({});
    await end;
    mock.bridge.endBlackout = real;
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed' };
    await expect(bugsee.startBlackout()).rejects.toBeDefined();
    delete mock.rejects['startBlackout'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['launch']);
  });
  it('a read stamped before a facade stop does not reset what the app had chosen: a later failed start still leaves it wanted', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.startBlackout();
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    delete mock.rejects['wrapperReady'];
    mock.blackoutAnswer = false;
    expect(await bugsee.isBlackout()).toBe(false);
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed' };
    await expect(bugsee.startBlackout()).rejects.toBeDefined();
    delete mock.rejects['startBlackout'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['startBlackout', 'launch']);
  });
  it('a start confirmed after the app stop is not what the app had chosen: a later failed end leaves it unwanted', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN);
    const held = deferred<Record<string, never>>();
    const real = mock.bridge.startBlackout;
    mock.bridge.startBlackout = (a) => { mock.calls.push({ method: 'startBlackout', args: a }); return held.promise; };
    const start = bugsee.startBlackout();
    await bugsee.stop();
    held.resolve({});
    await start;
    mock.bridge.startBlackout = real;
    mock.rejects['endBlackout'] = { code: 'bugsee.endBlackout.failed' };
    await expect(bugsee.endBlackout()).rejects.toBeDefined();
    delete mock.rejects['endBlackout'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['launch']);
  });
  it('an older start answering after a newer end does not bring the blackout back', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN);
    const held = deferred<Record<string, never>>();
    const real = mock.bridge.startBlackout;
    mock.bridge.startBlackout = (a) => { mock.calls.push({ method: 'startBlackout', args: a }); return held.promise; };
    const start = bugsee.startBlackout();
    await bugsee.endBlackout();
    held.resolve({});
    await start;
    mock.bridge.startBlackout = real;
    mock.rejects['endBlackout'] = { code: 'bugsee.endBlackout.failed' };
    await expect(bugsee.endBlackout()).rejects.toBeDefined();
    delete mock.rejects['endBlackout'];
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['stop', 'launch']);
  });
  it('an older start answering after a newer end failed still counts as what the app had confirmed', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN);
    const held = deferred<Record<string, never>>();
    const real = mock.bridge.startBlackout;
    mock.bridge.startBlackout = (a) => { mock.calls.push({ method: 'startBlackout', args: a }); return held.promise; };
    const start = bugsee.startBlackout();
    mock.rejects['endBlackout'] = { code: 'bugsee.endBlackout.failed' };
    await expect(bugsee.endBlackout()).rejects.toBeDefined();
    delete mock.rejects['endBlackout'];
    held.resolve({});
    await start;
    mock.bridge.startBlackout = real;
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['stop', 'startBlackout', 'launch']);
  });
  it('a read answering before the start it follows does not stop that start from recording the app\'s choice', async () => {
    const mock = new MockBridge();
    const gate = deferred<void>();
    let first = true;
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, ready: () => (first ? ((first = false), gate.promise) : Promise.resolve()) });
    const failed = bugsee.launch(TOKEN).catch(() => 'rejected');
    await flushMicrotasks(50);
    const held = deferred<Record<string, never>>();
    const real = mock.bridge.startBlackout;
    mock.bridge.startBlackout = (a) => { mock.calls.push({ method: 'startBlackout', args: a }); return held.promise; };
    const start = bugsee.startBlackout();
    gate.reject(new Error('not ready'));
    await failed;
    mock.blackoutAnswer = false;
    expect(await bugsee.isBlackout()).toBe(false);
    held.resolve({});
    await start;
    mock.bridge.startBlackout = real;
    mock.rejects['endBlackout'] = { code: 'bugsee.endBlackout.failed' };
    await expect(bugsee.endBlackout()).rejects.toBeDefined();
    delete mock.rejects['endBlackout'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['startBlackout', 'launch']);
  });
  it('a launch whose native launch fails after the blackout was re-asserted does not ask again on the next launch', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.startBlackout();
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    delete mock.rejects['wrapperReady'];
    mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    delete mock.rejects['launch'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['launch']);
  });
  for (const withRead of [false, true]) {
    it(`an older start answering after a facade stop still records the app's choice when a newer end failed (a read in between: ${withRead})`, async () => {
      const { mock, bugsee } = setup('android');
      await bugsee.launch(TOKEN);
      mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
      await expect(bugsee.stop()).rejects.toBeDefined();
      delete mock.rejects['stop'];
      const held = deferred<Record<string, never>>();
      const real = mock.bridge.startBlackout;
      mock.bridge.startBlackout = (a) => { mock.calls.push({ method: 'startBlackout', args: a }); return held.promise; };
      const start = bugsee.startBlackout();
      mock.rejects['endBlackout'] = { code: 'bugsee.endBlackout.failed' };
      await expect(bugsee.endBlackout()).rejects.toBeDefined();
      delete mock.rejects['endBlackout'];
      mock.bridge.startBlackout = real;
      await bugsee.launch(TOKEN);
      if (withRead) {
        mock.blackoutAnswer = false;
        expect(await bugsee.isBlackout()).toBe(false);
      }
      held.resolve({});
      await start;
      mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
      await expect(bugsee.stop()).rejects.toBeDefined();
      delete mock.rejects['stop'];
      mock.calls.length = 0;
      await bugsee.launch(TOKEN);
      expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['stop', 'startBlackout', 'launch']);
    });
  }
  it('an earlier failed call does not make a read override a newer start that is still in flight', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN);
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed' };
    await expect(bugsee.startBlackout()).rejects.toBeDefined();
    delete mock.rejects['startBlackout'];
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    const held = deferred<Record<string, never>>();
    const real = mock.bridge.startBlackout;
    mock.bridge.startBlackout = (a) => { mock.calls.push({ method: 'startBlackout', args: a }); return held.promise; };
    const start = bugsee.startBlackout();
    mock.blackoutAnswer = false;
    expect(await bugsee.isBlackout()).toBe(false);
    mock.bridge.startBlackout = real;
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    held.resolve({});
    await start;
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['stop', 'startBlackout', 'launch']);
  });
  it('calls made during and just after a stop reach native in the order they were made, so the last one the app made wins', async () => {
    for (const [first, second] of [['endBlackout', 'startBlackout'], ['startBlackout', 'endBlackout']] as const) {
      const { mock, bugsee } = setup('android');
      await bugsee.startBlackout();
      await bugsee.launch(TOKEN);
      mock.calls.length = 0;
      const stopped = bugsee.stop();
      const a = bugsee[first]();
      await stopped;
      const b = bugsee[second]();
      await Promise.all([a, b]);
      expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'endBlackout', 'launch', 'stop'].includes(m))).toEqual(['stop', first, second]);
    }
  });
  it('a read made while a start waits for a stop reaches native after that start', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.launch(TOKEN);
    mock.calls.length = 0;
    const stopped = bugsee.stop();
    const start = bugsee.startBlackout();
    const read = stopped.then(() => bugsee.isBlackout());
    await Promise.all([start, read]);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'isBlackout', 'stop'].includes(m))).toEqual(['stop', 'startBlackout', 'isBlackout']);
  });
  it('once calls that had to wait are done, a start made just before launch goes to native first again', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    const stopped = bugsee.stop();
    const read = bugsee.isBlackout();
    await expect(stopped).rejects.toBeDefined();
    await read;
    delete mock.rejects['stop'];
    mock.calls.length = 0;
    await Promise.all([bugsee.startBlackout(), bugsee.launch(TOKEN)]);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['startBlackout', 'stop', 'startBlackout', 'launch']);
  });
  it('a start confirmed only after the clean-up stop of a failed launch does not count as held: the next launch asks again', async () => {
    const mock = new MockBridge();
    const gate = deferred<void>();
    let first = true;
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, ready: () => (first ? ((first = false), gate.promise) : Promise.resolve()) });
    const failed = bugsee.launch(TOKEN).catch(() => 'rejected');
    await flushMicrotasks(50);
    const held = deferred<Record<string, never>>();
    const real = mock.bridge.startBlackout;
    mock.bridge.startBlackout = (a) => { mock.calls.push({ method: 'startBlackout', args: a }); return held.promise; };
    const start = bugsee.startBlackout();
    gate.reject(new Error('not ready'));
    await failed;
    held.resolve({});
    await start;
    mock.bridge.startBlackout = real;
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['startBlackout', 'launch']);
  });
  it('an isBlackout answer of true that arrives after a stop the facade made does not count as held: the next launch asks again', async () => {
    const mock = new MockBridge();
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'ios', window: win });
    await bugsee.startBlackout();
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    const held = deferred<{ blackout: boolean }>();
    const real = mock.bridge.isBlackout;
    mock.bridge.isBlackout = (a) => { mock.calls.push({ method: 'isBlackout', args: a }); return held.promise; };
    const read = bugsee.isBlackout();
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await bugsee.launch(TOKEN).catch(() => undefined);
    held.resolve({ blackout: true });
    await read;
    mock.bridge.isBlackout = real;
    delete mock.rejects['wrapperReady'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['startBlackout', 'launch']);
  });
  it('the clean-up stop of a launch that failed after the SDK started: the next launch asks for the blackout again first', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.startBlackout();
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined();
    delete mock.rejects['wrapperReady'];
    await bugsee.launch(TOKEN);
    const order = mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m));
    expect(order).toEqual(['startBlackout', 'launch', 'stop', 'startBlackout', 'launch']);
  });
  it('calls made without awaiting after a failed stop: start then launch keeps the blackout, end then launch does not bring it back', async () => {
    for (const second of ['start', 'end'] as const) {
      const { mock, bugsee } = setup('ios');
      await bugsee.startBlackout();
      await bugsee.launch(TOKEN);
      mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
      await expect(bugsee.stop()).rejects.toBeDefined();
      delete mock.rejects['stop'];
      mock.calls.length = 0;
      const call = second === 'start' ? bugsee.startBlackout() : bugsee.endBlackout();
      await Promise.all([call, bugsee.launch(TOKEN)]);
      const order = mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'endBlackout', 'launch', 'stop'].includes(m));
      // the retry stop ends the blackout natively, so a wanted blackout must be asked for again AFTER that stop and before the launch
      if (second === 'start') expect(order).toEqual(['startBlackout', 'stop', 'startBlackout', 'launch']);
      else expect(order).toEqual(['endBlackout', 'stop', 'launch']);
    }
  });
  it('a re-assert that fails without a code of its own rejects the launch as bugsee.startBlackout.failed', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.startBlackout();
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    mock.rejects['startBlackout'] = new Error('secret native text');
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.startBlackout.failed' });
  });
  it('a start made while the clean-up stop of a failed launch runs waits for it, so the blackout is not ended by it', async () => {
    const mock = new MockBridge();
    const gate = deferred<void>();
    let first = true;
    const bugsee = createBugsee({ bridge: mock.bridge, platform: 'android', window: win, ready: () => (first ? ((first = false), gate.promise) : Promise.resolve()) });
    const failed = bugsee.launch(TOKEN).catch(() => 'rejected');
    await flushMicrotasks(50);
    const stopHeld = deferred<Record<string, never>>();
    const real = mock.bridge.stop;
    mock.bridge.stop = (a) => { mock.calls.push({ method: 'stop', args: a }); return stopHeld.promise; };
    gate.reject(new Error('not ready'));
    await flushMicrotasks(50);
    const start = bugsee.startBlackout();
    await flushMicrotasks(50);
    expect(mock.named('startBlackout')).toHaveLength(0);
    stopHeld.resolve({});
    await failed;
    await start;
    mock.bridge.stop = real;
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['launch', 'stop', 'startBlackout']);
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch', 'stop'].includes(m))).toEqual(['launch']);
  });
  it('a failed re-assert rejects the launch with the code only, starts nothing, and is retried by the next launch', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.startBlackout();
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed', message: 'secret native text' };
    mock.calls.length = 0;
    await expect(bugsee.launch(TOKEN)).rejects.toMatchObject({ code: 'bugsee.startBlackout.failed' });
    expect(mock.named('launch')).toHaveLength(0);
    delete mock.rejects['startBlackout'];
    await bugsee.launch(TOKEN);
    expect(mock.named('launch')).toHaveLength(1);
    const order = mock.calls.map((c) => c.method).filter((m) => ['startBlackout', 'launch'].includes(m));
    expect(order).toEqual(['startBlackout', 'startBlackout', 'launch']);
  });
  it('an app stop() ends the facade\'s memory of the blackout: a later failed-stop retry does not restore it', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.startBlackout();
    await bugsee.launch(TOKEN);
    await bugsee.stop();
    expect(mock.named('startBlackout')).toHaveLength(1);
    await bugsee.launch(TOKEN);
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    await bugsee.launch(TOKEN);
    expect(mock.named('startBlackout')).toHaveLength(1);
  });
});

describe('wanted-blackout bookkeeping under failures and concurrent calls', () => {
  it('a failed end made just before stop() does not bring the blackout back at the next launch', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.startBlackout();
    await bugsee.launch(TOKEN);
    mock.rejects['endBlackout'] = { code: 'bugsee.endBlackout.failed' };
    const end = bugsee.endBlackout().catch(() => undefined);
    const stopped = bugsee.stop();
    await Promise.all([end, stopped]);
    delete mock.rejects['endBlackout'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.named('startBlackout')).toHaveLength(0);
  });
  it('a failed start made while stop() runs does not bring back what the stop ended', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.startBlackout();
    await bugsee.launch(TOKEN);
    await bugsee.stop();
    // wanted was cleared by the stop; a start that fails afterwards must leave it cleared
    mock.rejects['startBlackout'] = { code: 'bugsee.startBlackout.failed' };
    await expect(bugsee.startBlackout()).rejects.toBeDefined();
    delete mock.rejects['startBlackout'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.named('startBlackout')).toHaveLength(0);
  });
  it('two starts in flight, the first fails and the second succeeds: the blackout is still wanted', async () => {
    const { mock, bugsee } = setup('ios');
    await bugsee.launch(TOKEN);
    let calls = 0;
    mock.bridge.startBlackout = (args) => {
      mock.calls.push({ method: 'startBlackout', args });
      calls += 1;
      return calls === 1 ? Promise.reject({ code: 'bugsee.startBlackout.failed' }) : Promise.resolve({});
    };
    const a = bugsee.startBlackout().catch(() => undefined);
    const b = bugsee.startBlackout();
    await Promise.all([a, b]);
    // a facade-made stop now ends it; the next launch must ask again
    mock.rejects['stop'] = { code: 'bugsee.stop.failed' };
    await expect(bugsee.stop()).rejects.toBeDefined();
    delete mock.rejects['stop'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.named('startBlackout')).toHaveLength(1);
  });
  it('a blackout call made after stop() was called keeps the blackout wanted across the clean-up stop of a failed launch', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.launch(TOKEN);
    const gate = deferred<Record<string, never>>();
    const original = mock.bridge.stop;
    mock.bridge.stop = (args) => {
      mock.calls.push({ method: 'stop', args });
      return gate.promise;
    };
    const stopping = bugsee.stop();
    const started = bugsee.startBlackout();
    await flushMicrotasks();
    gate.resolve({});
    await Promise.all([stopping, started]);
    mock.bridge.stop = original;
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined(); // clean-up stop ends the blackout natively
    delete mock.rejects['wrapperReady'];
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => m === 'startBlackout' || m === 'launch')).toEqual(['startBlackout', 'launch']);
  });
});

describe('an app stop() of an SDK the facade already stopped', () => {
  it('ends nothing, like the SDK: a blackout asked for stays wanted and the next launch asks for it again', async () => {
    const { mock, bugsee } = setup('android');
    await bugsee.startBlackout();
    mock.rejects['wrapperReady'] = { code: 'bugsee.wrapperReady.failed' };
    await expect(bugsee.launch(TOKEN)).rejects.toBeDefined(); // clean-up stop ended the blackout natively
    delete mock.rejects['wrapperReady'];
    await bugsee.stop(); // nothing is running: no native call, no change
    mock.calls.length = 0;
    await bugsee.launch(TOKEN);
    expect(mock.calls.map((c) => c.method).filter((m) => m === 'startBlackout' || m === 'launch')).toEqual(['startBlackout', 'launch']);
  });
});

describe('blackout on a platform without a native SDK', () => {
  it('does nothing, says so once, and isBlackout is false', async () => {
    const { mock, bugsee, lines } = setup('web');
    await bugsee.startBlackout();
    await bugsee.endBlackout();
    expect(await bugsee.isBlackout()).toBe(false);
    expect(mock.calls).toHaveLength(0);
    expect(lines.filter((l) => l.includes('blackout'))).toEqual(['bugsee: blackout unsupported on web']);
  });
  it('the web bridge rejects code-only unavailable', async () => {
    const bridge = createUnavailableBridge();
    await expect(bridge.startBlackout({})).rejects.toMatchObject({ code: 'bugsee.startBlackout.unavailable' });
    await expect(bridge.endBlackout({})).rejects.toMatchObject({ code: 'bugsee.endBlackout.unavailable' });
    await expect(bridge.isBlackout({})).rejects.toMatchObject({ code: 'bugsee.isBlackout.unavailable' });
  });
});
