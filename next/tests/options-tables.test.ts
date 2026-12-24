// The committed option tables (options.json, enums.json, data.ts, launch-options.ts, GeneratedOptions.java, GeneratedOptions.swift) are exactly what the generator produces from the
// committed copies of the published option manifests, and those copies are the versions versions.json pins. Offline: nothing is fetched.
import { beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { optionsData } from '../packages/plugin/src/privacy/generated/data';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
// @ts-expect-error plain ES module without declarations
import { FIXTURES, NEXT, generate, loadManifest } from '../tools/options/generate.mjs';

const pins = JSON.parse(readFileSync(join(resolve(__dirname, '..'), 'versions.json'), 'utf8')) as {
  android: { sdk: string };
  ios: { sdk: string };
};

const real = (p: 'android' | 'ios'): Record<string, unknown> => JSON.parse(readFileSync(join(FIXTURES as string, p, `${pins[p].sdk}.json`), 'utf8')) as Record<string, unknown>;

describe('option tables are generated from the published manifests', () => {
  // Generated in a hook, not in the describe body: a bad fixture then fails these tests, not the collection of the whole file.
  let fresh: Record<string, string> = {};
  beforeAll(() => {
    fresh = generate() as Record<string, string>;
  });
  it('generates the six tables', () => expect(Object.keys(fresh)).toHaveLength(6));
  it('each committed table equals a fresh generation (run node tools/options/generate.mjs)', () => {
    for (const [path, text] of Object.entries(fresh)) {
      expect(readFileSync(path, 'utf8') === text, relative(NEXT as string, path)).toBe(true);
    }
  });
});

describe('manifest fixtures', () => {
  it('are exactly the versions pinned in versions.json, one per platform', () => {
    expect(readdirSync(join(FIXTURES as string, 'android'))).toEqual([`${pins.android.sdk}.json`]);
    expect(readdirSync(join(FIXTURES as string, 'ios'))).toEqual([`${pins.ios.sdk}.json`]);
  });
  it('carry the pinned SDK version and platform', () => {
    expect(loadManifest('android', pins.android.sdk)).toMatchObject({ sdk: 'android', sdkVersion: pins.android.sdk });
    expect(loadManifest('ios', pins.ios.sdk)).toMatchObject({ sdk: 'ios', sdkVersion: pins.ios.sdk });
  });
  it('match the SHA-256 recorded in checksums.json, which lists nothing else', () => {
    const sums = JSON.parse(readFileSync(join(FIXTURES as string, 'checksums.json'), 'utf8')) as Record<string, string>;
    expect(Object.keys(sums).sort()).toEqual([`android/${pins.android.sdk}.json`, `ios/${pins.ios.sdk}.json`]);
    for (const [rel, sum] of Object.entries(sums)) {
      expect(createHash('sha256').update(readFileSync(join(FIXTURES as string, rel))).digest('hex'), rel).toBe(sum);
    }
  });
  it('the tables record the pinned versions', () => {
    const o = JSON.parse(readFileSync(join(NEXT as string, 'packages/plugin/src/privacy/generated/options.json'), 'utf8')) as {
      sdkVersions: unknown;
    };
    expect(o.sdkVersions).toEqual({ android: pins.android.sdk, ios: pins.ios.sdk });
  });
});

describe('the generator refuses what it cannot vouch for', () => {
  it('a manifest that is not committed for the version fails', () => {
    expect(() => loadManifest('android', '0.0.0')).toThrow(/no committed manifest fixture/);
  });
  const constants = JSON.parse(readFileSync(join(NEXT as string, 'tools/options/enum-constants.json'), 'utf8')) as Record<string, unknown>;
  it('a missing or malformed section of enum-constants.json is an `option tables:` error, not a TypeError', () => {
    for (const bad of [{}, { ios: constants.ios }, { android: constants.android }, { ...constants, android: null }, { ...constants, ios: [] }, [], { ...constants, android: {} }]) {
      let thrown: unknown;
      try {
        generate({}, bad);
      } catch (e) {
        thrown = e;
      }
      expect(thrown, JSON.stringify(bad)).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(TypeError);
      expect((thrown as Error).message).toMatch(/^option tables: /);
    }
  });
  it('a key of enum-constants.json with the wrong type is an `option tables:` error too', () => {
    const android = constants.android as Record<string, unknown>;
    const ios = constants.ios as Record<string, unknown>;
    const bad = [
      { ...constants, android: { ...android, omitEnums: null } },
      { ...constants, android: { ...android, allowListExcludesModules: 'bugsee-android' } },
      { ...constants, android: { ...android, allowListExcludesModules: [1] } },
      { ...constants, ios: { ...ios, extraEnumTables: null } },
      { ...constants, ios: { ...ios, constantPrefix: null } },
      { ...constants, ios: { ...ios, extraEnumValues: [] } },
    ];
    const table = Object.keys(android.extraEnumTables as object)[0]!;
    bad.push(
      { ...constants, android: { ...android, extraEnumTables: { ...(android.extraEnumTables as object), [table]: null } } },
      { ...constants, android: { ...android, extraEnumTables: { ...(android.extraEnumTables as object), [table]: 5 } } },
      { ...constants, android: { ...android, extraEnumTables: { ...(android.extraEnumTables as object), [table]: { A: null } } } },
      { ...constants, ios: { ...ios, extraEnumTables: { X: null } } },
      { ...constants, ios: { ...ios, extraEnumValues: { X: null } } },
      { ...constants, ios: { ...ios, constantPrefix: { X: 5 } } },
    );
    for (const b of bad) expect(() => generate({}, b), JSON.stringify(b).slice(0, 80)).toThrow(/^option tables: enum-constants\.json: /);
  });
  it('a downloaded manifest is checked by the full rules without being committed', () => {
    const ok = { android: Buffer.from(JSON.stringify(real('android'))), ios: Buffer.from(JSON.stringify(real('ios'))) };
    expect(Object.keys(generate(ok) as object)).toHaveLength(6);
    const android = real('android') as { options: Array<Record<string, unknown>> };
    const dup = { ...ok, android: Buffer.from(JSON.stringify({ ...android, options: [...android.options, android.options[0]] })) };
    expect(() => generate(dup)).toThrow(/duplicate key/);
    const typo = { ...ok, android: Buffer.from(JSON.stringify({ ...android, options: [{ ...android.options[0], tyep: 1 }, ...android.options.slice(1)] })) };
    expect(() => generate(typo)).toThrow(/unrecognised field/);
    for (const entry of [null, [], 'key', 7]) {
      const bad = { ...ok, android: Buffer.from(JSON.stringify({ ...android, options: [...android.options, entry] })) };
      expect(() => generate(bad), JSON.stringify(entry)).toThrow(/^option tables: .*an options entry is not an object/);
    }
    expect(() => generate({ ...ok, ios: Buffer.from('not json') })).toThrow(/not valid JSON/);
    expect(() => generate({ ...ok, ios: Buffer.from('null') })).toThrow(/not a JSON object/);
  });
});

describe('refresh-fixtures.mjs', () => {
  const run = (base: string, args: string[] = []): Promise<{ code: number | null; ms: number; out: string }> =>
    new Promise((done) => {
      const t0 = Date.now();
      execFile(process.execPath, [join(NEXT as string, 'tools/options/refresh-fixtures.mjs'), ...args], { env: { ...process.env, BUGSEE_OPTIONS_MANIFEST_BASE: base } }, (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, ms: Date.now() - t0, out: `${stdout}${stderr}` }),
      );
    });
  const serve = async (answer: (url: string) => { status: number; body: string }): Promise<{ base: string; close: () => void }> => {
    const server = createServer((req, res) => {
      const a = answer(req.url ?? '');
      res.statusCode = a.status;
      res.end(a.body);
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const { port } = server.address() as { port: number };
    return { base: `http://127.0.0.1:${port}`, close: () => server.close() };
  };
  const snapshot = (): string => [...readdirSync(join(FIXTURES as string, 'android')), ...readdirSync(join(FIXTURES as string, 'ios'))].join() + readFileSync(join(FIXTURES as string, 'checksums.json'), 'utf8');
  const bytesOf = (): string => [`android/${pins.android.sdk}.json`, `ios/${pins.ios.sdk}.json`].map((r) => readFileSync(join(FIXTURES as string, r), 'utf8')).join('\u0000');

  /** Serves exactly the committed copy for the pinned version of each platform and 404 for any other path; counts the requests. */
  const published = (log: string[] = []): ((u: string) => { status: number; body: string }) => (u) => {
    log.push(u);
    for (const platform of ['android', 'ios'] as const) {
      if (u === `/${platform}/${pins[platform].sdk}.json`) return { status: 200, body: readFileSync(join(FIXTURES as string, platform, `${pins[platform].sdk}.json`), 'utf8') };
    }
    return { status: 404, body: '' };
  };

  it('--check passes, and writes nothing, when the published manifests are the committed bytes', async () => {
    const before = [snapshot(), bytesOf()];
    const asked: string[] = [];
    const s = await serve(published(asked));
    try {
      const r = await run(s.base, ['--check']);
      expect(r.out).toMatch(/android .*matches/);
      expect(r.out).toMatch(/ios .*matches/);
      expect(r.code).toBe(0);
      expect(asked.sort()).toEqual([`/android/${pins.android.sdk}.json`, `/ios/${pins.ios.sdk}.json`]);
    } finally {
      s.close();
    }
    expect([snapshot(), bytesOf()]).toEqual(before);
  }, 30_000);

  for (const platform of ['android', 'ios'] as const) {
    it(`--check fails with exit 1, and writes nothing, when the published ${platform} manifest differs by one byte`, async () => {
      const before = [snapshot(), bytesOf()];
      const ok = published();
      const s = await serve((u) => (u.startsWith(`/${platform}/`) ? { status: 200, body: `${ok(u).body} ` } : ok(u)));
      try {
        const r = await run(s.base, ['--check']);
        expect(r.code).toBe(1);
        expect(r.out).toMatch(new RegExp(`${platform} .*DIFFERS`));
        expect(r.out).not.toMatch(new RegExp(`${platform === 'ios' ? 'android' : 'ios'} .*DIFFERS`));
      } finally {
        s.close();
      }
      expect([snapshot(), bytesOf()]).toEqual(before);
    }, 30_000);
  }

  it('--check names both platforms when both differ', async () => {
    const ok = published();
    const s = await serve((u) => ({ status: 200, body: `${ok(u).body} ` }));
    try {
      const r = await run(s.base, ['--check']);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/android .*DIFFERS/);
      expect(r.out).toMatch(/ios .*DIFFERS/);
    } finally {
      s.close();
    }
  }, 30_000);

  it('--check compares bytes only: a malformed published manifest is reported as DIFFERS, not as a generator error', async () => {
    const ok = published();
    const s = await serve((u) => (u.startsWith('/ios/') ? { status: 200, body: '{"manifestVersion": 99}' } : ok(u)));
    try {
      const r = await run(s.base, ['--check']);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/ios .*DIFFERS/);
      expect(r.out).not.toMatch(/at .*\.mjs:\d+/); // one line, not a stack trace
    } finally {
      s.close();
    }
  }, 30_000);

  it('--check fails with exit 1 when a pinned manifest is not published (no waiting on a 404, no stack trace)', async () => {
    const before = [snapshot(), bytesOf()];
    const s = await serve(() => ({ status: 404, body: '' }));
    try {
      const r = await run(s.base, ['--check']);
      expect(r.code).toBe(1);
      expect(r.out.match(/HTTP 404/g)).toHaveLength(2); // both platforms are reported
      expect(r.out).toMatch(/\/android\//);
      expect(r.out).toMatch(/\/ios\//);
      expect(r.out).not.toMatch(/at .*\.mjs:\d+/);
      expect(r.ms).toBeLessThan(8000);
    } finally {
      s.close();
    }
    expect([snapshot(), bytesOf()]).toEqual(before);
  }, 30_000);

  it('an unknown argument is refused before anything is fetched, and --help prints the usage', async () => {
    const asked: string[] = [];
    const s = await serve(published(asked));
    try {
      const r = await run(s.base, ['--chek']);
      expect(r.code).toBe(2);
      expect(r.out).toMatch(/unknown argument --chek/);
      for (const flag of ['--help', '-h']) {
        const h = await run(s.base, [flag]);
        expect(h.code, flag).toBe(0);
        expect(h.out, flag).toMatch(/usage: node tools\/options\/refresh-fixtures\.mjs \[--check\]/);
      }
      expect(asked).toEqual([]);
    } finally {
      s.close();
    }
  }, 30_000);

  it('leaves the committed fixtures alone when a download breaks the generator rules', async () => {
    const before = [snapshot(), bytesOf()];
    const bad = JSON.stringify({ ...real('ios'), options: [{ key: 'com.bugsee.option.x.y', type: 'bogus', default: 1, module: 'm', hidden: false }] });
    const s = await serve((u) => ({ status: 200, body: u.startsWith('/ios/') ? bad : JSON.stringify(real('android')) }));
    try {
      const r = await run(s.base);
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/option tables: .*bad option/);
    } finally {
      s.close();
    }
    expect([snapshot(), bytesOf()]).toEqual(before);
  }, 30_000);

  it('gives up at once on a 404 (no waiting) and leaves the fixtures alone', async () => {
    const before = [snapshot(), bytesOf()];
    const s = await serve(() => ({ status: 404, body: '' }));
    try {
      const r = await run(s.base);
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/HTTP 404/);
      expect(r.ms).toBeLessThan(8000); // retrying would take 2 + 4 + 6 s of waiting
    } finally {
      s.close();
    }
    expect([snapshot(), bytesOf()]).toEqual(before);
  }, 30_000);

  it('retries a server error with growing waits but does not wait after the last attempt (2 + 4 + 6 s, not 20 s)', async () => {
    const before = [snapshot(), bytesOf()];
    const s = await serve(() => ({ status: 500, body: '' }));
    try {
      const r = await run(s.base);
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/HTTP 500/);
      expect(r.ms).toBeGreaterThan(11_000);
      expect(r.ms).toBeLessThan(17_000);
    } finally {
      s.close();
    }
    expect([snapshot(), bytesOf()]).toEqual(before);
  }, 40_000);
});

