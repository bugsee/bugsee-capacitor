import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { checkSingleCore, coreRoots, singleCorePlugin } from './single-core.mjs';

const A = '/w/app/node_modules/@capacitor/core/dist/index.js';
const B = '/w/node_modules/@capacitor/core/dist/index.js';

describe('coreRoots', () => {
  it('groups modules by the package directory of @capacitor/core', () => {
    expect(coreRoots([A, '/w/app/node_modules/@capacitor/core/dist/x.js', '/w/app/src/main.ts'])).toEqual(['/w/app/node_modules/@capacitor/core']);
    expect(coreRoots([B, A])).toEqual(['/w/app/node_modules/@capacitor/core', '/w/node_modules/@capacitor/core']);
  });
  it('ignores other @capacitor packages and look-alikes, and strips queries and virtual markers', () => {
    expect(coreRoots(['/w/node_modules/@capacitor/preferences/dist/a.js', '/w/node_modules/@capacitor/core-extra/a.js', '/w/node_modules/core/a.js'])).toEqual([]);
    expect(coreRoots([`\0${A}?commonjs-proxy`])).toEqual(['/w/app/node_modules/@capacitor/core']);
  });
  it('handles Windows separators and a core nested inside another package', () => {
    expect(coreRoots(['C:\\w\\node_modules\\@capacitor\\core\\dist\\index.js'])).toEqual(['C:\\w\\node_modules\\@capacitor\\core']);
    expect(coreRoots(['/w/node_modules/x/node_modules/@capacitor/core/dist/index.js'])).toEqual(['/w/node_modules/x/node_modules/@capacitor/core']);
  });
});

describe('checkSingleCore', () => {
  it('accepts exactly one copy, however many modules it has', () => {
    expect(checkSingleCore([A, '/w/app/node_modules/@capacitor/core/dist/y.js'])).toEqual([]);
  });
  it('rejects two copies and names both', () => {
    expect(checkSingleCore([A, B]).join()).toMatch(/2 copies of @capacitor\/core.*app.*\/w\/node_modules/);
  });
  it('rejects a bundle without a core, which would mean the check no longer sees it', () => {
    expect(checkSingleCore(['/w/app/src/main.ts']).join()).toMatch(/no @capacitor\/core/);
  });
});

describe('singleCorePlugin in a real build', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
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
});
