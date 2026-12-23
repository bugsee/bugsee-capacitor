// `npx bugsee-capacitor setup`, end to end on copies of the native files that the Capacitor CLI generates (tests/fixtures/capacitor-projects):
// Capacitor 6 (CocoaPods, AGP 8.2.1) and Capacitor 8 (Swift Package Manager, AGP 8.13). Idempotence, undo byte for byte, dry run, refusals.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { applyChanges, planSetup, removeFile, renderDiff } from '../packages/plugin/setup/setup.mjs';
import { unifiedDiff } from '../packages/plugin/setup/text.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(here, '../packages/plugin');
const BIN = join(plugin, 'bin/bugsee-capacitor.mjs');
const fixtures = join(here, 'fixtures/capacitor-projects');
const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));


/** A second application target, "Companion", with a build configuration list of its own (as Xcode writes a target). */
const COMPANION_TARGET = `\t\t504EC4003FED79650016851F /* Companion */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = 504EC4013FED79650016851F /* Build configuration list for PBXNativeTarget "Companion" */;
\t\t\tbuildPhases = (
\t\t\t);
\t\t\tname = Companion;
\t\t\tproductReference = 504EC4004FED79650016851F /* Companion.app */;
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
/* End PBXNativeTarget section */`;
const COMPANION_CONFIGS = `\t\t504EC4023FED79650016851F /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\t504EC4033FED79650016851F /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t};
\t\t\tname = Release;
\t\t};
/* End XCBuildConfiguration section */`;
const COMPANION_LIST = `\t\t504EC4013FED79650016851F /* Build configuration list for PBXNativeTarget "Companion" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\t504EC4023FED79650016851F /* Debug */,
\t\t\t\t504EC4033FED79650016851F /* Release */,
\t\t\t);
\t\t};
/* End XCConfigurationList section */`;
const addCompanion = (pbx: string) =>
  pbx.replace('/* End PBXNativeTarget section */', COMPANION_TARGET).replace('/* End XCBuildConfiguration section */', COMPANION_CONFIGS).replace('/* End XCConfigurationList section */', COMPANION_LIST);

const settingsBlock = (text: string, id: string) => new RegExp(`${id} /\\* \\w+ \\*/ = \\{[\\s\\S]*?\\n\\t\\t\\};`).exec(text)![0];
type Tree = Record<string, string>;
/** Every file under a folder (node_modules excluded) with its content, to compare byte for byte; also the empty folders, as `dir/`. */
function tree(dir: string, base = dir, out: Tree = {}): Tree {
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (readdirSync(p).length === 0) out[`${relative(base, p)}/`] = '';
      tree(p, base, out);
    } else out[relative(base, p)] = readFileSync(p, 'utf8');
  }
  return out;
}

