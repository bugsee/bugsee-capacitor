import { describe, expect, it } from 'vitest';
import { BugseeError, codeFor, codeOf } from '../../src/core/errors';

describe('bridge reject codes (closed reason set, contract rules)', () => {
  it.each(['invalid', 'unavailable', 'failed', 'stale'] as const)('keeps a well formed %s code from the bridge', (reason) => {
    const code = `bugsee.publishSecureRectangles.${reason}`;
    expect(codeOf({ code }, 'publishSecureRectangles')).toBe(code);
  });

  it('does NOT collapse `stale` into `failed` (A21: the publisher must be able to tell them apart)', () => {
    expect(codeOf({ code: 'bugsee.publishSecureRectangles.stale' }, 'publishSecureRectangles')).toBe('bugsee.publishSecureRectangles.stale');
  });

  it('an unknown reason or a malformed code becomes `<operation>.failed`, never the caller-supplied text', () => {
    for (const code of ['bugsee.x.exploded', 'bugsee.x.', 'nope', 'bugsee.X.failed', 42, null, undefined, {}]) {
      expect(codeOf({ code }, 'op')).toBe('bugsee.op.failed');
    }
  });

  it('codeFor builds every member of the closed set and BugseeError carries the code as its message', () => {
    for (const r of ['invalid', 'unavailable', 'failed', 'stale'] as const) expect(codeFor('op', r)).toBe(`bugsee.op.${r}`);
    expect(new BugseeError('bugsee.op.stale').message).toBe('bugsee.op.stale');
  });

  it('a hostile `code` getter falls back to failed instead of throwing', () => {
    const hostile = { get code(): string { throw new Error('secret'); } };
    expect(codeOf(hostile, 'op')).toBe('bugsee.op.failed');
  });
});
