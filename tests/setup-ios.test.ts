// The iOS half of `bugsee-capacitor setup`: the edits to the Xcode project file and the schemes (moved here from the Playground's patcher, which now
// calls the same code), their undo, and the refusals.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DSYM_PHASE_INPUTS, DSYM_PHASE_NAME, DSYM_PHASE_SCRIPT, POST_ACTION_SCRIPT, POST_ACTION_TITLE, SKIP_DSYM_PHASE_SETTING, addPostAction, freshScheme, hasForeignPostAction,
  hasOwnPostAction, isSetupScheme, patchProject, schemeBuildsTarget, postActionScript, releaseConfigurations, removePostAction, schemeInfo, selectTarget, targetConfigurations,
} from '../packages/plugin/setup/ios.mjs';
import { SetupRefusal } from '../packages/plugin/setup/text.mjs';

const docsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../docs');

// The shape of a Capacitor 8 (SPM) app project: no shell phases at all.
const PBX = `// !$*UTF8*$!
{
\tobjects = {

/* Begin PBXNativeTarget section */
\t\t504EC3031FED79650016851F /* App */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = 504EC3161FED79650016851F /* Build configuration list for PBXNativeTarget "App" */;
\t\t\tbuildPhases = (
\t\t\t\t504EC3001FED79650016851F /* Sources */,
\t\t\t\t504EC3011FED79650016851F /* Frameworks */,
\t\t\t\t504EC3021FED79650016851F /* Resources */,
\t\t\t);
\t\t\tname = App;
\t\t\tproductReference = 504EC3041FED79650016851F /* App.app */;
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
/* End PBXNativeTarget section */

/* Begin PBXSourcesBuildPhase section */
\t\t504EC3001FED79650016851F /* Sources */ = {
\t\t\tisa = PBXSourcesBuildPhase;
\t\t};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
\t\t504EC3141FED79650016851F /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tDEBUG_INFORMATION_FORMAT = dwarf;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\t504EC3151FED79650016851F /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";
\t\t\t};
\t\t\tname = Release;
\t\t};
\t\t504EC3171FED79650016851F /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\t504EC3181FED79650016851F /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"@executable_path/Frameworks",
\t\t\t\t);
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t};
\t\t\tname = Release;
\t\t};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
\t\t504EC2FF1FED79650016851F /* Build configuration list for PBXProject "App" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\t504EC3141FED79650016851F /* Debug */,
\t\t\t\t504EC3151FED79650016851F /* Release */,
\t\t\t);
\t\t};
\t\t504EC3161FED79650016851F /* Build configuration list for PBXNativeTarget "App" */ = {
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\t504EC3171FED79650016851F /* Debug */,
\t\t\t\t504EC3181FED79650016851F /* Release */,
\t\t\t);
\t\t};
/* End XCConfigurationList section */
\t};
}
`;
// A Capacitor 6 (CocoaPods) project already has shell phases, one of them after the target's own phases.
const PBX_PODS = PBX.replace('/* Begin PBXSourcesBuildPhase section */', `/* Begin PBXShellScriptBuildPhase section */
\t\t9592DBEFFC6D2A0C8D5DEB22 /* [CP] Embed Pods Frameworks */ = {
\t\t\tisa = PBXShellScriptBuildPhase;
\t\t\tshellScript = "echo pods\\\\n";
\t\t};
/* End PBXShellScriptBuildPhase section */

/* Begin PBXSourcesBuildPhase section */`).replace('504EC3021FED79650016851F /* Resources */,\n', '504EC3021FED79650016851F /* Resources */,\n\t\t\t\t9592DBEFFC6D2A0C8D5DEB22 /* [CP] Embed Pods Frameworks */,\n');


