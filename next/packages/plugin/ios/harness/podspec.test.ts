// The podspec runs Ruby with side effects at `pod install` (it fetches and verifies the pinned
// SDK zip). These tests evaluate it under a minimal stub of Pod::Spec (plain `ruby`, no CocoaPods)
// in a throwaway copy, with BUGSEE_IOS_SDK_ZIP set so NO network is used.
import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const podspec = resolve(__dirname, '../../BugseeCapacitor.podspec');
const STUB = `
require 'ostruct'
module Pod
  class Informative < StandardError; end
  class Spec
    def initialize; @h = {}; end
    def ios; self; end
    def method_missing(n, *a); n.to_s.end_with?('=') ? @h[n.to_s.chomp('=').to_sym] = a[0] : (@h[n] || self); end
    def respond_to_missing?(*) = true
    def dependency(*); end
    def source; @h[:source]; end
    def self.new; s = allocate; s.send(:initialize); yield s; s; end
  end
end
# CocoaPods prints an Informative's message only (no backtrace, so no local paths); mimic that
begin
  load ARGV[0]
rescue Pod::Informative => e
  warn e.message
  exit 1
end
puts 'EVALUATED'
`;

function fixture(): { dir: string; spec: string; stub: string } {
  const dir = mkdtempSync(join(tmpdir(), 'bugsee-podspec-'));
  mkdirSync(join(dir, 'ios'));
  const spec = join(dir, 'BugseeCapacitor.podspec');
  copyFileSync(podspec, spec);
  const stub = join(dir, 'stub.rb');
  writeFileSync(stub, STUB);
  return { dir, spec, stub };
}

function run(f: { spec: string; stub: string }, env: Record<string, string>) {
  const r = spawnSync('ruby', [f.stub, f.spec], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 });
  return { out: `${r.stdout}${r.stderr}`, status: r.status };
}

// The stub uses endless method syntax, so it needs Ruby >= 3.0. A missing capability FAILS (never skips).
export function rubyProblem(version: string | null): string | null {
  if (!version) return 'ruby is not available: Ruby >= 3.0 is required to run the podspec checks';
  const [major] = version.split('.').map(Number);
  return major >= 3 ? null : `Ruby ${version} is too old: Ruby >= 3.0 is required to run the podspec checks (the stub uses endless method syntax)`;
}

