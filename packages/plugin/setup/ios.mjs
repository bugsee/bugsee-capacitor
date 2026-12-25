// Idempotent, reversible edits to a Capacitor iOS project (Swift Package Manager or CocoaPods): the dSYM Run Script phase
// (docs/ios-dsym-upload.md) and the scheme's Archive post-action (docs/ios-build-registration.md). Text edits on the project file and the
// scheme files, so that nothing else in them is rewritten. A file the code does not understand makes it throw a refusal rather than write garbage.
// Nothing here writes a token: both helpers read BUGSEE_APP_TOKEN from the build's environment and upload nothing without it (the dSYM helper also records, or removes, a token fingerprint in the built app's Info.plist).
import { eolOf, refuse, withEol } from './text.mjs';

// ---- What the setup writes ---------------------------------------------------------------------------------------------------------
export const DSYM_PHASE_NAME = 'Bugsee: Upload dSYMs';
const DSYM_PHASE_ID = 'B5EE0D5E00000000000A0001';
// The phase reads the dSYM folder, so it declares the app's own dSYM as an input: that makes Xcode finish writing it first (a phase with
// no inputs is not ordered after the dSYM step). A build without dSYMs (Debug) has no such file; Xcode does not mind, and the phase uploads nothing for it.
export const DSYM_PHASE_INPUTS = [
  '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${EXECUTABLE_NAME}',
  '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Info.plist',
];
/** The usual place of the package, seen from ios/App: the app's own node_modules. A hoisted install gets another relative path. */
export const DEFAULT_PACKAGE_PATH = '../../node_modules/@bugsee/capacitor';

export const dsymPhaseScript = (packagePath = DEFAULT_PACKAGE_PATH) =>
  [
    `script="\${SRCROOT}/${packagePath}/scripts/bugsee-upload-dsyms.sh"`,
    'if [ -f "$script" ]; then',
    '  /bin/sh "$script" || true',
    'else',
    '  echo "warning: Bugsee: $script was not found, so the dSYMs were not uploaded."',
    'fi',
    '',
  ].join('\n');
export const DSYM_PHASE_SCRIPT = dsymPhaseScript();

export const POST_ACTION_TITLE = 'Bugsee: Register the build';
export const postActionScript = (packagePath = DEFAULT_PACKAGE_PATH) =>
  [
    `script="\${SRCROOT}/${packagePath}/scripts/bugsee-post-action.sh"`,
    'if [ -f "$script" ]; then',
    '  /bin/sh "$script" || true',
    'else',
    '  echo "warning: Bugsee: $script was not found, so the build was not registered." | tee "${PROJECT_TEMP_DIR:-${TMPDIR:-/tmp}}/bugsee-post-action.log"',
    'fi',
    '',
  ].join('\n');
export const POST_ACTION_SCRIPT = postActionScript();
// The post-action uploads the dSYMs of an archive, so a Release configuration can tell the dSYM phase to leave archives to it.
export const SKIP_DSYM_PHASE_SETTING = 'BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE';

const pbxQuote = (s) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"';
const xmlAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '&#10;');
const xmlUnattr = (s) => s.replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- The project file -------------------------------------------------------------------------------------------------------------
/** The application targets of an Xcode project: object id, name, product (`App.app`) and the id of the build configuration list. */
export function appTargets(text) {
  if (!text.includes('/* Begin PBXNativeTarget section */')) throw refuse('not an Xcode project file (no native targets).');
  const found = [];
  for (const m of text.matchAll(/^\t\t([0-9A-F]{24}) \/\* [^\n]*? \*\/ = \{\n\t\t\tisa = PBXNativeTarget;\n[\s\S]*?\n\t\t\};\n/gm)) {
    if (!m[0].includes('productType = "com.apple.product-type.application";')) continue;
    const name = /^\t\t\tname = ("?)([^"\n;]+)\1;$/m.exec(m[0]);
    const product = /^\t\t\tproductReference = [0-9A-F]{24} \/\* ([^*\n]+?) \*\/;$/m.exec(m[0]);
    const configList = /^\t\t\tbuildConfigurationList = ([0-9A-F]{24}) /m.exec(m[0]);
    if (!name || !product || !configList || !/^\t\t\tbuildPhases = \(\n[\s\S]*?^\t\t\t\);\n/m.test(m[0])) throw refuse('an application target of the Xcode project is not in the layout the setup understands.');
    found.push({ id: m[1], name: name[2], product: product[1], configList: configList[1] });
  }
  return found;
}

