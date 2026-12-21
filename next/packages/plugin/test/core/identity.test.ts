import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  IdentityRefiner,
  UNKNOWN,
  WRAPPER_BUILD,
  WRAPPER_TYPE,
  WRAPPER_VERSION,
  buildIdentity,
  buildIdentityJson,
  refineIdentity,
} from '../../src/core/identity';
import { BugseeError } from '../../src/core/errors';
import { MockBridge, deferred, fakeSafety } from './mock-bridge';

const parse = (json: string): { type: string; version: string; build: string; context: Record<string, string> } =>
  JSON.parse(json);

describe('identity', () => {
  it('uses the provisional type and the package version', () => {
    expect(WRAPPER_TYPE).toBe('capacitor');
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as { version: string };
    expect(WRAPPER_VERSION).toBe(pkg.version);
  });

  it('turns missing, empty, blank and non-string facts into "unknown"', () => {
    for (const bad of [undefined, null, '', '   ', 5, {}, true]) {
      const id = buildIdentity({ version: bad, build: bad });
      // version falls back to the constant; the build constant is itself the unknown fact
      expect(id.version).toBe(WRAPPER_VERSION);
      expect(id.build).toBe(WRAPPER_BUILD);
      expect(id.build).toBe(UNKNOWN);
    }
    expect(parse(buildIdentityJson({ build: '' }, fakeSafety())).build).toBe('unknown');
    expect(parse(buildIdentityJson({}, fakeSafety())).context).toEqual({});
  });

  it('keeps provided version and build', () => {
    const j = parse(buildIdentityJson({ version: '1.2.3', build: '77' }, fakeSafety()));
    expect(j).toMatchObject({ type: 'capacitor', version: '1.2.3', build: '77' });
  });

  it('drops non-string context values instead of stringifying them', () => {
    const j = parse(
      buildIdentityJson(
        { context: { a: 'x', n: 5, b: true, nil: null, u: undefined, o: { k: 'v' }, arr: ['s'], e: '' } },
        fakeSafety(),
      ),
    );
    expect(j.context).toEqual({ a: 'x', e: '' });
  });

  it('treats a non-object context as empty and survives a throwing getter', () => {
    for (const c of ['str', 5, null, ['a'], undefined]) {
      expect(buildIdentity({ context: c }).context).toEqual({});
    }
    const hostile = { ok: 'fine' } as Record<string, unknown>;
    Object.defineProperty(hostile, 'bad', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    expect({ ...buildIdentity({ context: hostile }).context }).toEqual({ ok: 'fine' });
  });

  it('does not let a __proto__ key pollute or vanish', () => {
    const ctx = JSON.parse('{"__proto__":"p","k":"v"}') as unknown;
    const json = buildIdentityJson({ context: ctx }, fakeSafety());
    expect(({} as Record<string, unknown>)['p']).toBeUndefined();
    expect(parse(json).context['k']).toBe('v');
  });

  it('is lone-surrogate safe through the injected Safety, in keys and values', () => {
    const safety = fakeSafety();
    const json = buildIdentityJson({ version: 'v\uD800', context: { ['k\uDC00']: 'val\uD83D' } }, safety);
    expect(safety.calls).toBe(1);
    expect(json).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
    const j = parse(json);
    expect(j.version).toBe('v�');
    expect(j.context['k�']).toBe('val�');
  });

  it('refineIdentity calls setWrapperInfo once with the json', async () => {
    const m = new MockBridge();
    await refineIdentity(m.bridge, fakeSafety(), { context: { framework: 'ionic' } });
    const calls = m.named('setWrapperInfo');
    expect(calls).toHaveLength(1);
    const json = (calls[0]!.args as { json: string }).json;
    expect(parse(json).context).toEqual({ framework: 'ionic' });
  });

  it('rejects with a code only and never carries native text', async () => {
    const m = new MockBridge();
    m.rejects['setWrapperInfo'] = Object.assign(new Error('token=SECRET in /Users/me/file'), {
      code: 'bugsee.setWrapperInfo.invalid',
    });
    const lines: string[] = [];
    const err = await refineIdentity(m.bridge, fakeSafety(), {}, (l) => lines.push(l)).catch((e) => e as unknown);
    expect(err).toBeInstanceOf(BugseeError);
    expect((err as BugseeError).code).toBe('bugsee.setWrapperInfo.invalid');
    expect(JSON.stringify(err)).not.toContain('SECRET');
    expect((err as Error).message).toBe('bugsee.setWrapperInfo.invalid');
    expect(lines.join('\n')).not.toContain('SECRET');
  });

  it('maps an unrecognised or malformed native code to <op>.failed', async () => {
    const m = new MockBridge();
    m.rejects['setWrapperInfo'] = { code: 'SECRET value', message: 'SECRET' };
    const err = (await refineIdentity(m.bridge, fakeSafety()).catch((e) => e)) as BugseeError;
    expect(err.code).toBe('bugsee.setWrapperInfo.failed');
  });

  it('a Safety that throws yields an invalid reject and no native call', async () => {
    const m = new MockBridge();
    const bad = {
      toJsonText(): string {
        throw new Error('SECRET');
      },
    };
    const err = (await refineIdentity(m.bridge, bad).catch((e) => e)) as BugseeError;
    expect(err.code).toBe('bugsee.setWrapperInfo.invalid');
    expect(m.calls).toHaveLength(0);
  });

  it('keeps two refinements in call order even if the first is slow', async () => {
    const m = new MockBridge();
    const gate = deferred<object>();
    let n = 0;
    const order: number[] = [];
    const bridge = {
      setWrapperInfo: (a: { json: string }) => {
        const my = ++n;
        order.push(my);
        m.calls.push({ method: 'setWrapperInfo', args: a });
        return my === 1 ? gate.promise : Promise.resolve({});
      },
    };
    const r = new IdentityRefiner(bridge as never, fakeSafety());
    const p1 = r.refine({ version: '1' });
    const p2 = r.refine({ version: '2' });
    await Promise.resolve();
    expect(order).toEqual([1]); // the second waits for the first
    gate.resolve({});
    await Promise.all([p1, p2]);
    expect(order).toEqual([1, 2]);
  });

  it('a failed refinement does not block the next one', async () => {
    const m = new MockBridge();
    const r = new IdentityRefiner(m.bridge, fakeSafety());
    m.rejects['setWrapperInfo'] = { code: 'bugsee.setWrapperInfo.failed' };
    await expect(r.refine()).rejects.toBeInstanceOf(BugseeError);
    delete m.rejects['setWrapperInfo'];
    await expect(r.refine()).resolves.toBeUndefined();
    expect(m.named('setWrapperInfo')).toHaveLength(2);
  });

  it('refineIdentity (one-shot) really chains calls for the same bridge', async () => {
    const gate = deferred<object>();
    const order: string[] = [];
    let n = 0;
    const bridge = {
      setWrapperInfo: (a: { json: string }) => {
        order.push(String((JSON.parse(a.json) as { version: string }).version));
        return ++n === 1 ? gate.promise : Promise.resolve({});
      },
    };
    const p1 = refineIdentity(bridge as never, fakeSafety(), { version: '1' });
    const p2 = refineIdentity(bridge as never, fakeSafety(), { version: '2' });
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['1']); // the second call waits for the first
    gate.resolve({});
    await Promise.all([p1, p2]);
    expect(order).toEqual(['1', '2']);
  });
});
