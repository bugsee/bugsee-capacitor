import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

// The Run Script helper shipped in the package (#99): no token, no CLI and a failing upload are all non-events for the build.
const SCRIPT = resolve(__dirname, '../packages/plugin/scripts/bugsee-upload-dsyms.sh');
const SECRET = 'BGSAPT:11111111-2222-3333-4444-555555555555';
const PLACEHOLDER = '00000000-0000-4000-8000-000000000000';

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

function stub(path: string, exit = 0): void {
  mkdirSync(dirname(path), { recursive: true });
  // Records the argv, the token it received in the environment (a fake value, only in the test's temp folder) and where it ran from.
  writeFileSync(
    path,
    `#!/bin/sh\n{ echo "args: $*"; echo "token: $BUGSEE_APP_TOKEN"; echo "from: $0"; } >> "$STUB_LOG"\nexit ${exit}\n`,
  );
  chmodSync(path, 0o755);
}

interface Setup {
  /** The Xcode project folder (ios/App). */
  srcroot: string;
  /** A directory first on PATH (a fake `bugsee-cli` goes here when asked for). */
  bin: string;
  log: string;
  run: (env?: Record<string, string | undefined>) => { status: number | null; out: string; calls: string[] };
}

function setup(): Setup {
  const root = mkdtempSync(join(tmpdir(), 'dsym-'));
  roots.push(root);
  const srcroot = join(root, 'app', 'ios', 'App');
  const bin = join(root, 'bin');
  mkdirSync(srcroot, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const log = join(root, 'calls.log');
  const run: Setup['run'] = (env = {}) => {
    const merged: Record<string, string | undefined> = {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      SRCROOT: srcroot,
      DEBUG_INFORMATION_FORMAT: 'dwarf-with-dsym',
      BUGSEE_APP_TOKEN: SECRET,
      // The script adds the Homebrew directories to PATH by default; none here, so the machine's own node or bugsee-cli never takes part.
      BUGSEE_DSYM_EXTRA_PATH: '',
      STUB_LOG: log,
      ...env,
    };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    const r = spawnSync('/bin/sh', [SCRIPT], { env: merged as Record<string, string>, encoding: 'utf8', cwd: srcroot });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('from: ')) : [];
    return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
  };
  return { srcroot, bin, log, run };
}

// What Xcode sets as INSTALL_ROOT for the build phases of an archive.
const STAGING = '/dd/Build/Intermediates.noindex/ArchiveIntermediates/App/InstallationBuildProductsLocation';