/** The application target to patch: the only one, or the one named. */
export function selectTarget(text, wanted) {
  const targets = appTargets(text);
  if (targets.length === 0) throw refuse('no application target found in the Xcode project.');
  const names = targets.map((t) => t.name).join(', ');
  if (wanted) {
    const t = targets.find((x) => x.name === wanted);
    if (!t) throw refuse(`no application target named "${wanted}" in the Xcode project (application targets: ${names}).`);
    return t;
  }
  if (targets.length > 1) throw refuse(`the Xcode project has ${targets.length} application targets (${names}); pass --ios-target <name> to say which one to set up.`);
  return targets[0];
}

/** The build configurations of a target: id, name and the text of the block. */
export function targetConfigurations(text, target) {
  const list = new RegExp(`\\t\\t${target.configList} /\\* [^\\n]*? \\*/ = \\{\\n\\t\\t\\tisa = XCConfigurationList;\\n\\t\\t\\tbuildConfigurations = \\(\\n([\\s\\S]*?)\\t\\t\\t\\);`).exec(text);
  const ids = list ? [...list[1].matchAll(/^\t\t\t\t([0-9A-F]{24}) /gm)].map((m) => m[1]) : [];
  if (ids.length === 0) throw refuse('the application target has no build configurations.');
  return ids.map((id) => {
    const block = configBlock(text, id);
    const name = /^\t\t\tname = ("?)([^"\n;]+)\1;$/m.exec(block);
    if (!name) throw refuse('a build configuration of the application target has no name.');
    return { id, name: name[2] };
  });
}

function configBlock(text, id) {
  const found = new RegExp(`\\t\\t${id} /\\* [^\\n]*? \\*/ = \\{\\n\\t\\t\\tisa = XCBuildConfiguration;\\n[\\s\\S]*?\\n\\t\\t\\};\\n`).exec(text);
  if (!found) throw refuse('a build configuration of the application target is missing from the Xcode project.');
  return found[0];
}

/** Refuses a configuration name that the application target does not have. */
export function checkConfigurationNames(configs, wanted = []) {
  const names = configs.map((c) => c.name);
  for (const w of wanted) if (!names.includes(w)) throw refuse(`the application target has no build configuration named "${w}" (configurations: ${names.join(', ')}).`);
}

/**
 * The configurations the setup treats as release builds: the ones asked for, else those with "release" in their name in any case (the rule the
 * Bugsee CLI uses to decide which archives it registers). Refuses when there is none.
 */
export function releaseConfigurations(configs, wanted = []) {
  const names = configs.map((c) => c.name);
  if (wanted.length > 0) {
    checkConfigurationNames(configs, wanted);
    return configs.filter((c) => wanted.includes(c.name));
  }
  const release = configs.filter((c) => /release/i.test(c.name));
  if (release.length === 0) throw refuse(`the application target has no build configuration with "Release" in its name (configurations: ${names.join(', ')}); pass --ios-configuration <name> for the one you archive.`);
  return release;
}

const normValue = (v) => v.replace(/^"(.*)"$/, '$1');

/** The value of a top-level build setting of a configuration block (as written), or undefined. */
function settingOf(block, key) {
  const m = new RegExp(`^\\t{4}${escapeRe(key)} = ([^\\n]*);$`, 'm').exec(block);
  return m ? m[1] : undefined;
}

