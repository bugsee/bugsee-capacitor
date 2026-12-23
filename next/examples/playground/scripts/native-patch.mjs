// Idempotent edits to the generated native projects. Throws on a file it does not understand rather than writing garbage.
export function patchInfoPlist(text) {
  if (!/<plist[\s>]/.test(text) || !text.includes('</dict>')) throw new Error('not an Info.plist');
  if (text.includes('NSCameraUsageDescription')) return text;
  const entry = '\t<key>NSCameraUsageDescription</key>\n\t<string>The camera is used only to scan the Bugsee app token QR code.</string>\n';
  const at = text.lastIndexOf('</dict>');
  return text.slice(0, at) + entry + text.slice(at);
}

export function patchAndroidManifest(text) {
  if (!text.includes('</manifest>')) throw new Error('not an AndroidManifest.xml');
  let out = text;
  const lines = [];
  if (!out.includes('android.permission.CAMERA')) lines.push('    <uses-permission android:name="android.permission.CAMERA" />');
  if (!out.includes('android.hardware.camera"')) lines.push('    <uses-feature android:name="android.hardware.camera" android:required="false" />');
  if (lines.length === 0) return out;
  const at = out.lastIndexOf('</manifest>');
  out = out.slice(0, at) + lines.join('\n') + '\n' + out.slice(at);
  return out;
}

// ---- Development endpoint (A44) -------------------------------------------------------------------------------------------------
// A debug build of the Playground can send reports to another Bugsee backend. The URL comes from the developer's environment
// (BUGSEE_DEBUG_ENDPOINT) at prepare time and is written only into the generated, git-ignored native projects. The plugin honours it
// in a debuggable (Android) or DEBUG (iOS) build only; a release build ignores it. An unset or empty value removes the entry again.
const ANDROID_META = 'com.bugsee.capacitor.DEBUG_ENDPOINT';
const IOS_KEY = 'BugseeDebugEndpoint';

// The one grammar all three validators share (this script, the Android class, the iOS twin): an ASCII http(s) URL, a host (a name of letters,
// digits, dot, dash and underscore, or a bracketed IPv6 literal), an optional port of 1 to 65535, and a path of valid characters and percent
// escapes. No user info, query, fragment, space or backslash can match.
const GRAMMAR = /^([Hh][Tt][Tt][Pp][Ss]?):\/\/([A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])(?::([0-9]{1,5}))?((?:\/(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})*)*)$/;

/** The endpoint to write, or '' for none. Throws on a value that is not an http(s) base URL, so a typo is caught here, not at launch. */
export function checkDebugEndpoint(value) {
  const text = (value ?? '').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  if (text === '') return '';
  const m = GRAMMAR.exec(text);
  if (!m || (m[3] !== undefined && (Number(m[3]) < 1 || Number(m[3]) > 65535))) {
    throw new Error('BUGSEE_DEBUG_ENDPOINT must be an http(s) base URL without credentials, query or fragment');
  }
  return text;
}

const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function patchAndroidDebugEndpoint(text, endpoint) {
  if (!/<application[\s>]/.test(text)) throw new Error('not an AndroidManifest.xml');
  const url = checkDebugEndpoint(endpoint);
  let out = text.replace(new RegExp(`\\r?\\n[ \\t]*<meta-data[^>]*${ANDROID_META.replace(/\./g, '\\.')}[^>]*/>`, 'g'), '');
  out = out.replace(/(<application\b[^>]*?)\s+android:usesCleartextTraffic="[^"]*"/, '$1');
  if (url === '') return out;
  if (url.toLowerCase().startsWith('http:')) out = out.replace(/<application\b/, '<application android:usesCleartextTraffic="true"');
  const entry = `\n        <meta-data android:name="${ANDROID_META}" android:value="${xmlEscape(url)}" />`;
  return out.replace(/<application\b[^>]*>/, (open) => open + entry);
}

