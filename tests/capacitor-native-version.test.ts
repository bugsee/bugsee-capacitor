// The Capacitor runtime version (wrapper context key `capacitor-native`, contract A12): the copies of its names agree across JS, Android, iOS,
// the Gradle script and the podspec, and the podspec reads the installed @capacitor/ios package (run for real, with a stand-in for CocoaPods).
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CONTEXT_CAPACITOR_CORE, CONTEXT_CAPACITOR_NATIVE } from '../packages/plugin/src/capacitor-version';

const root = resolve(__dirname, '..');
const plugin = join(root, 'packages/plugin');
const read = (p: string): string => readFileSync(join(plugin, p), 'utf8');
const one = (text: string, re: RegExp, what: string): string => {
  const m = re.exec(text);
  if (!m || m[1] === undefined) throw new Error(`copy not found: ${what}`);
  return m[1];
};
const javaDir = 'android/src/main/java/com/bugsee/capacitor';
const swiftDir = 'ios/Sources/BugseePlugin';

describe('the context key and the record names agree everywhere', () => {
  it('capacitor-native: TS, Android and iOS', () => {
    expect(CONTEXT_CAPACITOR_NATIVE).toBe('capacitor-native');
    expect(one(read(`${javaDir}/WrapperIdentity.java`), /CONTEXT_CAPACITOR_NATIVE\s*=\s*"([^"]+)"/, 'android key')).toBe(CONTEXT_CAPACITOR_NATIVE);
    expect(one(read(`${swiftDir}/CapacitorNativeVersion.swift`), /contextKey\s*=\s*"([^"]+)"/, 'ios key')).toBe(CONTEXT_CAPACITOR_NATIVE);
  });
  it('capacitor-core is a JS-only key: native has no copy of it', () => {
    expect(CONTEXT_CAPACITOR_CORE).toBe('capacitor-core');
    for (const file of [`${javaDir}/WrapperIdentity.java`, `${javaDir}/CapacitorNativeVersion.java`, `${swiftDir}/CapacitorNativeVersion.swift`]) {
      expect(read(file)).not.toContain(CONTEXT_CAPACITOR_CORE);
    }
  });
  it('the Android asset name is the one the Gradle script writes', () => {
    const java = one(read(`${javaDir}/CapacitorNativeVersion.java`), /ASSET_NAME\s*=\s*"([^"]+)"/, 'android asset');
    expect(java).toBe('bugsee_capacitor_native_version.txt');
    expect(read('android/build.gradle')).toContain(`new File(dir, '${java}')`);
  });
  it('the iOS Info.plist key is the one the podspec writes', () => {
    const swift = one(read(`${swiftDir}/CapacitorNativeVersion.swift`), /infoKey\s*=\s*"([^"]+)"/, 'ios info key');
    expect(read('BugseeCapacitor.podspec')).toContain(`s.info_plist = { '${swift}' =>`);
  });
  it('the version shape is the same in the Gradle script, the podspec, Java, Swift and TS', () => {
    const shape = '[0-9]+\\.[0-9]+\\.[0-9]+(?:[-+][0-9A-Za-z.+-]*)?';
    expect(read('android/build.gradle').replace(/\\\\/g, '\\')).toContain(shape);
    expect(read('BugseeCapacitor.podspec')).toContain(`\\A${shape}\\z`);
    expect(read(`${javaDir}/CapacitorNativeVersion.java`).replace(/\\\\/g, '\\')).toContain(shape);
    expect(read('src/capacitor-version.ts')).toContain('/^\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.+-]*)?$/');
    for (const text of [read('android/build.gradle'), read(`${javaDir}/CapacitorNativeVersion.java`), read('BugseeCapacitor.podspec')]) expect(text).toMatch(/\b64\b/);
    expect(read(`${swiftDir}/CapacitorNativeVersion.swift`)).toContain('maxLength = 64');
  });
});

// ---- the podspec, evaluated with a stand-in for CocoaPods ----