describe('enum option names are unambiguous (A42 reads a number back to its first constant)', () => {
  it('no enum option has two constants with one value', () => {
    for (const platform of ['android', 'ios'] as const) {
      for (const o of optionsData[platform].options) {
        if (o.type !== 'enum' || !o.enum) continue;
        const values = Object.values(o.enum.values);
        expect(new Set(values).size, `${platform} ${o.key}`).toBe(values.length);
      }
    }
  });
});

describe('the fetched-against-vendored check is a blocking check (issue 190)', () => {
  const root = resolve(NEXT as string, '..');
  const workflow = readFileSync(join(root, '.github/workflows/options-manifests.yml'), 'utf8');
  const on = /^on:\n((?: {2}.*\n|#.*\n|\n)+)/m.exec(workflow)?.[1] ?? '';
  it('runs on every pull request without a path filter, in the merge queue, on push to main and as a reusable workflow, and has no schedule', () => {
    for (const trigger of ['pull_request', 'merge_group', 'workflow_call', 'workflow_dispatch']) expect(on, trigger).toMatch(new RegExp(`^ {2}${trigger}:`, 'm'));
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[main\]\n(?! {4}paths)/m);
    expect(on).not.toMatch(/schedule|cron|paths/);
    expect(workflow).not.toMatch(/^\s*- cron:/m);
  });
  it('runs the --check script, which fails the job on a failed download', () => {
    expect(workflow).toMatch(/^ {8}working-directory: next\n {8}run: node tools\/options\/refresh-fixtures\.mjs --check$/m);
    expect(workflow).not.toMatch(/continue-on-error|\|\| true/);
  });
  it('the release script runs the check before it changes or tags anything', () => {
    const release = readFileSync(join(root, 'scripts/release.sh'), 'utf8');
    const m = /^node "\$\(dirname "\$0"\)\/\.\.\/next\/tools\/options\/refresh-fixtures\.mjs" --check$/m.exec(release);
    expect(m, 'an uncommented check line').not.toBeNull();
    const check = m!.index;
    expect(check).toBeLessThan(release.indexOf('# 1. Update version.txt'));
    expect(release).toMatch(/set -euo pipefail/);
    expect(release).toMatch(/^if \[\[ -n "\$\(git status --porcelain --untracked-files=all -- ':\/next\/tools\/options\/fixtures' ':\/next\/versions\.json'\)" \]\]; then$/m);
    const unset = /^unset BUGSEE_OPTIONS_MANIFEST_BASE$/m.exec(release);
    expect(unset, 'an uncommented unset').not.toBeNull();
    expect(unset!.index).toBeLessThan(check);
  });
});
