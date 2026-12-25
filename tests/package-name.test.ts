// The npm package is `@bugsee/capacitor` (issue 224). What the Capacitor CLI derives from a scoped name decides the native module names, so the
// derivation (checked with real `npx cap sync` runs, Capacitor 6.2.4 and 8.7.1; see README, "Install") is pinned here against the files that must agree with it.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const text = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const pkg = JSON.parse(text('packages/plugin/package.json')) as { name: string; bin: Record<string, string> };

// The two derivations of the Capacitor CLI (@capacitor/cli `getGradlePackageName` and `fixName`).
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
  it('derives the native names the plugin files declare (podspec, Swift package and product, Gradle project)', () => {
    expect(nativeName(pkg.name)).toBe('BugseeCapacitor');
    expect(text('packages/plugin/BugseeCapacitor.podspec')).toContain(`s.name = '${nativeName(pkg.name)}'`);
    const swift = text('packages/plugin/Package.swift');
    expect(swift).toContain(`name: "${nativeName(pkg.name)}",\n    platforms`);
    expect(swift).toContain(`.library(name: "${nativeName(pkg.name)}"`);
    // The playground's Android integration check reads the dependency listing by this project name.
    expect(gradleProject(pkg.name)).toBe('bugsee-capacitor');
    expect(text('examples/playground/scripts/check-android-integration.test.ts')).toContain(`project :${gradleProject(pkg.name)}`);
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
    const files = execFileSync('git', ['ls-files', '--', '*.ts', '*.tsx', '*.mjs', '*.md', '*.sh', '*.yml', '*.json'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter((f) => f !== '' && !f.endsWith('package-lock.json'));
    const stale = /from '(?:bugsee-capacitor)(?:\/[a-z]+)?'|node_modules\/bugsee-capacitor|npm (?:install|view) bugsee-capacitor|import\('bugsee-capacitor/;
    const hits = files.filter((f) => f !== 'tests/package-name.test.ts' && stale.test(readFileSync(join(root, f), 'utf8')));
    expect(hits).toEqual([]);
  });
});