const pinnedSha = one(read('BugseeCapacitor.podspec'), /:sha256\s*=>\s*'([^']+)'/, 'podspec sha');
const work = mkdtempSync(join(tmpdir(), 'bugsee-podspec-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const stub = `
require 'json'
module Pod
  class Informative < StandardError; def initialize(m = nil); super(m); end; end
  class Config; def self.instance; @i ||= new; end; def installation_root; ENV['STUB_INSTALL_ROOT'] ? Pathname.new(ENV['STUB_INSTALL_ROOT']) : nil; end; end
  class Spec
    def initialize; @a = {}; yield self; end
    def source; @a[:source]; end
    def method_missing(name, *args)
      n = name.to_s
      if n.end_with?('=') then @a[n.chomp('=').to_sym] = args.first
      elsif n == 'ios' then Struct.new(:x) { def method_missing(m, *a); end }.new
      else @a[name]
      end
    end
    def respond_to_missing?(*) = true
    def dump = JSON.generate(@a.transform_keys(&:to_s))
  end
end
require 'pathname'
spec = eval(File.read(ARGV[0]), binding, ARGV[0])
puts spec.dump
`;
writeFileSync(join(work, 'stub.rb'), stub);

/** A fake host: node_modules/@bugsee/capacitor (a copy of the podspec with a stamped fake vendor folder) beside node_modules/@capacitor/ios. */
function host(name: string, iosPackage: string | null): { podspec: string; modules: string } {
  const modules = join(work, name, 'node_modules');
  const pod = join(modules, '@bugsee', 'capacitor');
  mkdirSync(join(pod, 'ios', 'Vendor', 'Bugsee.xcframework'), { recursive: true });
  writeFileSync(join(pod, 'ios', 'Vendor', 'Bugsee.sha256'), pinnedSha);
  copyFileSync(join(plugin, 'BugseeCapacitor.podspec'), join(pod, 'BugseeCapacitor.podspec'));
  if (iosPackage !== null) {
    mkdirSync(join(modules, '@capacitor', 'ios'), { recursive: true });
    writeFileSync(join(modules, '@capacitor', 'ios', 'package.json'), iosPackage);
  }
  return { podspec: join(pod, 'BugseeCapacitor.podspec'), modules };
}

function evaluate(podspec: string, env: Record<string, string> = {}): Record<string, unknown> {
  const result = spawnSync('ruby', [join(work, 'stub.rb'), podspec], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env } });
  if (result.error) throw result.error;
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

describe('the podspec records the installed @capacitor/ios version in the framework Info.plist', () => {
  it('reads the package beside the plugin', () => {
    const { podspec } = host('beside', JSON.stringify({ name: '@capacitor/ios', version: '8.7.1' }));
    expect(evaluate(podspec).info_plist).toEqual({ BugseeCapacitorNativeVersion: '8.7.1' });
  });
  it('keeps a pre-release tag and trims', () => {
    const { podspec } = host('pre', JSON.stringify({ version: ' 8.0.0-rc.1 ' }));
    expect(evaluate(podspec).info_plist).toEqual({ BugseeCapacitorNativeVersion: '8.0.0-rc.1' });
  });
  it('follows a link to the plugin (pnpm, workspace): the host node_modules is found without resolving it', () => {
    const real = join(work, 'store', 'capacitor');
    mkdirSync(join(real, 'ios', 'Vendor', 'Bugsee.xcframework'), { recursive: true });
    writeFileSync(join(real, 'ios', 'Vendor', 'Bugsee.sha256'), pinnedSha);
    copyFileSync(join(plugin, 'BugseeCapacitor.podspec'), join(real, 'BugseeCapacitor.podspec'));
    const modules = join(work, 'linked', 'node_modules');
    mkdirSync(join(modules, '@bugsee'), { recursive: true });
    mkdirSync(join(modules, '@capacitor', 'ios'), { recursive: true });
    writeFileSync(join(modules, '@capacitor', 'ios', 'package.json'), JSON.stringify({ version: '7.6.11' }));
    symlinkSync(real, join(modules, '@bugsee', 'capacitor'));
    expect(evaluate(join(modules, '@bugsee', 'capacitor', 'BugseeCapacitor.podspec')).info_plist).toEqual({ BugseeCapacitorNativeVersion: '7.6.11' });
  });
  it('falls back to a node_modules above the Podfile', () => {
    const { podspec } = host('podfile', null);
    const app = join(work, 'podfile', 'app', 'ios', 'App');
    mkdirSync(app, { recursive: true });
    const up = join(work, 'podfile', 'app', 'node_modules', '@capacitor', 'ios');
    mkdirSync(up, { recursive: true });
    writeFileSync(join(up, 'package.json'), JSON.stringify({ version: '6.2.4' }));
    expect(evaluate(podspec, { STUB_INSTALL_ROOT: app }).info_plist).toEqual({ BugseeCapacitorNativeVersion: '6.2.4' });
  });
  it('records nothing, and does not fail, when the package is missing, unreadable or has no semver version', () => {
    expect(evaluate(host('missing', null).podspec)).not.toHaveProperty('info_plist');
    for (const [i, bad] of ['not json', '', '[]', '{}', '{"version":8}', '{"version":"latest"}', '{"version":"8.7"}', '{"version":"8.7.1\\n9"}', `{"version":"1.2.3-${'a'.repeat(80)}"}`].entries()) {
      const { podspec } = host(`bad${i}`, bad);
      expect(evaluate(podspec), bad).not.toHaveProperty('info_plist');
    }
  });
});
