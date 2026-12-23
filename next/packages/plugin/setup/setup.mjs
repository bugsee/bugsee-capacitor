// `bugsee-capacitor setup`: plans (and applies) the build-integration edits of a Capacitor app's native projects. The plan reads every file it
// needs and computes every result in memory first; a project the setup does not understand makes the whole run refuse before anything is written.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, chmodSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { GRADLE_PLUGIN_VERSION, KOTLIN_VERSION } from './pins.mjs';
import { appliesBugseeByHand, checkToolVersions, patchAppGradle, patchRootGradle, unpatchAppGradle, unpatchRootGradle } from './android.mjs';
import {
  addPostAction, checkConfigurationNames, freshScheme, postActionScript, schemeFacts, hasForeignPostAction, hasOwnPostAction, isSetupScheme, patchProject, releaseConfigurations, removePostAction, schemeBuildsTarget,
  schemeHasArchiveAction, schemeInfo, selectTarget, targetConfigurations,
} from './ios.mjs';
import { refuse, refusalReason, unifiedDiff } from './text.mjs';

export const IOS_MODES = ['post-action', 'dsym-phase', 'both'];
const SIDECAR = '.bugsee-capacitor-setup.json';

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
const rel = (root, path) => relative(root, path).split(sep).join('/');

// ---- Android ------------------------------------------------------------------------------------------------------------------------
function planAndroid(root, opts) {
  const dir = join(root, 'android');
  const rootFile = join(dir, 'build.gradle');
  const appFile = join(dir, 'app', 'build.gradle');
  for (const [file, what] of [[rootFile, 'android/build.gradle'], [appFile, 'android/app/build.gradle']]) {
    if (!existsSync(file) && existsSync(`${file}.kts`)) throw refuse(`${what}.kts is a Kotlin build file, which the setup does not edit; add the Bugsee Gradle plugin by hand, see docs/android-gradle-plugin.md.`);
    if (!existsSync(file)) throw refuse(`${what} was not found; run \`npx cap add android\` first, or pass --root for the folder that holds android/.`);
  }
  const rootText = read(rootFile);
  const appText = read(appFile);
  const notes = [];
  let rootAfter;
  let appAfter;
  if (opts.undo) {
    rootAfter = unpatchRootGradle(rootText);
    appAfter = unpatchAppGradle(appText);
  } else if (appliesBugseeByHand(appText)) {
    notes.push('android: android/app/build.gradle already applies the Bugsee Gradle plugin by hand; nothing was added to the Android project.');
    return { changes: [], notes };
  } else {
    rootAfter = patchRootGradle(rootText, opts.gradlePluginVersion ?? GRADLE_PLUGIN_VERSION, opts.kotlinVersion ?? KOTLIN_VERSION);
    appAfter = patchAppGradle(appText);
    if (rootAfter !== rootText || appAfter !== appText) checkToolVersions(rootText, read(join(dir, 'gradle', 'wrapper', 'gradle-wrapper.properties')));
    notes.push('android: give the release build your app token, which the setup never writes: put `app_token=<token>` in android/bugsee.properties (add that file to .gitignore) or set BUGSEE_APP_TOKEN in the environment of the build. Without one the plugin uploads nothing and the build passes. See docs/android-gradle-plugin.md.');
  }
  return {
    changes: [
      { path: rootFile, before: rootText, after: rootAfter },
      { path: appFile, before: appText, after: appAfter },
    ],
    notes,
  };
}

// ---- iOS ----------------------------------------------------------------------------------------------------------------------------
/** Where bugsee-capacitor is, seen from ios/App: the first node_modules/bugsee-capacitor at or above it. */
function findPackagePath(iosDir, scripts) {
  for (let dir = iosDir; ; dir = dirname(dir)) {
    const pkg = join(dir, 'node_modules', 'bugsee-capacitor');
    if (existsSync(join(pkg, 'package.json'))) {
      for (const s of scripts) if (!existsSync(join(pkg, 'scripts', s))) throw refuse(`the installed bugsee-capacitor has no scripts/${s}; update the package (npm install bugsee-capacitor@latest), then run the setup again.`);
      return relative(iosDir, pkg).split(sep).join('/');
    }
    if (dirname(dir) === dir) break;
  }
  throw refuse('bugsee-capacitor is not installed in a node_modules folder at or above ios/App; run `npm install bugsee-capacitor` first, because the Xcode project calls scripts shipped in the package.');
}

