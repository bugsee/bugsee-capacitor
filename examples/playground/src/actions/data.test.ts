import { describe, expect, it } from 'vitest';
import type { DataApi } from '@bugsee/capacitor';
import { dataActions } from './data';
import { checkCatalogue } from './types';

function fake(): DataApi & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  const rec = (name: string, answer?: unknown) => (...args: unknown[]) => {
    calls.push([name, ...args]);
    return Promise.resolve(answer as never);
  };
  return {
    calls,
    setUserIdentifier: rec('setUserIdentifier'),
    getUserIdentifier: rec('getUserIdentifier', 'playground-user'),
    clearUserIdentifier: rec('clearUserIdentifier'),
    setAttribute: rec('setAttribute'),
    getAttribute: rec('getAttribute', 'pro'),
    getAllAttributes: rec('getAllAttributes', { plan: 'pro', seats: 3 }),
    clearAttribute: rec('clearAttribute'),
    clearAllAttributes: rec('clearAllAttributes'),
    event: rec('event'),
    trace: rec('trace'),
  };
}

const byId = (id: string) => dataActions.find((a) => a.id === id)!;

describe('data actions', () => {
  it('every action names its exact call and what to expect, with unique ids', () => {
    expect(checkCatalogue(dataActions)).toEqual([]);
  });
  it('the call text matches the call that is made', async () => {
    for (const action of dataActions) {
      const api = fake();
      await action.run(api);
      const first = api.calls[0]![0] as string;
      expect(action.call, action.id).toContain(`${first}(`);
    }
  });
  it('sets and reads a user identifier that is not a real person', async () => {
    const api = fake();
    await byId('set-user').run(api);
    expect(api.calls[0]).toEqual(['setUserIdentifier', 'playground-user']);
    expect(await byId('get-user').run(api)).toContain('playground-user');
  });
  it('sets one attribute of each scalar type', async () => {
    const api = fake();
    await byId('attr-string').run(api);
    await byId('attr-number').run(api);
    await byId('attr-boolean').run(api);
    expect(api.calls.map((c) => typeof c[2])).toEqual(['string', 'number', 'boolean']);
  });
  it('an oversized attribute shows the refusal code, and an accepted one is flagged', async () => {
    const api = fake();
    api.setAttribute = (...args: unknown[]) => (api.calls.push(['setAttribute', ...args]), Promise.reject({ code: 'bugsee.setAttribute.failed' }));
    expect(await byId('attr-oversize').run(api)).toBe('bugsee.setAttribute.failed');
    expect((api.calls[0]![2] as string).length).toBeGreaterThanOrEqual(100000);
    expect(await byId('attr-oversize').run(fake())).toBe('accepted (unexpected)');
  });
  it('shows all attributes as JSON', async () => {
    expect(await byId('attr-all').run(fake())).toBe('{"plan":"pro","seats":3}');
  });
  it('sends an event with parameters and a numeric trace', async () => {
    const api = fake();
    await byId('event').run(api);
    await byId('trace').run(api);
    expect(api.calls[0]).toEqual(['event', 'purchase', { sku: 'demo-1', qty: 2 }]);
    expect(api.calls[1]).toEqual(['trace', 'cart_value', 42.5]);
  });
  it('an action that fails reports the code, never throws into the screen', async () => {
    const api = fake();
    api.clearAllAttributes = () => Promise.reject({ code: 'bugsee.clearAllAttributes.failed' });
    await expect(byId('attr-clear').run(api)).rejects.toMatchObject({ code: 'bugsee.clearAllAttributes.failed' });
  });
});
