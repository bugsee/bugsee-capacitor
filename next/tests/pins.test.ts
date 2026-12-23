// Drift guard: every copy of a native version must equal versions.json.
// A copy that is missing is a FAILURE, not a skip: a guard that skips is trusted on faith.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '..');
const pins = JSON.parse(readFileSync(join(root, 'versions.json'), 'utf8'));
const plugin = join(root, 'packages/plugin');
const read = (p: string): string => readFileSync(join(plugin, p), 'utf8');

function one(text: string, re: RegExp, what: string): string {
  const m = re.exec(text);
  if (!m || m[1] === undefined) throw new Error(`pin copy not found: ${what}`);
  return m[1];
}


/** '15.0' and '15' are the same target; '15.1' is not '15'. */
function normVersion(v: string): string {
  return v.replace(/(\.0)+$/, '');
}
/** `.iOS(.v15)` -> '15', `.iOS(.v15_1)` -> '15.1'. */
function spmTarget(manifest: string): string {
  const m = /\.iOS\(\.v(\d+)(?:_(\d+))?\)/.exec(manifest);
  if (!m) throw new Error('pin copy not found: spm platform');
  return normVersion(m[2] === undefined ? m[1]! : `${m[1]}.${m[2]}`);
}

describe('native version pins match versions.json', () => {
  const gradle = (): string => read('android/build.gradle');
  it('android sdk', () =>
    expect(one(gradle(), /"com\.bugsee:bugsee-android:([^"]+)"/, 'android sdk')).toBe(pins.android.sdk));
  it('android ndk artefact is declared at the pinned version', () =>
    expect(one(gradle(), /"com\.bugsee:bugsee-android-ndk:([^"]+)"/, 'android ndk')).toBe(pins.android.ndk));
  it('android gradle plugin', () =>
    expect(one(gradle(), /(?:"com\.bugsee:bugsee-android-gradle-plugin:|bugseeGradlePluginVersion\s*=\s*")([^"]+)"/, 'gradle plugin')).toBe(pins.android.gradlePlugin));
  it('the customer doc for the Gradle plugin carries the pinned plugin version in every place it names one', () => {
    const doc = readFileSync(join(root, 'docs/android-gradle-plugin.md'), 'utf8');
    const versions = [...doc.matchAll(/bugsee-android-gradle-plugin:([0-9][^'"\s]*)['"]/g)].map((m) => m[1]);
    expect(versions.length).toBeGreaterThan(0);
    for (const v of versions) expect(v).toBe(pins.android.gradlePlugin);
    expect(one(doc, /^Version: \*\*([^*]+)\*\*/m, 'doc version line')).toBe(pins.android.gradlePlugin);
    const design = [...readFileSync(join(root, 'docs/design.md'), 'utf8').matchAll(/Gradle plugin ([0-9]+(?:\.[0-9]+)+)/g)].map((m) => m[1]);
    expect(design.length).toBeGreaterThan(0);
    for (const v of design) expect(v).toBe(pins.android.gradlePlugin);
  });
  it('the playground applies the plugin version from versions.json, not a literal', () => {
    const prepare = readFileSync(join(root, 'examples/playground/scripts/prepare-native.mjs'), 'utf8');
    expect(prepare).toContain('pins.android.gradlePlugin');
    expect(prepare).toMatch(/gradlePluginVersion: pins\.android\.gradlePlugin/);
  });
  it('the setup command writes the pinned Gradle plugin version when it is not told another', () => {
    expect(one(read('setup/pins.mjs'), /GRADLE_PLUGIN_VERSION = '([^']+)'/, 'setup command gradle plugin')).toBe(pins.android.gradlePlugin);
  });
  it('ios SPM url equals the central pin', () =>
    expect(one(read('Package.swift'), /\.package\(\s*url:\s*"([^"]+)"\s*,\s*exact:/, 'spm url')).toBe(pins.ios.spmUrl));
  it('ios SPM exact pin', () =>
    expect(one(read('Package.swift'), /url:\s*"https:\/\/github\.com\/bugsee\/spm",\s*exact:\s*"([^"]+)"/, 'spm')).toBe(pins.ios.spmTag));
  it('ios SPM tag equals ios sdk version', () => expect(pins.ios.spmTag).toBe(pins.ios.sdk));
  it('ios podspec zip url + checksum', () => {
    const spec = read('BugseeCapacitor.podspec');
    expect(one(spec, /:http\s*=>\s*'([^']+)'/, 'podspec zip')).toBe(pins.ios.zipUrl);
    expect(one(spec, /:sha256\s*=>\s*'([^']+)'/, 'podspec sha')).toBe(pins.ios.zipChecksum);
  });
  it('ios zip url carries the pinned version', () => expect(pins.ios.zipUrl).toContain(`Bugsee-${pins.ios.sdk}.zip`));
  it('ios deployment target in Package.swift and podspec (complete version, not just the major)', () => {
    expect(spmTarget(read('Package.swift'))).toBe(normVersion(pins.ios.deploymentTarget));
    expect(normVersion(one(read('BugseeCapacitor.podspec'), /deployment_target\s*=\s*'([^']+)'/, 'pod target'))).toBe(normVersion(pins.ios.deploymentTarget));
  });
});

// What ships must resolve the pinned SDK from the real registries, never from a developer machine.
// Scope: the published manifests (the package.json `files` list): android/build.gradle (+ any other gradle file outside the unpublished
// android/harness), Package.swift, the podspec. Tracked files only (git ls-files), so build output can never hide or fake a finding.
export const LOCAL_RESOLUTION: ReadonlyArray<{ kind: 'gradle' | 'swift' | 'pod'; re: RegExp; what: string }> = [
  { kind: 'gradle', re: /mavenLocal\s*\(/, what: 'mavenLocal()' },
  { kind: 'gradle', re: /\bflatDir\b/, what: 'flatDir' },
  { kind: 'gradle', re: /\bincludeBuild\s*\(/, what: 'includeBuild(' },
  { kind: 'gradle', re: /['"]file:/, what: 'a file: URL' },
  { kind: 'swift', re: /\.package\s*\(\s*(name:\s*"[^"]*"\s*,\s*)?path:/, what: '.package(path:)' },
  { kind: 'pod', re: /:path\s*=>/, what: ':path =>' },
  { kind: 'pod', re: /:git\s*=>/, what: ':git =>' },
  { kind: 'pod', re: /:podspec\s*=>/, what: ':podspec =>' },
];

/**
 * Repository urls are an ALLOW-list, not a deny-list: every `url` / `setUrl` must be a literal `https://...` (optionally wrapped in
 * `uri(...)`). A relative path, an absolute path, `$projectDir/...`, a variable or anything else could point at a developer
 * machine, and "could" is enough to fail.
 */
export function nonHttpsRepositoryUrls(text: string): string[] {
  const bad: string[] = [];
  // the rest of the line is captured in a lookahead, so the match itself never consumes a later `url` on the same line
  for (const m of text.matchAll(/\b(?:url|setUrl)\b\s*[=(]?\s*(?:uri\s*\(\s*)?(?=([^\n]{0,80}))/g)) {
    const rest = m[1] ?? '';
    if (!/^["']https:\/\//.test(rest)) bad.push(rest.slice(0, 40));
  }
  return bad;
}

export function findLocalResolution(kind: 'gradle' | 'swift' | 'pod', text: string): string[] {
  const hits = LOCAL_RESOLUTION.filter((r) => r.kind === kind && r.re.test(text)).map((r) => r.what);
  if (kind === 'gradle' && nonHttpsRepositoryUrls(text).length > 0) hits.push('a repository url that is not an https literal');
  return hits;
}

describe('no local package repository resolution in what ships', () => {
  const tracked = execFileSync('git', ['ls-files', '--', '.'], { cwd: plugin, encoding: 'utf8' }).split('\n').filter(Boolean);
  const published = {
    gradle: tracked.filter((f) => /\.(gradle|kts)$/.test(f) && !f.startsWith('android/harness/')),
    swift: tracked.filter((f) => f === 'Package.swift'),
    pod: tracked.filter((f) => f.endsWith('.podspec')),
  };
  it('finds the published manifests it is supposed to scan', () => {
    expect(published.gradle).toContain('android/build.gradle');
    expect(published.swift).toEqual(['Package.swift']);
    expect(published.pod.length).toBeGreaterThan(0);
  });
  for (const kind of ['gradle', 'swift', 'pod'] as const) {
    it(`no published ${kind} file resolves anything locally`, () => {
      for (const f of published[kind]) expect(findLocalResolution(kind, read(f)), f).toEqual([]);
    });
  }
  it('each rule can fire (the guard is not vacuous)', () => {
    expect(findLocalResolution('gradle', 'repositories { mavenLocal() }')).toEqual(['mavenLocal()']);
    expect(findLocalResolution('gradle', 'repositories { flatDir { dirs "libs" } }')).toEqual(['flatDir']);
    expect(findLocalResolution('gradle', 'includeBuild("../bugsee")')).toEqual(['includeBuild(']);
    expect(findLocalResolution('gradle', 'maven { url "file:///Users/x/.m2" }')).toContain('a file: URL');
    const BAD = 'a repository url that is not an https literal';
    for (const snippet of [
      'maven { url = uri(layout.projectDirectory.dir("repo")) }',
      'maven { url uri("../repo") }',
      'maven { url "$projectDir/repo" }',
      'maven { url = uri("$rootDir/repo") }',
      'maven { url "/Users/x/repo" }',
      'maven { setUrl("../repo") }',
      'maven { url someVariable }',
      "maven { url 'http://insecure.example/repo' }",
      'repositories { maven { url "https://x.example/m" }; maven { url "../repo" } }',
      'repositories { maven { url = uri("https://x.example/m") }; maven { setUrl("/abs/path") } }',
    ]) expect(findLocalResolution('gradle', snippet), snippet).toContain(BAD);
    for (const ok of [
      'maven { url "https://repo.example.com/maven" }',
      "maven { url 'https://repo.example.com/maven' }",
      'maven { url = uri("https://repo.example.com/maven") }',
      'maven { setUrl("https://repo.example.com/maven") }',
      'repositories { google(); mavenCentral() }',
    ]) expect(findLocalResolution('gradle', ok), ok).toEqual([]);
    expect(findLocalResolution('swift', '.package(path: "../../bugsee-spm")')).toEqual(['.package(path:)']);
    expect(findLocalResolution('swift', '.package(name: "x", path: "../x")')).toEqual(['.package(path:)']);
    expect(findLocalResolution('pod', "pod 'X', :path => '../x'")).toEqual([':path =>']);
    expect(findLocalResolution('pod', "s.source = { :git => 'file:///x' }")).toEqual([':git =>']);
    expect(findLocalResolution('swift', '.package(url: "https://github.com/bugsee/spm", exact: "7.1.0")')).toEqual([]);
    expect(findLocalResolution('pod', "s.source = { :http => 'https://download.bugsee.com/x.zip', :sha256 => 'a' }")).toEqual([]);
  });
});
// ci path-filter probe (throwaway)
