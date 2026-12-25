// Local guards over src/core. The real raw-message scanner is built by another package; this one is
// a cheap tripwire for the patterns that would leak native or user text (see the error-text rule), for
// imports that must not exist, and for runtime features newer than Node 18 / ES2020.
// NOTE: `tsc -b packages/plugin` (tsconfig `include: ["src"]`) typechecks src/core only; test files are
// transpiled by vitest without a typecheck, so a type error in a test is NOT caught by anything here.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = resolve(__dirname, '../../src/core');
const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
const read = (f: string): string => readFileSync(resolve(dir, f), 'utf8');

/** Source with comments removed (line numbers are not needed). */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

export interface Violation {
  rule: string;
  text: string;
}

const LEAK_RULES: Array<[string, RegExp]> = [
  ['reads .message of an error-looking value', /\b(e|err|error|ex|caught|reason|cause|nativeError)\.message\b/],
  ['reads .stack', /\.stack\b/],
  ['reads .cause', /\.cause\b/],
  ['stringifies a caught-looking value', /\bString\(\s*(e|err|error|ex|caught)\b/],
  ['template with a caught-looking value', /\$\{\s*(e|err|error|ex|caught)\b[^}]*\}/],
  ['concatenates a caught-looking value', /\+\s*(e|err|error|ex|caught)\b(?!\w)/],
  ['toString on a caught-looking value', /\b(e|err|error|ex|caught)\.toString\(/],
  ['JSON.stringify of a caught-looking value', /JSON\.stringify\(\s*(e|err|error|ex|caught)\b/],
  ['console use', /\bconsole\s*\./],
];

export function scanForLeaks(file: string, text: string): Violation[] {
  const body = code(text);
  const out: Violation[] = [];
  for (const [rule, re] of LEAK_RULES) {
    const m = re.exec(body);
    if (m) out.push({ rule: `${file}: ${rule}`, text: m[0] });
  }
  // Every use of a caught binding must be a handoff to the vetted helpers (errors.ts is the one vetted reader).
  if (file !== 'errors.ts') {
    for (const m of body.matchAll(/\bcaught\b/g)) {
      const before = body.slice(Math.max(0, m.index! - 24), m.index!);
      const after = body.slice(m.index! + 6, m.index! + 16);
      const ok =
        /catch\s*\($/.test(before) ||
        /\($/.test(before) && /(codeOf|errorClass)\($/.test(before) ||
        /(codeOf|errorClass)\($/.test(before) ||
        /\($/.test(before) && /^: unknown\)/.test(after);
      if (!ok) out.push({ rule: `${file}: caught used outside codeOf/errorClass`, text: before + 'caught' });
    }
  }
  // diag(...) calls may only mention identifiers that are operation names, codes or classes.
  const allowed = new Set(['diag', 'this', 'sink', 'operation', 'send', 'kind', 'detail', 'reason', 'code', 'codeOf', 'codeFor', 'errorClass', 'caught']);
  for (const m of body.matchAll(/\bdiag\(([^;]*?)\);/gs)) {
    const call = m[0];
    const noLiterals = call.replace(/'[^']*'/g, ' ').replace(/"[^"]*"/g, ' ').replace(/`([^`]*)`/g, (_s, inner: string) =>
      Array.from(inner.matchAll(/\$\{([^}]*)\}/g), (x) => x[1]).join(' '),
    );
    for (const id of noLiterals.match(/[A-Za-z_$][\w$]*/g) ?? []) {
      if (!allowed.has(id)) out.push({ rule: `${file}: diag argument names ${id}`, text: call });
    }
  }
  return out;
}

describe('guards: nothing from a native error or a user value reaches a reject or a log', () => {
  it('scans every core source file and finds nothing', () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
    const found = files.flatMap((f) => scanForLeaks(f, read(f)));
    expect(found).toEqual([]);
  });

  it('the scanner is not vacuous: it flags hostile fixtures', () => {
    const fixtures = [
      'try {} catch (e) { throw new Error(`x ${e.message}`); }',
      'try {} catch (e) { log(String(e)); }',
      'try {} catch (caught) { sink(caught); }',
      'try {} catch (error) { console.log(error); }',
      'const a = err.stack;',
      'diag(this.sink, "op", value);',
      "diag(this.sink, `op ${userText}`);",
      'x = "a" + error;',
      'JSON.stringify(e)',
    ];
    for (const f of fixtures) expect(scanForLeaks('fixture.ts', f).length, f).toBeGreaterThan(0);
    const clean = 'try {} catch (caught) { diag(this.sink, "op", errorClass(caught)); }';
    expect(scanForLeaks('fixture.ts', clean)).toEqual([]);
  });
});

describe('guards: core is pure, DOM-free and Node 18 / ES2020 safe', () => {
  const joined = (): string => files.map((f) => code(read(f))).join('\n');

  it('does not import from the privacy package or anything outside core except @capacitor/core in native.ts', () => {
    for (const f of files) {
      for (const m of read(f).matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        const spec = m[1]!;
        expect(spec.startsWith('./') || (f === 'native.ts' && spec === '@capacitor/core'), `${f}: ${spec}`).toBe(true);
        expect(spec).not.toMatch(/privacy/);
      }
    }
  });

  it('uses no DOM or browser globals', () => {
    expect(joined()).not.toMatch(/\b(window|document|navigator|localStorage|sessionStorage|XMLHttpRequest|requestAnimationFrame|location)\b\s*[.\[]/);
    expect(joined()).not.toMatch(/\bfetch\(/);
  });

  it('uses no syntax or runtime API newer than ES2020 / Node 18', () => {
    const banned: Array<[string, RegExp]> = [
      ['logical assignment', /(\?\?|\|\||&&)=/],
      ['.at(', /\.at\(/],
      ['replaceAll', /\.replaceAll\(/],
      ['Object.hasOwn', /Object\.hasOwn\(/],
      ['structuredClone', /\bstructuredClone\(/],
      ['Promise.any', /Promise\.any\(/],
      ['findLast', /\.findLast(Index)?\(/],
      ['toSorted/toReversed/with', /\.(toSorted|toReversed|toSpliced)\(/],
      ['Array.fromAsync', /fromAsync/],
      ['AbortSignal', /AbortSignal/],
      ['private field', /\s#[a-z]\w*\s*[=;:(]/i],
      ['import.meta', /import\.meta/],
      ['regex lookbehind or d/v flag', /\/[gimsuy]*[dv][gimsuyd]*\s*[.;,)]/],
      ['using declaration', /\busing\s+\w+\s*=/],
      ['Set methods', /\.(union|intersection|difference|isSubsetOf)\(/],
      ['Error cause option', /new \w*Error\([^)]*\{\s*cause/],
      ['node: import', /from\s+['"]node:/],
      ['require', /\brequire\(/],
      ['process/Buffer', /\b(process|Buffer)\./],
    ];
    const text = joined();
    for (const [name, re] of banned) expect(re.test(text), name).toBe(false);
  });

  it('the tsconfig target is ES2020 (so `tsc -b` of src rejects newer lib calls in src/core)', () => {
    const base = JSON.parse(readFileSync(resolve(__dirname, '../../../../tsconfig.base.json'), 'utf8')) as {
      compilerOptions: { target: string };
    };
    expect(base.compilerOptions.target).toBe('ES2020');
  });

  it('keeps WRAPPER_TYPE a single exported const in identity.ts and nowhere else', () => {
    expect(read('identity.ts')).toMatch(/^export const WRAPPER_TYPE = '[a-z]+';$/m);
    for (const f of files.filter((x) => x !== 'identity.ts' && x !== 'index.ts')) {
      expect(read(f)).not.toMatch(/'capacitor'/);
    }
  });
});