function cliInstalled(iosDir) {
  for (let dir = iosDir; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'node_modules', '@bugsee', 'cli')) || existsSync(join(dir, 'node_modules', '.bin', 'bugsee-cli'))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/** What an earlier run recorded: the build settings it added to the project file and the scheme files it created. */
function readSidecar(path) {
  const text = read(path);
  if (text === null) return { settings: [], created: [] };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw refuse(`${SIDECAR} is not valid JSON; restore it or delete it (the setup then cannot tell what it added).`);
  }
  const settings = data?.settings ?? [];
  const created = data?.createdSchemes ?? [];
  const okSetting = (e) => e && /^[0-9A-F]{24}$/.test(e.configuration) && typeof e.key === 'string' && /^[A-Za-z0-9_]+$/.test(e.key) && typeof e.value === 'string';
  const okScheme = (n) => typeof n === 'string' && n.endsWith('.xcscheme') && !/[\\/]/.test(n);
  if (!Array.isArray(settings) || !settings.every(okSetting) || !Array.isArray(created) || !created.every(okScheme)) {
    throw refuse(`${SIDECAR} does not have the layout the setup writes; restore it or delete it.`);
  }
  return { settings: settings.map((e) => ({ configuration: e.configuration, key: e.key, value: e.value })), created: [...created] };
}

const sidecarText = (project, settings, created) =>
  settings.length === 0 && created.length === 0
    ? null
    : JSON.stringify(
        { comment: 'Written by `bugsee-capacitor setup`: the build settings it added to the Xcode project and the scheme files it created, so that --undo removes only those. Safe to commit.', project, settings, createdSchemes: created },
        null,
        2,
      ) + '\n';