export function patchIosDebugEndpoint(text, endpoint) {
  if (!/<plist[\s>]/.test(text) || !text.includes('</dict>')) throw new Error('not an Info.plist');
  const url = checkDebugEndpoint(endpoint);
  let out = text.replace(new RegExp(`[ \\t]*<key>${IOS_KEY}</key>\\s*<string>[^<]*</string>\\r?\\n?`, 'g'), '');
  out = out.replace(/[ \t]*<key>NSAppTransportSecurity<\/key>\s*<dict>\s*<key>NSAllowsLocalNetworking<\/key>\s*<true\/>\s*<\/dict>\r?\n?/g, '');
  if (url === '') return out;
  let add = `\t<key>${IOS_KEY}</key>\n\t<string>${xmlEscape(url)}</string>\n`;
  // A plain-http backend on the local network needs the App Transport Security local-networking exemption (skipped when the app already declares ATS).
  if (url.toLowerCase().startsWith('http:') && !out.includes('NSAppTransportSecurity')) {
    add += '\t<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t</dict>\n';
  }
  const at = out.lastIndexOf('</dict>');
  return out.slice(0, at) + add + out.slice(at);
}

// ---- Bugsee Gradle plugin (issue 98) ---------------------------------------------------------------------------------------------
// The Android project applies com.bugsee.android.gradle so a release build uploads the R8 mapping and the native symbols and registers the
// build. The plugin is a no-op without an app token (no upload, the build passes). The token comes from the developer's environment
// (BUGSEE_APP_TOKEN) or from android/bugsee.properties at BUILD time; nothing is written into a file here.
const KOTLIN_CLASSPATH = /^[ \t]*classpath\s+['"]org\.jetbrains\.kotlin:kotlin-gradle-plugin:[^'"]*['"][^\n]*\n/m;
const BUGSEE_CLASSPATH = /^[ \t]*classpath\s+['"]com\.bugsee:bugsee-android-gradle-plugin:[^'"]*['"][^\n]*\n/m;
const APP_MARK_BEGIN = '// >>> bugsee gradle plugin (generated by prepare-native.mjs)';
const APP_MARK_END = '// <<< bugsee gradle plugin';

/** Allowed shape of a pinned version: nothing that could break out of a quoted Groovy string. */
function checkVersion(v, what) {
  if (typeof v !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(v)) throw new Error(`${what} is not a plain version`);
  return v;
}

/**
 * The root build.gradle: the Kotlin Gradle plugin (the Bugsee plugin needs it on the classpath even for a Java-only app) and the Bugsee Gradle
 * plugin, both beside the Android Gradle plugin in the buildscript. Idempotent; a changed Bugsee version replaces the old line. A Kotlin Gradle plugin
 * the project already declares is kept as it is (the given version is added only when there is none).
 */
