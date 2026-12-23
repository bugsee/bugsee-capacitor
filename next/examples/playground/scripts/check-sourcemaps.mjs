#!/usr/bin/env node
// Source-map checks for a Capacitor web build (see next/docs/source-maps.md).
//   node scripts/check-sourcemaps.mjs stamped <dir>...   every .js under the directories carries a debug id and the registration stub,
//                                                         and each .map next to a bundle carries the same id
//   node scripts/check-sourcemaps.mjs no-maps <dir>...   no .map file under the directories (the web assets of a native project)
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const COMMENT = new RegExp(`^//# debugId=(${UUID})\\s*$`, 'm');

/** Files (paths) under `dir`, recursively, in name order. A directory symlink is not followed. */
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (entry.isFile()) out.push(p);
  }
  return out;
}

function listed(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`${dir} is not a directory`);
  return walk(dir);
}

/** Problems with the stamping of the bundles (`.js`, `.mjs`, `.cjs`) under `dir`. Empty when every bundle is stamped and at least one exists. */
export function checkStamped(dir) {
  const files = listed(dir);
  const bundles = files.filter((f) => /\.(m|c)?js$/.test(f));
  const problems = [];
  if (bundles.length === 0) problems.push(`${dir}: no JavaScript bundle`);
  for (const bundle of bundles) {
    const text = readFileSync(bundle, 'utf8');
    const id = COMMENT.exec(text)?.[1];
    if (id === undefined) problems.push(`${bundle}: no "//# debugId=" comment`);
    if (!text.includes('_bugseeDebugIds')) problems.push(`${bundle}: no _bugseeDebugIds registration`);
    if (id !== undefined && !text.includes(`"${id}"`)) problems.push(`${bundle}: the registration does not use the id of the comment`);
    const mapFile = `${bundle}.map`;
    if (id !== undefined && existsSync(mapFile)) {
      let map;
      try {
        map = JSON.parse(readFileSync(mapFile, 'utf8'));
      } catch {
        problems.push(`${mapFile}: not JSON`);
        continue;
      }
      // the bundler stamps `debugId` (the standard field), the command line tool writes `debug_id` too
      const mapId = map.debugId ?? map.debug_id;
      if (mapId !== id) problems.push(`${mapFile}: carries ${JSON.stringify(mapId)}, the bundle ${id}`);
    }
  }
  return problems;
}

/** Problems for every `.map` file under `dir` (a directory that does not exist has none: the platform may not be generated). */
export function checkNoMaps(dir) {
  if (!existsSync(dir)) return [];
  return listed(dir).filter((f) => f.endsWith('.map')).map((f) => `${f}: a source map would ship in the app`);
}

// compared by real path: Node resolves symlinks in import.meta.url but not in argv[1]
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [mode, ...dirs] = process.argv.slice(2);
  const check = mode === 'stamped' ? checkStamped : mode === 'no-maps' ? checkNoMaps : undefined;
  if (check === undefined || dirs.length === 0) {
    console.error('usage: check-sourcemaps.mjs stamped|no-maps <dir>...');
    process.exit(2);
  }
  const problems = dirs.flatMap((d) => check(d));
  for (const p of problems) console.error(p);
  if (problems.length > 0) process.exit(1);
  console.log(`${mode}: ok (${dirs.join(', ')})`);
}