describe('bugsee-upload-dsyms.sh', () => {
  it('never calls the CLI without a token (unset, empty, blank or the placeholder)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    for (const token of [undefined, '', '   ', '\n', PLACEHOLDER, ` ${PLACEHOLDER}\n`]) {
      const r = s.run({ BUGSEE_APP_TOKEN: token });
      expect(r.status, JSON.stringify(token)).toBe(0);
      expect(r.out).toContain('note: Bugsee: BUGSEE_APP_TOKEN is not set');
      expect(r.calls).toEqual([]);
    }
  });

  it('never calls the CLI when the build produces no dSYMs (Debug, or the format unset)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    for (const format of ['dwarf', 'dwarf-with-dsym-x', '', undefined]) {
      const r = s.run({ DEBUG_INFORMATION_FORMAT: format });
      expect(r.status, String(format)).toBe(0);
      expect(r.out).toContain('there are no dSYMs to upload');
      expect(r.calls).toEqual([]);
    }
  });

  it('calls bugsee-cli xcode upload-dsyms synchronously, with the failure reported in its exit status, and the token in the environment only', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const r = s.run({ BUGSEE_APP_TOKEN: `  ${SECRET}\n` });
    expect(r.status).toBe(0);
    const log = readFileSync(s.log, 'utf8');
    expect(log).toContain('args: xcode upload-dsyms --fail --no-background\n');
    expect(log).toContain(`token: ${SECRET}\n`); // trimmed
    expect(log.match(/^args: /gm)).toHaveLength(1);
    expect(r.out).not.toContain(SECRET);
    expect(r.out).not.toContain('warning:');
  });

  it('prefers the native binary of the @bugsee/cli devDependency, searching node_modules upwards from the project (hoisted installs)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    // node_modules two levels above ios/App is the usual place; one more level up is a monorepo root.
    const nm = join(s.srcroot, '..', '..', '..', 'node_modules');
    stub(join(nm, '@bugsee/cli-darwin-arm64/bin/bugsee-cli'));
    stub(join(nm, '.bin/bugsee-cli'));
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain('@bugsee/cli-darwin-arm64/bin/bugsee-cli');
    // x64 hosts get the other package.
    rmSync(join(nm, '@bugsee/cli-darwin-arm64'), { recursive: true });
    stub(join(nm, '@bugsee/cli-darwin-x64/bin/bugsee-cli'));
    rmSync(s.log);
    expect(s.run().calls[0]).toContain('@bugsee/cli-darwin-x64/bin/bugsee-cli');
  });

  it('applies the lookup order across folders: a native binary higher up beats a Node wrapper nearer the project', () => {
    const s = setup();
    stub(join(s.bin, 'node'));
    stub(join(s.srcroot, '..', '..', 'node_modules/.bin/bugsee-cli'));
    stub(join(s.srcroot, '..', '..', '..', 'node_modules/@bugsee/cli-darwin-arm64/bin/bugsee-cli'));
    const r = s.run();
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain('@bugsee/cli-darwin-arm64/bin/bugsee-cli');
  });

  it('uses node_modules/.bin/bugsee-cli when there is no native package and node is available, else a CLI on PATH', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const nm = join(s.srcroot, '..', '..', 'node_modules');
    stub(join(nm, '.bin/bugsee-cli'));
    stub(join(s.bin, 'node')); // only has to exist: the script checks `command -v node`
    const r = s.run();
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain('node_modules/.bin/bugsee-cli');
    // without node the Node wrapper is useless, and the CLI on PATH is used. The PATH holds only symlinks to the tools the script calls,
    // so a node in /usr/bin or /bin on the machine running the test cannot take part.
    rmSync(join(s.bin, 'node'));
    rmSync(s.log);
    const tools = join(dirname(s.bin), 'tools');
    mkdirSync(tools);
    for (const tool of ['dirname', 'tr', 'sed', 'shasum', 'cut']) {
      const found = ['/usr/bin', '/bin'].map((d) => join(d, tool)).find((f) => existsSync(f));
      if (!found) throw new Error(`${tool} not found`);
      symlinkSync(found, join(tools, tool));
    }
    expect(s.run({ PATH: `${s.bin}:${tools}` }).calls).toEqual([`from: ${join(s.bin, 'bugsee-cli')}`]);
  });

  it('adds the extra directories (Homebrew by default) to PATH for the node and CLI lookups', () => {
    const s = setup();
    const extra = join(dirname(s.bin), 'extra');
    stub(join(extra, 'bugsee-cli'));
    const r = s.run({ BUGSEE_DSYM_EXTRA_PATH: extra });
    expect(r.calls).toEqual([`from: ${join(extra, 'bugsee-cli')}`]);
    // and node found there makes the Node wrapper usable
    const t = setup();
    const nm = join(t.srcroot, '..', '..', 'node_modules');
    stub(join(nm, '.bin/bugsee-cli'));
    stub(join(dirname(t.bin), 'extra2', 'node'));
    expect(t.run({ BUGSEE_DSYM_EXTRA_PATH: join(dirname(t.bin), 'extra2') }).calls[0]).toContain('node_modules/.bin/bugsee-cli');
  });

  it('falls back to a bugsee-cli on PATH', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([`from: ${join(s.bin, 'bugsee-cli')}`]);
  });

  it('warns and succeeds when no CLI can be found, naming the fix and never the token', () => {
    const s = setup();
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain('warning: Bugsee: bugsee-cli was not found');
    expect(r.out).toContain('@bugsee/cli');
    expect(r.out).not.toContain(SECRET);
    expect(r.calls).toEqual([]);
  });

  it.each([1, 2, 11, 20, 31, 127])('succeeds with a warning when the CLI exits %i', (code) => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), code);
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain(`warning: Bugsee: the dSYM upload did not complete (bugsee-cli exit status ${code})`);
    expect(r.out).not.toContain(SECRET);
  });

  it('shows the CLI output with its error lines turned into warnings, so Xcode does not count a build error', () => {
    const s = setup();
    const cli = join(s.bin, 'bugsee-cli');
    writeFileSync(cli, '#!/bin/sh\necho "INFO uploading"\necho "error: upload failed: refused" >&2\necho "  error: indented" >&2\necho "x.swift:1: error: inline" >&2\necho "tracing error=kept" >&2\nexit 31\n');
    chmodSync(cli, 0o755);
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain('INFO uploading');
    expect(r.out).toContain('warning: upload failed: refused');
    expect(r.out).toContain('  warning: indented');
    expect(r.out).toContain('x.swift:1: warning: inline');
    expect(r.out).toContain('tracing error=kept');
    expect(r.out).not.toMatch(/(^|: |\s)error:/m);
    expect(r.out).toContain('exit status 31');
  });

  it('succeeds with a warning when the found CLI cannot be executed', () => {
    const s = setup();
    const broken = join(s.srcroot, '..', '..', 'node_modules/@bugsee/cli-darwin-arm64/bin/bugsee-cli');
    mkdirSync(dirname(broken), { recursive: true });
    writeFileSync(broken, '#!/nonexistent/interpreter\n');
    chmodSync(broken, 0o755);
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain('warning: Bugsee:');
  });

  it('works without SRCROOT, searching node_modules upwards from the current directory (no CLI on PATH, so only that search can succeed)', () => {
    const s = setup();
    stub(join(s.srcroot, '..', '..', 'node_modules/@bugsee/cli-darwin-arm64/bin/bugsee-cli'));
    const r = s.run({ SRCROOT: undefined });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain('@bugsee/cli-darwin-arm64/bin/bugsee-cli');
  });

  it('leaves an archive to the scheme post-action only when BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE is YES (#100)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const skipped = s.run({ ACTION: 'install', INSTALL_ROOT: STAGING, BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE: 'YES' });
    expect(skipped.status).toBe(0);
    expect(skipped.out).toContain('note: Bugsee: BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE is YES');
    expect(skipped.calls).toEqual([]);
    // Every other combination still uploads: another action (a plain build, Debug), the setting at NO or unset, or any other value.
    for (const env of [
      { ACTION: 'build', INSTALL_ROOT: STAGING, BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE: 'YES' },
      { ACTION: 'install', INSTALL_ROOT: STAGING, BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE: 'NO' },
      { ACTION: 'install', INSTALL_ROOT: STAGING, BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE: undefined },
      { ACTION: undefined, INSTALL_ROOT: STAGING, BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE: 'YES' },
      // `xcodebuild install` into a DSTROOT of your own is not an archive, and nothing else would upload its dSYMs.
      { ACTION: 'install', INSTALL_ROOT: '/tmp/dst', BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE: 'YES' },
      { ACTION: 'install', INSTALL_ROOT: undefined, BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE: 'YES' },
    ].map((env, i) => ({ env, calls: i + 1 }))) {
      const r = s.run(env.env);
      expect(r.status, JSON.stringify(env.env)).toBe(0);
      expect(r.calls, JSON.stringify(env.env)).toHaveLength(env.calls); // the stand-in's log grows by one call per run
    }
  });

  it('warns and succeeds when the shared CLI lookup file next to it is missing', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const alone = join(dirname(s.srcroot), 'alone');
    mkdirSync(alone, { recursive: true });
    copyFileSync(SCRIPT, join(alone, 'bugsee-upload-dsyms.sh'));
    const r = spawnSync('/bin/sh', [join(alone, 'bugsee-upload-dsyms.sh')], {
      env: { PATH: `${s.bin}:/usr/bin:/bin`, SRCROOT: s.srcroot, DEBUG_INFORMATION_FORMAT: 'dwarf-with-dsym', BUGSEE_APP_TOKEN: SECRET, STUB_LOG: s.log },
      encoding: 'utf8',
    });
    expect(r.status).toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain('warning: Bugsee:');
    expect(`${r.stdout}${r.stderr}`).toContain('bugsee-find-cli.sh was not found');
    expect(`${r.stdout}${r.stderr}`).toContain('must be copied together with that file');
    expect(existsSync(s.log)).toBe(false);
  });

  it('is shipped in the npm package (with the lookup file it sources) and is POSIX sh', () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../packages/plugin/package.json'), 'utf8')) as { files: string[] };
    expect(pkg.files).toContain('scripts/bugsee-upload-dsyms.sh');
    expect(pkg.files).toContain('scripts/bugsee-find-cli.sh');
    expect(readFileSync(SCRIPT, 'utf8').split('\n')[0]).toBe('#!/bin/sh');
    expect(spawnSync('/bin/sh', ['-n', SCRIPT]).status).toBe(0);
    expect(spawnSync('/bin/sh', ['-n', resolve(dirname(SCRIPT), 'bugsee-find-cli.sh')]).status).toBe(0);
  });
});