export function patchRootGradle(text, gradlePluginVersion, kotlinVersion) {
  const bugsee = checkVersion(gradlePluginVersion, 'gradle plugin version');
  const kotlin = checkVersion(kotlinVersion, 'kotlin version');
  const anchor = /^([ \t]*)classpath\s+['"]com\.android\.tools\.build:gradle:[^'"]*['"][^\n]*\n/m.exec(text);
  if (!anchor) throw new Error('not a Capacitor root build.gradle');
  const indent = anchor[1];
  const hasKotlin = KOTLIN_CLASSPATH.test(text);
  const out = text.replace(BUGSEE_CLASSPATH, '');
  const at = out.search(/^([ \t]*)classpath\s+['"]com\.android\.tools\.build:gradle:/m);
  const eol = out.indexOf('\n', at) + 1;
  // Order: the Android plugin, the Bugsee plugin, then the Kotlin line when this function adds it (a re-run removes and re-adds the Bugsee line only).
  const add =
    `${indent}classpath 'com.bugsee:bugsee-android-gradle-plugin:${bugsee}'\n` +
    (hasKotlin ? '' : `${indent}classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:${kotlin}'\n`);
  return out.slice(0, eol) + add + out.slice(eol);
}

/** The app build.gradle: apply the plugin and turn on the native symbol upload. A token from the environment is passed when set. */
export function patchAppGradle(text) {
  if (!/apply plugin: ['"]com\.android\.application['"]/.test(text)) throw new Error('not a Capacitor app build.gradle');
  const block =
    `${APP_MARK_BEGIN}\n` +
    `apply plugin: 'com.bugsee.android.gradle'\n` +
    `bugsee {\n` +
    `    ndk { enabled = true }\n` +
    `    // With no token (this variable unset and no android/bugsee.properties) the plugin uploads nothing.\n` +
    `    def bugseeToken = System.getenv('BUGSEE_APP_TOKEN')\n` +
    `    if (bugseeToken != null && !bugseeToken.trim().isEmpty()) appToken(bugseeToken.trim())\n` +
    `}\n` +
    `${APP_MARK_END}\n`;
  const from = text.indexOf(APP_MARK_BEGIN);
  if (from >= 0) {
    const to = text.indexOf(APP_MARK_END, from);
    if (to < 0) throw new Error('unterminated bugsee block in app build.gradle');
    return text.slice(0, from) + block + text.slice(to + APP_MARK_END.length).replace(/^\r?\n/, '');
  }
  return text.replace(/(apply plugin: ['"]com\.android\.application['"][^\n]*\n)/, (m) => `${m}\n${block}`);
}

// ---- iOS dSYM upload (#99) ------------------------------------------------------------------------------------------------------
// A Run Script build phase, last in the app target, that runs the script shipped in the bugsee-capacitor package. The doc
// (next/docs/ios-dsym-upload.md) shows the same phase by hand; a test keeps the two in step. No token is written anywhere: the phase reads
// BUGSEE_APP_TOKEN from the build's environment and does nothing without it.
export const DSYM_PHASE_NAME = 'Bugsee: Upload dSYMs';
const DSYM_PHASE_ID = 'B5EE0D5E00000000000A0001';
// The phase reads the dSYM folder, so it declares the app's own dSYM as an input: that makes Xcode finish writing it first (a phase with
// no inputs is not ordered after the dSYM step). A build without dSYMs (Debug) has no such file; Xcode does not mind, and the phase skips it.
export const DSYM_PHASE_INPUTS = [
  '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${EXECUTABLE_NAME}',
  '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Info.plist',
];
export const DSYM_PHASE_SCRIPT = [
  'script="${SRCROOT}/../../node_modules/bugsee-capacitor/scripts/bugsee-upload-dsyms.sh"',
  'if [ -f "$script" ]; then',
  '  /bin/sh "$script" || true',
  'else',
  '  echo "warning: Bugsee: $script was not found, so the dSYMs were not uploaded."',
  'fi',
  '',
].join('\n');

const pbxQuote = (s) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OBJECT_HEAD = '\\t\\t[0-9A-F]{24} /\\* [^\\n]*? \\*/ = \\{\\n';

function dsymPhaseObject() {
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
    `\t\t\tshellScript = ${pbxQuote(DSYM_PHASE_SCRIPT)};`,
    '\t\t\tshowEnvVarsInLog = 0;',
    '\t\t};',
    '',
  ].join('\n');
}

/** Sets or replaces one top-level build setting inside a build configuration block, keeping the keys sorted like Xcode does. */
function setBuildSetting(block, key, value) {
  const existing = new RegExp(`^(\\t{4})${escapeRe(key)} = [^\\n]*;$`, 'm');
  if (existing.test(block)) return block.replace(existing, `$1${key} = ${value};`);
  const open = '\t\t\tbuildSettings = {\n';
  const start = block.indexOf(open);
  if (start < 0) throw new Error('not an Xcode build configuration');
  const bodyStart = start + open.length;
  const rest = block.slice(bodyStart);
  const next = [...rest.matchAll(/^\t{4}([A-Za-z0-9_[\]=*"-]+) = /gm)].find((m) => m[1] > key);
  const at = bodyStart + (next ? next.index : rest.indexOf('\n\t\t\t};') + 1);
  return block.slice(0, at) + `\t\t\t\t${key} = ${value};\n` + block.slice(at);
}

/**
 * Adds the "Bugsee: Upload dSYMs" Run Script phase as the last phase of the application target, turns user script sandboxing off for the
 * target (the CLI must read node_modules and the dSYM folder) and makes the Release configuration produce dSYMs. Idempotent: running it
 * again changes nothing. Throws on a project it does not understand rather than writing garbage.
 */
export function patchIosDsymUpload(text) {
  const targetRe = new RegExp(`^${OBJECT_HEAD}\\t\\t\\tisa = PBXNativeTarget;\\n[\\s\\S]*?\\n\\t\\t\\};\\n`, 'm');
  const target = targetRe.exec(text);
  if (!target || !target[0].includes('productType = "com.apple.product-type.application";')) throw new Error('no application target found in the Xcode project');
  const configList = /buildConfigurationList = ([0-9A-F]{24}) /.exec(target[0]);
  if (!configList || !/\t\t\tbuildPhases = \(\n[\s\S]*?\t\t\t\);\n/.test(target[0])) throw new Error('unexpected application target in the Xcode project');

  // 1. The phase object: replace our own, or add it (to the existing section, or to a new one in Xcode's alphabetical position).
  let out = text;
  const object = dsymPhaseObject();
  const own = new RegExp(`\\t\\t${DSYM_PHASE_ID} /\\* [^\\n]*? \\*/ = \\{\\n[\\s\\S]*?\\n\\t\\t\\};\\n`);
  const section = '/* Begin PBXShellScriptBuildPhase section */\n';
  if (own.test(out)) {
    out = out.replace(own, () => object);
  } else if (out.includes(section)) {
    out = out.replace(section, () => section + object);
  } else {
    const marker = '/* Begin PBXSourcesBuildPhase section */\n';
    if (!out.includes(marker)) throw new Error('not an Xcode project');
    out = out.replace(marker, () => `${section}${object}/* End PBXShellScriptBuildPhase section */\n\n${marker}`);
  }

  // 2. Last in the target's phase list (moved to the end when a later edit appended another phase after it; any earlier reference to the phase is dropped whatever its comment says).
  const ref = `\t\t\t\t${DSYM_PHASE_ID} /* ${DSYM_PHASE_NAME} */,\n`;
  const current = targetRe.exec(out)[0];
  const patched = current.replace(/(\t\t\tbuildPhases = \(\n)([\s\S]*?)(\t\t\t\);\n)/, (_m, open, body, close) => open + body.replace(new RegExp(`\\t\\t\\t\\t${DSYM_PHASE_ID}[^\\n]*\\n`, 'g'), '') + ref + close);
  out = out.replace(current, () => patched);

  // 3. The target's build configurations.
  const list = new RegExp(`\\t\\t${configList[1]} /\\* [^\\n]*? \\*/ = \\{\\n\\t\\t\\tisa = XCConfigurationList;\\n\\t\\t\\tbuildConfigurations = \\(\\n([\\s\\S]*?)\\t\\t\\t\\);`).exec(out);
  const ids = list ? [...list[1].matchAll(/^\t\t\t\t([0-9A-F]{24}) /gm)].map((m) => m[1]) : [];
  if (ids.length === 0) throw new Error('no build configurations for the application target');
  for (const id of ids) {
    const found = new RegExp(`\\t\\t${id} /\\* [^\\n]*? \\*/ = \\{\\n\\t\\t\\tisa = XCBuildConfiguration;\\n[\\s\\S]*?\\n\\t\\t\\};\\n`).exec(out);
    if (!found) throw new Error('missing build configuration in the Xcode project');
    let block = setBuildSetting(found[0], 'ENABLE_USER_SCRIPT_SANDBOXING', 'NO');
    if (/^\t\t\tname = Release;$/m.test(block)) block = setBuildSetting(block, 'DEBUG_INFORMATION_FORMAT', '"dwarf-with-dsym"');
    out = out.replace(found[0], () => block);
  }
  return out;
}

// ---- iOS build registration (#100) ----------------------------------------------------------------------------------------------
// The Capacitor template has no shared scheme (Xcode makes one implicitly), so the Playground writes a shared `App` scheme whose Archive
// action runs the post-action helper of the bugsee-capacitor package, which calls `bugsee-cli xcode post-action`. The doc
// (next/docs/ios-build-registration.md) shows the same script by hand; a test keeps the two in step. No token is written anywhere.
export const POST_ACTION_TITLE = 'Bugsee: Register the build';
export const POST_ACTION_SCRIPT = [
  'script="${SRCROOT}/../../node_modules/bugsee-capacitor/scripts/bugsee-post-action.sh"',
  'if [ -f "$script" ]; then',
  '  /bin/sh "$script" || true',
  'else',
  '  echo "warning: Bugsee: $script was not found, so the build was not registered." | tee "${PROJECT_TEMP_DIR:-${TMPDIR:-/tmp}}/bugsee-post-action.log"',
  'fi',
  '',
].join('\n');
// The post-action uploads the dSYMs of an archive, so the Release configuration tells the dSYM phase to leave archives to it.
export const SKIP_DSYM_PHASE_SETTING = 'BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE';

const xmlAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '&#10;');

/** The application target of an Xcode project: its object id, its name and its product (`App.app`). */
function appTarget(text) {
  const targetRe = new RegExp(`^\\t\\t([0-9A-F]{24}) /\\* [^\\n]*? \\*/ = \\{\\n\\t\\t\\tisa = PBXNativeTarget;\\n[\\s\\S]*?\\n\\t\\t\\};\\n`, 'm');
  const target = targetRe.exec(text);
  if (!target || !target[0].includes('productType = "com.apple.product-type.application";')) throw new Error('no application target found in the Xcode project');
  const name = /^\t\t\tname = ("?)([^"\n;]+)\1;$/m.exec(target[0]);
  const product = /^\t\t\tproductReference = [0-9A-F]{24} \/\* ([^*\n]+?) \*\/;$/m.exec(target[0]);
  const configList = /buildConfigurationList = ([0-9A-F]{24}) /.exec(target[0]);
  if (!name || !product || !configList) throw new Error('unexpected application target in the Xcode project');
  return { id: target[1], name: name[2], product: product[1], configList: configList[1] };
}

/** Sets the dSYM-phase skip setting to YES on the Release configuration of the app target (a Debug build keeps uploading from the phase). */
export function patchIosPostActionSettings(text) {
  const { configList } = appTarget(text);
  const list = new RegExp(`\\t\\t${configList} /\\* [^\\n]*? \\*/ = \\{\\n\\t\\t\\tisa = XCConfigurationList;\\n\\t\\t\\tbuildConfigurations = \\(\\n([\\s\\S]*?)\\t\\t\\t\\);`).exec(text);
  const ids = list ? [...list[1].matchAll(/^\t\t\t\t([0-9A-F]{24}) /gm)].map((m) => m[1]) : [];
  let out = text;
  let found = false;
  for (const id of ids) {
    const block = new RegExp(`\\t\\t${id} /\\* [^\\n]*? \\*/ = \\{\\n\\t\\t\\tisa = XCBuildConfiguration;\\n[\\s\\S]*?\\n\\t\\t\\};\\n`).exec(out);
    if (!block) throw new Error('missing build configuration in the Xcode project');
    if (!/^\t\t\tname = Release;$/m.test(block[0])) continue;
    found = true;
    out = out.replace(block[0], () => setBuildSetting(block[0], SKIP_DSYM_PHASE_SETTING, 'YES'));
  }
  if (!found) throw new Error('no Release configuration for the application target');
  return out;
}

/** The shared scheme of the app target, with the Bugsee post-action on its Archive action. */
export function iosSchemeWithPostAction(pbxText) {
  const t = appTarget(pbxText);
  const ref = (indent) =>
    [
      '<BuildableReference',
      '   BuildableIdentifier = "primary"',
      `   BlueprintIdentifier = "${t.id}"`,
      `   BuildableName = "${xmlAttr(t.product)}"`,
      `   BlueprintName = "${xmlAttr(t.name)}"`,
      '   ReferencedContainer = "container:App.xcodeproj">',
      '</BuildableReference>',
    ]
      .map((l) => indent + l)
      .join('\n');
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
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
      </Testables>
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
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
      buildConfiguration = "Release"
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
      buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "Release"
      revealArchiveInOrganizer = "YES">
      <PostActions>
         <ExecutionAction
            ActionType = "Xcode.IDEStandardExecutionActionsCore.ExecutionActionType.ShellScriptAction">
            <ActionContent
               title = "${xmlAttr(POST_ACTION_TITLE)}"
               scriptText = "${xmlAttr(POST_ACTION_SCRIPT)}"
               shellToInvoke = "/bin/sh">
               <EnvironmentBuildable>
${ref('                  ')}
               </EnvironmentBuildable>
            </ActionContent>
         </ExecutionAction>
      </PostActions>
   </ArchiveAction>
</Scheme>
`;
}
