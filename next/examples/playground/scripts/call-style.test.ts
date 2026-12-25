import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CALL_STYLE, WRAP_STYLE } from '../src/lib/call-style';

// Lives in scripts/ (not next to call-style.ts): it reads a source file with node:fs, which the app's tsconfig (src only, vite types) does not cover.
describe('call-style', () => {
  it('the call line and the sections use the wrap styles', () => {
    expect(CALL_STYLE.whiteSpace).toBe('pre-wrap');
    expect(CALL_STYLE.overflowWrap).toBe('anywhere');
    expect(CALL_STYLE.wordBreak).toBe('break-word');
    expect(WRAP_STYLE).toEqual({ overflowWrap: 'anywhere', wordBreak: 'break-word' });
    // The action list uses them (a source check: the playground has no DOM test setup).
    const source = readFileSync(new URL('../src/ActionList.tsx', import.meta.url), 'utf8');
    // Keep `style` the first attribute of the <pre> and the <section>: the patterns stop at the first `>`.
    const count = (re: RegExp): number => source.match(re)?.length ?? 0;
    expect(count(/<pre\b/g)).toBeGreaterThan(0);
    expect(count(/<pre[^>]*style=\{CALL_STYLE\}/g)).toBe(count(/<pre\b/g)); // every <pre> uses it
    expect(count(/<section[^>]*\.\.\.WRAP_STYLE/g)).toBe(count(/<section\b/g)); // so does every section
  });
});
