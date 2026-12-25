import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkNoMaps, checkStamped } from './check-sourcemaps.mjs';

const ID = '99d6279d-35c4-51b1-82c5-a0a2dda2fa5d';
const stamped = (id: string) => `export{};\n//# sourceMappingURL=a.js.map\n\n;!function(){try{var e=globalThis;e._bugseeDebugIds=e._bugseeDebugIds||{};e._bugseeDebugIds[new Error().stack]="${id}"}catch(e){}}();\n//# debugId=${id}\n`;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
function make(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'check-sourcemaps-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe('checkStamped', () => {
  it('accepts stamped bundles whose maps carry the same id', () => {
    const d = make({ 'assets/a.js': stamped(ID), 'assets/a.js.map': JSON.stringify({ version: 3, debug_id: ID }), 'index.html': '<html/>' });
    expect(checkStamped(d)).toEqual([]);
  });
  it('reads the map id from debugId (the bundler plugins) as well as debug_id (the command line tool)', () => {
    expect(checkStamped(make({ 'a.js': stamped(ID), 'a.js.map': JSON.stringify({ version: 3, debugId: ID }) }))).toEqual([]);
    expect(checkStamped(make({ 'a.js': stamped(ID), 'a.js.map': JSON.stringify({ version: 3 }) })).join()).toMatch(/carries undefined/);
  });
  it('accepts stamped bundles with no map (already uploaded and deleted)', () => {
    expect(checkStamped(make({ 'assets/a.js': stamped(ID) }))).toEqual([]);
  });
  it('reports an unstamped bundle, a missing registration, a mismatched id, a mismatched map and an empty directory', () => {
    expect(checkStamped(make({ 'a.js': 'export{};\n' })).join()).toMatch(/no "\/\/# debugId=" comment/);
    expect(checkStamped(make({ 'a.js': `//# debugId=${ID}\n` })).join()).toMatch(/no _bugseeDebugIds registration/);
    expect(checkStamped(make({ 'a.js': `_bugseeDebugIds["other"];\n//# debugId=${ID}\n` })).join()).toMatch(/does not use the id/);
    expect(checkStamped(make({ 'a.js': stamped(ID), 'a.js.map': JSON.stringify({ debug_id: 'x' }) })).join()).toMatch(/a\.js\.map: carries "x"/);
    expect(checkStamped(make({ 'a.js': stamped(ID), 'a.js.map': 'not json' })).join()).toMatch(/not JSON/);
    expect(checkStamped(make({ 'index.html': '<html/>' })).join()).toMatch(/no JavaScript bundle/);
  });
  it('fails for a directory that does not exist', () => {
    expect(() => checkStamped(join(tmpdir(), 'check-sourcemaps-absent'))).toThrow(/not a directory/);
  });
});

describe('checkNoMaps', () => {
  it('passes a tree without maps and a directory that is not there', () => {
    expect(checkNoMaps(make({ 'assets/a.js': 'x', 'assets/a.css': 'y' }))).toEqual([]);
    expect(checkNoMaps(join(tmpdir(), 'check-sourcemaps-absent'))).toEqual([]);
  });
  it('names every map, nested ones included', () => {
    const d = make({ 'assets/a.js.map': '{}', 'deep/er/b.css.map': '{}', 'assets/a.js': 'x' });
    expect(checkNoMaps(d)).toEqual([`${d}/assets/a.js.map: a source map would ship in the app`, `${d}/deep/er/b.css.map: a source map would ship in the app`]);
  });
});
