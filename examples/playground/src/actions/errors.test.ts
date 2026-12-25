import { describe, expect, it } from 'vitest';
import { errorActions, type ErrorsApi } from './errors';
import { checkCatalogue } from './types';

function fake() {
  const calls: unknown[][] = [];
  const api: ErrorsApi = {
    logException: (...a) => (calls.push(['logException', ...a]), Promise.resolve()),
    logUnhandledException: (...a) => (calls.push(['logUnhandledException', ...a]), Promise.resolve()),
    testNativeCrash: () => (calls.push(['testNativeCrash']), Promise.resolve()),
    testJsCrash: () => void calls.push(['testJsCrash']),
    setGlobalErrorsAsCrash: (on) => void calls.push(['setGlobalErrorsAsCrash', on]),
    throwLater: () => void calls.push(['throwLater']),
    rejectLater: () => void calls.push(['rejectLater']),
  };
  return { api, calls };
}
const byId = (id: string) => errorActions.find((a) => a.id === id)!;

describe('error actions', () => {
  it('are a well-formed catalogue and each call text names what it calls', async () => {
    expect(checkCatalogue(errorActions)).toEqual([]);
    for (const action of errorActions) {
      const { api, calls } = fake();
      await action.run(api);
      // the two harness helpers stand for the plain browser statements shown in the call text
      const shown = ({ throwLater: 'setTimeout', rejectLater: 'Promise.reject' } as Record<string, string>)[calls[0]![0] as string] ?? (calls[0]![0] as string);
      expect(action.call, action.id).toContain(`${shown}(`);
    }
  });
  it('the thrown-string expectation does not promise "no frames" (iOS records the native stack)', () => {
    const text = byId('handled-string').expect;
    expect(text).toContain('no JavaScript frames');
    expect(text).not.toMatch(/with no frames/);
  });
  it('a handled exception is a real Error with a stack, and carries a domain', async () => {
    const { api, calls } = fake();
    await byId('handled').run(api);
    const [, error, options] = calls[0]!;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).stack).toBeTruthy();
    expect(options).toEqual({ domain: 'playground' });
  });
  it('the two global-capture choice actions set the switch to true and false', async () => {
    const { api, calls } = fake();
    await byId('global-as-crash').run(api);
    await byId('global-as-error').run(api);
    expect(calls).toEqual([['setGlobalErrorsAsCrash', true], ['setGlobalErrorsAsCrash', false]]);
  });
  it('the native crash action is marked as crashing the app, so the screen can ask first', () => {
    expect(byId('native-crash').destructive).toBe(true);
    expect(errorActions.filter((a) => a.destructive).map((a) => a.id)).toEqual(['native-crash']);
  });
});
