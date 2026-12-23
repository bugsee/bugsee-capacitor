import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { checkSingleCore, coreRoots, singleCorePlugin } from './single-core.mjs';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A temporary tree: `files` maps relative paths to text. Returns its root. */
function tree(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'single-core-')));
  dirs.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
const pkg = (name: string) => JSON.stringify({ name, version: '1.0.0' });

describe('coreRoots', () => {
  it('groups modules by the package directory of @capacitor/core', () => {
    const r = tree({
      'app/node_modules/@capacitor/core/package.json': pkg('@capacitor/core'),
      'app/node_modules/@capacitor/core/dist/index.js': '',
      'app/node_modules/@capacitor/core/dist/x.js': '',
      'node_modules/@capacitor/core/package.json': pkg('@capacitor/core'),
      'node_modules/@capacitor/core/dist/index.js': '',
      'app/src/main.ts': '',
      'app/package.json': pkg('app'),
    });
    const app = join(r, 'app/node_modules/@capacitor/core');
    const top = join(r, 'node_modules/@capacitor/core');
    expect(coreRoots([join(app, 'dist/index.js'), join(app, 'dist/x.js'), join(r, 'app/src/main.ts')])).toEqual([app]);
    expect(coreRoots([join(top, 'dist/index.js'), join(app, 'dist/index.js')])).toEqual([app, top].sort());
  });
  it('finds a core by its package name, wherever it sits (a linked copy resolves to its real path)', () => {
    const r = tree({ 'elsewhere/capacitor/core/package.json': pkg('@capacitor/core'), 'elsewhere/capacitor/core/dist/index.js': '', 'node_modules/@capacitor/core/package.json': pkg('@capacitor/core'), 'node_modules/@capacitor/core/index.js': '' });
    const linked = join(r, 'elsewhere/capacitor/core');
    expect(coreRoots([join(linked, 'dist/index.js')])).toEqual([linked]);
    expect(coreRoots([join(linked, 'dist/index.js'), join(r, 'node_modules/@capacitor/core/index.js')])).toHaveLength(2);
  });
  it('looks past a nested package.json without a name (a "type" marker in dist)', () => {
    const r = tree({ 'c/package.json': pkg('@capacitor/core'), 'c/dist/package.json': '{"type":"module"}', 'c/dist/index.js': '' });
    expect(coreRoots([join(r, 'c/dist/index.js')])).toEqual([join(r, 'c')]);
  });
  it('ignores other packages (also a look-alike name), unreadable manifests, ownerless files, queries and virtual modules', () => {
    const r = tree({
      'node_modules/@capacitor/preferences/package.json': pkg('@capacitor/preferences'),
      'node_modules/@capacitor/preferences/a.js': '',
      'node_modules/@capacitor/core-extra/package.json': pkg('@capacitor/core-extra'),
      'node_modules/@capacitor/core-extra/a.js': '',
      'broken/package.json': '{not json',
      'broken/a.js': '',
    });
    expect(coreRoots([join(r, 'node_modules/@capacitor/preferences/a.js'), join(r, 'node_modules/@capacitor/core-extra/a.js'), join(r, 'broken/a.js'), '/nonexistent-root-155/a.js', '\0vite/preload-helper'])).toEqual([]);
  });
  it('strips a query from the id', () => {
    const r = tree({ 'c/package.json': pkg('@capacitor/core'), 'c/a.js': '' });
    expect(coreRoots([`${join(r, 'c/a.js')}?commonjs-proxy`])).toEqual([join(r, 'c')]);
  });
});

describe('checkSingleCore', () => {
  const two = () => tree({ 'a/package.json': pkg('@capacitor/core'), 'a/i.js': '', 'a/j.js': '', 'b/package.json': pkg('@capacitor/core'), 'b/i.js': '', 'main/package.json': pkg('main'), 'main/m.js': '' });
  it('accepts exactly one copy, however many modules it has', () => {
    const r = two();
    expect(checkSingleCore([join(r, 'a/i.js'), join(r, 'a/j.js')])).toEqual([]);
  });
  it('rejects two copies and names both', () => {
    const r = two();
    const msg = checkSingleCore([join(r, 'a/i.js'), join(r, 'b/i.js')]).join();
    expect(msg).toMatch(/2 copies of @capacitor\/core/);
    expect(msg).toContain(join(r, 'a'));
    expect(msg).toContain(join(r, 'b'));
  });
  it('rejects a bundle without a core, which would mean the check no longer sees it', () => {
    const r = two();
    expect(checkSingleCore([join(r, 'main/m.js')]).join()).toMatch(/no @capacitor\/core/);
  });
});

describe('singleCorePlugin in a real build', () => {
  function project(extraCoreForLib: boolean): string {
    const root = mkdtempSync(join(tmpdir(), 'single-core-'));
    dirs.push(root);
    const put = (path: string, text: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    const core = (dir: string) => {
      put(`${dir}/node_modules/@capacitor/core/package.json`, '{"name":"@capacitor/core","version":"1.0.0","type":"module","main":"index.js"}');
      put(`${dir}/node_modules/@capacitor/core/index.js`, 'export const registerPlugin = (n) => n;\n');
    };
    core('app');
    put('app/main.js', "import { registerPlugin } from '@capacitor/core';\nimport { lib } from '../lib/lib.js';\nconsole.log(registerPlugin('a'), lib);\n");
    put('lib/lib.js', "import { registerPlugin } from '@capacitor/core';\nexport const lib = registerPlugin('b');\n");
    if (extraCoreForLib) core('lib');
    return root;
  }
  const run = (root: string, dedupe: boolean) =>
    build({
      root: join(root, 'app'),
      logLevel: 'silent',
      configFile: false,
      plugins: [singleCorePlugin()],
      resolve: dedupe ? { dedupe: ['@capacitor/core'] } : {},
      build: { write: false, lib: { entry: join(root, 'app/main.js'), formats: ['es'] } },
    });

  it('fails when a second core is resolved from next to the library', async () => {
    await expect(run(project(true), false)).rejects.toThrow(/2 copies of @capacitor\/core/);
  }, 30_000);
  it('passes with the same layout once resolve.dedupe is set', async () => {
    await expect(run(project(true), true)).resolves.toBeDefined();
  }, 30_000);
  it('sees a sole core that is linked from outside any node_modules folder', async () => {
    const root = project(false);
    mkdirSync(join(root, 'linked/core'), { recursive: true });
    writeFileSync(join(root, 'linked/core/package.json'), '{"name":"@capacitor/core","version":"1.0.0","type":"module"}');
    writeFileSync(join(root, 'linked/core/index.js'), 'export const registerPlugin = (n) => n;\n');
    await expect(
      build({
        root: join(root, 'app'),
        logLevel: 'silent',
        configFile: false,
        plugins: [singleCorePlugin()],
        resolve: { alias: { '@capacitor/core': join(root, 'linked/core/index.js') } },
        build: { write: false, lib: { entry: join(root, 'app/main.js'), formats: ['es'] } },
      }),
    ).resolves.toBeDefined();
  }, 30_000);
});
