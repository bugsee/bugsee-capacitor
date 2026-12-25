// The web bundle must carry exactly one @capacitor/core. Two cores mean two `Capacitor` globals and two `registerPlugin` functions, so a plugin
// proxy could be created against a different core than the app's (#155). The Playground bundles the plugin from the workspace source, whose own
// `@capacitor/core` (a development dependency of the workspace) is not the app's copy: vite.config.ts dedupes it, and this plugin fails the build if a
// second copy ever gets in again (a new dependency that bundles its own, a changed resolution).
//
// A copy is identified by the package that owns a module (the nearest package.json that has a name), not by its place in a node_modules folder,
// so a core linked from elsewhere (`npm link`, a workspace link, whose real path Vite uses) counts as well.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const NAME = '@capacitor/core';

/** The directory of the nearest package.json with a name at or above `dir` (null when there is none), memoised per directory in `cache`. */
function ownerDir(dir, cache) {
  const seen = [];
  let found = null;
  for (let d = dir; ; d = dirname(d)) {
    if (cache.has(d)) {
      found = cache.get(d);
      break;
    }
    seen.push(d);
    const manifest = join(d, 'package.json');
    if (existsSync(manifest)) {
      try {
        if (typeof JSON.parse(readFileSync(manifest, 'utf8'))?.name === 'string') {
          found = d;
          break;
        }
      } catch {
        // an unreadable manifest names no package: look further up
      }
    }
    if (dirname(d) === d) break;
  }
  for (const d of seen) cache.set(d, found);
  return found;
}

/** The distinct package directories of @capacitor/core among the module ids (sorted). Query strings and virtual-module markers are ignored. */
export function coreRoots(ids) {
  const cache = new Map();
  const roots = new Set();
  for (const id of ids) {
    if (id.startsWith('\0')) continue;
    const dir = ownerDir(dirname(id.replace(/\?.*$/, '')), cache);
    if (dir === null) continue;
    try {
      if (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name === NAME) roots.add(dir);
    } catch {
      // not readable after all: not a core
    }
  }
  return [...roots].sort();
}

/** Problems with the set of bundled modules: empty when exactly one @capacitor/core is in it. */
export function checkSingleCore(ids) {
  const roots = coreRoots(ids);
  if (roots.length === 0) return ['no @capacitor/core is bundled (the app registers its plugins through it)'];
  if (roots.length > 1) return [`${roots.length} copies of @capacitor/core are bundled: ${roots.join(', ')}`];
  return [];
}

/** A Rollup/Vite plugin that fails the build when the bundle does not contain exactly one @capacitor/core. */
export function singleCorePlugin() {
  return {
    name: 'bugsee-single-capacitor-core',
    generateBundle(_options, bundle) {
      const ids = Object.values(bundle).flatMap((chunk) => (chunk.type === 'chunk' ? Object.keys(chunk.modules) : []));
      const problems = checkSingleCore(ids);
      if (problems.length > 0) this.error(problems.join('\n'));
    },
  };
}
