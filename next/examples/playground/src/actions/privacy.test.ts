import { describe, expect, it } from 'vitest';
import type { BlackoutApi } from 'bugsee-capacitor';
import { privacyActions } from './privacy';
import { checkCatalogue } from './types';

function fake(state = false): BlackoutApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    startBlackout: () => (calls.push('startBlackout'), (state = true), Promise.resolve()),
    endBlackout: () => (calls.push('endBlackout'), (state = false), Promise.resolve()),
    isBlackout: () => (calls.push('isBlackout'), Promise.resolve(state)),
  };
}

const byId = (id: string) => privacyActions.find((a) => a.id === id)!;

describe('privacy actions', () => {
  it('every action names its exact call and what to expect, with unique ids', () => {
    expect(checkCatalogue(privacyActions)).toEqual([]);
  });
  it('the call text matches the call that is made', async () => {
    for (const action of privacyActions) {
      const api = fake();
      await action.run(api);
      expect(action.call, action.id).toContain(`${api.calls[0]}(`);
    }
  });
  it('start, read and end show the state', async () => {
    const api = fake();
    expect(await byId('blackout-read').run(api)).toBe('off');
    await byId('blackout-start').run(api);
    expect(await byId('blackout-read').run(api)).toBe('on');
    await byId('blackout-end').run(api);
    expect(await byId('blackout-read').run(api)).toBe('off');
  });
  it('an action that fails rejects with the code only', async () => {
    const api = fake();
    api.startBlackout = () => Promise.reject({ code: 'bugsee.startBlackout.failed' });
    await expect(byId('blackout-start').run(api)).rejects.toMatchObject({ code: 'bugsee.startBlackout.failed' });
  });
});