/** Adds a build setting to a configuration block, keeping the keys sorted like Xcode does. */
function addBuildSetting(block, key, value) {
  const open = '\t\t\tbuildSettings = {\n';
  const start = block.indexOf(open);
  if (start < 0) throw refuse('a build configuration of the application target is not in the layout the setup understands.');
  const bodyStart = start + open.length;
  const rest = block.slice(bodyStart);
  const next = [...rest.matchAll(/^\t{4}([A-Za-z0-9_[\]=*"-]+) = /gm)].find((m) => m[1] > key);
  const at = bodyStart + (next ? next.index : rest.indexOf('\n\t\t\t};') + 1);
  return block.slice(0, at) + `\t\t\t\t${key} = ${value};\n` + block.slice(at);
}

function removeBuildSetting(block, key, value) {
  const re = new RegExp(`^\\t{4}${escapeRe(key)} = ([^\\n]*);\\n`, 'm');
  const m = re.exec(block);
  return m && normValue(m[1]) === normValue(value) ? block.replace(re, () => '') : block;
}

function dsymPhaseObject(packagePath) {
  return [
    `\t\t${DSYM_PHASE_ID} /* ${DSYM_PHASE_NAME} */ = {`,
    '\t\t\tisa = PBXShellScriptBuildPhase;',
    '\t\t\talwaysOutOfDate = 1;',
    '\t\t\tbuildActionMask = 2147483647;',
    '\t\t\tfiles = (',
    '\t\t\t);',
    '\t\t\tinputFileListPaths = (',
    '\t\t\t);',
    '\t\t\tinputPaths = (',
    ...DSYM_PHASE_INPUTS.map((p) => `\t\t\t\t${pbxQuote(p)},`),
    '\t\t\t);',
    `\t\t\tname = ${pbxQuote(DSYM_PHASE_NAME)};`,
    '\t\t\toutputFileListPaths = (',
    '\t\t\t);',
    '\t\t\toutputPaths = (',
    '\t\t\t);',
    '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
    '\t\t\tshellPath = /bin/sh;',
    `\t\t\tshellScript = ${pbxQuote(dsymPhaseScript(packagePath))};`,
    '\t\t\tshowEnvVarsInLog = 0;',
    '\t\t};',
    '',
  ].join('\n');
}

const PHASE_SECTION = '/* Begin PBXShellScriptBuildPhase section */\n';
const PHASE_SECTION_END = '/* End PBXShellScriptBuildPhase section */\n';
const OWN_PHASE_OBJECT = new RegExp(`\\t\\t${DSYM_PHASE_ID} /\\* [^\\n]*? \\*/ = \\{\\n[\\s\\S]*?\\n\\t\\t\\};\\n`);
const PHASE_REFERENCE = new RegExp(`\\t\\t\\t\\t${DSYM_PHASE_ID}[^\\n]*\\n`, 'g');

/** The project with the phase this setup writes taken out again (the object, its references, and the section when the setup created it). */
export function removeDsymPhase(text) {
  let out = text.replace(PHASE_REFERENCE, '').replace(OWN_PHASE_OBJECT, '');
  out = out.replace(`${PHASE_SECTION}${PHASE_SECTION_END}\n`, '');
  return out;
}

/** The id of the target that has the phase of this setup in its build phases, or null. */
function phaseHolder(text) {
  for (const m of text.matchAll(/^\t\t([0-9A-F]{24}) \/\* [^\n]*? \*\/ = \{\n\t\t\tisa = PBXNativeTarget;\n[\s\S]*?\n\t\t\};\n/gm)) if (m[0].includes(DSYM_PHASE_ID)) return m[1];
  return null;
}

/** True when the project runs the dSYM helper from a phase that this setup did not write. */
export const hasForeignDsymPhase = (text) => /bugsee-upload-dsyms/.test(removeDsymPhase(text));

/** True when a build phase of this target that this setup did not write runs the dSYM helper. */
function targetHasForeignDsymPhase(text, target) {
  const block = new RegExp(`^\\t\\t${target.id} /\\* [^\\n]*? \\*/ = \\{\\n[\\s\\S]*?\\n\\t\\t\\};\\n`, 'm').exec(text)?.[0] ?? '';
  const phases = /^\t\t\tbuildPhases = \(\n([\s\S]*?)^\t\t\t\);\n/m.exec(block)?.[1] ?? '';
  return [...phases.matchAll(/^\t\t\t\t([0-9A-F]{24}) /gm)].some((m) => {
    if (m[1] === DSYM_PHASE_ID) return false;
    const object = new RegExp(`^\\t\\t${m[1]} /\\* [^\\n]*? \\*/ = \\{\\n[\\s\\S]*?\\n\\t\\t\\};\\n`, 'm').exec(text);
    return object !== null && /bugsee-upload-dsyms/.test(object[0]);
  });
}

/**
 * Adds, or refreshes, the "Bugsee: Upload dSYMs" Run Script phase as the last phase of the target (moved to the end when a later edit appended
 * another phase after it; any earlier reference to the phase is dropped whatever its comment says).
 */
function addDsymPhase(text, target, packagePath) {
  for (const m of text.matchAll(/^\t\t([0-9A-F]{24}) \/\* [^\n]*? \*\/ = \{\n\t\t\tisa = PBXNativeTarget;\n[\s\S]*?\n\t\t\};\n/gm)) {
    if (m[1] !== target.id && m[0].includes(DSYM_PHASE_ID)) {
      const other = /^\t\t\tname = ("?)([^"\n;]+)\1;$/m.exec(m[0]);
      throw refuse(`the dSYM phase of this setup is already on another target of the project${other ? ` (${other[2]})` : ''}; it serves one target only. Run --undo first, or use --ios-mode post-action, which works for every target.`);
    }
  }
  let out = text;
  const object = dsymPhaseObject(packagePath);
  if (OWN_PHASE_OBJECT.test(out)) {
    out = out.replace(OWN_PHASE_OBJECT, () => object);
  } else if (out.includes(PHASE_SECTION)) {
    out = out.replace(PHASE_SECTION, () => PHASE_SECTION + object);
  } else {
    const marker = '/* Begin PBXSourcesBuildPhase section */\n';
    if (!out.includes(marker)) throw refuse('not an Xcode project file (no sources build phase section).');
    out = out.replace(marker, () => `${PHASE_SECTION}${object}${PHASE_SECTION_END}\n${marker}`);
  }
  const ref = `\t\t\t\t${DSYM_PHASE_ID} /* ${DSYM_PHASE_NAME} */,\n`;
  const targetRe = new RegExp(`^\\t\\t${target.id} /\\* [^\\n]*? \\*/ = \\{\\n[\\s\\S]*?\\n\\t\\t\\};\\n`, 'm');
  const current = targetRe.exec(out)[0];
  const patched = current.replace(/(\t\t\tbuildPhases = \(\n)([\s\S]*?)(\t\t\t\);\n)/, (_m, open, body, close) => open + body.replace(PHASE_REFERENCE, '') + ref + close);
  return out.replace(current, () => patched);
}

/**
 * The build settings the setup wants, as { configuration, key, value } (value as it is written in the file).
 * phase: sandboxing off for the target (the CLI must read node_modules and the dSYM folder) and dSYMs on in the release configurations;
 * skip: the release configurations tell the phase to leave archives to the post-action.
 */
function wantedSettings(configs, release, { phase, skip }) {
  const wanted = [];
  if (phase) {
    for (const c of configs) wanted.push({ configuration: c.id, key: 'ENABLE_USER_SCRIPT_SANDBOXING', value: 'NO' });
    for (const c of release) wanted.push({ configuration: c.id, key: 'DEBUG_INFORMATION_FORMAT', value: '"dwarf-with-dsym"' });
  }
  // Only a configuration the CLI registers ("Release" in its name) can leave its archives to the post-action: for another one the phase keeps uploading.
  if (skip) for (const c of release.filter((x) => /release/i.test(x.name))) wanted.push({ configuration: c.id, key: SKIP_DSYM_PHASE_SETTING, value: 'YES' });
  return wanted;
}

/**
 * Brings the project file to the wanted state and says which build settings it added. `recorded` is what an earlier run added (the setup keeps
 * that list in a file next to the project): a setting the project had before is never removed, one that this setup added is removed when it is
 * no longer wanted. A setting that the project already has with another value is a refusal.
 *
 * wanted: { phase, skip } booleans; target/release/configs from the functions above; packagePath: where @bugsee/capacitor is, seen from ios/App.
 * Returns { text, recorded, notes }.
 */
export function patchProject(text, { target, configs, release, wanted, recorded = [], packagePath = DEFAULT_PACKAGE_PATH }) {
  const notes = [];
  let out = text;
  const foreign = hasForeignDsymPhase(out);
  const phase = wanted.phase && !foreign;
  if (wanted.phase && foreign) notes.push('the project already runs bugsee-upload-dsyms.sh from a Run Script phase of its own; that phase is left as it is.');
  // Without the phase wanted for this target, take back the one that an earlier run put on it; one on another target is that target's own.
  const holder = phaseHolder(out);
  out = phase ? addDsymPhase(out, target, packagePath) : !target || holder === null || holder === target.id ? removeDsymPhase(out) : out;
  if (holder !== null && !out.includes(DSYM_PHASE_ID)) {
    notes.push('the "Bugsee: Upload dSYMs" phase was removed; a build folder that already holds an app built with it keeps BugseeBuildTokenFingerprint in its Info.plist until the app is rebuilt from clean (Product > Clean Build Folder), and the launch-time token check reads that old value meanwhile.');
  }
  const mine = target ? new Set(configs.map((c) => c.id)) : null;
  const nextRecorded = [];

  const want = wantedSettings(configs, release, { phase, skip: wanted.skip });
  const same = (a, b) => a.configuration === b.configuration && a.key === b.key && normValue(a.value) === normValue(b.value);
  // Take back what an earlier run added and is no longer wanted.
  for (const r of recorded) {
    if (mine && !mine.has(r.configuration)) {
      nextRecorded.push(r);
      continue;
    }
    if (want.some((w) => same(w, r))) continue;
    if (!new RegExp(`\\t\\t${r.configuration} /\\*`).test(out)) continue;
    const block = configBlock(out, r.configuration);
    out = out.replace(block, () => removeBuildSetting(block, r.key, r.value));
  }
  for (const w of want) {
    const block = configBlock(out, w.configuration);
    const have = settingOf(block, w.key);
    if (have === undefined) {
      out = out.replace(block, () => addBuildSetting(block, w.key, w.value));
      nextRecorded.push(w);
    } else if (normValue(have) !== normValue(w.value)) {
      const name = configs.find((c) => c.id === w.configuration)?.name;
      throw refuse(`the build configuration "${name}" of the application target sets ${w.key} = ${have}, and the Bugsee ${w.key === SKIP_DSYM_PHASE_SETTING ? 'setup' : 'dSYM phase'} needs ${normValue(w.value)}. Change it by hand, or use --ios-mode post-action (which needs no build setting).`);
    } else if (recorded.some((r) => same(r, w))) {
      nextRecorded.push(w);
    }
  }
  // Said last: it reads the settings as they are left.
  if (wanted.post && !wanted.phase) {
    const own = target && targetHasForeignDsymPhase(text, target);
    // The advice is moot once every Release-named configuration of the target already tells the phase to leave archives to the post-action.
    const releases = configs.filter((c) => /release/i.test(c.name));
    const leaves = releases.length > 0 && releases.every((c) => normValue(settingOf(configBlock(out, c.id), SKIP_DSYM_PHASE_SETTING) ?? '') === 'YES');
    if (!own) {
      notes.push('the post-action records nothing in the app, so the launch-time warning for a build token that differs from the launch token stays silent on iOS; it needs the dSYM Run Script phase (--ios-mode dsym-phase or both, docs/build-token-check.md).');
    } else if (!leaves) {
      notes.push(`the app target runs bugsee-upload-dsyms.sh from a Run Script phase of its own, next to the post-action, so an archive uploads its dSYMs from both. To leave archives to the post-action set ${SKIP_DSYM_PHASE_SETTING} = YES on the app target's Release configuration, or remove the phase (docs/ios-build-registration.md).`);
    }
  }
  nextRecorded.sort((a, b) => (`${a.configuration} ${a.key}` < `${b.configuration} ${b.key}` ? -1 : 1));
  return { text: out, recorded: nextRecorded, notes };
}

// ---- Schemes ------------------------------------------------------------------------------------------------------------------------
const referenceLines = (info, indent) =>
  [
    '<BuildableReference',
    '   BuildableIdentifier = "primary"',
    `   BlueprintIdentifier = "${info.id}"`,
    `   BuildableName = "${xmlAttr(info.product)}"`,
    `   BlueprintName = "${xmlAttr(info.name)}"`,
    `   ReferencedContainer = "${xmlAttr(info.container)}">`,
    '</BuildableReference>',
  ].map((l) => indent + l);

/** The <ExecutionAction> element of the post-action, as lines. `base` is the indentation of the <PostActions> element around it. */
function executionActionLines(base, info, script) {
  const sp = (n) => base + ' '.repeat(n);
  return [
    `${sp(3)}<ExecutionAction`,
    `${sp(6)}ActionType = "Xcode.IDEStandardExecutionActionsCore.ExecutionActionType.ShellScriptAction">`,
    `${sp(6)}<ActionContent`,
    `${sp(9)}title = "${xmlAttr(POST_ACTION_TITLE)}"`,
    `${sp(9)}scriptText = "${xmlAttr(script)}"`,
    `${sp(9)}shellToInvoke = "/bin/sh">`,
    `${sp(9)}<EnvironmentBuildable>`,
    ...referenceLines(info, sp(12)),
    `${sp(9)}</EnvironmentBuildable>`,
    `${sp(6)}</ActionContent>`,
    `${sp(3)}</ExecutionAction>`,
  ];
}

const OWN_ACTION = new RegExp(`^[ \\t]*<ExecutionAction\\b[^>]*>\\s*<ActionContent\\s+title = "${escapeRe(xmlAttr(POST_ACTION_TITLE))}"[\\s\\S]*?</ExecutionAction>[ \\t]*\\r?\\n`, 'm');
const OWN_ACTION_RE = (flags) => new RegExp(OWN_ACTION.source, flags);

/**
 * The scheme the setup writes when the project has no shared scheme for the target. `script` null: without the post-action. The Archive and
 * Profile actions use the release configuration, Test, Launch and Analyze the debug one (`Debug` and the archive configuration unless told).
 */
export function freshScheme(info, archiveConfiguration, script, { debug = 'Debug', profile = archiveConfiguration } = {}) {
  const ref = (indent) => referenceLines(info, indent).join('\n');
  const post = script === null ? '' : ['      <PostActions>', ...executionActionLines('      ', info, script), '      </PostActions>'].join('\n') + '\n';
  return `<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "1130"
   version = "1.3">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
${ref('            ')}
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "${xmlAttr(debug)}"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
      </Testables>
   </TestAction>
   <LaunchAction
      buildConfiguration = "${xmlAttr(debug)}"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
${ref('         ')}
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "${xmlAttr(profile)}"
      shouldUseLaunchSchemeArgsEnv = "YES"
      savedToolIdentifier = ""
      useCustomWorkingDirectory = "NO"
      debugDocumentVersioning = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
${ref('         ')}
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction
      buildConfiguration = "${xmlAttr(debug)}">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "${xmlAttr(archiveConfiguration)}"
      revealArchiveInOrganizer = "YES">
${post}   </ArchiveAction>
</Scheme>
`;
}

/** The target as a scheme names it. */
export const schemeInfo = (target, projectName) => ({ id: target.id, name: target.name, product: target.product, container: `container:${projectName}` });

/** Does the scheme build this target of this project (`project`: the .xcodeproj name) for archiving (an entry of its Build action, not a mention in a test or launch action)? */
export const schemeBuildsTarget = (scheme, target, project) =>
  [...scheme.matchAll(/<BuildActionEntry\b[\s\S]*?<\/BuildActionEntry>/g)].some(
    (m) => m[0].includes(`BlueprintIdentifier = "${target.id}"`) && /buildForArchiving = "YES"/.test(m[0]) && (project === undefined || m[0].includes(`ReferencedContainer = "container:${xmlAttr(project)}"`)),
  );
export const schemeHasArchiveAction = (scheme) => /<ArchiveAction\b/.test(scheme);
export const hasOwnPostAction = (scheme) => OWN_ACTION.test(scheme);
/** True when a post-action of the project's own runs the helper (one that this setup did not write). */
export const hasForeignPostAction = (scheme) => /bugsee-post-action/.test(scheme.replace(OWN_ACTION_RE('m'), ''));

/** Adds, or refreshes, the post-action in a scheme that already exists. */
export function addPostAction(scheme, info, packagePath = DEFAULT_PACKAGE_PATH) {
  const eol = eolOf(scheme);
  const open = /^([ \t]*)<ArchiveAction\b([^>]*)>[ \t]*\r?\n/m.exec(scheme);
  if (!open) throw refuse('the scheme has an ArchiveAction in a layout the setup does not understand.');
  if (/\/\s*$/.test(open[2])) throw refuse('the scheme has an empty ArchiveAction element; add the post-action by hand (docs/ios-build-registration.md).');
  const closeAt = scheme.indexOf('</ArchiveAction>', open.index);
  if (closeAt < 0) throw refuse('the scheme has an unterminated ArchiveAction.');
  const lineStart = scheme.lastIndexOf('\n', closeAt) + 1;
  const script = postActionScript(packagePath);
  const body = scheme.slice(open.index + open[0].length, closeAt);
  const base = open[1] + '   ';
  const render = (lines) => withEol(lines.join('\n') + '\n', eol);
  if (OWN_ACTION.test(body)) {
    const m = OWN_ACTION_RE('m').exec(body);
    const indent = /^[ \t]*/.exec(m[0])[0];
    const lines = executionActionLines(indent.slice(0, Math.max(0, indent.length - 3)), info, script);
    return scheme.slice(0, open.index + open[0].length) + body.replace(OWN_ACTION_RE('m'), () => render(lines)) + scheme.slice(closeAt);
  }
  const post = /<PostActions>([\s\S]*?)<\/PostActions>/.exec(body);
  if (post) {
    if (post[1].trim() === '') throw refuse('the scheme has an empty PostActions element on its Archive action; remove it or add the post-action by hand (docs/ios-build-registration.md).');
    const closePost = scheme.indexOf('</PostActions>', open.index);
    const at = scheme.lastIndexOf('\n', closePost) + 1;
    const indent = /^[ \t]*/.exec(scheme.slice(at))[0];
    return scheme.slice(0, at) + render(executionActionLines(indent, info, script)) + scheme.slice(at);
  }
  if (/<PostActions\s*\/>/.test(body)) throw refuse('the scheme has an empty PostActions element on its Archive action; remove it or add the post-action by hand (docs/ios-build-registration.md).');
  return scheme.slice(0, lineStart) + render([`${base}<PostActions>`, ...executionActionLines(base, info, script), `${base}</PostActions>`]) + scheme.slice(lineStart);
}

/** The scheme without the post-action this setup wrote (and without the PostActions element when that held nothing else). */
export function removePostAction(scheme) {
  const out = scheme.replace(OWN_ACTION_RE('m'), '');
  // The PostActions element this setup created is the one on the Archive action; an empty one elsewhere in the file is not ours.
  const archive = out.indexOf('<ArchiveAction');
  if (archive < 0) return out;
  const head = out.slice(0, archive);
  return head + out.slice(archive).replace(/^[ \t]*<PostActions>\s*<\/PostActions>[ \t]*\r?\n/m, '');
}

/** What a scheme names as its target and its configurations, to rebuild the file the setup would have written. */
export function schemeFacts(scheme) {
  const ref = /<BuildableReference\s+BuildableIdentifier = "primary"\s+BlueprintIdentifier = "([^"]*)"\s+BuildableName = "([^"]*)"\s+BlueprintName = "([^"]*)"\s+ReferencedContainer = "([^"]*)">/.exec(scheme);
  const configuration = (action) => {
    const m = new RegExp(`<${action}\\s+buildConfiguration = "([^"]*)"`).exec(scheme);
    return m ? xmlUnattr(m[1]) : null;
  };
  const archive = configuration('ArchiveAction');
  const debug = configuration('LaunchAction');
  const profile = configuration('ProfileAction');
  if (!ref || archive === null || debug === null || profile === null) return null;
  return { info: { id: ref[1], product: xmlUnattr(ref[2]), name: xmlUnattr(ref[3]), container: xmlUnattr(ref[4]) }, archiveConfiguration: archive, debug, profile };
}

/** Is this scheme, minus the post-action, exactly what the setup writes for a project that has none? Then undoing it deletes the file. */
export function isSetupScheme(stripped) {
  const facts = schemeFacts(stripped);
  return facts !== null && stripped === freshScheme(facts.info, facts.archiveConfiguration, null, { debug: facts.debug, profile: facts.profile });
}