// A48: the helper keeps one Info.plist entry in step with the token: the first 16 hex characters of its SHA-256, never the token.
describe('bugsee-upload-dsyms.sh records the token fingerprint in the built Info.plist', () => {
  const fp = (token: string): string => createHash('sha256').update(token).digest('hex').slice(0, 16);

  /** A PlistBuddy stand-in that keeps the entry in a file next to the plist and logs each command it is given. */
  function fakePlistBuddy(dir: string, plistBuddyLog: string): string {
    const path = join(dir, 'PlistBuddy');
    writeFileSync(
      path,
      [
        '#!/bin/sh',
        'cmd="$2"; file="$3"',
        'echo "$cmd" >> "' + plistBuddyLog + '"',
        'state="$file.entry"',
        'case "$cmd" in',
        '  "Set :BugseeBuildTokenFingerprint "*) [ -f "$state" ] || exit 1; echo "${cmd#Set :BugseeBuildTokenFingerprint }" > "$state" ;;',
        '  "Add :BugseeBuildTokenFingerprint string "*) echo "${cmd#Add :BugseeBuildTokenFingerprint string }" > "$state" ;;',
        '  "Delete :BugseeBuildTokenFingerprint") [ -f "$state" ] || exit 1; [ -f "$state.nodelete" ] && exit 1; rm "$state" ;;',
        '  "Print :BugseeBuildTokenFingerprint") [ -f "$state" ] || exit 1; cat "$state" ;;',
        '  *) exit 1 ;;',
        'esac',
        '',
      ].join('\n'),
    );
    chmodSync(path, 0o755);
    return path;
  }

  function app(s: Setup) {
    const products = join(dirname(s.srcroot), 'products');
    mkdirSync(join(products, 'App.app'), { recursive: true });
    const plist = join(products, 'App.app', 'Info.plist');
    writeFileSync(plist, '');
    const pbLog = join(dirname(s.srcroot), 'pb.log');
    const pb = fakePlistBuddy(dirname(s.srcroot), pbLog);
    const env = { TARGET_BUILD_DIR: products, INFOPLIST_PATH: 'App.app/Info.plist', BUGSEE_PLISTBUDDY: pb };
    const entry = (): string | undefined => (existsSync(`${plist}.entry`) ? readFileSync(`${plist}.entry`, 'utf8').trim() : undefined);
    const commands = (): string[] => (existsSync(pbLog) ? readFileSync(pbLog, 'utf8').split('\n').filter(Boolean) : []);
    return { env, entry, commands, plist };
  }

  it('writes the fingerprint when there is a token and the build produces dSYMs, and neither prints the fingerprint nor the token', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const a = app(s);
    const r = s.run({ ...a.env });
    expect(r.status).toBe(0);
    expect(a.entry()).toBe(fp(SECRET));
    expect(a.commands()).toEqual([`Set :BugseeBuildTokenFingerprint ${fp(SECRET)}`, `Add :BugseeBuildTokenFingerprint string ${fp(SECRET)}`]);
    expect(r.out).toContain('note: Bugsee: recorded a fingerprint of BUGSEE_APP_TOKEN');
    expect(r.out).not.toContain(fp(SECRET));
    expect(r.out).not.toContain(SECRET);
    expect(a.commands().join('\n')).not.toContain(SECRET);
    // The upload still runs after it.
    expect(r.calls).toHaveLength(1);
  });

  it('replaces an earlier entry (Set) when the token changes, and trims the token like the upload does', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const a = app(s);
    s.run({ ...a.env });
    s.run({ ...a.env, BUGSEE_APP_TOKEN: `  ${SECRET}-2\n` });
    expect(a.entry()).toBe(fp(`${SECRET}-2`));
  });

  it('removes a stale entry when the token is gone, the build has no dSYMs, or the check is switched off', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const a = app(s);
    const cases: Array<Record<string, string | undefined>> = [
      { BUGSEE_APP_TOKEN: undefined },
      { BUGSEE_APP_TOKEN: '   ' },
      { BUGSEE_APP_TOKEN: PLACEHOLDER },
      { DEBUG_INFORMATION_FORMAT: 'dwarf' },
      { BUGSEE_NO_TOKEN_CHECK: '1' },
      { BUGSEE_NO_TOKEN_CHECK: '' },
    ];
    for (const change of cases) {
      s.run({ ...a.env });
      expect(a.entry()).toBe(fp(SECRET));
      const r = s.run({ ...a.env, ...change });
      expect(r.status, JSON.stringify(change)).toBe(0);
      expect(a.entry(), JSON.stringify(change)).toBeUndefined();
    }
  });

  it('warns when a stale entry cannot be removed, and says nothing when there was none', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const a = app(s);
    expect(s.run({ ...a.env, BUGSEE_APP_TOKEN: undefined }).out).not.toContain('could not remove');
    s.run({ ...a.env });
    expect(a.entry()).toBe(fp(SECRET));
    writeFileSync(`${a.plist}.entry.nodelete`, '');
    rmSync(s.log);
    const r = s.run({ ...a.env, BUGSEE_NO_TOKEN_CHECK: '1' });
    expect(r.status).toBe(0);
    expect(r.out).toContain('could not remove the token fingerprint left in');
    expect(a.entry()).toBe(fp(SECRET));
    expect(r.calls).toHaveLength(1); // the upload is not affected
  });

  it('records it before the archive skip and before a missing CLI, and never fails the build', () => {
    const s = setup();
    const a = app(s);
    const archived = s.run({ ...a.env, ACTION: 'install', INSTALL_ROOT: STAGING, BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE: 'YES' });
    expect(archived.status).toBe(0);
    expect(archived.out).toContain('BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE is YES');
    expect(a.entry()).toBe(fp(SECRET));
    const noCli = s.run({ ...a.env });
    expect(noCli.status).toBe(0);
    expect(noCli.out).toContain('bugsee-cli was not found');
    expect(a.entry()).toBe(fp(SECRET));
  });

  it('does nothing to a build that has no Info.plist path, and warns (without failing) when PlistBuddy is missing', () => {
    const s = setup();
    const a = app(s);
    expect(s.run({ TARGET_BUILD_DIR: undefined, INFOPLIST_PATH: undefined, BUGSEE_PLISTBUDDY: a.env.BUGSEE_PLISTBUDDY }).status).toBe(0);
    expect(s.run({ ...a.env, INFOPLIST_PATH: 'App.app/Missing.plist' }).status).toBe(0);
    expect(a.commands()).toEqual([]);
    const r = s.run({ ...a.env, BUGSEE_PLISTBUDDY: join(dirname(s.srcroot), 'no-such-tool') });
    expect(r.status).toBe(0);
    expect(r.out).toContain('PlistBuddy was not found, so the token fingerprint was not recorded');
    expect(s.run({ ...a.env, BUGSEE_PLISTBUDDY: join(dirname(s.srcroot), 'no-such-tool'), BUGSEE_APP_TOKEN: undefined }).out).not.toContain('PlistBuddy was not found');
  });

  it('warns and goes on when the entry cannot be written', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const a = app(s);
    const failing = join(dirname(s.srcroot), 'failing-plistbuddy');
    writeFileSync(failing, '#!/bin/sh\nexit 1\n');
    chmodSync(failing, 0o755);
    const r = s.run({ ...a.env, BUGSEE_PLISTBUDDY: failing });
    expect(r.status).toBe(0);
    expect(r.out).toContain('could not record the token fingerprint');
    expect(r.calls).toHaveLength(1);
  });

  it.skipIf(process.platform !== 'darwin')('works with the real PlistBuddy on an XML and a binary plist', () => {
    const s = setup();
    const products = join(dirname(s.srcroot), 'real');
    mkdirSync(join(products, 'App.app'), { recursive: true });
    const plist = join(products, 'App.app', 'Info.plist');
    writeFileSync(plist, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleName</key><string>App</string></dict></plist>');
    const env = { TARGET_BUILD_DIR: products, INFOPLIST_PATH: 'App.app/Info.plist' };
    const read = (): string =>
      spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :BugseeBuildTokenFingerprint', plist], { encoding: 'utf8' }).stdout.trim();
    for (const format of ['xml1', 'binary1']) {
      spawnSync('/usr/bin/plutil', ['-convert', format, plist]);
      expect(s.run({ ...env }).status).toBe(0);
      expect(read(), format).toBe(fp(SECRET));
      expect(s.run({ ...env, BUGSEE_APP_TOKEN: `${SECRET}-2` }).status).toBe(0);
      expect(read(), format).toBe(fp(`${SECRET}-2`));
      expect(s.run({ ...env, BUGSEE_APP_TOKEN: '' }).status).toBe(0);
      expect(read(), format).toBe('');
      const bundleName = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleName', plist], { encoding: 'utf8' }).stdout.trim();
      expect(bundleName).toBe('App');
      expect(readFileSync(plist).includes(SECRET)).toBe(false);
    }
  });
});
