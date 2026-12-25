import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// The scheme post-action helper shipped in the package (#100): no token, no CLI and a failing registration are all non-events for the archive.
const SCRIPT = resolve(__dirname, '../packages/plugin/scripts/bugsee-post-action.sh');
const SECRET = 'BGSAPT:11111111-2222-3333-4444-555555555555';

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

function stub(path: string, body = '', exit = 0): void {
  mkdirSync(dirname(path), { recursive: true });
  // Records the argv, the token it received in the environment (a fake value, only in the test's temp folder) and where it ran from.
  writeFileSync(path, `#!/bin/sh\n{ echo "args: $*"; echo "token: $BUGSEE_APP_TOKEN"; echo "from: $0"; } >> "$STUB_LOG"\n${body}\nexit ${exit}\n`);
  chmodSync(path, 0o755);
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'postaction-'));
  roots.push(root);
  const srcroot = join(root, 'app', 'ios', 'App');
  const bin = join(root, 'bin');
  const temp = join(root, 'proj-temp');
  for (const d of [srcroot, bin, temp]) mkdirSync(d, { recursive: true });
  const log = join(root, 'calls.log');
  const tmpDir = join(root, 'tmp');
  mkdirSync(tmpDir);
  // Records each `sleep` the script starts (its watchdog's included), then sleeps for real.
  writeFileSync(join(bin, 'sleep'), `#!/bin/sh\necho "sleep $*" >> "$STUB_LOG"\nexec /bin/sleep "$@"\n`, { mode: 0o755 });
  const run = (env: Record<string, string | undefined> = {}, script = SCRIPT, shell = '/bin/sh') => {
    const merged: Record<string, string | undefined> = {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      SRCROOT: srcroot,
      PROJECT_TEMP_DIR: temp,
      BUGSEE_APP_TOKEN: SECRET,
      // The helper adds the Homebrew directories to PATH by default; none here, so the machine's own node or bugsee-cli never takes part.
      BUGSEE_DSYM_EXTRA_PATH: '',
      STUB_LOG: log,
      TMPDIR: tmpDir,
      ...env,
    };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    const r = spawnSync(shell, [script], { env: merged as Record<string, string>, encoding: 'utf8', cwd: srcroot });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('from: ')) : [];
    const file = join(env.PROJECT_TEMP_DIR ?? temp, 'bugsee-post-action.log');
    return { status: r.status, out: `${r.stdout}${r.stderr}`, calls, file: existsSync(file) ? readFileSync(file, 'utf8') : null };
  };
  const leftovers = () => readdirSync(tmpDir);
  const sleeps = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('sleep ')) : []);
  return { srcroot, bin, temp, log, run, leftovers, sleeps };
}

