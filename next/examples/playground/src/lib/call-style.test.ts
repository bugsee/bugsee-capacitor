import { describe, expect, it } from 'vitest';
import { CALL_STYLE } from './call-style';

describe('CALL_STYLE', () => {
  it('breaks a call that has no spaces instead of widening the page', () => {
    expect(CALL_STYLE.whiteSpace).toBe('pre-wrap');
    expect(CALL_STYLE.overflowWrap).toBe('anywhere');
  });
});
