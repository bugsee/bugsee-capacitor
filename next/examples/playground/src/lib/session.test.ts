import { describe, expect, it } from 'vitest';
import { createSessionStore, type KeyValue } from './session';

const UUID = '3f2b8c1e-9a4d-4e7b-8c55-0123456789ab';

function memory(): KeyValue & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), remove: async (k) => void data.delete(k) };
}

describe('session store', () => {
  it('starts empty with auto-launch off', async () => {
    const s = createSessionStore(memory());
    expect(await s.load()).toEqual({ token: null, autoLaunch: false, options: {} });
  });
  it('round-trips a token, the auto-launch flag and options', async () => {
    const kv = memory();
    const s = createSessionStore(kv);
    await s.saveToken(UUID);
    await s.setAutoLaunch(true);
    await s.saveOptions({ 'com.bugsee.option.capture.logs': false });
    expect(await createSessionStore(kv).load()).toEqual({ token: UUID, autoLaunch: true, options: { 'com.bugsee.option.capture.logs': false } });
  });
  it('refuses to store something that is not a token', async () => {
    const kv = memory();
    await expect(createSessionStore(kv).saveToken('nope')).rejects.toMatchObject({ code: 'playground.token.invalid' });
    expect(kv.data.size).toBe(0);
  });
  it('ignores a corrupted stored token or options blob instead of throwing', async () => {
    const kv = memory();
    kv.data.set('bugsee.playground.token', 'garbage');
    kv.data.set('bugsee.playground.options', '{not json');
    expect(await createSessionStore(kv).load()).toEqual({ token: null, autoLaunch: false, options: {} });
  });
  it('clear removes the token and the flag but keeps nothing sensitive behind', async () => {
    const kv = memory();
    const s = createSessionStore(kv);
    await s.saveToken(UUID);
    await s.setAutoLaunch(true);
    await s.clearToken();
    expect((await s.load()).token).toBeNull();
    expect((await s.load()).autoLaunch).toBe(false);
    expect([...kv.data.values()].join()).not.toContain(UUID);
  });
});
