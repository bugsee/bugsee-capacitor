import { describe, expect, it } from 'vitest';
import { appearanceActions } from './appearance';
import { checkCatalogue } from './types';
import type { AppearanceApi } from '@bugsee/capacitor';

function fake(held: Record<string, string> = {}, reject?: unknown) {
  const calls: unknown[][] = [];
  const api: AppearanceApi = {
    setAppearance: (colors) => (calls.push(['setAppearance', colors]), reject ? Promise.reject(reject) : Promise.resolve()),
    getAppearance: () => (calls.push(['getAppearance']), Promise.resolve(held)),
  };
  return { api, calls };
}
const byId = (id: string) => appearanceActions.find((a) => a.id === id)!;

describe('appearance actions', () => {
  it('are a well-formed catalogue and each call text names what it calls', async () => {
    expect(checkCatalogue(appearanceActions)).toEqual([]);
    for (const action of appearanceActions) {
      const { api, calls } = fake({}, undefined);
      await action.run(api);
      expect(action.call, action.id).toContain(`Bugsee.${calls[0]![0] as string}(`);
    }
  });

  it('the set actions send the colors their call text shows', async () => {
    for (const id of ['appearance-set', 'appearance-set-android-only']) {
      const { api, calls } = fake();
      expect(await byId(id).run(api)).toBe('done');
      expect(byId(id).call).toBe(`Bugsee.setAppearance(${JSON.stringify(calls[0]![1])})`);
    }
  });

  it('the read action lists the held colors sorted, or says none', async () => {
    expect(await byId('appearance-get').run(fake({ textColor: '#112233ff', backgroundColor: '#000000ff' }).api)).toBe('backgroundColor = #000000ff\ntextColor = #112233ff');
    expect(await byId('appearance-get').run(fake().api)).toBe('no colors held');
  });

  it('the bad color action shows the refusal code, or that it was accepted', async () => {
    expect(await byId('appearance-invalid').run(fake({}, { code: 'bugsee.setAppearance.invalid' }).api)).toBe('bugsee.setAppearance.invalid');
    expect(await byId('appearance-invalid').run(fake().api)).toBe('accepted (unexpected)');
    expect(await byId('appearance-invalid').run(fake({}, 'x').api)).toBe('rejected');
  });
});
