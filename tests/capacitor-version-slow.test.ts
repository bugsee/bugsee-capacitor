// A slow first load of @capacitor/core's package.json (a chunk that arrives late) must not make every later launch of the page report unknown.
import { describe, expect, it, vi } from 'vitest';
import { capacitorCoreVersion } from '../packages/plugin/src/capacitor-version';

const gate = vi.hoisted(() => {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => (release = resolve));
  return { opened, release };
});

vi.mock('@capacitor/core/package.json', async () => {
  await gate.opened;
  return { version: '8.7.1', default: { version: '8.7.1' } };
});

describe('the default load is kept, not the give-up', () => {
  it('a launch that gives up on the slow load gets unknown; a later launch gets the version once the chunk has arrived', async () => {
    expect(await capacitorCoreVersion(undefined, 20)).toBe('unknown');
    gate.release();
    await expect(capacitorCoreVersion(undefined, 1000)).resolves.toBe('8.7.1');
    await expect(capacitorCoreVersion(undefined, 1)).resolves.toBe('8.7.1');
  });
});