describe('podspec failure handling', () => {
  it('the Ruby requirement names the version and fails for a missing or old ruby', () => {
    expect(rubyProblem(null)).toContain('Ruby >= 3.0');
    expect(rubyProblem('2.7.8')).toContain('Ruby 2.7.8 is too old');
    expect(rubyProblem('3.0.0')).toBeNull();
    expect(rubyProblem('4.0.10')).toBeNull();
  });

  it('has ruby >= 3.0 available to run these checks', () => {
    const r = spawnSync('ruby', ['-e', 'print RUBY_VERSION'], { encoding: 'utf8' });
    const problem = rubyProblem(r.status === 0 ? r.stdout.trim() : null);
    expect(problem, problem ?? '').toBeNull();
  });

  it('a wrong-checksum archive is refused with a literal message', () => {
    const f = fixture();
    const bad = join(f.dir, 'not-the-sdk.zip');
    writeFileSync(bad, 'nope');
    const r = run(f, { BUGSEE_IOS_SDK_ZIP: bad });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('does not match the pinned SHA-256');
    expect(r.out).not.toContain('EVALUATED');
    expect(r.out).not.toContain('not-the-sdk');
  });

  it('a missing BUGSEE_IOS_SDK_ZIP is a literal Pod::Informative, never an Errno or a path', () => {
    const f = fixture();
    const r = run(f, { BUGSEE_IOS_SDK_ZIP: join(f.dir, 'missing-file.zip') });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('BUGSEE_IOS_SDK_ZIP is not a readable file');
    expect(r.out).not.toMatch(/ENOENT|No such file/);
    expect(r.out).not.toContain('missing-file');
  });

  it('a directory as BUGSEE_IOS_SDK_ZIP is a literal message', () => {
    const f = fixture();
    const r = run(f, { BUGSEE_IOS_SDK_ZIP: f.dir });
    expect(r.out).toContain('BUGSEE_IOS_SDK_ZIP is not a readable file');
    expect(r.out).not.toMatch(/EISDIR|Is a directory/);
  });

  it.skipIf(process.getuid?.() === 0)('a read-only plugin folder is a literal message', () => {
    const f = fixture();
    chmodSync(join(f.dir, 'ios'), 0o555);
    const r = run(f, { BUGSEE_IOS_SDK_ZIP: join(f.dir, 'x.zip') });
    chmodSync(join(f.dir, 'ios'), 0o755);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('cannot write inside the plugin folder');
    expect(r.out).not.toMatch(/EACCES|Permission denied/);
  });

  it.skipIf(process.getuid?.() === 0)('an unreadable checksum stamp is a literal message, never an Errno or a path', () => {
    const f = fixture();
    const vendor = join(f.dir, 'ios', 'Vendor');
    mkdirSync(join(vendor, 'Bugsee.xcframework'), { recursive: true });
    const stamp = join(vendor, 'Bugsee.sha256');
    writeFileSync(stamp, 'whatever');
    chmodSync(stamp, 0o000);
    const bad = join(f.dir, 'bad.zip');
    writeFileSync(bad, 'nope');
    const r = run(f, { BUGSEE_IOS_SDK_ZIP: bad });
    chmodSync(stamp, 0o644);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('BugseeCapacitor: could not access the Bugsee iOS SDK install files');
    expect(r.out).not.toMatch(/EACCES|Permission denied|Errno/);
    expect(r.out).not.toContain(f.dir);
    expect(r.out).not.toContain('Bugsee.sha256');
  });

  // A fake tool on PATH that prints its own diagnostic (stdout AND stderr, with a URL) and fails.
  function noisyTool(dir: string, name: string): string {
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const tool = join(bin, name);
    writeFileSync(tool, `#!/bin/sh\necho "NOISY-${name}-STDOUT https://download.bugsee.com/secret-url"\necho "NOISY-${name}-STDERR https://download.bugsee.com/secret-url" >&2\nexit 22\n`);
    chmodSync(tool, 0o755);
    return bin;
  }

  it('a failing download prints only the fixed message, never the tool diagnostic or the URL', () => {
    const f = fixture();
    const bin = noisyTool(f.dir, 'curl');
    const r = run(f, { BUGSEE_IOS_SDK_ZIP: '', PATH: `${bin}:${process.env.PATH}` });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('could not download the Bugsee iOS SDK');
    expect(r.out).not.toContain('NOISY');
    expect(r.out).not.toContain('download.bugsee.com');
  });

  it('a failing extraction prints only the fixed message, never the tool diagnostic', () => {
    const f = fixture();
    const zip = join(f.dir, 'fake.zip');
    writeFileSync(zip, 'not really a zip');
    // pin the fixture copy to this archive so the checksum passes and extraction is reached
    const pinnedCopy = readFileSync(podspec, 'utf8').replace(/:sha256 => '[0-9a-f]{64}'/, `:sha256 => '${createHash('sha256').update('not really a zip').digest('hex')}'`);
    writeFileSync(f.spec, pinnedCopy);
    const bin = noisyTool(f.dir, 'unzip');
    const r = run(f, { BUGSEE_IOS_SDK_ZIP: zip, PATH: `${bin}:${process.env.PATH}` });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('could not extract the Bugsee iOS SDK archive');
    expect(r.out).not.toContain('NOISY');
  });

  it('concurrent installs serialise on the lock file', async () => {
    const f = fixture();
    const holder = spawn('ruby', ['-e', `f = File.open(ARGV[0], File::RDWR | File::CREAT); f.flock(File::LOCK_EX); puts 'held'; STDOUT.flush; sleep 2`, join(f.dir, 'ios', '.bugsee-install.lock')]);
    await new Promise<void>((ok) => holder.stdout.once('data', () => ok()));
    const bad = join(f.dir, 'bad.zip');
    writeFileSync(bad, 'nope');
    const t0 = Date.now();
    const r = run(f, { BUGSEE_IOS_SDK_ZIP: bad });
    const waited = Date.now() - t0;
    expect(r.out).toContain('does not match');
    expect(waited).toBeGreaterThan(1200);
    holder.kill();
  }, 30000);

  it('the download carries timeouts and https-only', () => {
    const text = require('node:fs').readFileSync(podspec, 'utf8');
    expect(text).toContain("'--connect-timeout'");
    expect(text).toContain("'--max-time'");
    expect(text).toContain("'--proto', '=https'");
  });
});