describe('bugsee-post-action.sh', () => {
  it('is a no-op without a token (unset, empty or blank) and never calls the CLI', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    for (const token of [undefined, '', '   ', '\n']) {
      const r = s.run({ BUGSEE_APP_TOKEN: token });
      expect(r.status, JSON.stringify(token)).toBe(0);
      expect(r.out).toContain('note: Bugsee: BUGSEE_APP_TOKEN is not set');
      expect(r.calls).toEqual([]);
      expect(r.file).toContain('BUGSEE_APP_TOKEN is not set');
    }
  });

  it('calls bugsee-cli xcode post-action in the foreground with the token in the environment only', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const r = s.run({ BUGSEE_APP_TOKEN: `  ${SECRET}\n` });
    expect(r.status).toBe(0);
    const log = readFileSync(s.log, 'utf8');
    expect(log).toContain('args: xcode post-action --force-foreground\n');
    expect(log).toContain(`token: ${SECRET}\n`); // trimmed
    expect(log.match(/^args: /gm)).toHaveLength(1);
    expect(r.out).not.toContain(SECRET);
    expect(r.file).not.toContain(SECRET);
    expect(r.out).not.toContain('warning:');
  });

  it('writes what it prints to bugsee-post-action.log in PROJECT_TEMP_DIR, fresh for each run, and falls back to TMPDIR', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), 'echo "CLI says hello"');
    const first = s.run();
    expect(first.file).toContain('note: Bugsee: registering the build with');
    expect(first.file).toContain('CLI says hello');
    expect(first.file).toBe(first.out);
    // A later run without a token replaces the log instead of appending to the stale one.
    const second = s.run({ BUGSEE_APP_TOKEN: '' });
    expect(second.file).not.toContain('CLI says hello');
    const tmp = join(dirname(s.temp), 'tmpdir');
    mkdirSync(tmp);
    const third = s.run({ PROJECT_TEMP_DIR: undefined, TMPDIR: tmp });
    expect(readFileSync(join(tmp, 'bugsee-post-action.log'), 'utf8')).toContain('CLI says hello');
    expect(third.status).toBe(0);
  });

  it('still succeeds when the log folder is not writable', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const r = s.run({ PROJECT_TEMP_DIR: join(s.temp, 'missing', 'folder') });
    expect(r.status).toBe(0);
    expect(r.out).toContain('note: Bugsee: registering the build with');
    expect(r.calls).toHaveLength(1);
  });

  // macOS's /bin/sh is bash in POSIX mode; dash ends a script on a failed redirection of a special built-in such as `:`.
  it.skipIf(!existsSync('/bin/dash'))('still calls the CLI under dash when the log folder is not writable', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const r = s.run({ PROJECT_TEMP_DIR: join(s.temp, 'missing', 'folder') }, SCRIPT, '/bin/dash');
    expect(r.status).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.out).toContain('note: Bugsee: registering the build with');
  });

  it('finds the CLI like the dSYM phase does: the native binary of the devDependency searched upwards, then a CLI on PATH', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    stub(join(s.srcroot, '..', '..', 'node_modules', '@bugsee', 'cli-darwin-arm64', 'bin', 'bugsee-cli'));
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain('@bugsee/cli-darwin-arm64/bin/bugsee-cli');
  });

  it('warns and succeeds when no CLI can be found, naming the fix and never the token', () => {
    const s = setup();
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain('warning: Bugsee: bugsee-cli was not found');
    expect(r.out).toContain('@bugsee/cli');
    expect(r.out).not.toContain(SECRET);
    expect(r.file).toContain('bugsee-cli was not found');
  });

  it.each([1, 2, 20, 31, 40, 127])('succeeds with a warning when the CLI exits %i', (code) => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), '', code);
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain(`warning: Bugsee: the build registration did not complete (bugsee-cli exit status ${code})`);
    expect(r.out).not.toContain(SECRET);
  });

  it('warns when the CLI exits 0 but its summary says the build or the dSYMs were not sent', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), `echo '{"build_registered":false,"artifact_uploaded":false,"dsym_uploaded":false,"deps_collected":true}'`);
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain('warning: Bugsee: the build was not registered');
    expect(r.out).toContain('warning: Bugsee: the dSYMs were not uploaded');
    expect(r.file).toContain('the build was not registered');
  });

  it('adds no warning for a good summary, nor for a run the CLI gated out (no summary)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), `echo '{"build_registered":true,"artifact_uploaded":false,"dsym_uploaded":true,"deps_collected":true}'`);
    expect(s.run().out).not.toContain('warning:');
    stub(join(s.bin, 'bugsee-cli'), 'echo "INFO build-info upload could not locate the .xcarchive"');
    expect(s.run().out).not.toContain('warning:');
  });

  it('shows the CLI output with its error lines turned into warnings, so Xcode does not count a build error', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), 'echo "INFO registering"\necho "error: refused" >&2\necho "  error: indented" >&2\necho "x.swift:1: error: inline" >&2\necho "tracing error=kept" >&2', 31);
    const r = s.run();
    expect(r.status).toBe(0);
    expect(r.out).toContain('INFO registering');
    expect(r.out).toContain('warning: refused');
    expect(r.out).toContain('  warning: indented');
    expect(r.out).toContain('x.swift:1: warning: inline');
    expect(r.out).toContain('tracing error=kept');
    expect(r.out).not.toMatch(/(^|: |\s)error:/m);
    expect(r.file).toContain('warning: refused');
  });

  it('warns and succeeds when the shared CLI lookup file next to it is missing', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    const alone = join(dirname(s.srcroot), 'alone');
    mkdirSync(alone, { recursive: true });
    copyFileSync(SCRIPT, join(alone, 'bugsee-post-action.sh'));
    const r = s.run({}, join(alone, 'bugsee-post-action.sh'));
    expect(r.status).toBe(0);
    expect(r.out).toContain('bugsee-find-cli.sh was not found');
    expect(r.out).toContain('must be copied together with that file');
    expect(r.calls).toEqual([]);
  });

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const gone = (pid: number) => {
    for (let i = 0; i < 30 && alive(pid); i++) spawnSync('/bin/sleep', ['0.1']);
    return !alive(pid);
  };
  const shells = ['/bin/sh', ...(existsSync('/bin/dash') ? ['/bin/dash'] : [])];

  describe.each(shells)('the time limit under %s', (shell) => {
    it('stops a CLI that runs past BUGSEE_POST_ACTION_TIMEOUT, keeps its output and warns without failing the archive', () => {
      const s = setup();
      stub(join(s.bin, 'bugsee-cli'), 'echo "CLI started"\necho $$ > "$STUB_LOG.pid"\n/bin/sleep 30');
      const t0 = Date.now();
      const r = s.run({ BUGSEE_POST_ACTION_TIMEOUT: '1' }, SCRIPT, shell);
      expect(Date.now() - t0).toBeLessThan(15_000);
      expect(r.status).toBe(0);
      expect(r.out).toContain('CLI started');
      expect(r.out).toContain('warning: Bugsee: bugsee-cli did not finish within 1 seconds and was stopped');
      expect(r.out).toContain('BUGSEE_POST_ACTION_TIMEOUT');
      expect(r.out).not.toContain('did not complete (bugsee-cli exit status');
      expect(r.out).not.toContain(SECRET);
      expect(r.file).toContain('did not finish within 1 seconds');
      expect(gone(Number(readFileSync(`${s.log}.pid`, 'utf8')))).toBe(true);
      expect(s.leftovers()).toEqual([]);
    }, 30_000);

    it('also stops what the CLI started and what ignores the request (a wrapper around a process that ignores TERM)', () => {
      const s = setup();
      writeFileSync(join(s.bin, 'inner'), '#!/bin/sh\ntrap \'\' TERM\necho $$ > "$STUB_LOG.inner"\nwhile :; do /bin/sleep 1; done\n', { mode: 0o755 });
      stub(join(s.bin, 'bugsee-cli'), '"$(dirname "$0")/inner"');
      const t0 = Date.now();
      const r = s.run({ BUGSEE_POST_ACTION_TIMEOUT: '1' }, SCRIPT, shell);
      expect(Date.now() - t0).toBeLessThan(15_000);
      expect(r.status).toBe(0);
      expect(r.out).toContain('did not finish within 1 seconds and was stopped');
      expect(gone(Number(readFileSync(`${s.log}.inner`, 'utf8')))).toBe(true);
      expect(s.leftovers()).toEqual([]);
    }, 30_000);

    it('takes the CLI down with it when the script itself is stopped, leaving no temporary file', async () => {
      const s = setup();
      stub(join(s.bin, 'bugsee-cli'), 'echo $$ > "$STUB_LOG.pid"\n/bin/sleep 30');
      const child = spawn(shell, [SCRIPT], {
        env: { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.temp, SRCROOT: s.srcroot, PROJECT_TEMP_DIR: s.temp, TMPDIR: join(dirname(s.temp), 'tmp'), BUGSEE_APP_TOKEN: SECRET, BUGSEE_DSYM_EXTRA_PATH: '', STUB_LOG: s.log },
        stdio: 'ignore',
      });
      const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
      for (let i = 0; i < 100 && !existsSync(`${s.log}.pid`); i++) await new Promise((r) => setTimeout(r, 50));
      expect(existsSync(`${s.log}.pid`)).toBe(true);
      const cli = Number(readFileSync(`${s.log}.pid`, 'utf8'));
      child.kill('SIGTERM');
      expect(await exited).toBe(0);
      expect(gone(cli)).toBe(true);
      expect(s.leftovers()).toEqual([]);
    }, 30_000);

    it('has no watchdog with BUGSEE_POST_ACTION_TIMEOUT=0, the default of 900 seconds otherwise, and a value that is not a number falls back to it with a warning', () => {
      const s = setup();
      stub(join(s.bin, 'bugsee-cli'), '/bin/sleep 1'); // long enough for the watchdog to have started its sleep
      const none = s.run({ BUGSEE_POST_ACTION_TIMEOUT: '0' }, SCRIPT, shell);
      expect(none.status).toBe(0);
      expect(none.out).not.toContain('warning:');
      expect(s.sleeps()).toEqual([]);
      const dflt = s.run({}, SCRIPT, shell);
      expect(dflt.out).not.toContain('warning:');
      expect(s.sleeps()).toEqual(['sleep 900']);
      const bad = s.run({ BUGSEE_POST_ACTION_TIMEOUT: 'soon' }, SCRIPT, shell);
      expect(bad.status).toBe(0);
      expect(bad.out).toContain("warning: Bugsee: BUGSEE_POST_ACTION_TIMEOUT must be a number of seconds ('soon' is not); using 900.");
      expect(bad.out).not.toContain('was stopped');
      // A value with too many digits is clamped, not a failed comparison that silently drops the limit.
      const huge = s.run({ BUGSEE_POST_ACTION_TIMEOUT: '99999999999999999999' }, SCRIPT, shell);
      expect(huge.status).toBe(0);
      expect(huge.out).not.toContain('warning:');
      expect(s.sleeps().slice(-1)).toEqual(['sleep 999999']);
      expect(s.leftovers()).toEqual([]);
    }, 30_000);
  });

  it('does not hold the archive for a grandchild that outlives the CLI (no pipe is waiting for it)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), '/bin/sleep 6 &\necho done');
    const t0 = Date.now();
    const r = s.run();
    expect(Date.now() - t0).toBeLessThan(5_500);
    expect(r.status).toBe(0);
    expect(r.out).toContain('done');
    expect(r.out).not.toContain('was stopped');
  }, 30_000);

  it('writes the log where BUGSEE_POST_ACTION_LOG says', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), 'echo "CLI says hello"');
    const custom = join(dirname(s.temp), 'collected', 'registration.log');
    mkdirSync(dirname(custom));
    const r = s.run({ BUGSEE_POST_ACTION_LOG: custom });
    expect(r.status).toBe(0);
    expect(readFileSync(custom, 'utf8')).toBe(r.out);
    expect(readFileSync(custom, 'utf8')).toContain('CLI says hello');
    expect(r.file).toBeNull();
  });

  it('keeps backslashes in the CLI output as they are (macOS sh would expand them in echo)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), `printf '%s\\n' 'path C:\\temp\\new and a\\cb'`);
    const r = s.run();
    expect(r.out).toContain('path C:\\temp\\new and a\\cb\n');
    expect(r.file).toContain('path C:\\temp\\new and a\\cb\n');
  });

  it('is shipped in the npm package and is POSIX sh', () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../packages/plugin/package.json'), 'utf8')) as { files: string[] };
    expect(pkg.files).toContain('scripts/bugsee-post-action.sh');
    expect(pkg.files).toContain('scripts/bugsee-find-cli.sh');
    expect(readFileSync(SCRIPT, 'utf8').split('\n')[0]).toBe('#!/bin/sh');
    expect(spawnSync('/bin/sh', ['-n', SCRIPT]).status).toBe(0);
  });
});
