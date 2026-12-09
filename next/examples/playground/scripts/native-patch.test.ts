import { describe, expect, it } from 'vitest';
import { patchAndroidManifest, patchInfoPlist } from './native-patch.mjs';

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>CFBundleName</key>
\t<string>App</string>
</dict>
</plist>
`;
const MANIFEST = `<?xml version="1.0" encoding="utf-8" ?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="x"></application>

    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`;

describe('patchInfoPlist', () => {
  it('adds the camera usage text once', () => {
    const once = patchInfoPlist(PLIST);
    expect(once).toContain('<key>NSCameraUsageDescription</key>');
    expect(once.match(/NSCameraUsageDescription/g)).toHaveLength(1);
    expect(patchInfoPlist(once)).toBe(once);
  });
  it('keeps the rest of the file and stays well formed', () => {
    const out = patchInfoPlist(PLIST);
    expect(out).toContain('<key>CFBundleName</key>');
    expect(out.trimEnd().endsWith('</plist>')).toBe(true);
    expect(out.indexOf('NSCameraUsageDescription')).toBeLessThan(out.lastIndexOf('</dict>'));
  });
  it('throws on a file that is not a plist, instead of writing garbage', () => {
    expect(() => patchInfoPlist('hello')).toThrow();
  });
});

describe('patchAndroidManifest', () => {
  it('adds CAMERA and marks the camera feature optional, once', () => {
    const once = patchAndroidManifest(MANIFEST);
    expect(once).toContain('android.permission.CAMERA');
    expect(once).toContain('android.hardware.camera" android:required="false"');
    expect(patchAndroidManifest(once)).toBe(once);
    expect(once).toContain('android.permission.INTERNET');
  });
  it('throws when there is no manifest element to patch', () => {
    expect(() => patchAndroidManifest('<x/>')).toThrow();
  });
});
