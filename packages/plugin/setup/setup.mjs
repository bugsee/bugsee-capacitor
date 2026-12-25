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

// ---- Where the native projects are --------------------------------------------------------------------------------------------------
// In the order the Capacitor CLI looks for them: a source file before the JSON one.
const CONFIG_FILES = ['capacitor.config.ts', 'capacitor.config.js', 'capacitor.config.json'];

/**
 * The text of a source file with every comment blanked and the inside of every string that is not a plain word replaced by `x`, character for
 * character (same length), so that braces and keys can be searched without a comment or a string getting in the way.
 */
function masked(text) {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      const inner = text.slice(i + 1, j);
      out += c + (/^[\w$-]*$/.test(inner) ? inner : 'x'.repeat(inner.length)) + (j < text.length ? c : '');
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') { out += ' '; i++; }
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (c === '/' && /(?:^|[(,=:[!&|?{};>]|(?<![.$\w])(?:return|typeof|case|delete|void|throw|new|else|do|yield|await))\s*$/.test(out)) {
      // A regular expression literal (a slash where a value may start): blanked like a string, so that a quote in it opens nothing.
      let j = i + 1;
      for (let cls = false; j < text.length && text[j] !== '\n' && (cls || text[j] !== '/'); j++) {
        if (text[j] === '\\') j++;
        else if (text[j] === '[') cls = true;
        else if (text[j] === ']') cls = false;
      }
      out += '/' + 'x'.repeat(Math.max(0, j - i - 1)) + (text[j] === '/' ? '/' : '');
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const depthAt = (text, index) => {
  let depth = 0;
  for (let i = 0; i < index; i++) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
  return depth;
};

/** Does some `ios`/`android` block of the file hold a `path` property of its own (not a nested one), or does the platform have a value that is not an object? */
function platformNamesPath(hid, platform) {
  // Only the platform keys of a top-level object count (depth 1); a plugin's own `ios`/`android` option nests deeper.
  const top = (index) => depthAt(hid, index) === 1;
  for (const m of hid.matchAll(new RegExp(`[{,]\\s*['"]?${platform}['"]?\\s*:\\s*[^{\\s]`, 'g'))) if (top(m.index + 1)) return true;
  for (const open of hid.matchAll(new RegExp(`[{,]\\s*['"]?${platform}['"]?\\s*:\\s*\\{`, 'g'))) {
    if (!top(open.index + 1)) continue;
    const inside = open.index + open[0].length;
    const level = depthAt(hid, inside);
    let end = inside;
    for (let depth = 1; end < hid.length && depth > 0; end++) depth += hid[end] === '{' ? 1 : hid[end] === '}' ? -1 : 0;
    for (const key of hid.slice(inside - 1, end).matchAll(/[{,]\s*['"]?path['"]?\s*[:,}]/g)) if (depthAt(hid, inside - 1 + key.index + 1) === level) return true;
  }
  return false;
}

/** `path` of the `ios` or `android` block of the config object in a TypeScript or JavaScript config: a plain string literal, or a refusal when it is anything else. */
function sourcePath(file, text, platform) {
  const hid = masked(text);
  const notPlain = () => refuse(`${platform}.path in ${file} is not a plain string, which the setup cannot read; add the build integrations by hand (docs/ios-build-registration.md, docs/android-gradle-plugin.md).`);
  // The config object: the one that is exported (directly, or by the name of a variable); the first such object with the platform's block is it.
  const EXPORT = '(?:\\bexport\\s+default|\\bexport\\s*=|\\bmodule\\.exports\\s*=)';
  const direct = new RegExp(`${EXPORT}\\s*(?:[\\w$.]+\\s*\\()?\\s*\\(?\\s*\\{`).exec(hid);
  const alias = /\bexport\s*\{\s*([\w$]+)\s+as\s+default\s*\}/.exec(hid);
  const named = alias ?? new RegExp(`${EXPORT}\\s*([\\w$]+)\\s*(?:(?:as|satisfies)\\s+[\\w$.<>]+\\s*)?;?\\s*$`, 'm').exec(hid);
  const exported = alias !== null || new RegExp(EXPORT).test(hid);
  const tops = direct
    ? [direct]
    : named
      ? [...hid.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${named[1].replace(/\$/g, '\\$')}\\b[^=\\n]*=\\s*(?:[\\w$.]+\\s*\\()?\\s*\\(?\\s*\\{`, 'g'))].filter((m) => depthAt(hid, m.index) === 0)
      : [];
  // An export the code cannot resolve to an object literal (a call, a function) may set the platform's path: refuse rather than guess or use the default.
  // The platform's block must itself name a `path`, or hold something that is not an object (`ios: iosConfig`), for anything to be refused: a `path` option of a
  // plugin elsewhere in the file says nothing about the folder. Otherwise (and when the path comes through an import) the defaults apply.
  const namesPath = platformNamesPath(hid, platform);
  if (!namesPath) return undefined;
  if (tops.length === 0 && exported && new RegExp(`\\b${platform}\\b\\s*:`).test(hid)) throw notPlain();
  for (const top of tops) {
    const found = pathIn(top);
    if (found !== undefined) return found;
  }
  return undefined;
  function pathIn(top) {
    const level = depthAt(hid, top.index + top[0].length - 1) + 1;
    // A property of the object at depth `at` (preceded by `{` or `,`, so not the branch of a conditional): the position of its value; a repeated key is read as JavaScript does, the last one wins.
    const keyed = (name, from, to, at) => {
      const re = new RegExp(`['"]?${name}['"]?\\s*:\\s*`, 'g');
      re.lastIndex = from;
      let last = null;
      for (let m = re.exec(hid); m !== null && m.index < to; m = re.exec(hid)) {
        if (depthAt(hid, m.index) === at && /[{,]\s*$/.test(hid.slice(0, m.index))) last = m.index + m[0].length;
      }
      return last;
    };
    let close = top.index + top[0].length;
    for (let depth = 1; close < hid.length && depth > 0; close++) depth += hid[close] === '{' ? 1 : hid[close] === '}' ? -1 : 0;
    // A spread after the platform's key may replace what is read here: refuse. (A path that only a spread or imported object supplies is not looked at.)
    const spreadAfter = (from, to, at) => [...hid.slice(from, to).matchAll(/\.\.\./g)].some((m) => depthAt(hid, from + m.index) === at);
    const block = keyed(platform, top.index, close, level);
    if (block !== null && spreadAfter(block, close, level)) throw notPlain();
    if (block === null) return undefined;
    if (hid[block] !== '{') throw notPlain();
    let end = block + 1;
    for (let depth = 1; end < hid.length && depth > 0; end++) depth += hid[end] === '{' ? 1 : hid[end] === '}' ? -1 : 0;
    const key = keyed('path', block + 1, end, level + 1);
    if (spreadAfter(key ?? block, end, level + 1)) throw notPlain();
    if (key === null) {
      // `{ path }` (a variable by that name) is a path that cannot be read, not an absent one.
      for (const m of hid.slice(block, end).matchAll(/[{,]\s*path\s*(?=[,}])/g)) if (depthAt(hid, block + m.index + 1) === level + 1) throw notPlain();
      return undefined;
    }
    const rest = text.slice(key, end);
    const lead = rest.length - rest.trimStart().length;
    const literal = /^(['"`])([^'"`\\$\n]+)\1/.exec(rest.slice(lead));
    // What follows the literal (comments are blank in `hid`) must end the property.
    if (!literal || !/^\s*[,}]/.test(hid.slice(key + lead + literal[0].length, end))) throw notPlain();
    return literal[2];
  }
}

/** The native project folders: `ios.path` and `android.path` of the Capacitor config (a JSON file, or a literal in a TS/JS file), else `ios` and `android`. */
function nativeDirs(root, wanted) {
  const found = { android: 'android', ios: 'ios' };
  const file = CONFIG_FILES.find((f) => existsSync(join(root, f)));
  if (!file) return found;
  const text = readFileSync(join(root, file), 'utf8');
  let config = null;
  if (file.endsWith('.json')) {
    try {
      config = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw refuse(`${file} is not valid JSON, so the setup cannot tell where the native projects are; fix it, or pass --root.`);
    }
  }
  for (const platform of wanted) {
    const value = config === null ? sourcePath(file, text, platform) : config?.[platform]?.path;
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.trim() === '') throw refuse(`${platform}.path in ${file} is not a folder name.`);
    found[platform] = value;
  }
  return found;
}

// ---- Android ------------------------------------------------------------------------------------------------------------------------
/** The plan for the Android project in `dir`; the refusals of the edits name the files by their folder (`android` unless `android.path` says otherwise). */
function planAndroid(root, opts, dir) {
  try {
    return planAndroidIn(root, opts, dir);
  } catch (caught) {
    const reason = refusalReason(caught);
    const label = rel(root, dir);
    if (reason === null || label === 'android') throw caught;
    throw refuse(reason.replace(/(?<![\w/.-])android\/(?=(?:app\/)?build\.gradle|\.)/g, () => `${label}/`));
  }
}

function planAndroidIn(root, opts, dir) {
  const rootFile = join(dir, 'build.gradle');
  const appFile = join(dir, 'app', 'build.gradle');
  const label = rel(root, dir);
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
    notes.push(`android: ${label}/app/build.gradle already applies the Bugsee Gradle plugin by hand; nothing was added to the Android project.`);
    return { changes: [], notes };
  } else {
    rootAfter = patchRootGradle(rootText, opts.gradlePluginVersion ?? GRADLE_PLUGIN_VERSION, opts.kotlinVersion ?? KOTLIN_VERSION);
    appAfter = patchAppGradle(appText);
    if (rootAfter !== rootText || appAfter !== appText) checkToolVersions(rootText, read(join(dir, 'gradle', 'wrapper', 'gradle-wrapper.properties')));
    notes.push(`android: give the release build your app token, which the setup never writes: put \`app_token=<token>\` in ${label}/bugsee.properties (add that file to .gitignore) or set BUGSEE_APP_TOKEN in the environment of the build (BUGSEE_ENDPOINT, when set, redirects the uploads to another backend; by default it wins over a plugin.endpoint in the file). Without a token from the generated bugsee { } block (which reads BUGSEE_APP_TOKEN), bugsee.properties or a com.bugsee.android.APP_TOKEN meta-data entry of the manifest (not recommended: the build token check cannot see it), the plugin uploads nothing and the build passes. The launch-time warning for a build token that differs from the launch token sees only the file, not the variable (docs/build-token-check.md). See docs/android-gradle-plugin.md.`);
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
/** Where @bugsee/capacitor is, seen from ios/App: the first node_modules/@bugsee/capacitor at or above it. */
function findPackagePath(iosDir, scripts, shown = 'ios/App') {
  for (let dir = iosDir; ; dir = dirname(dir)) {
    const pkg = join(dir, 'node_modules', '@bugsee', 'capacitor');
    if (existsSync(join(pkg, 'package.json'))) {
      for (const s of scripts) if (!existsSync(join(pkg, 'scripts', s))) throw refuse(`the installed @bugsee/capacitor has no scripts/${s}; update the package (npm install @bugsee/capacitor@latest), then run the setup again.`);
      return relative(iosDir, pkg).split(sep).join('/');
    }
    if (dirname(dir) === dir) break;
  }
  throw refuse(`@bugsee/capacitor is not installed in a node_modules folder at or above ${shown}; run \`npm install @bugsee/capacitor\` first, because the Xcode project calls scripts shipped in the package.`);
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

/** The schemes under xcuserdata, in the project and in the workspaces: personal files, never edited. */
function userSchemes(iosDir) {
  const found = [];
  for (const holder of readdirSync(iosDir).filter((n) => /\.(xcodeproj|xcworkspace)$/.test(n) && n !== 'Pods.xcodeproj').sort()) {
    const users = join(iosDir, holder, 'xcuserdata');
    if (!existsSync(users)) continue;
    for (const user of readdirSync(users).sort()) {
      const dir = join(users, user, 'xcschemes');
      if (existsSync(dir)) for (const name of readdirSync(dir).sort()) if (name.endsWith('.xcscheme')) found.push({ name, path: join(dir, name) });
    }
  }
  return found;
}

function planIos(root, opts, iosDir) {
  const projects = readdirSync(iosDir).filter((n) => n.endsWith('.xcodeproj') && n !== 'Pods.xcodeproj');
  if (projects.length !== 1) throw refuse(projects.length === 0 ? `no .xcodeproj found in ${rel(root, iosDir)}.` : `${rel(root, iosDir)} has ${projects.length} Xcode projects (${projects.join(', ')}); the setup expects the single App.xcodeproj of a Capacitor app.`);
  const project = projects[0];
  const pbxPath = join(iosDir, project, 'project.pbxproj');
  const pbx = read(pbxPath);
  if (pbx === null) throw refuse(`${project}/project.pbxproj was not found.`);
  if (pbx.includes('\r\n')) throw refuse(`${project}/project.pbxproj has Windows (CRLF) line endings, which Xcode does not write and the setup does not edit.`);
  const sidecarPath = join(iosDir, SIDECAR);
  const { settings: recorded, created } = readSidecar(sidecarPath);
  const schemesDir = join(iosDir, project, 'xcshareddata', 'xcschemes');
  const listSchemes = (dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.xcscheme')).sort() : []);
  const projectSchemes = listSchemes(schemesDir);
  // Shared schemes also live in the workspace (a CocoaPods app is archived from App.xcworkspace); `own` marks the folder that this setup writes its scheme into.
  const schemes = [
    ...projectSchemes.map((name) => ({ name, path: join(schemesDir, name), own: true })),
    ...readdirSync(iosDir)
      .filter((n) => n.endsWith('.xcworkspace'))
      .sort()
      .flatMap((w) => listSchemes(join(iosDir, w, 'xcshareddata', 'xcschemes')).map((name) => ({ name, path: join(iosDir, w, 'xcshareddata', 'xcschemes', name), own: false }))),
  ];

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
    packagePath = findPackagePath(iosDir, [...(wanted.phase ? ['bugsee-upload-dsyms.sh', 'bugsee-find-cli.sh'] : []), ...(wanted.post ? ['bugsee-post-action.sh', 'bugsee-find-cli.sh'] : [])], rel(root, iosDir));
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
  if (wanted.post) for (const name of created) if (projectSchemes.includes(name)) createdNext.add(name);
  for (const { name, path, own } of schemes) {
    const text = read(path);
    const mine = own && created.includes(name);
    if (wanted.post) {
      if (!schemeBuildsTarget(text, target, project) || !schemeHasArchiveAction(text)) continue;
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
      if (target && !schemeBuildsTarget(text, target, project)) {
        if (mine) createdNext.add(name);
        continue;
      }
      const stripped = removePostAction(text);
      const setupScheme = mine && isSetupScheme(stripped);
      if (mine && !setupScheme) notes.push(`ios: the scheme ${name} was created by an earlier run, but it has changed since (Xcode rewrites a scheme it saves), so only the post-action was removed and the file is kept; delete it by hand if you do not use it.`);
      schemeChanges.push({ path, before: text, after: setupScheme ? null : stripped });
    }
  }
  if (wanted.post) {
    // A scheme of the current user (xcuserdata) is not committed: it is left alone, but its archives are not registered.
    const personal = userSchemes(iosDir).filter((f) => {
      const text = read(f.path);
      return schemeBuildsTarget(text, target, project) && schemeHasArchiveAction(text) && !hasOwnPostAction(text) && !hasForeignPostAction(text);
    });
    if (personal.length > 0) notes.push(`ios: ${personal.map((f) => f.name).join(', ')} (under xcuserdata) build${personal.length === 1 ? 's' : ''} the app but ${personal.length === 1 ? 'is' : 'are'} not shared, so ${personal.length === 1 ? 'it was' : 'they were'} not edited; archive from a shared scheme, or share ${personal.length === 1 ? 'it' : 'them'} (Product > Scheme > Manage Schemes) and run the setup again.`);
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
  let dirs;
  try {
    dirs = nativeDirs(root, ['android', 'ios'].filter((p) => !explicit || opts[p]));
  } catch (caught) {
    const reason = refusalReason(caught);
    if (reason !== null && opts.undo) throw refuse(`${reason} To undo, restore the path the setup ran with in the config, or take the Bugsee lines out of the native files by hand.`);
    if (reason === null || explicit) throw caught;
    throw refuse(`${reason} Nothing was changed; once the other platform's folder is readable run again${/not valid JSON/.test(reason) ? '.' : ', or run with --android or --ios to set up only the one whose config can be read.'}`);
  }
  const where = { android: resolve(root, dirs.android), ios: resolve(root, dirs.ios, 'App') };
  const shown = { android: `${dirs.android}/`, ios: `${dirs.ios}/App` };
  for (const p of ['android', 'ios']) {
    if (explicit && !opts[p]) continue;
    if (existsSync(where[p])) platforms.push(p);
    else if (explicit) throw refuse(`no ${shown[p]} project found in ${root}; run \`npx cap add ${p}\` first, or pass --root for the folder that holds it.`);
    else notes.push(`${p}: no ${shown[p]} project here; skipped.`);
  }
  if (platforms.length === 0) throw refuse(`no ${shown.android} or ${shown.ios} project found in ${root}; run this from the root of the Capacitor app, or pass --root.`);
  const changes = [];
  for (const p of platforms) {
    let plan;
    try {
      plan = p === 'android' ? planAndroid(root, opts, where.android) : planIos(root, opts, where.ios);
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
