import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CALL_STYLE, WRAP_STYLE } from '../src/lib/call-style';

// Lives in scripts/ (not next to call-style.ts): it reads a source file with node:fs, which the app's tsconfig (src only, vite types) does not cover.
describe('call-style', () => {
  it('breaks a call with no spaces instead of widening the page: the values, and every <pre> and section of the action list using them (a source check: no DOM test setup)', () => {
    expect(CALL_STYLE.whiteSpace).toBe('pre-wrap');
    expect(CALL_STYLE.overflowWrap).toBe('anywhere');
    expect(CALL_STYLE.wordBreak).toBe('break-word');
    expect(WRAP_STYLE).toEqual({ overflowWrap: 'anywhere', wordBreak: 'break-word' });
    // The action list:
    const source = readFileSync(new URL('../src/ActionList.tsx', import.meta.url), 'utf8');
    expect((source.match(/<pre\b/g) ?? []).length).toBe((source.match(/<pre[^>]*style=\{CALL_STYLE\}/g) ?? []).length); // every <pre> uses it
    expect(source.match(/<pre\b/g)?.length ?? 0).toBeGreaterThan(0);
    expect(source).toMatch(/<section[^>]*\.\.\.WRAP_STYLE/);
  });
});
