// Idempotent edits that only the Playground makes to its generated native projects: the camera permissions for the QR scan and the development
// endpoint. The Bugsee build integrations (Gradle plugin, dSYM phase, Archive post-action) are the `bugsee-capacitor setup` command of the package
// (packages/plugin/setup), which prepare-native.mjs calls, so the Playground and a customer project get the same edits.
// Throws on a file it does not understand rather than writing garbage.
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
// The cleartext and local-networking settings an http endpoint adds carry a marker comment, so preparing again removes only what this script
// wrote and never a setting that was in the project before.
const CLEARTEXT_MARK = '<!-- bugsee-debug-endpoint: cleartext -->';
const ATS_MARK = '<!-- bugsee-debug-endpoint: local-networking -->';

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
  if (out.includes(CLEARTEXT_MARK)) {
    out = out.replace(CLEARTEXT_MARK, '').replace(/(<application\b[^>]*?)\s+android:usesCleartextTraffic="[^"]*"/, '$1');
  }
  if (url === '') return out;
  if (url.toLowerCase().startsWith('http:') && !/<application\b[^>]*\sandroid:usesCleartextTraffic=/.test(out)) {
    out = out.replace(/<application\b/, `${CLEARTEXT_MARK}<application android:usesCleartextTraffic="true"`);
  }
  const entry = `\n        <meta-data android:name="${ANDROID_META}" android:value="${xmlEscape(url)}" />`;
  return out.replace(/<application\b[^>]*>/, (open) => open + entry);
}

export function patchIosDebugEndpoint(text, endpoint) {
  if (!/<plist[\s>]/.test(text) || !text.includes('</dict>')) throw new Error('not an Info.plist');
  const url = checkDebugEndpoint(endpoint);
  let out = text.replace(new RegExp(`[ \\t]*<key>${IOS_KEY}</key>\\s*<string>[^<]*</string>\\r?\\n?`, 'g'), '');
  out = out.replace(new RegExp(`[ \\t]*${ATS_MARK}\\s*<key>NSAppTransportSecurity</key>\\s*<dict>\\s*<key>NSAllowsLocalNetworking</key>\\s*<true/>\\s*</dict>\\r?\\n?`, 'g'), '');
  if (url === '') return out;
  let add = `\t<key>${IOS_KEY}</key>\n\t<string>${xmlEscape(url)}</string>\n`;
  // A plain-http backend on the local network needs the App Transport Security local-networking exemption (skipped when the app already declares ATS).
  if (url.toLowerCase().startsWith('http:') && !out.includes('NSAppTransportSecurity')) {
    add += `\t${ATS_MARK}\n\t<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t</dict>\n`;
  }
  const at = out.lastIndexOf('</dict>');
  return out.slice(0, at) + add + out.slice(at);
}
