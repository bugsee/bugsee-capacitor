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