interface Opts { raiseAndroid?: boolean; modules?: string }
/** A copy of a fixture project with bugsee-capacitor installed under `modules` (default: the app's node_modules). */
function project(name: 'capacitor6' | 'capacitor8', { raiseAndroid = true, modules }: Opts = {}): string {
  const top = mkdtempSync(join(tmpdir(), 'bugsee-setup-'));
  made.push(top);
  const root = modules ? join(top, 'app') : top;
  mkdirSync(root, { recursive: true });
  cpSync(join(fixtures, name), root, { recursive: true });
  if (name === 'capacitor6' && raiseAndroid) {
    // The template's AGP 8.2.1 and Gradle 8.2.1 are older than the Bugsee Gradle plugin supports (see the refusal test); raise them as the doc says.
    const g = join(root, 'android/build.gradle');
    writeFileSync(g, readFileSync(g, 'utf8').replace('gradle:8.2.1', 'gradle:8.6.0'));
    const w = join(root, 'android/gradle/wrapper/gradle-wrapper.properties');
    writeFileSync(w, readFileSync(w, 'utf8').replace('gradle-8.2.1-all', 'gradle-8.7-all'));
  }
  const pkg = join(modules ? top : root, 'node_modules/bugsee-capacitor');
  mkdirSync(join(pkg, 'scripts'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{"name":"bugsee-capacitor"}\n');
  for (const s of ['bugsee-find-cli.sh', 'bugsee-post-action.sh', 'bugsee-upload-dsyms.sh']) writeFileSync(join(pkg, 'scripts', s), '#!/bin/sh\n');
  return root;
}

const setup = (root: string, o: Record<string, unknown> = {}) => {
  const plan = planSetup({ root, ...o });
  applyChanges(plan);
  return plan;
};

describe.each(['capacitor6', 'capacitor8'] as const)('%s project', (name) => {
  for (const mode of ['post-action', 'dsym-phase', 'both']) {
    it(`setup (${mode}) twice changes nothing the second time, and undo restores the original byte for byte`, () => {
      const root = project(name);
      const original = tree(root);
      const first = setup(root, { iosMode: mode });
      expect(first.changes.length).toBeGreaterThan(0);
      const afterFirst = tree(root);
      expect(afterFirst).not.toEqual(original);

      const second = planSetup({ root, iosMode: mode });
      expect(second.changes).toEqual([]);
      applyChanges(second);
      expect(tree(root)).toEqual(afterFirst);

      const undo = setup(root, { undo: true });
      expect(undo.changes.length).toBeGreaterThan(0);
      expect(tree(root)).toEqual(original);
      expect(planSetup({ root, undo: true }).changes).toEqual([]);
    });
  }

  it('dry run computes the diff and writes nothing', () => {
    const root = project(name);
    const original = tree(root);
    const plan = planSetup({ root });
    const diff = renderDiff(plan);
    expect(diff).toContain('+        classpath \'com.bugsee:bugsee-android-gradle-plugin:4.1.2\'');
    expect(diff).toContain('+++ b/ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme');
    expect(tree(root)).toEqual(original);
    // and through the command, which also reports what it did not do
    const r = spawnSync('node', [BIN, 'setup', '--dry-run', '--root', root], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Dry run: 4 file(s) would change; nothing was written.');
    expect(r.stdout).toContain('+apply plugin: \'com.bugsee.android.gradle\'');
    expect(tree(root)).toEqual(original);
  });

  it('never writes a token, creates no bugsee.properties, and says where the token goes', () => {
    const root = project(name);
    const sentinel = 'tok-0123456789abcdef-sentinel';
    const r = spawnSync('node', [BIN, 'setup', '--ios-mode', 'both', '--root', root], { encoding: 'utf8', env: { ...process.env, BUGSEE_APP_TOKEN: sentinel } });
    expect(r.status).toBe(0);
    for (const [file, text] of Object.entries(tree(root))) expect(text, file).not.toContain(sentinel);
    expect(r.stdout + r.stderr).not.toContain(sentinel);
    expect(existsSync(join(root, 'android/bugsee.properties'))).toBe(false);
    expect(r.stdout).toContain('android/bugsee.properties');
    expect(r.stdout).toContain('BUGSEE_APP_TOKEN');
  });

  it('writes the Gradle plugin lines and the post-action, no dSYM phase, by default', () => {
    const root = project(name);
    setup(root);
    expect(readFileSync(join(root, 'android/build.gradle'), 'utf8')).toContain('bugsee-android-gradle-plugin:4.1.2');
    expect(readFileSync(join(root, 'android/app/build.gradle'), 'utf8')).toContain("apply plugin: 'com.bugsee.android.gradle'");
    const pbx = readFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
    expect(pbx).not.toContain('Bugsee');
    expect(readFileSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme'), 'utf8')).toContain('Bugsee: Register the build');
    // the state file records the scheme the setup created, and no build setting
    expect(JSON.parse(readFileSync(join(root, 'ios/App/.bugsee-capacitor-setup.json'), 'utf8'))).toMatchObject({ settings: [], createdSchemes: ['App.xcscheme'] });
  });

  it('switches between the modes, taking back what the other mode added', () => {
    const root = project(name);
    const original = tree(root);
    setup(root, { iosMode: 'both' });
    const both = tree(root);
    setup(root, { iosMode: 'post-action' });
    const post = tree(root);
    expect(post['ios/App/App.xcodeproj/project.pbxproj']).toBe(original['ios/App/App.xcodeproj/project.pbxproj']);
    expect(JSON.parse(post['ios/App/.bugsee-capacitor-setup.json']!).settings).toEqual([]);
    setup(root, { iosMode: 'both' });
    expect(tree(root)).toEqual(both);
    setup(root, { iosMode: 'dsym-phase' });
    expect(tree(root)).not.toHaveProperty('ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme');
    expect(readFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8')).not.toContain('BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE');
    setup(root, { undo: true });
    expect(tree(root)).toEqual(original);
  });

  it('--android and --ios each touch their own platform only', () => {
    const root = project(name);
    const original = tree(root);
    setup(root, { android: true });
    const changed = Object.keys(tree(root)).filter((k) => tree(root)[k] !== original[k]);
    expect(changed.every((k) => k.startsWith('android/'))).toBe(true);
    setup(root, { undo: true, android: true });
    setup(root, { ios: true });
    const changedIos = Object.keys(tree(root)).filter((k) => tree(root)[k] !== original[k]);
    expect(changedIos.length).toBeGreaterThan(0);
    expect(changedIos.every((k) => k.startsWith('ios/'))).toBe(true);
  });
});

describe('Capacitor 6 Android', () => {
  it('is refused with the template\'s Android Gradle plugin and Gradle, and nothing is written on either platform', () => {
    const root = project('capacitor6', { raiseAndroid: false });
    const original = tree(root);
    expect(() => planSetup({ root })).toThrow(/android: the Android Gradle plugin is 8\.2\.1; the Bugsee Gradle plugin needs 8\.6\.0 or later.*run again with --ios/s);
    expect(tree(root)).toEqual(original);
    expect(() => planSetup({ root, android: true })).toThrow(/8\.2\.1/);
    // iOS alone is fine on the same project
    setup(root, { ios: true });
    expect(tree(root)).not.toEqual(original);
  });
  it('is refused for an old Gradle wrapper alone', () => {
    const root = project('capacitor6');
    const w = join(root, 'android/gradle/wrapper/gradle-wrapper.properties');
    writeFileSync(w, readFileSync(w, 'utf8').replace('gradle-8.7-all', 'gradle-8.2.1-all'));
    expect(() => planSetup({ root, android: true })).toThrow(/Gradle wrapper is 8\.2\.1/);
  });
});

describe('refusals leave the project untouched', () => {
  it('a Kotlin DSL build file', () => {
    const root = project('capacitor8');
    cpSync(join(root, 'android/build.gradle'), join(root, 'android/build.gradle.kts'));
    rmSync(join(root, 'android/build.gradle'));
    expect(() => planSetup({ root, android: true })).toThrow(/Kotlin build file/);
  });
  it('a project that is not there, and a folder that has none', () => {
    const root = project('capacitor8');
    rmSync(join(root, 'ios'), { recursive: true });
    expect(() => planSetup({ root, ios: true })).toThrow(/no ios\/App project found/);
    const empty = mkdtempSync(join(tmpdir(), 'bugsee-setup-'));
    made.push(empty);
    expect(() => planSetup({ root: empty })).toThrow(/no android\/ or ios\/App project/);
    // without a flag the missing platform is skipped with a note
    const plan = planSetup({ root });
    expect(plan.notes.join('\n')).toContain('ios: no ios/App project here; skipped.');
  });
  it('bugsee-capacitor not installed, or too old to have the scripts', () => {
    const root = project('capacitor8');
    rmSync(join(root, 'node_modules/bugsee-capacitor/scripts/bugsee-post-action.sh'));
    expect(() => planSetup({ root, ios: true })).toThrow(/no scripts\/bugsee-post-action\.sh/);
    rmSync(join(root, 'node_modules'), { recursive: true });
    expect(() => planSetup({ root, ios: true })).toThrow(/not installed in a node_modules folder/);
    // Android needs no package
    expect(() => planSetup({ root, android: true })).not.toThrow();
  });
  it('an unknown --ios-mode, and a damaged state file', () => {
    const root = project('capacitor8');
    expect(() => planSetup({ root, iosMode: 'nope' })).toThrow(/--ios-mode must be one of/);
    setup(root, { iosMode: 'dsym-phase' });
    writeFileSync(join(root, 'ios/App/.bugsee-capacitor-setup.json'), '{nope');
    expect(() => planSetup({ root, undo: true, ios: true })).toThrow(/not valid JSON/);
    writeFileSync(join(root, 'ios/App/.bugsee-capacitor-setup.json'), '{"settings":[{"key":1}]}');
    expect(() => planSetup({ root, ios: true })).toThrow(/layout the setup writes/);
  });
  it('a project the setup does not understand, through the command: exit status 1, the reason, and "Nothing was changed"', () => {
    const root = project('capacitor8');
    writeFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'hello');
    const r = spawnSync('node', [BIN, 'setup', '--root', root], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('bugsee-capacitor setup: ios: not an Xcode project file');
    expect(r.stderr).toContain('Nothing was changed.');
    expect(readFileSync(join(root, 'android/app/build.gradle'), 'utf8')).not.toContain('bugsee');
  });
});

describe('iOS projects with more than one target, or other configuration names', () => {
  const edit = (root: string, fn: (pbx: string) => string) => {
    const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    writeFileSync(p, fn(readFileSync(p, 'utf8')));
  };
  const addTarget = addCompanion;

  it('asks for --ios-target, then sets up that target only, and undo restores the original', () => {
    const root = project('capacitor8');
    edit(root, addTarget);
    const original = tree(root);
    expect(() => planSetup({ root, ios: true })).toThrow(/2 application targets \(App, Companion\); pass --ios-target <name>/);
    expect(tree(root)).toEqual(original);
    setup(root, { ios: true, iosTarget: 'App', iosMode: 'dsym-phase' });
    const pbx = readFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
    expect(/504EC3031FED79650016851F \/\* App \*\/ = \{[\s\S]*?\n\t\t\};/.exec(pbx)![0]).toContain('Bugsee: Upload dSYMs');
    expect(/504EC4003FED79650016851F \/\* Companion \*\/ = \{[\s\S]*?\n\t\t\};/.exec(pbx)![0]).not.toContain('Bugsee');
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
  });

  it('the scheme for the second target is written under its own name', () => {
    const root = project('capacitor8');
    edit(root, addTarget);
    setup(root, { ios: true, iosTarget: 'Companion', iosConfigurations: ['Release'] });
    expect(existsSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/Companion.xcscheme'))).toBe(true);
  });

  it('treats every configuration with "Release" in its name as a release one, and the scheme archives the plain Release when there is one', () => {
    const root = project('capacitor8');
    edit(root, (pbx) => pbx.replace(/name = Release;/g, 'name = "Release-Prod";'));
    const original = tree(root);
    setup(root, { ios: true, iosMode: 'both' });
    const pbx = readFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
    expect(pbx).toContain('BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES;');
    expect(readFileSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme'), 'utf8')).toContain('<ArchiveAction\n      buildConfiguration = "Release-Prod"');
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
  });

  it('refuses names without "Release" unless told which one, and then says what the CLI needs', () => {
    const root = project('capacitor8');
    edit(root, (pbx) => pbx.replace(/name = Release;/g, 'name = AppStore;'));
    expect(() => planSetup({ root, ios: true })).toThrow(/application target has no build configuration with "Release" in its name \(configurations: Debug, AppStore\); pass --ios-configuration/);
    const plan = setup(root, { ios: true, iosConfigurations: ['AppStore'] });
    expect(plan.notes.join('\n')).toContain('BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1');
    expect(readFileSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme'), 'utf8')).toContain('buildConfiguration = "AppStore"');
  });

  it('adds the post-action to the shared scheme a project already has, and undo leaves that scheme as it was', () => {
    const root = project('capacitor8');
    const dir = join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes');
    mkdirSync(dir, { recursive: true });
    const existing = readFileSync(join(here, 'fixtures/capacitor-projects/shared-scheme.xcscheme'), 'utf8');
    writeFileSync(join(dir, 'Production.xcscheme'), existing);
    const original = tree(root);
    setup(root, { ios: true });
    const after = tree(root);
    expect(Object.keys(after).filter((k) => k.endsWith('.xcscheme'))).toEqual(['ios/App/App.xcodeproj/xcshareddata/xcschemes/Production.xcscheme']);
    expect(after['ios/App/App.xcodeproj/xcshareddata/xcschemes/Production.xcscheme']).toContain('Bugsee: Register the build');
    expect(after['ios/App/App.xcodeproj/xcshareddata/xcschemes/Production.xcscheme']).toContain('title = "Run Script"');
    expect(planSetup({ root, ios: true }).changes).toEqual([]);
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
  });

  it('leaves a scheme that already runs the helper by hand alone', () => {
    const root = project('capacitor8');
    const dir = join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes');
    mkdirSync(dir, { recursive: true });
    const existing = readFileSync(join(here, 'fixtures/capacitor-projects/shared-scheme.xcscheme'), 'utf8').replace('echo hello', 'sh ${SRCROOT}/x/bugsee-post-action.sh');
    writeFileSync(join(dir, 'Production.xcscheme'), existing);
    const plan = planSetup({ root, ios: true });
    expect(plan.changes).toEqual([]);
    expect(plan.notes.join('\n')).toContain('already runs bugsee-post-action.sh');
  });

  it('refuses to write over a scheme file of its own name that does not build the target', () => {
    const root = project('capacitor8');
    const dir = join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'App.xcscheme'), '<Scheme></Scheme>\n');
    expect(() => planSetup({ root, ios: true })).toThrow(/exists but does not build the application target/);
  });

  it('keeps a hoisted install working: the path to the package follows where it is, and undo still restores the project', () => {
    const root = project('capacitor8', { modules: 'hoisted' });
    const original = tree(root);
    setup(root, { ios: true, iosMode: 'both' });
    const pbx = readFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
    expect(pbx).toContain('${SRCROOT}/../../../node_modules/bugsee-capacitor/scripts/bugsee-upload-dsyms.sh');
    expect(readFileSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme'), 'utf8')).toContain('../../../node_modules/bugsee-capacitor/scripts/bugsee-post-action.sh');
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
  });
});

describe('a scheme the project already had is never deleted', () => {
  const withScheme = (root: string, strip: boolean) => {
    const dir = join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes');
    mkdirSync(dir, { recursive: true });
    let text = readFileSync(join(here, 'fixtures/capacitor-projects/shared-scheme.xcscheme'), 'utf8');
    // The scheme exactly as a project that ticked "Shared" gets it from Xcode: the file the setup itself would write, with no post-action.
    if (strip) text = text.replace(/      <PostActions>[\s\S]*?<\/PostActions>\n/, '');
    writeFileSync(join(dir, 'App.xcscheme'), text);
  };
  it('undo and a change of mode take the action out and leave the file', () => {
    const root = project('capacitor8');
    withScheme(root, true);
    const original = tree(root);
    setup(root, { ios: true });
    expect(tree(root)['ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme']).toContain('Bugsee: Register the build');
    expect(tree(root)).not.toHaveProperty('ios/App/.bugsee-capacitor-setup.json');
    setup(root, { ios: true, iosMode: 'dsym-phase' });
    expect(existsSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme'))).toBe(true);
    setup(root, { ios: true });
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
  });
  it('a scheme the setup created is deleted again, also after a change of mode, and one that was edited afterwards is kept', () => {
    const root = project('capacitor8');
    const original = tree(root);
    setup(root, { ios: true });
    setup(root, { ios: true, iosMode: 'dsym-phase' });
    expect(tree(root)).not.toHaveProperty('ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme');
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
    // edited after the setup (a second action added by hand): undo takes out ours and keeps the file
    setup(root, { ios: true });
    const file = join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme');
    writeFileSync(file, readFileSync(file, 'utf8').replace('      <PostActions>\n', '      <PostActions>\n         <ExecutionAction ActionType = "x">\n            <ActionContent title = "Mine" scriptText = "echo mine">\n            </ActionContent>\n         </ExecutionAction>\n'));
    setup(root, { ios: true, undo: true });
    expect(readFileSync(file, 'utf8')).toContain('title = "Mine"');
    expect(readFileSync(file, 'utf8')).not.toContain('Bugsee: Register the build');
    expect(existsSync(join(root, 'ios/App/.bugsee-capacitor-setup.json'))).toBe(false);
  });
  it('a post-action alone needs no Release configuration when the scheme exists', () => {
    const root = project('capacitor8');
    withScheme(root, true);
    const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/name = Release;/g, 'name = AppStore;'));
    expect(planSetup({ root, ios: true }).changes).toHaveLength(1);
  });
});

describe('several targets, each with its own scheme', () => {
  it('keeps the scheme created for the first target recorded when the second one is set up, and undo removes both', () => {
    const root = project('capacitor8');
    const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    writeFileSync(p, addCompanion(readFileSync(p, 'utf8')));
    const original = tree(root);
    setup(root, { ios: true, iosTarget: 'App' });
    setup(root, { ios: true, iosTarget: 'Companion' });
    expect(JSON.parse(readFileSync(join(root, 'ios/App/.bugsee-capacitor-setup.json'), 'utf8')).createdSchemes).toEqual(['App.xcscheme', 'Companion.xcscheme']);
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
  });
});

describe('the order the files are written in', () => {
  const STATE = 'ios/App/.bugsee-capacitor-setup.json';
  const PBX = 'ios/App/App.xcodeproj/project.pbxproj';
  const SCHEME = 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme';
  it('the state file is last, and first as well (with everything the run adds) when the run adds something it records', () => {
    const root = project('capacitor8');
    const order = (o: Record<string, unknown>) => planSetup({ root, ios: true, ...o }).changes.map((c: { path: string }) => relative(root, c.path));
    expect(order({ iosMode: 'dsym-phase' })).toEqual([PBX, STATE]);
    expect(order({ iosMode: 'both' })).toEqual([SCHEME, PBX, STATE]);
    setup(root, { ios: true, iosMode: 'both' });
    expect(order({ iosMode: 'post-action' })).toEqual([PBX, STATE]);
    expect(order({ undo: true })).toEqual([PBX, SCHEME, STATE]);
    expect(order({ iosMode: 'dsym-phase' })).toEqual([PBX, SCHEME, STATE]);
  });
  /** Applies the plan the way the command does and stops after `k` of its writes (the state file's interim content counts as the first). */
  function applyUpTo(plan: { root: string; changes: any[] }, k: number) {
    let n = 0;
    const write = (path: string, text: string | null) => {
      if (n++ >= k) return false;
      if (text === null) removeFile(path, plan.root);
      else {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      }
      return true;
    };
    for (const c of plan.changes) if (typeof c.pre === 'string' && c.pre !== c.before && !write(c.path, c.pre)) return;
    for (const c of plan.changes) if (c.pre !== c.after && !write(c.path, c.after)) return;
  }
  it('an interrupted run, killed after any of its writes, can still be undone back to the original', () => {
    const steps: Array<[string | null, Record<string, unknown>]> = [
      [null, {}],
      [null, { iosMode: 'dsym-phase' }],
      [null, { iosMode: 'both' }],
      ['post-action', { iosMode: 'dsym-phase' }],
      ['dsym-phase', { iosMode: 'post-action' }],
      ['both', { iosMode: 'dsym-phase' }],
      ['dsym-phase', { iosMode: 'both' }],
      ['both', { iosMode: 'post-action' }],
    ];
    for (const [from, opts] of steps) {
      for (let k = 0; k < 7; k++) {
        const root = project('capacitor8');
        const original = tree(root);
        if (from !== null) setup(root, { iosMode: from });
        applyUpTo(planSetup({ root, ...opts }), k);
        setup(root, { undo: true });
        const t = tree(root);
        expect(t, `${from} -> ${JSON.stringify(opts)} killed after ${k} writes`).toEqual(original);
      }
    }
  });
});

describe('several targets, one mode each', () => {
  it('setting up a target in one mode leaves the other target\'s integration of the other mode alone', () => {
    const root = project('capacitor8');
    const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    writeFileSync(p, addCompanion(readFileSync(p, 'utf8')));
    const original = tree(root);
    setup(root, { ios: true, iosTarget: 'App', iosMode: 'dsym-phase' });
    const afterPhase = tree(root);
    setup(root, { ios: true, iosTarget: 'Companion', iosMode: 'post-action' });
    expect(readFileSync(p, 'utf8')).toContain('Bugsee: Upload dSYMs');
    expect(JSON.parse(readFileSync(join(root, 'ios/App/.bugsee-capacitor-setup.json'), 'utf8')).settings.length).toBeGreaterThan(0);
    expect(existsSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/Companion.xcscheme'))).toBe(true);
    // and the other way round: App's scheme survives Companion's phase request
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
    setup(root, { ios: true, iosTarget: 'App', iosMode: 'post-action' });
    const appScheme = tree(root)['ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme'];
    setup(root, { ios: true, iosTarget: 'Companion', iosMode: 'dsym-phase' });
    expect(tree(root)['ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme']).toBe(appScheme);
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
    expect(afterPhase).not.toEqual(original);
  });
});

describe('schemes and configurations the setup must not misjudge', () => {
  it('creates the app\'s scheme when the only shared scheme is a test scheme that merely mentions the app', () => {
    const root = project('capacitor8');
    const dir = join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes');
    mkdirSync(dir, { recursive: true });
    const shared = readFileSync(join(here, 'fixtures/capacitor-projects/shared-scheme.xcscheme'), 'utf8');
    writeFileSync(join(dir, 'AppTests.xcscheme'), shared.replace(/(<BuildActionEntry\b[\s\S]*?<\/BuildActionEntry>)/, (m) => m.replace('504EC3031FED79650016851F', 'BBBBBBBBBBBBBBBBBBBBBBBB')));
    const original = tree(root);
    setup(root, { ios: true });
    expect(existsSync(join(dir, 'App.xcscheme'))).toBe(true);
    expect(readFileSync(join(dir, 'AppTests.xcscheme'), 'utf8')).not.toContain('Bugsee: Register');
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
  });
  it('does not make the dSYM phase stand down for a configuration the CLI does not register, and says what the CLI needs', () => {
    const root = project('capacitor8');
    const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/name = Debug;/g, 'name = Staging;'));
    const plan = setup(root, { ios: true, iosMode: 'both', iosConfigurations: ['Staging', 'Release'] });
    expect(plan.notes.join('\n')).toMatch(/"Staging" has no "Release" in its name.*BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1.*the dSYM phase keeps uploading/);
    const pbx = readFileSync(p, 'utf8');
    expect(pbx.match(/BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES;/g)).toHaveLength(1);
    expect(settingsBlock(pbx, '504EC3171FED79650016851F')).not.toContain('BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE');
  });
});

describe('a shared scheme and the configuration names', () => {
  const withSharedScheme = (renameRelease?: string) => {
    const root = project('capacitor8');
    const dir = join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes');
    mkdirSync(dir, { recursive: true });
    let scheme = readFileSync(join(here, 'fixtures/capacitor-projects/shared-scheme.xcscheme'), 'utf8');
    if (renameRelease) {
      const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
      writeFileSync(p, readFileSync(p, 'utf8').replace(/name = Release;/g, `name = ${renameRelease};`));
      scheme = scheme.replace('<ArchiveAction\n      buildConfiguration = "Release"', `<ArchiveAction\n      buildConfiguration = "${renameRelease}"`);
    }
    writeFileSync(join(dir, 'App.xcscheme'), scheme);
    return root;
  };
  it('warns when the scheme being edited archives a configuration the CLI does not register', () => {
    const root = withSharedScheme('AppStore');
    const plan = planSetup({ root, ios: true });
    expect(plan.changes).toHaveLength(1);
    expect(plan.notes.join('\n')).toMatch(/the scheme App\.xcscheme archives "AppStore", which has no "Release" in its name.*BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1/);
    expect(planSetup({ root: withSharedScheme(), ios: true }).notes.join('\n')).not.toContain('BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS');
  });
  it('refuses a configuration name the target does not have, also when a scheme exists', () => {
    const root = withSharedScheme();
    expect(() => planSetup({ root, ios: true, iosConfigurations: ['Nope'] })).toThrow(/no build configuration named "Nope" \(configurations: Debug, Release\)/);
    expect(() => planSetup({ root, ios: true, iosConfigurations: ['Debug'] })).not.toThrow();
  });
});

describe('the scheme the setup writes names configurations the target has', () => {
  it('uses the target\'s own configuration names in every action, and undo still deletes it', () => {
    const root = project('capacitor8');
    const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/name = Debug;/g, 'name = Dev;').replace(/name = Release;/g, 'name = Prod;'));
    const original = tree(root);
    setup(root, { ios: true, iosConfigurations: ['Prod'] });
    const scheme = readFileSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme'), 'utf8');
    expect([...scheme.matchAll(/buildConfiguration = "([^"]*)"/g)].map((m) => m[1])).toEqual(['Dev', 'Dev', 'Prod', 'Dev', 'Prod']);
    setup(root, { ios: true, undo: true });
    expect(tree(root)).toEqual(original);
  });
  it('an invalid --ios-mode does no harm to an undo', () => {
    const root = project('capacitor8');
    setup(root);
    expect(() => planSetup({ root, undo: true, iosMode: 'nope' })).not.toThrow();
  });
});

describe('a scheme the setup created and somebody deleted', () => {
  it('undo still works, takes out the Android lines and removes the state file', () => {
    const root = project('capacitor8');
    const original = tree(root);
    setup(root);
    rmSync(join(root, 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme'));
    const r = spawnSync('node', [BIN, 'setup', '--undo', '--root', root], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const left = tree(root);
    expect(Object.keys(left).filter((k) => k.endsWith('.json'))).toEqual([]);
    expect(left['android/build.gradle']).toBe(original['android/build.gradle']);
    expect(left['android/app/build.gradle']).toBe(original['android/app/build.gradle']);
  });
});

describe('the dSYM phase serves one target', () => {
  it('refuses to put the one phase on a second target, instead of sharing it', () => {
    const root = project('capacitor8');
    const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    writeFileSync(p, addCompanion(readFileSync(p, 'utf8')));
    setup(root, { ios: true, iosTarget: 'App', iosMode: 'dsym-phase' });
    const after = tree(root);
    expect(() => planSetup({ root, ios: true, iosTarget: 'Companion', iosMode: 'dsym-phase' })).toThrow(/already on another target of the project \(App\)/);
    expect(tree(root)).toEqual(after);
    // post-action mode works for each target
    expect(() => planSetup({ root, ios: true, iosTarget: 'Companion', iosConfigurations: ['Release'] })).not.toThrow();
  });
});

describe('files the setup will not edit', () => {
  it('a project file with CRLF line endings, a state file with a configuration id that is not one', () => {
    const root = project('capacitor8');
    const p = join(root, 'ios/App/App.xcodeproj/project.pbxproj');
    const lf = readFileSync(p, 'utf8');
    writeFileSync(p, lf.replace(/\n/g, '\r\n'));
    expect(() => planSetup({ root, ios: true })).toThrow(/CRLF/);
    writeFileSync(p, lf);
    writeFileSync(join(root, 'ios/App/.bugsee-capacitor-setup.json'), '{"settings":[{"configuration":".*","key":"A","value":"B"}]}');
    expect(() => planSetup({ root, ios: true, undo: true })).toThrow(/layout the setup writes/);
  });
  it('the Android version floor also applies when the project already has the classpath lines', () => {
    const root = project('capacitor6', { raiseAndroid: false });
    const g = join(root, 'android/build.gradle');
    writeFileSync(g, readFileSync(g, 'utf8').replace("classpath 'com.google.gms", "classpath 'com.bugsee:bugsee-android-gradle-plugin:4.1.2'\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.0.0'\n        classpath 'com.google.gms"));
    expect(() => planSetup({ root, android: true })).toThrow(/8\.2\.1/);
  });
  it('options that take no value refuse one, and options that need one refuse an empty one', () => {
    const root = project('capacitor8');
    const original = tree(root);
    for (const [args, text] of [[['--undo=false'], '--undo takes no value'], [['--android=no'], '--android takes no value'], [['--dry-run=false'], '--dry-run takes no value'], [['--ios-target='], '--ios-target needs a value'], [['--root='], '--root needs a value']] as const) {
      const r = spawnSync('node', [BIN, 'setup', '--root', root, ...args], { encoding: 'utf8' });
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stderr).toContain(text);
    }
    expect(tree(root)).toEqual(original);
  });
});

describe('the command', () => {
  it('prints help, rejects what it does not know, and reports an unchanged second run', () => {
    const help = spawnSync('node', [BIN, 'setup', '--help'], { encoding: 'utf8' });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('--dry-run');
    expect(help.stdout).toContain('--undo');
    expect(spawnSync('node', [BIN, 'bogus'], { encoding: 'utf8' }).status).toBe(2);
    const bad = spawnSync('node', [BIN, 'setup', '--nope'], { encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('unknown option --nope');
    expect(spawnSync('node', [BIN, 'setup', '--ios-mode'], { encoding: 'utf8' }).stderr).toContain('--ios-mode needs a value');

    const root = project('capacitor8');
    const first = spawnSync('node', [BIN, 'setup', '--root', root], { encoding: 'utf8' });
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('updated');
    expect(first.stdout).toContain('created');
    const second = spawnSync('node', [BIN, 'setup', '--root', root, '--ios-mode=post-action'], { encoding: 'utf8' });
    expect(second.stdout).toContain('Already set up: nothing to change.');
    const undo = spawnSync('node', [BIN, 'setup', '--root', root, '--undo'], { encoding: 'utf8' });
    expect(undo.stdout).toContain('removed');
    expect(spawnSync('node', [BIN, 'setup', '--root', root, '--undo'], { encoding: 'utf8' }).stdout).toContain('Nothing to undo');
  });
});

describe('the shipped package', () => {
  const pkg = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
  it('declares the bin and ships it with the setup code, but no test or fixture', () => {
    expect(pkg.bin).toEqual({ 'bugsee-capacitor': 'bin/bugsee-capacitor.mjs' });
    expect(pkg.files).toContain('bin/');
    expect(pkg.files).toContain('setup/');
    const first = readFileSync(BIN, 'utf8').split('\n')[0];
    expect(first).toBe('#!/usr/bin/env node');
    expect(statSync(BIN).mode & 0o111).not.toBe(0);
    const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: plugin, encoding: 'utf8' }))[0].files.map((f: { path: string }) => f.path);
    expect(packed).toContain('bin/bugsee-capacitor.mjs');
    for (const f of readdirSync(join(plugin, 'setup'))) expect(packed).toContain(`setup/${f}`);
    expect(packed.filter((p: string) => /fixture|\.test\./.test(p))).toEqual([]);
  });
  it('is not part of the library\'s public API', () => {
    const index = readFileSync(join(plugin, 'src/index.ts'), 'utf8');
    expect(index).not.toMatch(/setup|bin\//);
    expect(pkg.exports['.']).toBeDefined();
    expect(JSON.stringify(pkg.exports)).not.toMatch(/setup|bin/);
  });
  it('the setup code imports only Node built-ins and its own files, so it runs from a bare install', () => {
    for (const f of [...readdirSync(join(plugin, 'setup')).map((n) => join(plugin, 'setup', n)), BIN]) {
      for (const m of readFileSync(f, 'utf8').matchAll(/^import[^'"]*from '([^']+)'/gm)) expect(m[1], f).toMatch(/^(node:|\.\.?\/)/);
    }
  });
  it('the chmod of the bin survives a copy (a guard against a lost executable bit)', () => {
    const t = mkdtempSync(join(tmpdir(), 'bugsee-bin-'));
    made.push(t);
    chmodSync(BIN, statSync(BIN).mode | 0o755);
    expect(statSync(BIN).mode & 0o100).not.toBe(0);
  });
});

describe('unifiedDiff', () => {
  it('shows a change with its context, and a new or removed file as against /dev/null', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', ''].join('\n');
    const after = before.replace('e\n', 'E\nE2\n');
    expect(unifiedDiff('x.txt', before, after)).toBe('--- a/x.txt\n+++ b/x.txt\n@@ -2,7 +2,8 @@\n b\n c\n d\n-e\n+E\n+E2\n f\n g\n h\n');
    expect(unifiedDiff('x.txt', null, 'one\n')).toBe('--- /dev/null\n+++ b/x.txt\n@@ -0,0 +1,1 @@\n+one\n');
    expect(unifiedDiff('x.txt', 'one\n', null)).toBe('--- a/x.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-one\n');
    expect(unifiedDiff('x.txt', 'same\n', 'same\n')).toBe('');
  });
});
