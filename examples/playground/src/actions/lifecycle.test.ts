import { beforeEach, describe, expect, it } from 'vitest';
import { lifecycleActions, type LifecycleHarness } from './lifecycle';
import { checkCatalogue } from './types';

function fake() {
  const lifecycle: Array<(e: { name: string; data: string | null }) => void> = [];
  const status: Array<(s: never) => void> = [];
  let launched = false;
  const relaunches: unknown[] = [];
  const api: LifecycleHarness = {
    onLifecycleEvent: (l) => (lifecycle.push(l), { remove: () => void (lifecycle.includes(l) && lifecycle.splice(lifecycle.indexOf(l), 1)) }),
    onStatusChange: (l) => (status.push(l as never), { remove: () => void (status.includes(l as never) && status.splice(status.indexOf(l as never), 1)) }),
    isLaunched: () => launched,
    getStatus: () => (launched ? 'launched' : undefined),
    relaunch: async (options) => void relaunches.push(options),
    getLaunchOptions: async () => (launched ? { b: 1, a: 'x' } : null),
    getHostLaunchOptions: async () => ({ h: true }),
  };
  return { api, relaunches, lifecycle, status, setLaunched: (v: boolean) => void (launched = v) };
}
const run = (id: string, api: LifecycleHarness) => lifecycleActions.find((a) => a.id === id)!.run(api);

describe('lifecycle actions', () => {
  beforeEach(async () => {
    await run('listen', fake().api); // the module keeps what it heard: start every test from an empty record
    await run('unlisten', fake().api);
  });
  it('are a well-formed catalogue', () => {
    expect(checkCatalogue(lifecycleActions)).toEqual([]);
  });
  it('records events and statuses after Start listening, and stops on Stop listening', async () => {
    const f = fake();
    expect(await run('heard', f.api)).toBe('nothing yet');
    await run('listen', f.api);
    f.status.forEach((l) => l('launched' as never)); // the hub tells status listeners first
    f.lifecycle.forEach((l) => l({ name: 'Launched', data: null }));
    expect(await run('heard', f.api)).toBe('status launched\nevent Launched');
    await run('unlisten', f.api);
    expect(f.lifecycle).toHaveLength(0);
    expect(f.status).toHaveLength(0);
  });
  it('reports isLaunched with the status', async () => {
    const f = fake();
    expect(await run('is-launched', f.api)).toBe('isLaunched: false (status: unknown)');
    f.setLaunched(true);
    expect(await run('is-launched', f.api)).toBe('isLaunched: true (status: launched)');
  });
  it('relaunches with the same options, or replaces them with two named options', async () => {
    const f = fake();
    expect(await run('relaunch', f.api)).toBe('relaunched (status: unknown)');
    expect(await run('relaunch-new', f.api)).toBe('relaunched (status: unknown)');
    expect(f.relaunches).toEqual([undefined, { 'com.bugsee.option.capture.crash-signals': 63, 'com.bugsee.option.capture.logs': false }]);
  });
  it('marks a relaunch in what was heard only while listening, also when it fails', async () => {
    const f = fake();
    await run('relaunch', f.api);
    expect(await run('heard', f.api)).toBe('nothing yet');
    await run('listen', f.api);
    await run('relaunch', f.api);
    expect(await run('heard', f.api)).toMatch(/^-- relaunch requested[^\n]*\n-- relaunch done$/);
    const bad: LifecycleHarness = { ...f.api, relaunch: async () => Promise.reject(new Error('x')) };
    await expect(run('relaunch', bad)).rejects.toThrow('x');
    await expect(run('relaunch-new', bad)).rejects.toThrow('x');
    expect((await run('heard', f.api)).split('\n').slice(-4)).toEqual(['-- relaunch requested', '-- relaunch failed', '-- relaunch requested', '-- relaunch failed']);
    expect((await run('heard', f.api)).split('\n').slice(-2)[0]).toMatch(/^-- relaunch requested/);
    expect((await run('heard', f.api)).split('\n').pop()).toBe('-- relaunch failed');
    await run('unlisten', f.api);
  });
  it('marks the relaunch with options too, and drops the closing mark when listening was restarted meanwhile', async () => {
    const f = fake();
    await run('listen', f.api);
    await run('relaunch-new', f.api);
    expect((await run('heard', f.api)).split('\n').pop()).toBe('-- relaunch done');
    let release!: () => void;
    const slow: LifecycleHarness = { ...f.api, relaunch: () => new Promise<void>((r) => (release = r)) };
    const pending = run('relaunch', slow);
    await run('listen', f.api); // clears the record while the relaunch runs
    release();
    await pending;
    expect(await run('heard', f.api)).toBe('nothing yet');
    await run('unlisten', f.api);
    let release2!: () => void;
    const slow2: LifecycleHarness = { ...f.api, relaunch: () => new Promise<void>((r) => (release2 = r)) };
    await run('listen', f.api);
    const pending2 = run('relaunch', slow2);
    await run('unlisten', f.api); // Stop listening during the relaunch: no closing mark
    release2();
    await pending2;
    expect(await run('heard', f.api)).toBe('-- relaunch requested');
  });
  it('writes no marks for a relaunch that began while not listening, even if listening starts meanwhile', async () => {
    const f = fake();
    let release!: () => void;
    const slow: LifecycleHarness = { ...f.api, relaunch: () => new Promise<void>((r) => (release = r)) };
    const pending = run('relaunch', slow);
    await run('listen', f.api);
    release();
    await pending;
    expect(await run('heard', f.api)).toBe('nothing yet');
    await run('unlisten', f.api);
  });
  it('puts the relaunch marks around the status changes the relaunch causes', async () => {
    const f = fake();
    await run('listen', f.api);
    const api: LifecycleHarness = {
      ...f.api,
      relaunch: async () => {
        f.status.forEach((l) => l('stopped' as never));
        f.status.forEach((l) => l('launched' as never));
      },
    };
    await run('relaunch', api);
    expect((await run('heard', f.api)).split('\n')).toEqual(['-- relaunch requested', 'status stopped', 'status launched', '-- relaunch done']);
    await run('unlisten', f.api);
  });
  it('shows the options in effect sorted, null when not launched, and the host options', async () => {
    const f = fake();
    expect(await run('launch-options', f.api)).toBe('null (not launched)');
    f.setLaunched(true);
    expect(await run('launch-options', f.api)).toBe('2 options\na = "x"\nb = 1');
    expect(await run('host-options', f.api)).toBe('1 option\nh = true');
  });
});
