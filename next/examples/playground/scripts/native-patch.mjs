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
