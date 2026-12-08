import { beforeEach, describe, expect, it, vi } from 'vitest';

const registerPlugin = vi.fn((name: string, impl: { web: () => unknown }) => ({ name, web: impl.web() }));
vi.mock('@capacitor/core', () => ({ registerPlugin }));

beforeEach(() => {
  registerPlugin.mockClear();
  vi.resetModules();
});

describe('native bridge registration', () => {
  it('registers BugseeWrapperBridge exactly once, lazily', async () => {
    const mod = await import('../../src/core/native');
    expect(registerPlugin).not.toHaveBeenCalled(); // no import-time side effect
    const a = mod.nativeBridge();
    const b = mod.nativeBridge();
    expect(a).toBe(b);
    expect(registerPlugin).toHaveBeenCalledTimes(1);
    expect(registerPlugin.mock.calls[0]![0]).toBe('BugseeWrapperBridge');
  });

  it('the web implementation rejects every call with a code only; listeners are harmless', async () => {
    const { createUnavailableBridge } = await import('../../src/core/native');
    const web = createUnavailableBridge();
    const methods = [
      'setWrapperInfo', 'getStatus', 'launch', 'stop', 'channelLog', 'channelNetworkEvent', 'channelBreadcrumb',
      'channelNow', 'publishSecureRectangles', 'releaseSecureSurface', 'wrapperReady', 'dataReply',
    ] as const;
    for (const name of methods) {
      const err = (await (web[name] as (a: unknown) => Promise<unknown>)({ token: 'SECRET' }).catch((e) => e)) as {
        code: string;
        message: string;
      };
      expect(err.code).toBe(`bugsee.${name}.unavailable`);
      expect(err.message).toBe(err.code);
      expect(JSON.stringify(err)).not.toContain('SECRET');
    }
    const h = await web.addListener('lifecycle', () => undefined);
    await expect(h.remove()).resolves.toBeUndefined();
  });

  it('the web implementation of deleteCollectedDataOnDevice rejects with the operation code the native side uses', async () => {
    const { createUnavailableBridge } = await import('../../src/core/native');
    const err = (await createUnavailableBridge().deleteCollectedDataOnDevice({ includingIntermediate: true, includingBundles: true }).catch((e) => e)) as { code: string };
    expect(err.code).toBe('bugsee.deleteCollectedData.unavailable');
  });

  it('only native.ts imports @capacitor/core', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const dir = resolve(__dirname, '../../src/core');
    const offenders = readdirSync(dir).filter(
      (f) => f.endsWith('.ts') && f !== 'native.ts' && /@capacitor\/core/.test(readFileSync(resolve(dir, f), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
