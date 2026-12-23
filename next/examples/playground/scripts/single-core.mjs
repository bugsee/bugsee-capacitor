// The web bundle must carry exactly one @capacitor/core. Two cores mean two `Capacitor` globals and two `registerPlugin` functions, so a plugin
// proxy could be created against a different core than the app's (#155). The Playground bundles the plugin from the workspace source, whose own
// `@capacitor/core` (a development dependency of the workspace) is not the app's copy: vite.config.ts dedupes it, and this plugin fails the build if a
// second copy ever gets in again (a new dependency that bundles its own, a changed resolution).

const CORE = /^(.*[\\/]node_modules[\\/]@capacitor[\\/]core)[\\/]/;

/** The distinct package directories of @capacitor/core among the module ids (sorted). Query strings and virtual-module markers are ignored. */
export function coreRoots(ids) {
  const roots = new Set();
  for (const id of ids) {
    const m = CORE.exec(id.replace(/^\0/, '').replace(/\?.*$/, ''));
    if (m?.[1] !== undefined) roots.add(m[1]);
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
