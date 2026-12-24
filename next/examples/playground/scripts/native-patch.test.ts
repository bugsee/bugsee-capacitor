import { describe, expect, it } from 'vitest';
import { checkDebugEndpoint, patchAndroidDebugEndpoint, patchAndroidManifest, patchInfoPlist, patchIosDebugEndpoint } from './native-patch.mjs';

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

describe('checkDebugEndpoint', () => {
  it('accepts an http(s) base URL and treats empty or unset as none', () => {
    expect(checkDebugEndpoint(' https://staging.example.invalid/ ')).toBe('https://staging.example.invalid/');
    expect(checkDebugEndpoint('http://10.0.2.2:8080')).toBe('http://10.0.2.2:8080');
    expect(checkDebugEndpoint('')).toBe('');
    expect(checkDebugEndpoint('  ')).toBe('');
    expect(checkDebugEndpoint(undefined)).toBe('');
  });
  it('rejects what is not a plain http(s) base URL, without echoing the value', () => {
    for (const bad of ['staging', 'ftp://x.example.invalid', 'https://u:p@x.example.invalid', 'https://x.example.invalid?a=1', 'https://x.example.invalid#f', 'https://x.example.invalid/?', 'https://x.example.invalid/#']) {
      expect(() => checkDebugEndpoint(bad), bad).toThrow(/BUGSEE_DEBUG_ENDPOINT/);
      try {
        checkDebugEndpoint(bad);
      } catch (e) {
        expect(String((e as Error).message)).not.toContain(bad);
      }
    }
  });
});

describe('checkDebugEndpoint shares its table with the native validators', () => {
  it('refuses and accepts the same values', () => {
    for (const bad of ['https://x.example:/', 'https://x.example/a%zz', 'https://ex%41mple.com', 'https://exämple.com', 'https://x.example/a b', 'https://@x.example', 'http:x.example', 'https:///x.example', 'https://x.example\\path', 'https://x.example:99999', 'https://x.example:0', 'http\u017f://x.example', 'https://x.example/\u212a']) expect(() => checkDebugEndpoint(bad), bad).toThrow();
    expect(checkDebugEndpoint('http://[::1]:9')).toBe('http://[::1]:9');
    expect(checkDebugEndpoint('https://x.example/a%20b/')).toBe('https://x.example/a%20b/');
    expect(checkDebugEndpoint('https://x.example:0080')).toBe('https://x.example:0080');
  });
});

describe('patchAndroidDebugEndpoint', () => {
  it('writes the meta-data entry once and removes it when the value is cleared', () => {
    const once = patchAndroidDebugEndpoint(MANIFEST, 'https://staging.example.invalid');
    expect(once).toContain('<meta-data android:name="com.bugsee.capacitor.DEBUG_ENDPOINT" android:value="https://staging.example.invalid" />');
    expect(once).not.toContain('usesCleartextTraffic');
    expect(patchAndroidDebugEndpoint(once, 'https://staging.example.invalid')).toBe(once);
    expect(patchAndroidDebugEndpoint(once, '')).toBe(MANIFEST);
  });
  it('replaces an earlier value and allows cleartext only for an http endpoint', () => {
    const http = patchAndroidDebugEndpoint(MANIFEST, 'http://10.0.2.2:8080');
    expect(http).toContain('android:usesCleartextTraffic="true"');
    const https = patchAndroidDebugEndpoint(http, 'https://staging.example.invalid');
    expect(https).not.toContain('usesCleartextTraffic');
    expect(https.match(/DEBUG_ENDPOINT/g)).toHaveLength(1);
    expect(https).not.toContain('10.0.2.2');
  });
  it('removes only the cleartext setting it wrote, never one that was already in the project', () => {
    const own = MANIFEST.replace('<application ', '<application android:usesCleartextTraffic="true" ');
    expect(patchAndroidDebugEndpoint(patchAndroidDebugEndpoint(own, 'https://staging.example.invalid'), '')).toBe(own);
    const http = patchAndroidDebugEndpoint(own, 'http://10.0.2.2:8080');
    expect(http.match(/usesCleartextTraffic/g)).toHaveLength(1);
    expect(patchAndroidDebugEndpoint(http, '')).toBe(own);
    expect(patchAndroidDebugEndpoint(patchAndroidDebugEndpoint(MANIFEST, 'http://10.0.2.2:8080'), 'http://10.0.2.2:8080').match(/usesCleartextTraffic/g)).toHaveLength(1);
  });
  it('adds nothing without a value and throws on a bad file or value', () => {
    expect(patchAndroidDebugEndpoint(MANIFEST, '')).toBe(MANIFEST);
    expect(() => patchAndroidDebugEndpoint('<x/>', 'https://a.example.invalid')).toThrow();
    expect(() => patchAndroidDebugEndpoint(MANIFEST, 'nope')).toThrow();
  });
});

describe('patchIosDebugEndpoint', () => {
  it('writes the Info.plist entry once and removes it when the value is cleared', () => {
    const once = patchIosDebugEndpoint(PLIST, 'https://staging.example.invalid');
    expect(once).toContain('<key>BugseeDebugEndpoint</key>\n\t<string>https://staging.example.invalid</string>');
    expect(once).not.toContain('NSAppTransportSecurity');
    expect(patchIosDebugEndpoint(once, 'https://staging.example.invalid')).toBe(once);
    expect(patchIosDebugEndpoint(once, '')).toBe(PLIST);
  });
  it('exempts local networking for an http endpoint, and only then', () => {
    const http = patchIosDebugEndpoint(PLIST, 'http://localhost:8080');
    expect(http).toContain('NSAllowsLocalNetworking');
    expect(patchIosDebugEndpoint(http, 'https://staging.example.invalid')).not.toContain('NSAppTransportSecurity');
    expect(patchIosDebugEndpoint(http, '')).toBe(PLIST);
  });
  it('removes only the local-networking setting it wrote, never one that was already in the project', () => {
    const ATS = '\t<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t</dict>\n';
    const own = PLIST.replace('</dict>', `${ATS}</dict>`);
    expect(patchIosDebugEndpoint(patchIosDebugEndpoint(own, 'http://localhost:8080'), '')).toBe(own);
    expect(patchIosDebugEndpoint(own, '')).toBe(own);
    const second = patchIosDebugEndpoint(patchIosDebugEndpoint(PLIST, 'http://localhost:8080'), 'http://localhost:9090');
    expect(second.match(/NSAppTransportSecurity/g)).toHaveLength(1);
    expect(patchIosDebugEndpoint(second, '')).toBe(PLIST);
  });
  it('escapes the value and throws on a bad file', () => {
    expect(patchIosDebugEndpoint(PLIST, 'https://a.example.invalid/p&q')).toContain('p&amp;q');
    expect(() => patchIosDebugEndpoint('hello', 'https://a.example.invalid')).toThrow();
  });
});
