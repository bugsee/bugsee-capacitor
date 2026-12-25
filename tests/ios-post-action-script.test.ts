import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// Every run of the script forks a few processes (`ps`, `awk`); under a loaded machine the default 5 s is too tight.
vi.setConfig({ testTimeout: 30_000 });

// The scheme post-action helper shipped in the package (#100): no token, no CLI and a failing registration are all non-events for the archive.
const SCRIPT = resolve(__dirname, '../packages/plugin/scripts/bugsee-post-action.sh');
const SECRET = 'BGSAPT:11111111-2222-3333-4444-555555555555';
const PLACEHOLDER = '00000000-0000-4000-8000-000000000000';

const roots: string[] = [];
// Scripts started with spawn(): a test that fails before it ends them must not leave them (and their CLIs and watchdogs) running.
const shells = ['/bin/sh', ...(existsSync('/bin/dash') ? ['/bin/dash'] : [])];
const spawned: ChildProcess[] = [];
const track = (child: ChildProcess): ChildProcess => {
  spawned.push(child);
  return child;
};
afterEach(async () => {
  // TERM first: the script's own handler then takes its CLI, what that started and its watchdog down. KILL only when it does not end.
  for (const c of spawned.splice(0)) {
    if (c.exitCode !== null || c.signalCode !== null) continue;
    c.kill('SIGTERM');
    for (let i = 0; i < 100 && c.exitCode === null && c.signalCode === null; i++) await new Promise((r) => setTimeout(r, 50));
    if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  }
});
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
  writeFileSync(join(bin, 'sleep'), `#!/bin/sh\necho "sleep $* pid $$" >> "$STUB_LOG"\necho "sleepenv token=\${BUGSEE_APP_TOKEN:+set}" >> "$STUB_LOG"\nexec /bin/sleep "$@"\n`, { mode: 0o755 });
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
    const r = spawnSync(shell, [script], { env: merged as Record<string, string>, encoding: 'utf8', cwd: srcroot, timeout: 25_000, killSignal: 'SIGTERM' });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('from: ')) : [];
    const file = join(env.PROJECT_TEMP_DIR ?? temp, 'bugsee-post-action.log');
    return { status: r.status, out: `${r.stdout}${r.stderr}`, calls, file: existsSync(file) ? readFileSync(file, 'utf8') : null };
  };
  const leftovers = () => readdirSync(tmpDir);
  const sleepLines = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('sleep ')) : []);
  // The arguments of each `sleep` the script started, and the pid of each, in order.
  const sleeps = () => sleepLines().map((l) => l.replace(/ pid \d+$/, ''));
  const sleepPids = () => sleepLines().map((l) => Number(l.replace(/^.* pid /, '')));
  const sleepEnvs = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('sleepenv ')) : []);
  return { srcroot, bin, temp, log, run, leftovers, sleeps, sleepPids, sleepEnvs };
}