function planIos(root, opts) {
  const iosDir = join(root, 'ios', 'App');
  const projects = readdirSync(iosDir).filter((n) => n.endsWith('.xcodeproj') && n !== 'Pods.xcodeproj');
  if (projects.length !== 1) throw refuse(projects.length === 0 ? 'no .xcodeproj found in ios/App.' : `ios/App has ${projects.length} Xcode projects (${projects.join(', ')}); the setup expects the single App.xcodeproj of a Capacitor app.`);
  const project = projects[0];
  const pbxPath = join(iosDir, project, 'project.pbxproj');
  const pbx = read(pbxPath);
  if (pbx === null) throw refuse(`${project}/project.pbxproj was not found.`);
  if (pbx.includes('\r\n')) throw refuse(`${project}/project.pbxproj has Windows (CRLF) line endings, which Xcode does not write and the setup does not edit.`);
  const sidecarPath = join(iosDir, SIDECAR);
  const { settings: recorded, created } = readSidecar(sidecarPath);
  const schemesDir = join(iosDir, project, 'xcshareddata', 'xcschemes');
  const schemes = existsSync(schemesDir) ? readdirSync(schemesDir).filter((n) => n.endsWith('.xcscheme')).sort() : [];

  const mode = opts.undo ? null : opts.iosMode;
  const wanted = { phase: mode === 'dsym-phase' || mode === 'both', skip: mode === 'both', post: mode === 'post-action' || mode === 'both' };
  const notes = [];
  let target = null;
  let configs = [];
  let release = [];
  let packagePath;
  if (!opts.undo) {
    target = selectTarget(pbx, opts.iosTarget);
    configs = targetConfigurations(pbx, target);
    checkConfigurationNames(configs, opts.iosConfigurations ?? []);
    if (wanted.phase) release = releaseConfigurations(configs, opts.iosConfigurations ?? []);
    packagePath = findPackagePath(iosDir, [...(wanted.phase ? ['bugsee-upload-dsyms.sh', 'bugsee-find-cli.sh'] : []), ...(wanted.post ? ['bugsee-post-action.sh', 'bugsee-find-cli.sh'] : [])]);
  }

  const patched = patchProject(pbx, { target, configs, release, wanted, recorded, packagePath });
  notes.push(...patched.notes.map((n) => `ios: ${n}`));
  const changes = [{ path: pbxPath, before: pbx, after: patched.text }];

  // The shared schemes. A scheme file that this setup created is recorded, and only such a file is deleted again.
  const schemeChanges = [];
  const createdNext = new Set();
  let handled = 0;
  const info = target ? schemeInfo(target, project) : null;
  // A scheme created for another target (an earlier run with --ios-target) stays recorded while its file is there.
  if (wanted.post) for (const name of created) if (schemes.includes(name)) createdNext.add(name);
  for (const name of schemes) {
    const path = join(schemesDir, name);
    const text = read(path);
    if (wanted.post) {
      if (!schemeBuildsTarget(text, target) || !schemeHasArchiveAction(text)) continue;
      handled++;
      if (hasForeignPostAction(text)) {
        notes.push(`ios: the scheme ${name} already runs bugsee-post-action.sh from a post-action of its own; it is left as it is.`);
        continue;
      }
      const archives = schemeFacts(text)?.archiveConfiguration;
      if (archives !== undefined && !/release/i.test(archives)) notes.push(`ios: the scheme ${name} archives "${archives}", which has no "Release" in its name: the Bugsee CLI registers such archives only with BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1 in the build environment.`);
      schemeChanges.push({ path, before: text, after: addPostAction(text, info, packagePath) });
    } else if (hasOwnPostAction(text)) {
      // Without the post-action wanted for this target, take it back from the schemes of this target; another target's scheme is its own.
      if (target && !schemeBuildsTarget(text, target)) {
        if (created.includes(name)) createdNext.add(name);
        continue;
      }
      const stripped = removePostAction(text);
      schemeChanges.push({ path, before: text, after: created.includes(name) && isSetupScheme(stripped) ? null : stripped });
    }
  }
  if (wanted.post && handled === 0) {
    if (/[\\/]/.test(target.name)) throw refuse(`the target name "${target.name}" cannot be used as a scheme file name; add the post-action to a scheme by hand (docs/ios-build-registration.md).`);
    const file = `${target.name}.xcscheme`;
    const path = join(schemesDir, file);
    if (existsSync(path)) throw refuse(`${rel(root, path)} exists but does not build the application target with an Archive action; add the post-action to the scheme you archive by hand (docs/ios-build-registration.md).`);
    const archiveConfigs = releaseConfigurations(configs, opts.iosConfigurations ?? []);
    const archive = (opts.iosConfigurations ?? [])[0] ?? archiveConfigs.find((c) => c.name === 'Release')?.name ?? archiveConfigs[0].name;
    // The scheme's other actions use a configuration the target has: its Debug when there is one, else the first that is not for release.
    const debug = configs.find((c) => c.name === 'Debug')?.name ?? configs.find((c) => !/release/i.test(c.name) && c.name !== archive)?.name ?? configs[0].name;
    schemeChanges.push({ path, before: null, after: freshScheme(info, archive, postActionScript(packagePath), { debug }) });
    createdNext.add(file);
  }

  const createdAfter = [...createdNext].sort();
  const sidecarChange = { path: sidecarPath, before: read(sidecarPath), after: sidecarText(project, patched.recorded, createdAfter) };

  // Write order, so that an interrupted run never leaves something the state file does not know about: first the state file with the union of what
  // it knew and what this run adds (`pre`), then the files, with the post-action's schemes before the project file when it is wanted (the project
  // file may add the setting that makes the phase stand down for archives) and after it when not (it removes that setting), and last the state file
  // with what remains.
  const key = (e) => `${e.configuration} ${e.key} ${e.value}`;
  const union = [...recorded, ...patched.recorded.filter((r) => !recorded.some((o) => key(o) === key(r)))];
  sidecarChange.pre = sidecarText(project, union, [...new Set([...created, ...createdAfter])].sort());
  const pbxChange = changes.shift();
  changes.push(...(wanted.post ? [...schemeChanges, pbxChange] : [pbxChange, ...schemeChanges]), sidecarChange);

  if (!opts.undo && wanted.post) {
    for (const name of (opts.iosConfigurations ?? []).filter((n) => !/release/i.test(n))) {
      notes.push(`ios: "${name}" has no "Release" in its name, so the Bugsee CLI registers its archives and uploads their dSYMs from the post-action only with BUGSEE_BUILD_INFO_ALL_CONFIGURATIONS=1 in the build environment${wanted.phase ? '; the dSYM phase keeps uploading for it' : ''}.`);
    }
  }
  if (!opts.undo) {
    notes.push(
      'ios: give the build your app token in the environment variable BUGSEE_APP_TOKEN (the token of the iOS application); the setup never writes it into the project.' +
        (cliInstalled(iosDir) ? '' : ' The helpers call `bugsee-cli`: run `npm install --save-dev @bugsee/cli` (or have it on the PATH of the build).'),
    );
  }
  return { changes, notes };
}