type Wanted = { phase: boolean; skip: boolean; post?: boolean };
/** Runs the project patch the way the command does: the only application target, the release configurations by name. */
function run(pbx: string, wanted: Wanted, extra: { recorded?: any[]; configurations?: string[]; packagePath?: string; target?: string } = {}) {
  const target = selectTarget(pbx, extra.target);
  const configs = targetConfigurations(pbx, target);
  const release = releaseConfigurations(configs, extra.configurations ?? []);
  return patchProject(pbx, { target, configs, release, wanted, recorded: extra.recorded ?? [], packagePath: extra.packagePath });
}
const PHASE: Wanted = { phase: true, skip: false };
const BOTH: Wanted = { phase: true, skip: true };
const NONE: Wanted = { phase: false, skip: false };
const POST: Wanted = { phase: false, skip: false, post: true };
const phases = (text: string) => /buildPhases = \(\n([\s\S]*?)\t\t\t\);/.exec(text)![1]!.trim().split('\n').map((l) => l.trim());
const settingsOf = (text: string, id: string) => new RegExp(`${id} /\\* \\w+ \\*/ = \\{[\\s\\S]*?\\n\\t\\t\\};`).exec(text)![0];

describe('the dSYM phase', () => {
  it('adds the phase last in the app target, once', () => {
    const out = run(PBX, PHASE).text;
    expect(out).toContain('/* Begin PBXShellScriptBuildPhase section */');
    expect(out.match(/isa = PBXShellScriptBuildPhase;/g)).toHaveLength(1);
    const list = phases(out);
    expect(list.at(-1)).toBe(`B5EE0D5E00000000000A0001 /* ${DSYM_PHASE_NAME} */,`);
    expect(list).toHaveLength(4);
    expect(out.indexOf('PBXShellScriptBuildPhase section')).toBeLessThan(out.indexOf('PBXSourcesBuildPhase section'));
    expect(run(out, PHASE, { recorded: run(PBX, PHASE).recorded }).text).toBe(out);
  });

  it('keeps one reference to the phase when its comment was renamed in the project', () => {
    const first = run(PBX, PHASE);
    const renamed = first.text.replace('B5EE0D5E00000000000A0001 /* Bugsee: Upload dSYMs */,', 'B5EE0D5E00000000000A0001 /* Upload symbols */,');
    expect(renamed).toContain('/* Upload symbols */,');
    const out = run(renamed, PHASE, { recorded: first.recorded }).text;
    expect(phases(out).filter((l) => l.startsWith('B5EE0D5E00000000000A0001'))).toEqual(['B5EE0D5E00000000000A0001 /* Bugsee: Upload dSYMs */,']);
    expect(phases(out).at(-1)).toContain('Bugsee: Upload dSYMs');
  });

  it('writes a phase that runs the shipped script, hides the environment and carries no token', () => {
    const out = run(PBX, PHASE).text;
    const phase = /B5EE0D5E00000000000A0001 \/\* [^*]* \*\/ = \{[\s\S]*?\n\t\t\};/.exec(out)![0];
    expect(phase).toContain('node_modules/@bugsee/capacitor/scripts/bugsee-upload-dsyms.sh');
    expect(phase).toContain('showEnvVarsInLog = 0;');
    for (const input of DSYM_PHASE_INPUTS) expect(phase).toContain(`\t\t\t\t"${input}",`);
    expect(phase).toContain('alwaysOutOfDate = 1;');
    expect(phase).toContain('shellPath = /bin/sh;');
    expect(out).not.toMatch(/BGSAPT|app[_-]?token\s*=/i);
    expect(/shellScript = "([^"\\]|\\.)*";/.test(phase)).toBe(true);
  });

  it('uses the path where the package is installed, when it is not the app\'s own node_modules', () => {
    const out = run(PBX, PHASE, { packagePath: '../../../node_modules/@bugsee/capacitor' }).text;
    expect(out).toContain('${SRCROOT}/../../../node_modules/@bugsee/capacitor/scripts/bugsee-upload-dsyms.sh');
  });

  it('sets the sandbox off on both target configurations and dSYMs on the target Release, not on the project ones, and records what it added', () => {
    const { text: out, recorded } = run(PBX, PHASE);
    for (const id of ['504EC3171FED79650016851F', '504EC3181FED79650016851F']) expect(settingsOf(out, id)).toContain('ENABLE_USER_SCRIPT_SANDBOXING = NO;');
    expect(settingsOf(out, '504EC3171FED79650016851F')).not.toContain('DEBUG_INFORMATION_FORMAT');
    expect(settingsOf(out, '504EC3181FED79650016851F')).toContain('DEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";');
    for (const id of ['504EC3141FED79650016851F', '504EC3151FED79650016851F']) expect(settingsOf(out, id)).not.toContain('ENABLE_USER_SCRIPT_SANDBOXING');
    const release = settingsOf(out, '504EC3181FED79650016851F');
    expect(release).toContain('\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;\n\t\t\t\tDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";\n\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = NO;\n\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (');
    expect(recorded).toHaveLength(3);
  });

  it('refuses a target setting that conflicts, instead of replacing a value it cannot restore', () => {
    const yes = PBX.replace('\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";\n\t\t\t\tSWIFT_VERSION = 5.0;\n\t\t\t};\n\t\t\tname = Debug;', '\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = YES;\n\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";\n\t\t\t\tSWIFT_VERSION = 5.0;\n\t\t\t};\n\t\t\tname = Debug;');
    expect(() => run(yes, PHASE)).toThrow(/ENABLE_USER_SCRIPT_SANDBOXING = YES/);
    // the post-action alone needs no build setting, so the same project is fine
    expect(() => run(yes, NONE)).not.toThrow();
  });

  it('does not take a setting the project already had when it is undone', () => {
    const had = PBX.replace('\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";\n\t\t\t\tSWIFT_VERSION = 5.0;\n\t\t\t};\n\t\t\tname = Debug;', '\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = NO;\n\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";\n\t\t\t\tSWIFT_VERSION = 5.0;\n\t\t\t};\n\t\t\tname = Debug;');
    const once = run(had, PHASE);
    expect(once.recorded.filter((r) => r.key === 'ENABLE_USER_SCRIPT_SANDBOXING')).toHaveLength(1);
    expect(run(once.text, PHASE, { recorded: once.recorded }).text).toBe(once.text);
    expect(run(once.text, NONE, { recorded: once.recorded }).text).toBe(had);
  });

  it('adds to an existing shell phase section and keeps the phase last when something was appended after it', () => {
    const first = run(PBX_PODS, PHASE);
    const once = first.text;
    expect(once.match(/\/\* Begin PBXShellScriptBuildPhase section \*\//g)).toHaveLength(1);
    expect(once.match(/isa = PBXShellScriptBuildPhase;/g)).toHaveLength(2);
    expect(once).toContain('[CP] Embed Pods Frameworks');
    const later = once.replace('\t\t\t\tB5EE0D5E00000000000A0001 /* Bugsee: Upload dSYMs */,\n', '\t\t\t\tB5EE0D5E00000000000A0001 /* Bugsee: Upload dSYMs */,\n\t\t\t\tAAAAAAAAAAAAAAAAAAAAAAAA /* Later */,\n');
    const moved = run(later, PHASE, { recorded: first.recorded }).text;
    expect(phases(moved).at(-1)).toContain('Bugsee: Upload dSYMs');
    expect(phases(moved).filter((l) => l.includes('Bugsee: Upload dSYMs'))).toHaveLength(1);
    expect(phases(moved)).toContain('AAAAAAAAAAAAAAAAAAAAAAAA /* Later */,');
  });

  it('refreshes an older copy of the phase instead of duplicating it', () => {
    const first = run(PBX, PHASE);
    const stale = first.text.replace('bugsee-upload-dsyms.sh', 'old-name.sh');
    expect(run(stale, PHASE, { recorded: first.recorded }).text).toBe(first.text);
  });

  it('undo removes the phase, its section when it created it, and the settings it added: the original, byte for byte', () => {
    for (const src of [PBX, PBX_PODS]) {
      for (const wanted of [PHASE, BOTH]) {
        const done = run(src, wanted);
        expect(done.text).not.toBe(src);
        expect(run(done.text, NONE, { recorded: done.recorded }).text).toBe(src);
      }
    }
  });

  it('leaves a phase of the project\'s own that runs the helper alone, and says so', () => {
    const own = run(PBX, PHASE).text.replace(/B5EE0D5E00000000000A0001/g, 'AAAAAAAAAAAAAAAAAAAAAAAA');
    const out = run(own, PHASE);
    expect(out.notes.join(' ')).toMatch(/phase of its own/);
    expect(out.text.match(/isa = PBXShellScriptBuildPhase;/g)).toHaveLength(1);
    expect(out.text).not.toContain('B5EE0D5E00000000000A0001');
  });

  it('with only the post-action it says the launch-time token check needs the phase, or that a phase of the project\'s own uploads twice', () => {
    const plain = run(PBX, POST).notes.join(' ');
    expect(plain).toMatch(/stays silent on iOS; it needs the dSYM Run Script phase \(--ios-mode dsym-phase or both/);
    // with a phase on the project's own the check works, and an archive uploads from both
    const own = run(PBX, PHASE).text.replace(/B5EE0D5E00000000000A0001/g, 'AAAAAAAAAAAAAAAAAAAAAAAA');
    const notes = run(own, POST).notes.join(' ');
    expect(notes).toMatch(/phase of its own, next to the post-action, so an archive uploads its dSYMs from both/);
    expect(notes).toContain('BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES');
    expect(notes).not.toContain('stays silent');
    // no advice once the Release configuration already leaves archives to the post-action
    const skipping = own.replace(/(ENABLE_USER_SCRIPT_SANDBOXING = NO;\n)/g, '$1\t\t\t\tBUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE = YES;\n');
    expect(run(skipping, POST).notes).toEqual([]);
    // the setting an earlier --ios-mode both run recorded is taken back by this run, so the advice is due again
    const both = run(own, { phase: true, skip: true, post: true });
    expect(both.notes.join(' ')).toContain('phase of its own');
    expect(run(both.text, POST, { recorded: both.recorded }).notes.join(' ')).toContain('uploads its dSYMs from both');
    // neither note when the phase is wanted or the post-action is not
    expect(run(PBX, PHASE).notes).toEqual([]);
    expect(run(PBX, NONE).notes).toEqual([]);
  });

  it('judges a phase of the project\'s own by the target it is on', () => {
    const own = run(PBX, PHASE).text.replace(/B5EE0D5E00000000000A0001/g, 'AAAAAAAAAAAAAAAAAAAAAAAA');
    // the phase is no longer in the app target's list: it is on nobody's, and the helper text is still in the file
    const elsewhere = own.replace(/^\t\t\t\tAAAAAAAAAAAAAAAAAAAAAAAA [^\n]*\n/m, '');
    const notes = run(elsewhere, POST).notes.join(' ');
    expect(notes).toContain('stays silent on iOS');
    expect(notes).not.toContain('uploads its dSYMs from both');
  });

  it('says that a removed phase can leave its token fingerprint in the build folder, and only when it removes one', () => {
    const done = run(PBX, PHASE);
    expect(run(done.text, NONE, { recorded: done.recorded }).notes.join(' ')).toMatch(/phase was removed; .*BugseeBuildTokenFingerprint.*Clean Build Folder/);
    expect(run(done.text, POST, { recorded: done.recorded }).notes.join(' ')).toContain('phase was removed');
    expect(run(PBX, POST).notes.join(' ')).not.toContain('was removed');
    // a phase of the project's own is not ours to take out
    const own = done.text.replace(/B5EE0D5E00000000000A0001/g, 'AAAAAAAAAAAAAAAAAAAAAAAA');
    expect(run(own, NONE).notes).toEqual([]);
  });

  it('refuses a file that is not an application project, instead of writing garbage', () => {
    expect(() => run('hello', PHASE)).toThrow(SetupRefusal);
    expect(() => run(PBX.replace('com.apple.product-type.application', 'com.apple.product-type.framework'), PHASE)).toThrow(/no application target/);
    expect(() => run(PBX.replace('/* Begin PBXSourcesBuildPhase section */', '/* x */'), PHASE)).toThrow(SetupRefusal);
    expect(() => run(PBX.replace(/buildConfigurations = \(\n\t\t\t\t504EC3171FED79650016851F[\s\S]*?\t\t\t\);/, 'buildConfigurations = (\n\t\t\t);'), PHASE)).toThrow(/no build configurations/);
  });

  it('keeps the doc and the phase in step', () => {
    const doc = readFileSync(join(docsDir, 'ios-dsym-upload.md'), 'utf8');
    const indented = DSYM_PHASE_SCRIPT.trimEnd().split('\n').map((l) => `   ${l}`).join('\n');
    expect(doc).toContain(indented);
    expect(doc).toContain(DSYM_PHASE_NAME);
    for (const input of DSYM_PHASE_INPUTS) expect(doc).toContain(input);
  });
});

describe('the skip setting (phase and post-action together)', () => {
  it('is set on the Release configuration only, once, and removed again when the phase alone is wanted', () => {
    const both = run(PBX, BOTH);
    expect(both.text.match(new RegExp(`${SKIP_DSYM_PHASE_SETTING} = YES;`, 'g'))).toHaveLength(1);
    expect(settingsOf(both.text, '504EC3181FED79650016851F')).toContain(`${SKIP_DSYM_PHASE_SETTING} = YES;`);
    expect(settingsOf(both.text, '504EC3171FED79650016851F')).not.toContain(SKIP_DSYM_PHASE_SETTING);
    expect(run(both.text, BOTH, { recorded: both.recorded }).text).toBe(both.text);
    const phaseOnly = run(both.text, PHASE, { recorded: both.recorded });
    expect(phaseOnly.text).toBe(run(PBX, PHASE).text);
  });
  it('is set on every release-like configuration, and on the named ones when told', () => {
    const multi = PBX.replace(/name = Release;/g, 'name = "Release-Prod";').replace(/name = Debug;/g, 'name = Staging;');
    expect(() => run(multi.replace(/Release-Prod/g, 'AppStore'), BOTH)).toThrow(/no build configuration with "Release" in its name \(configurations: Staging, AppStore\)/);
    const named = run(multi.replace(/Release-Prod/g, 'AppStore'), BOTH, { configurations: ['AppStore'] }).text;
    // the CLI registers only archives of configurations with "Release" in their name, so the phase keeps uploading for this one
    expect(settingsOf(named, '504EC3181FED79650016851F')).not.toContain(SKIP_DSYM_PHASE_SETTING);
    expect(settingsOf(named, '504EC3181FED79650016851F')).toContain('DEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";');
    expect(() => run(multi, BOTH, { configurations: ['Nope'] })).toThrow(/no build configuration named "Nope"/);
    const prod = run(multi, BOTH).text;
    expect(settingsOf(prod, '504EC3181FED79650016851F')).toContain(SKIP_DSYM_PHASE_SETTING);
  });
});

describe('application targets', () => {
  const TWO = PBX.replace('/* End PBXNativeTarget section */', `\t\t504EC4003FED79650016851F /* Other */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = 504EC3161FED79650016851F /* Build configuration list for PBXNativeTarget "App" */;
\t\t\tbuildPhases = (
\t\t\t);
\t\t\tname = Other;
\t\t\tproductReference = 504EC4004FED79650016851F /* Other.app */;
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
/* End PBXNativeTarget section */`);
  it('asks which one when there are several, and patches only the named one', () => {
    expect(() => run(TWO, PHASE)).toThrow(/2 application targets \(App, Other\); pass --ios-target/);
    expect(() => run(TWO, PHASE, { target: 'Nope' })).toThrow(/no application target named "Nope" in the Xcode project \(application targets: App, Other\)/);
    const out = run(TWO, PHASE, { target: 'App' }).text;
    expect(phases(out).at(-1)).toContain('Bugsee: Upload dSYMs');
    const other = /504EC4003FED79650016851F \/\* Other \*\/ = \{[\s\S]*?\n\t\t\};/.exec(out)![0];
    expect(other).not.toContain('Bugsee');
  });
  it('does not count an extension or a watch app as an application target', () => {
    const ext = TWO.replace('productType = "com.apple.product-type.application";\n\t\t};\n/* End', 'productType = "com.apple.product-type.app-extension";\n\t\t};\n/* End');
    expect(selectTarget(ext).name).toBe('App');
    const watch = TWO.replace('productType = "com.apple.product-type.application";\n\t\t};\n/* End', 'productType = "com.apple.product-type.application.watchapp2";\n\t\t};\n/* End');
    expect(selectTarget(watch).name).toBe('App');
  });
});

// ---- Schemes -------------------------------------------------------------------------------------------------------------------------
const INFO = schemeInfo({ id: '504EC3031FED79650016851F', name: 'App', product: 'App.app', configList: '' }, 'App.xcodeproj');
const SCRIPT = postActionScript();
const decode = (raw: string) => raw.replace(/&#10;/g, '\n').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** A scheme as Xcode writes one (3 spaces per level), with a post-action of the project's own on the Archive action when `post` is given. */
const xcodeScheme = (archive: string) => freshScheme(INFO, 'Release', null).replace(/   <ArchiveAction[\s\S]*<\/ArchiveAction>\n/, archive);
const ARCHIVE_PLAIN = '   <ArchiveAction\n      buildConfiguration = "Release"\n      revealArchiveInOrganizer = "YES">\n   </ArchiveAction>\n';
const OTHER_ACTION = `      <PostActions>
         <ExecutionAction
            ActionType = "Xcode.IDEStandardExecutionActionsCore.ExecutionActionType.ShellScriptAction">
            <ActionContent
               title = "Run Script"
               scriptText = "echo hi">
            </ActionContent>
         </ExecutionAction>
      </PostActions>
`;
const ARCHIVE_WITH_OTHER = ARCHIVE_PLAIN.replace('   </ArchiveAction>', `${OTHER_ACTION}   </ArchiveAction>`);

describe('the Archive post-action', () => {
  it('writes a shared scheme that runs the post-action on the Archive action, for the app target', () => {
    const xml = freshScheme(INFO, 'Release', SCRIPT);
    const archive = /<ArchiveAction[\s\S]*?<\/ArchiveAction>/.exec(xml)![0];
    expect(archive).toContain('buildConfiguration = "Release"');
    expect(archive).toContain('<PostActions>');
    expect(archive).toContain('ExecutionActionType.ShellScriptAction');
    expect(archive).toContain(`title = "${POST_ACTION_TITLE}"`);
    expect(archive).toContain('shellToInvoke = "/bin/sh"');
    expect(/<EnvironmentBuildable>[\s\S]*?<\/EnvironmentBuildable>/.exec(archive)![0]).toContain('BlueprintIdentifier = "504EC3031FED79650016851F"');
    expect(xml).toContain('BuildableName = "App.app"');
    expect(xml).toContain('ReferencedContainer = "container:App.xcodeproj"');
    expect(xml.match(/BlueprintIdentifier = "504EC3031FED79650016851F"/g)!.length).toBeGreaterThanOrEqual(4);
    expect(xml).not.toMatch(/BUGSEE_APP_TOKEN\s*=/);
  });

  it('writes a script that decodes to POST_ACTION_SCRIPT', () => {
    expect(decode(/scriptText = "([^"]*)"/.exec(freshScheme(INFO, 'Release', SCRIPT))![1]!)).toBe(POST_ACTION_SCRIPT);
  });

  it('the scheme script writes its not-found warning to the log file, since xcodebuild prints nothing of a post-action, and succeeds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scheme-script-'));
    try {
      const r = spawnSync('/bin/sh', ['-c', POST_ACTION_SCRIPT], { env: { PATH: '/usr/bin:/bin', SRCROOT: join(dir, 'nowhere', 'a'), PROJECT_TEMP_DIR: dir }, encoding: 'utf8' });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('bugsee-post-action.sh was not found');
      expect(readFileSync(join(dir, 'bugsee-post-action.log'), 'utf8')).toBe(r.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adds the action to an existing scheme (with and without other post-actions), once, and undo restores the scheme byte for byte', () => {
    for (const archive of [ARCHIVE_PLAIN, ARCHIVE_WITH_OTHER]) {
      const src = xcodeScheme(archive);
      const once = addPostAction(src, INFO);
      expect(once).not.toBe(src);
      expect(hasOwnPostAction(once)).toBe(true);
      expect(once.match(/<ExecutionAction\b/g)!.length).toBe(archive === ARCHIVE_PLAIN ? 1 : 2);
      expect(addPostAction(once, INFO)).toBe(once);
      expect(removePostAction(once)).toBe(src);
    }
    // the action is added in the right place with Xcode's indentation
    expect(addPostAction(xcodeScheme(ARCHIVE_PLAIN), INFO)).toBe(freshScheme(INFO, 'Release', SCRIPT));
  });

  it('handles CRLF schemes', () => {
    const src = xcodeScheme(ARCHIVE_WITH_OTHER).replace(/\n/g, '\r\n');
    const once = addPostAction(src, INFO);
    expect(once).not.toMatch(/[^\r]\n/);
    expect(addPostAction(once, INFO)).toBe(once);
    expect(removePostAction(once)).toBe(src);
  });

  it('refreshes the action when the package moved', () => {
    const once = addPostAction(xcodeScheme(ARCHIVE_WITH_OTHER), INFO);
    const moved = addPostAction(once, INFO, '../../../node_modules/@bugsee/capacitor');
    expect(moved).toContain('../../../node_modules/@bugsee/capacitor/scripts/bugsee-post-action.sh');
    expect(moved.match(/Bugsee: Register the build/g)).toHaveLength(1);
    expect(removePostAction(moved)).toBe(xcodeScheme(ARCHIVE_WITH_OTHER));
  });

  it('knows the scheme it wrote itself, to delete it on undo, and not one that holds more', () => {
    const fresh = freshScheme(INFO, 'Release', SCRIPT);
    expect(isSetupScheme(removePostAction(fresh))).toBe(true);
    expect(isSetupScheme(removePostAction(addPostAction(xcodeScheme(ARCHIVE_WITH_OTHER), INFO)))).toBe(false);
    expect(isSetupScheme(removePostAction(fresh.replace('LastUpgradeVersion = "1130"', 'LastUpgradeVersion = "1600"')))).toBe(false);
    expect(isSetupScheme(removePostAction(freshScheme(INFO, 'Release-Prod', SCRIPT)))).toBe(true);
  });

  it('takes out the empty PostActions element of the Archive action only, not one elsewhere in the file', () => {
    const src = xcodeScheme(ARCHIVE_PLAIN).replace('   </BuildAction>', '      <PostActions>\n      </PostActions>\n   </BuildAction>');
    expect(removePostAction(addPostAction(src, INFO))).toBe(src);
  });

  it('counts a scheme as the app\'s only when its Build action builds the target for archiving, not when a test or launch action mentions it', () => {
    const target = { id: INFO.id };
    expect(schemeBuildsTarget(freshScheme(INFO, 'Release', null), target)).toBe(true);
    const test = freshScheme(INFO, 'Release', null).replace(/<BuildActionEntry\b[\s\S]*?<\/BuildActionEntry>/, (m) => m.replace(INFO.id, 'AAAAAAAAAAAAAAAAAAAAAAAA'));
    expect(test).toContain(INFO.id);
    expect(schemeBuildsTarget(test, target)).toBe(false);
    const noArchive = freshScheme(INFO, 'Release', null).replace('buildForArchiving = "YES"', 'buildForArchiving = "NO"');
    expect(schemeBuildsTarget(noArchive, target)).toBe(false);
  });

  it('refuses a scheme layout it does not understand rather than guess', () => {
    expect(() => addPostAction('<Scheme></Scheme>', INFO)).toThrow(SetupRefusal);
    expect(() => addPostAction(xcodeScheme('   <ArchiveAction buildConfiguration = "Release"/>\n'), INFO)).toThrow(/empty ArchiveAction/);
    expect(() => addPostAction(xcodeScheme(ARCHIVE_PLAIN.replace('   </ArchiveAction>', '      <PostActions>\n      </PostActions>\n   </ArchiveAction>')), INFO)).toThrow(/empty PostActions/);
  });

  it('tells a post-action of the project\'s own that runs the helper from ours', () => {
    const own = xcodeScheme(ARCHIVE_PLAIN.replace('   </ArchiveAction>', OTHER_ACTION.replace('echo hi', 'sh bugsee-post-action.sh') + '   </ArchiveAction>'));
    expect(hasForeignPostAction(own)).toBe(true);
    expect(hasOwnPostAction(own)).toBe(false);
    expect(hasForeignPostAction(addPostAction(xcodeScheme(ARCHIVE_PLAIN), INFO))).toBe(false);
  });

  it('keeps the doc and the post-action in step', () => {
    const doc = readFileSync(join(docsDir, 'ios-build-registration.md'), 'utf8');
    const indented = POST_ACTION_SCRIPT.trimEnd().split('\n').map((l) => `   ${l}`).join('\n');
    expect(doc).toContain(indented);
    expect(doc).toContain(SKIP_DSYM_PHASE_SETTING);
  });
});