describe('bugsee-post-action.sh', () => {
  it('is a no-op without a token (unset, empty, blank or the placeholder) and never calls the CLI', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'));
    for (const token of [undefined, '', '   ', '\n', PLACEHOLDER, ` ${PLACEHOLDER}\n`]) {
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

  describe.each(shells)('the time limit under %s', (shell) => {
    it('stops a CLI that runs past BUGSEE_POST_ACTION_TIMEOUT, keeps its output and warns without failing the archive', () => {
      const s = setup();
      stub(join(s.bin, 'bugsee-cli'), 'echo "CLI started"\necho $$ > "$STUB_LOG.pid"\n/bin/sleep 30');
      const t0 = Date.now();
      const r = s.run({ BUGSEE_POST_ACTION_TIMEOUT: '1' }, SCRIPT, shell);
      expect(Date.now() - t0).toBeLessThan(15_000);
      expect(r.status).toBe(0);
      expect(r.out).toContain('CLI started');
      expect(r.out).toContain('warning: Bugsee: bugsee-cli ran longer than BUGSEE_POST_ACTION_TIMEOUT (1s) and was stopped');
      expect(r.out).not.toContain('did not complete (bugsee-cli exit status');
      expect(r.out).not.toContain(SECRET);
      expect(r.file).toContain('ran longer than BUGSEE_POST_ACTION_TIMEOUT (1s)');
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
      expect(r.out).toContain('ran longer than BUGSEE_POST_ACTION_TIMEOUT (1s) and was stopped');
      expect(gone(Number(readFileSync(`${s.log}.inner`, 'utf8')))).toBe(true);
      expect(s.leftovers()).toEqual([]);
    }, 30_000);

    it('still forces what ignores TERM, and logs the timeout, when the script is signalled during the grace period of a timeout', async () => {
      const s = setup();
      writeFileSync(join(s.bin, 'inner'), '#!/bin/sh\ntrap \'\' TERM\necho $$ > "$STUB_LOG.inner"\nwhile :; do /bin/sleep 1; done\n', { mode: 0o755 });
      stub(join(s.bin, 'bugsee-cli'), '"$(dirname "$0")/inner"');
      const tmp = join(dirname(s.temp), 'tmp');
      const env = { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.temp, SRCROOT: s.srcroot, PROJECT_TEMP_DIR: s.temp, TMPDIR: tmp, BUGSEE_APP_TOKEN: SECRET, BUGSEE_DSYM_EXTRA_PATH: '', STUB_LOG: s.log, BUGSEE_POST_ACTION_TIMEOUT: '1' };
      const child = track(spawn(shell, [SCRIPT], { env, stdio: 'ignore' }));
      const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
      // The watchdog leaves a marker in the script's work folder when the limit has passed: signal right then, inside the grace period.
      const marked = () => readdirSync(tmp).some((d) => existsSync(join(tmp, d, 'timeout')));
      for (let i = 0; i < 200 && !marked(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(marked()).toBe(true);
      // Half a second in, the CLI's wrapper has already died of the TERM, and only the watchdog still knows the process that ignores it.
      await new Promise((r) => setTimeout(r, 500));
      child.kill('SIGTERM');
      expect(await exited).toBe(0);
      // Dead when the script is done: it waited for the watchdog's KILL (a signal once the CLI has ended is ignored).
      expect(gone(Number(readFileSync(`${s.log}.inner`, 'utf8')))).toBe(true);
      expect(s.leftovers()).toEqual([]);
      // The watchdog's TERM may not have gone out yet when the signal lands (a loaded machine): then the stop path words it "was being stopped".
      expect(readFileSync(join(s.temp, 'bugsee-post-action.log'), 'utf8')).toMatch(/ran longer than BUGSEE_POST_ACTION_TIMEOUT \(1s\) and was (being )?stopped/);
    }, 30_000);

    it.each([
      ['TERM', '900'],
      ['INT', '900'],
      ['HUP', '900'],
      ['TERM', '0'],
    ] as const)('takes the CLI down with it on %s to the script (timeout %s), logs what happened and leaves no temporary file or watchdog', async (signal, timeout) => {
      const s = setup();
      stub(join(s.bin, 'bugsee-cli'), 'echo "CLI progress"\necho $$ > "$STUB_LOG.pid"\n/bin/sleep 30 &\necho $! > "$STUB_LOG.grand"\nwait');
      const env = { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.temp, SRCROOT: s.srcroot, PROJECT_TEMP_DIR: s.temp, TMPDIR: join(dirname(s.temp), 'tmp'), BUGSEE_APP_TOKEN: SECRET, BUGSEE_DSYM_EXTRA_PATH: '', STUB_LOG: s.log, BUGSEE_POST_ACTION_TIMEOUT: timeout };
      const child = track(spawn(shell, [SCRIPT], { env, stdio: 'ignore' }));
      const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
      // The CLI has started and, with a limit, the watchdog is sleeping (the shim logged it).
      for (let i = 0; i < 200 && !(existsSync(`${s.log}.pid`) && existsSync(`${s.log}.grand`) && (timeout === '0' || s.sleeps().length > 0)); i++) await new Promise((r) => setTimeout(r, 50));
      expect(existsSync(`${s.log}.pid`)).toBe(true);
      expect(timeout === '0' || s.sleeps().length > 0).toBe(true);
      const cli = Number(readFileSync(`${s.log}.pid`, 'utf8'));
      child.kill(`SIG${signal}`);
      expect(await exited).toBe(0);
      expect(gone(cli)).toBe(true);
      expect(gone(Number(readFileSync(`${s.log}.grand`, 'utf8')))).toBe(true); // what the CLI started goes with it
      for (const w of s.sleepPids()) expect(gone(w)).toBe(true);
      expect(s.leftovers()).toEqual([]);
      const log = readFileSync(join(s.temp, 'bugsee-post-action.log'), 'utf8');
      expect(log).toContain('CLI progress');
      expect(log).toContain('warning: Bugsee: the build registration was stopped before it finished');
      expect(log).not.toContain(SECRET);
    }, 30_000);

    it('waits for the watchdog and logs both facts when the script is signalled while a CLI that ignores TERM is being stopped', async () => {
      const s = setup();
      stub(join(s.bin, 'bugsee-cli'), `trap '' TERM\necho $$ > "$STUB_LOG.pid"\nwhile :; do /bin/sleep 1; done`);
      const tmp = join(dirname(s.temp), 'tmp');
      const env = { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.temp, SRCROOT: s.srcroot, PROJECT_TEMP_DIR: s.temp, TMPDIR: tmp, BUGSEE_APP_TOKEN: SECRET, BUGSEE_DSYM_EXTRA_PATH: '', STUB_LOG: s.log, BUGSEE_POST_ACTION_TIMEOUT: '1' };
      const child = track(spawn(shell, [SCRIPT], { env, stdio: 'ignore' }));
      const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
      const marked = () => readdirSync(tmp).some((d) => existsSync(join(tmp, d, 'timeout')));
      for (let i = 0; i < 200 && !marked(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(marked()).toBe(true);
      await new Promise((r) => setTimeout(r, 100)); // the CLI ignores the TERM, so the script is still waiting for it
      child.kill('SIGTERM');
      expect(await exited).toBe(0);
      expect(gone(Number(readFileSync(`${s.log}.pid`, 'utf8')))).toBe(true);
      expect(s.leftovers()).toEqual([]);
      const log = readFileSync(join(s.temp, 'bugsee-post-action.log'), 'utf8');
      expect(log).toContain('was being stopped when the script itself received a stop signal');
      expect(log).toContain('the build registration was stopped before it finished');
    }, 30_000);

    it('does not hang when it is stopped while it tears the watchdog down (a slow process table)', async () => {
      const s = setup();
      // A `ps` that takes a while makes the teardown after the CLI's end long enough to signal inside it.
      writeFileSync(join(s.bin, 'ps'), '#!/bin/sh\n/bin/sleep 3\nexec /bin/ps "$@"\n', { mode: 0o755 });
      stub(join(s.bin, 'bugsee-cli'), 'echo finished > "$STUB_LOG.finished"');
      const env = { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.temp, SRCROOT: s.srcroot, PROJECT_TEMP_DIR: s.temp, TMPDIR: join(dirname(s.temp), 'tmp'), BUGSEE_APP_TOKEN: SECRET, BUGSEE_DSYM_EXTRA_PATH: '', STUB_LOG: s.log };
      const child = track(spawn(shell, [SCRIPT], { env, stdio: 'ignore' }));
      const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
      for (let i = 0; i < 200 && !existsSync(`${s.log}.finished`); i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 600));
      child.kill('SIGTERM');
      child.kill('SIGTERM'); // a second one while the first is handled changes nothing
      expect(await exited).toBe(0);
      for (const w of s.sleepPids()) expect(gone(w)).toBe(true);
      expect(s.leftovers()).toEqual([]);
      const log = readFileSync(join(s.temp, 'bugsee-post-action.log'), 'utf8');
      expect(log.match(/the build registration was stopped before it finished/g) ?? []).toHaveLength(0); // the CLI had finished
    }, 40_000);

    it('lets the CLI run on when the script itself is killed, and the watchdog then does not stop a pid that is no longer the script\'s', async () => {
      const s = setup();
      const tmp = join(dirname(s.temp), 'tmp');
      stub(join(s.bin, 'bugsee-cli'), 'echo $$ > "$STUB_LOG.pid"\nexec /bin/sleep 4');
      const env = { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.temp, SRCROOT: s.srcroot, PROJECT_TEMP_DIR: s.temp, TMPDIR: tmp, BUGSEE_APP_TOKEN: SECRET, BUGSEE_DSYM_EXTRA_PATH: '', STUB_LOG: s.log, BUGSEE_POST_ACTION_TIMEOUT: '1' };
      const child = track(spawn(shell, [SCRIPT], { env, stdio: 'ignore' }));
      const exited = new Promise<number | null>((done) => child.on('exit', (code, signal) => done(signal === 'SIGKILL' ? -9 : code)));
      for (let i = 0; i < 200 && !existsSync(`${s.log}.pid`); i++) await new Promise((r) => setTimeout(r, 20));
      const cli = Number(readFileSync(`${s.log}.pid`, 'utf8'));
      child.kill('SIGKILL');
      expect(await exited).toBe(-9);
      await new Promise((r) => setTimeout(r, 2500)); // past the 1 s limit, which the orphaned watchdog has seen
      try {
        expect(alive(cli)).toBe(true); // not stopped
        expect(readdirSync(tmp).some((d) => existsSync(join(tmp, d, 'timeout')))).toBe(false);
      } finally {
        try {
          process.kill(cli, 'SIGKILL');
        } catch {
          /* already gone */
        }
        for (const d of readdirSync(tmp)) rmSync(join(tmp, d), { recursive: true, force: true });
      }
    }, 30_000);

    it('has no watchdog with BUGSEE_POST_ACTION_TIMEOUT=0, the default of 900 seconds otherwise, and a value that is not a number falls back to it with a warning', () => {
      // The stub CLI waits until the script's watchdog has started its sleep (the shim logs it), so that the run is not decided by a race.
      const waitForSleep = '/bin/sleep 0.2\ni=0\nuntil grep -q "^sleep " "$STUB_LOG" || [ "$i" -ge 100 ]; do /bin/sleep 0.1; i=$((i+1)); done';
      const s = setup();
      stub(join(s.bin, 'bugsee-cli'), '/bin/sleep 1');
      const none = s.run({ BUGSEE_POST_ACTION_TIMEOUT: '0' }, SCRIPT, shell);
      expect(none.status).toBe(0);
      expect(none.out).not.toContain('warning:');
      expect(s.sleeps()).toEqual([]);
      for (const [value, expected, warning] of [
        [undefined, 'sleep 900', false],
        ['soon', 'sleep 900', true],
        ['0000', null, false],
        ['0007', 'sleep 7', false],
        [' 12 ', 'sleep 12', false],
        ['1 5', 'sleep 900', true],
        ['99999999999999999999', 'sleep 999999', false],
      ] as const) {
        const t = setup();
        stub(join(t.bin, 'bugsee-cli'), expected === null ? '/bin/sleep 1' : waitForSleep);
        const r = t.run({ BUGSEE_POST_ACTION_TIMEOUT: value }, SCRIPT, shell);
        expect(r.status, String(value)).toBe(0);
        expect(t.sleeps(), String(value)).toEqual(expected === null ? [] : [expected]);
        expect(r.out.includes('warning: Bugsee: BUGSEE_POST_ACTION_TIMEOUT must be a number of seconds'), String(value)).toBe(warning);
        expect(r.out).not.toContain('was stopped');
        expect(t.leftovers()).toEqual([]);
        for (const w of t.sleepPids()) expect(gone(w), String(value)).toBe(true);
      }
    }, 60_000);
  });

  it('does not hold the archive for a grandchild that outlives the CLI (no pipe is waiting for it)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), '/bin/sleep 30 &\necho $! > "$STUB_LOG.grandchild"\necho done');
    const r = s.run();
    const grandchild = Number(readFileSync(`${s.log}.grandchild`, 'utf8'));
    try {
      // The run returned while the grandchild is still running: nothing waited for it.
      expect(alive(grandchild)).toBe(true);
      expect(r.status).toBe(0);
      expect(r.out).toContain('done');
      expect(r.out).not.toContain('was stopped');
    } finally {
      process.kill(grandchild, 'SIGKILL');
    }
  }, 30_000);

  it('still registers when TMPDIR cannot hold the work folder (PROJECT_TEMP_DIR or /tmp is used)', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), 'echo "CLI says hello"');
    const r = s.run({ TMPDIR: join(dirname(s.temp), 'no-such-tmp') });
    expect(r.status).toBe(0);
    expect(r.out).toContain('CLI says hello');
    expect(r.out).not.toContain('warning:');
    expect(r.calls).toHaveLength(1);
  });

  it.each(shells)('keeps a clean log when stdout is a pipe whose reader is gone (%s)', (shell) => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), '/bin/sleep 0.5\necho \'{"build_registered":true,"dsym_uploaded":true}\'');
    const env = { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.temp, SRCROOT: s.srcroot, PROJECT_TEMP_DIR: s.temp, TMPDIR: join(dirname(s.temp), 'tmp'), BUGSEE_APP_TOKEN: SECRET, BUGSEE_DSYM_EXTRA_PATH: '', STUB_LOG: s.log };
    // `true` exits at once, so the script's writes to stdout hit a closed pipe.
    spawnSync('/bin/sh', ['-c', `${shell} "$SCRIPT" | true`], { env: { ...env, SCRIPT }, timeout: 25_000, killSignal: 'SIGTERM' });
    const log = readFileSync(join(s.temp, 'bugsee-post-action.log'), 'utf8');
    expect(log.match(/registering the build with/g)).toHaveLength(1);
    expect(log.match(/build_registered/g)).toHaveLength(1);
    expect(log).not.toContain('warning:');
  }, 30_000);

  it('does not pass the token to the watchdog (or anything else it starts) but to the CLI', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), `i=0\nuntil grep -q "^sleepenv" "$STUB_LOG" || [ "$i" -ge 100 ]; do /bin/sleep 0.1; i=$((i+1)); done`);
    const r = s.run();
    expect(r.status).toBe(0);
    expect(s.sleepEnvs()).toEqual(['sleepenv token=']);
    expect(readFileSync(s.log, 'utf8')).toContain(`token: ${SECRET}\n`); // the CLI has it
  });

  it('leaves an unrelated process alone when it is stopped, and signals nothing that has finished', async () => {
    const s = setup();
    const bystander = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
    try {
      stub(join(s.bin, 'bugsee-cli'), 'echo $$ > "$STUB_LOG.pid"\n/bin/sleep 30');
      const env = { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.temp, SRCROOT: s.srcroot, PROJECT_TEMP_DIR: s.temp, TMPDIR: join(dirname(s.temp), 'tmp'), BUGSEE_APP_TOKEN: SECRET, BUGSEE_DSYM_EXTRA_PATH: '', STUB_LOG: s.log };
      const child = track(spawn('/bin/sh', [SCRIPT], { env, stdio: 'ignore' }));
      const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
      for (let i = 0; i < 200 && !existsSync(`${s.log}.pid`); i++) await new Promise((r) => setTimeout(r, 20));
      child.kill('SIGTERM');
      expect(await exited).toBe(0);
      expect(alive(bystander.pid as number)).toBe(true);
      expect(s.leftovers()).toEqual([]);
    } finally {
      bystander.kill('SIGKILL');
    }
  });

  it('does not overwrite the default log when BUGSEE_POST_ACTION_LOG names the same file another way', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), 'echo "CLI says hello"');
    const link = join(dirname(s.temp), 'temp-link');
    symlinkSync(s.temp, link);
    for (const alias of [`${s.temp}//bugsee-post-action.log`, join(link, 'bugsee-post-action.log'), join(s.temp, 'sub', '..', 'bugsee-post-action.log')]) {
      mkdirSync(join(s.temp, 'sub'), { recursive: true });
      const r = s.run({ BUGSEE_POST_ACTION_LOG: alias });
      expect(r.status).toBe(0);
      expect(r.file).not.toContain('The log of the latest run is');
      expect(r.file).toContain('CLI says hello');
      expect(r.file).toBe(r.out);
    }
  });

  it('says so and writes the default log when BUGSEE_POST_ACTION_LOG cannot be written', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), 'echo "CLI says hello"');
    const missing = join(dirname(s.temp), 'no-such-folder', 'registration.log');
    const r = s.run({ BUGSEE_POST_ACTION_LOG: missing });
    expect(r.status).toBe(0);
    expect(r.out).toContain(`warning: Bugsee: BUGSEE_POST_ACTION_LOG (${missing}) cannot be written; the log is ${join(s.temp, 'bugsee-post-action.log')} instead.`);
    expect(r.file).toContain('CLI says hello');
    expect(r.file).toContain('cannot be written');
    expect(existsSync(missing)).toBe(false);
  });

  it('writes the log where BUGSEE_POST_ACTION_LOG says', () => {
    const s = setup();
    stub(join(s.bin, 'bugsee-cli'), 'echo "CLI says hello"');
    const custom = join(dirname(s.temp), 'collected', 'registration.log');
    mkdirSync(dirname(custom));
    const r = s.run({ BUGSEE_POST_ACTION_LOG: custom });
    expect(r.status).toBe(0);
    expect(readFileSync(custom, 'utf8')).toBe(r.out);
    expect(readFileSync(custom, 'utf8')).toContain('CLI says hello');
    expect(r.file).toBe(`The log of the latest run is ${custom}\n`); // the default log only points to it, so an earlier run's result is not mistaken for this one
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