// ---- The plan and its application ---------------------------------------------------------------------------------------------------
/**
 * Options: root (default: the current folder), android, ios (booleans; neither means every platform that has a project), iosMode, iosTarget,
 * iosConfigurations (names), undo, gradlePluginVersion, kotlinVersion.
 * Returns { changes: [{ path, before, after }], notes } with the files that would change (before/after null: absent). Throws a SetupRefusal.
 */
export function planSetup(options) {
  const opts = { ...options, iosMode: options.iosMode ?? 'post-action' };
  if (!opts.undo && !IOS_MODES.includes(opts.iosMode)) throw refuse(`--ios-mode must be one of ${IOS_MODES.join(', ')}.`);
  const root = resolve(opts.root ?? process.cwd());
  const explicit = Boolean(opts.android || opts.ios);
  const platforms = [];
  const notes = [];
  const have = { android: existsSync(join(root, 'android')), ios: existsSync(join(root, 'ios', 'App')) };
  for (const p of ['android', 'ios']) {
    if (explicit && !opts[p]) continue;
    if (have[p]) platforms.push(p);
    else if (explicit) throw refuse(`no ${p === 'android' ? 'android/' : 'ios/App'} project found in ${root}; run \`npx cap add ${p}\` first, or pass --root for the folder that holds it.`);
    else notes.push(`${p}: no ${p === 'android' ? 'android/' : 'ios/App'} project here; skipped.`);
  }
  if (platforms.length === 0) throw refuse(`no android/ or ios/App project found in ${root}; run this from the root of the Capacitor app, or pass --root.`);
  const changes = [];
  for (const p of platforms) {
    let plan;
    try {
      plan = p === 'android' ? planAndroid(root, opts) : planIos(root, opts);
    } catch (caught) {
      const reason = refusalReason(caught);
      if (reason === null || explicit || platforms.length < 2) throw caught;
      throw refuse(`${p}: ${reason} Nothing was changed on either platform; run again with ${p === 'android' ? '--ios' : '--android'} to set up the other one only.`);
    }
    changes.push(...plan.changes);
    notes.push(...plan.notes);
  }
  return { root, changes: changes.filter((c) => c.before !== c.after), notes };
}

/** The unified diff of every change. */
export const renderDiff = (plan) => plan.changes.map((c) => unifiedDiff(rel(plan.root, c.path), c.before, c.after)).join('');

/** Writes the changes in order, each file through a temporary file and a rename, so that a failed write never leaves a damaged file. */
export function applyChanges(plan) {
  // A change may carry `pre`: what to write to the file before every other change, so that the state file knows about what is about to be added.
  for (const c of plan.changes) if (typeof c.pre === 'string' && c.pre !== c.before) writeFile(c.path, c.pre);
  for (const c of plan.changes) {
    if (c.after === null) {
      removeFile(c.path, plan.root);
      continue;
    }
    if (c.pre !== c.after) writeFile(c.path, c.after);
  }
}

/** Removes a file, and the folders above it that are then empty (the ones the setup made for it), up to the project root. */
export function removeFile(path, root) {
  rmSync(path, { force: true });
  for (let dir = dirname(path); dir !== root && existsSync(dir) && readdirSync(dir).length === 0; dir = dirname(dir)) rmdirSync(dir);
}

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.bugsee-tmp`;
  writeFileSync(tmp, text);
  if (existsSync(path)) chmodSync(tmp, statSync(path).mode);
  renameSync(tmp, path);
}
