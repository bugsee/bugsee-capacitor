import { describe, expect, it } from 'vitest';
import { BREADCRUMBS, CRASH_SIGNALS, DETECT_CRASH, SIGNAL_CHOICES, chosenSignals, planLaunch, withOption } from './launch-options';
import { createSessionStore, type KeyValue } from './session';

function memory(): KeyValue {
  const data = new Map<string, string>();
  return { get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), remove: async (k) => void data.delete(k) };
}

describe('launch options chosen in Setup', () => {
  it('a fresh install has no crash-signal mask, so launch is blocked with a message instead of reaching native', async () => {
    const { options } = await createSessionStore(memory()).load();
    expect(options[CRASH_SIGNALS]).toBeUndefined();
    const plan = planLaunch(options, true);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.message).toMatch(/crash signals/i);
  });

  it('once a mask is chosen and saved, the launch carries it together with the toggles', async () => {
    const store = createSessionStore(memory());
    let options = (await store.load()).options;
    options = withOption(options, CRASH_SIGNALS, SIGNAL_CHOICES[0]!.value);
    options = withOption(options, DETECT_CRASH, false);
    options = withOption(options, BREADCRUMBS, true);
    await store.saveOptions(options);
    const plan = planLaunch((await store.load()).options, true);
    expect(plan).toEqual({ ok: true, options: { [CRASH_SIGNALS]: SIGNAL_CHOICES[0]!.value, [DETECT_CRASH]: false, [BREADCRUMBS]: true } });
  });

  it('withOption does not change the object it was given', () => {
    const before = { [BREADCRUMBS]: true };
    const after = withOption(before, BREADCRUMBS, false);
    expect(before[BREADCRUMBS]).toBe(true);
    expect(after[BREADCRUMBS]).toBe(false);
  });

  it('only a non-negative integer counts as a chosen mask', () => {
    for (const bad of [undefined, null, '63', -1, 1.5, Number.NaN, true]) expect(chosenSignals({ [CRASH_SIGNALS]: bad })).toBeUndefined();
    expect(chosenSignals({ [CRASH_SIGNALS]: 0 })).toBe(0);
    expect(chosenSignals({ [CRASH_SIGNALS]: 63 })).toBe(63);
  });

  it('the offered masks use the SDK constants: none, all six signals, the SDK default marker', () => {
    expect(SIGNAL_CHOICES.map((c) => c.value)).toEqual([63, 0, 128]);
    expect(new Set(SIGNAL_CHOICES.map((c) => c.label)).size).toBe(SIGNAL_CHOICES.length);
  });

  it('in a browser nothing is launched and the message says why', () => {
    const plan = planLaunch({ [CRASH_SIGNALS]: 63 }, false);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.message).toMatch(/Android or iOS/);
  });
});
