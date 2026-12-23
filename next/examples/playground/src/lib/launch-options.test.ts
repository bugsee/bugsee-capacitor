import { describe, expect, it } from 'vitest';
import { LOG_LEVELS, SIGNAL_CHOICES, chosenSignals, planLaunch, restoreOptions, withOption } from './launch-options';
import { createSessionStore, type KeyValue } from './session';

function memory(): KeyValue {
  const data = new Map<string, string>();
  return { get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), remove: async (k) => void data.delete(k) };
}

describe('launch options chosen in Setup', () => {
  it('a fresh install has no crash-signal mask and launches without one: the SDK default applies', async () => {
    const { options } = await createSessionStore(memory()).load();
    expect(options.captureCrashSignals).toBeUndefined();
    const plan = planLaunch(options, true);
    expect(plan).toEqual({ ok: true, options });
    if (plan.ok) expect('captureCrashSignals' in plan.options).toBe(false);
  });

  it('once a mask is chosen and saved, the launch carries it together with the toggles', async () => {
    const store = createSessionStore(memory());
    let options = restoreOptions((await store.load()).options);
    options = withOption(options, 'captureCrashSignals', SIGNAL_CHOICES[0]!.value);
    options = withOption(options, 'detectCrash', false);
    options = withOption(options, 'captureBreadcrumbs', true);
    await store.saveOptions(options);
    const plan = planLaunch(restoreOptions((await store.load()).options), true);
    expect(plan).toEqual({ ok: true, options: { captureCrashSignals: SIGNAL_CHOICES[0]!.value, detectCrash: false, captureBreadcrumbs: true } });
  });

  it('withOption does not change the object it was given', () => {
    const before = { captureBreadcrumbs: true };
    const after = withOption(before, 'captureBreadcrumbs', false);
    expect(before.captureBreadcrumbs).toBe(true);
    expect(after.captureBreadcrumbs).toBe(false);
  });

  it('withOption with undefined removes the option, so the SDK default applies', () => {
    const after = withOption({ captureLogsLevel: 'Info', captureLogs: false }, 'captureLogsLevel', undefined);
    expect(after).toEqual({ captureLogs: false });
    expect('captureLogsLevel' in after).toBe(false);
  });

  it('options stored by an earlier version under the raw keys are read as the typed names; a typed name wins', () => {
    expect(restoreOptions({ 'com.bugsee.option.capture.crash-signals': 63, 'com.bugsee.option.detect.crash': false, 'com.bugsee.option.capture.breadcrumbs': true })).toEqual({
      captureCrashSignals: 63,
      detectCrash: false,
      captureBreadcrumbs: true,
    });
    expect(restoreOptions({ 'com.bugsee.option.capture.crash-signals': 63, captureCrashSignals: 0 })).toEqual({ captureCrashSignals: 0 });
    expect(restoreOptions({ 'com.bugsee.option.capture.logs': false })).toEqual({ 'com.bugsee.option.capture.logs': false });
  });

  it('a stored log level the Setup does not offer is dropped instead of being sent and refused', () => {
    expect(restoreOptions({ captureLogsLevel: 'warning', captureLogs: true })).toEqual({ captureLogs: true });
    expect(restoreOptions({ captureLogsLevel: 'Warning' })).toEqual({ captureLogsLevel: 'Warning' });
  });

  it('a stored mask that is not a non-negative integer is dropped, so the picker and the launch agree (nothing is sent)', () => {
    for (const bad of ['63', null, 1.5, true, -1, Number.NaN, 5, 2147483648]) {
      expect(restoreOptions({ captureCrashSignals: bad, captureLogs: true })).toEqual({ captureLogs: true });
      expect(restoreOptions({ 'com.bugsee.option.capture.crash-signals': bad })).toEqual({});
    }
    for (const c of SIGNAL_CHOICES) expect(restoreOptions({ captureCrashSignals: c.value })).toEqual({ captureCrashSignals: c.value });
    const plan = planLaunch(restoreOptions({ captureCrashSignals: '63' }), true);
    expect(plan).toEqual({ ok: true, options: {} });
  });

  it('the log levels offered are the enum names the plugin types', () => {
    expect([...LOG_LEVELS].sort()).toEqual(['Debug', 'Error', 'Info', 'Verbose', 'Warning']);
  });

  it('only a non-negative integer counts as a chosen mask', () => {
    for (const bad of [undefined, null, '63', -1, 1.5, Number.NaN, true]) expect(chosenSignals({ captureCrashSignals: bad } as never)).toBeUndefined();
    expect(chosenSignals({ captureCrashSignals: 0 })).toBe(0);
    expect(chosenSignals({ captureCrashSignals: 63 })).toBe(63);
  });

  it('the offered masks use the SDK constants: none, all six signals, the SDK default marker', () => {
    expect(SIGNAL_CHOICES.map((c) => c.value)).toEqual([63, 0, 128]);
    expect(new Set(SIGNAL_CHOICES.map((c) => c.label)).size).toBe(SIGNAL_CHOICES.length);
  });

  it('in a browser nothing is launched and the message says why', () => {
    const plan = planLaunch({ captureCrashSignals: 63 }, false);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.message).toMatch(/Android or iOS/);
  });
});
