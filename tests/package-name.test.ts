// The npm package is `@bugsee/capacitor` (issue 224). What the Capacitor CLI derives from a scoped name decides the native module names, so the
// derivation (checked with real `npx cap sync` runs, Capacitor 6.2.4 and 8.7.1; see README, "Install") is pinned here against the files that must agree with it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const text = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const pkg = JSON.parse(text('packages/plugin/package.json')) as { name: string; bin: Record<string, string> };

// The two derivations of the Capacitor CLI: `getGradlePackageName` (not exported by the CLI, so copied) and `fixName` (compared with the installed CLI below).
const gradleProject = (name: string): string => name.replace('@', '').replace('/', '-');
const nativeName = (name: string): string => {
  const n = name.replace(/\//g, '_').replace(/-/g, '_').replace(/@/g, '').replace(/_\w/g, (m) => m[1]!.toUpperCase());
  return n.charAt(0).toUpperCase() + n.slice(1);
};

describe('the scoped package name', () => {
  it('is @bugsee/capacitor, and the CLI binary keeps its name', () => {
    expect(pkg.name).toBe('@bugsee/capacitor');
    expect(Object.keys(pkg.bin)).toEqual(['bugsee-capacitor']);
  });
  // Skipped only without the Playground's dependencies (CI installs them); with the CLI present, a moved or changed file fails the check.
  const hasCli = existsSync(join(root, 'examples/playground/node_modules/@capacitor/cli/package.json'));
  const cliGradle = join(root, 'examples/playground/node_modules/@capacitor/cli/dist/android/update.js');
  it('derives the native names the plugin files declare (podspec, Swift package and product, Gradle project)', () => {
    expect(nativeName(pkg.name)).toBe('BugseeCapacitor');
    expect(text('packages/plugin/BugseeCapacitor.podspec')).toContain(`s.name = '${nativeName(pkg.name)}'`);
    const swift = text('packages/plugin/Package.swift');
    expect(swift).toContain(`name: "${nativeName(pkg.name)}",\n    platforms`);
    expect(swift).toContain(`.library(name: "${nativeName(pkg.name)}"`);
    expect(gradleProject(pkg.name)).toBe('bugsee-capacitor');
    expect(text('README.md')).toContain(`the Gradle project is \`:${gradleProject(pkg.name)}\``);
  });
  // The Playground's dependencies hold the Capacitor CLI the app is synced with (CI installs them before the suite runs).
  const cli = join(root, 'examples/playground/node_modules/@capacitor/cli/dist/plugin.js');
  it.skipIf(!hasCli)('the Gradle project name is derived by the installed Capacitor CLI as the test assumes', () => {
    expect(readFileSync(cliGradle, 'utf8')).toContain("return id.replace('@', '').replace('/', '-');");
  });
  it.skipIf(!hasCli)('agrees with the installed Capacitor CLI on the native name', () => {
    const { fixName } = createRequire(import.meta.url)(cli) as { fixName: (name: string) => string };
    expect(fixName(pkg.name)).toBe(nativeName(pkg.name));
    expect(fixName(pkg.name)).toBe('BugseeCapacitor');
  });
  it('is the name the Playground depends on and resolves, and what the README tells users to install and import', () => {
    const app = JSON.parse(text('examples/playground/package.json')) as { dependencies: Record<string, string> };
    expect(app.dependencies[pkg.name]).toBe('file:../../packages/plugin');
    expect(text('examples/playground/tsconfig.json')).toContain(`"${pkg.name}"`);
    expect(text('examples/playground/vite.config.ts')).toContain(`'${pkg.name}'`);
    const readme = text('README.md');
    expect(readme).toContain(`npm install ${pkg.name}`);
    expect(readme).toContain(`import { Bugsee } from '${pkg.name}'`);
    expect(readme).toContain(`npm view ${pkg.name}`);
  });
  it('is not spelled without the scope anywhere a module or a node_modules path is named', () => {
    const files = execFileSync('git', ['ls-files', '--', '*.ts', '*.tsx', '*.mjs', '*.md', '*.sh', '*.yml', '*.json', '*.gradle', '*.swift', '*.podspec', '*.js', '*.html', '*.xml', '*.kts'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter((f) => f !== '' && !f.endsWith('package-lock.json'));
    // A module specifier in either quote style (import, require, alias and paths keys, a dependency key), a node_modules path, an npm command.
    const stale = new RegExp([
      String.raw`(?:from |import\(|require\(|require\.resolve\(|import |mock\()\s*['"]bugsee-capacitor`, // module specifiers, either quote style
      String.raw`find: \/\^bugsee-capacitor`, // a vitest alias regex
      String.raw`['"]bugsee-capacitor(?:\/testing)?['"]\s*:\s*(?:\[|['"](?:file:|workspace:|latest|\*|[\^~]?\d)|fileURLToPath)`, // a paths key, a dependency, an alias key
      String.raw`includePlugins['"]?\s*:\s*\[[^\]]*['"]bugsee-capacitor['"]`, // a Capacitor config plugin list
      String.raw`node_modules\/bugsee-capacitor`,
      String.raw`['"]node_modules['"],\s*['"]bugsee-capacitor['"]`, // a path joined in segments
      String.raw`(?:npm (?:install|i|view)|yarn add|pnpm add) bugsee-capacitor`,
    ].join('|'));
    const hits = files.filter((f) => f !== 'tests/package-name.test.ts' && stale.test(readFileSync(join(root, f), 'utf8')));
    expect(hits).toEqual([]);
    // The documented command is `npx @bugsee/capacitor setup`; the README alone mentions the binary form, once, to say what it is.
    const docs = files.filter((f) => (/\.md$/.test(f) && f !== 'README.md') || /^packages\/plugin\/(?:bin|setup)\//.test(f));
    expect(docs.filter((f) => /npx bugsee-capacitor/.test(readFileSync(join(root, f), 'utf8')))).toEqual([]);
    expect((text('README.md').match(/npx bugsee-capacitor/g) ?? []).length).toBe(1);
  });
});
