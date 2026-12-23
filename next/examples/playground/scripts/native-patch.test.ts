import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DSYM_PHASE_INPUTS, POST_ACTION_SCRIPT, POST_ACTION_TITLE, SKIP_DSYM_PHASE_SETTING, DSYM_PHASE_NAME, DSYM_PHASE_SCRIPT, checkDebugEndpoint, patchAndroidDebugEndpoint, patchAndroidManifest, patchAppGradle, patchInfoPlist, patchIosDebugEndpoint, patchIosDsymUpload, patchIosPostActionSettings, iosSchemeWithPostAction, patchRootGradle } from './native-patch.mjs';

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
  it('escapes the value and throws on a bad file', () => {
    expect(patchIosDebugEndpoint(PLIST, 'https://a.example.invalid/p&q')).toContain('p&amp;q');
    expect(() => patchIosDebugEndpoint('hello', 'https://a.example.invalid')).toThrow();
  });
});

const ROOT_GRADLE = `buildscript {
    repositories {
        google()
    }
    dependencies {
        classpath 'com.android.tools.build:gradle:8.13.0'
        classpath 'com.google.gms:google-services:4.4.4'
    }
}
`;
const APP_GRADLE = `apply plugin: 'com.android.application'

android {
    namespace = "x"
}
`;

describe('patchRootGradle', () => {
  it('adds the Kotlin and Bugsee Gradle plugins beside the Android Gradle plugin, once', () => {
    const once = patchRootGradle(ROOT_GRADLE, '4.1.2', '2.2.20');
    expect(once).toContain("classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20'");
    expect(once).toContain("classpath 'com.bugsee:bugsee-android-gradle-plugin:4.1.2'");
    expect(once.indexOf('gradle:8.13.0')).toBeLessThan(once.indexOf('bugsee-android-gradle-plugin'));
    expect(once).toContain('google-services:4.4.4');
    expect(patchRootGradle(once, '4.1.2', '2.2.20')).toBe(once);
  });
  it('replaces the Bugsee version of an earlier run instead of adding a second line', () => {
    const next = patchRootGradle(patchRootGradle(ROOT_GRADLE, '4.1.1', '2.2.20'), '4.1.2', '2.2.20');
    expect(next).toBe(patchRootGradle(ROOT_GRADLE, '4.1.2', '2.2.20'));
    expect(next.match(/bugsee-android-gradle-plugin/g)).toHaveLength(1);
    expect(next.match(/kotlin-gradle-plugin/g)).toHaveLength(1);
  });
  it('keeps a Kotlin Gradle plugin the project already declares, and adds none beside it', () => {
    const own = ROOT_GRADLE.replace("classpath 'com.google.gms", "classpath \"org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.24\"\n        classpath 'com.google.gms");
    const out = patchRootGradle(own, '4.1.2', '2.2.20');
    expect(out).toContain('kotlin-gradle-plugin:1.9.24');
    expect(out).not.toContain('kotlin-gradle-plugin:2.2.20');
    expect(out.match(/kotlin-gradle-plugin/g)).toHaveLength(1);
    expect(out).toContain("classpath 'com.bugsee:bugsee-android-gradle-plugin:4.1.2'");
    expect(patchRootGradle(out, '4.1.2', '2.2.20')).toBe(out);
  });
  it('throws on a file without the Android Gradle plugin line, and on a version that is not a plain version', () => {
    expect(() => patchRootGradle('buildscript {}', '4.1.2', '2.2.20')).toThrow();
    expect(() => patchRootGradle(ROOT_GRADLE, "4.1.2'\nevil", '2.2.20')).toThrow(/version/);
    expect(() => patchRootGradle(ROOT_GRADLE, '4.1.2', '')).toThrow(/version/);
  });
});

describe('patchAppGradle', () => {
  it('applies the plugin with the native upload on, after the Android application plugin, once', () => {
    const once = patchAppGradle(APP_GRADLE);
    expect(once.indexOf("apply plugin: 'com.android.application'")).toBeLessThan(once.indexOf("apply plugin: 'com.bugsee.android.gradle'"));
    expect(once).toContain('ndk { enabled = true }');
    expect(once.match(/com\.bugsee\.android\.gradle/g)).toHaveLength(1);
    expect(once).toContain('namespace = "x"');
    expect(patchAppGradle(once)).toBe(once);
  });
  it('re-running on a file with CRLF line endings leaves the line ending after the block alone and stays stable', () => {
    const once = patchAppGradle(APP_GRADLE.replace(/\n/g, '\r\n'));
    const twice = patchAppGradle(once);
    expect(twice).toBe(patchAppGradle(twice));
    expect(twice.match(/com\.bugsee\.android\.gradle/g)).toHaveLength(1);
    expect(twice).not.toMatch(/<<< bugsee gradle plugin\r?\n\r?\n\r?\n/);
  });
  it('never writes a token: it only reads the environment at build time', () => {
    const out = patchAppGradle(APP_GRADLE);
    expect(out).toContain("System.getenv('BUGSEE_APP_TOKEN')");
    expect(out).not.toMatch(/appToken\(['"]/);
    expect(out).not.toContain('app_token');
  });
  it('throws on a file that is not an application build file, or has an unterminated block', () => {
    expect(() => patchAppGradle("apply plugin: 'com.android.library'")).toThrow();
    expect(() => patchAppGradle(APP_GRADLE + '// >>> bugsee gradle plugin (generated by prepare-native.mjs)\n')).toThrow(/unterminated/);
  });
});

// ---- iOS dSYM upload phase (#99) -------------------------------------------------------------------------------------------------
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

describe('patchIosDsymUpload', () => {
  const settingsOf = (text: string, id: string) => new RegExp(`${id} /\\* \\w+ \\*/ = \\{[\\s\\S]*?\\n\\t\\t\\};`).exec(text)![0];

  it('adds the phase last in the app target, once', () => {
    const out = patchIosDsymUpload(PBX);
    expect(out).toContain('/* Begin PBXShellScriptBuildPhase section */');
    expect(out.match(/isa = PBXShellScriptBuildPhase;/g)).toHaveLength(1);
    const phases = /buildPhases = \(\n([\s\S]*?)\t\t\t\);/.exec(out)![1].trim().split('\n').map((l) => l.trim());
    expect(phases.at(-1)).toBe(`B5EE0D5E00000000000A0001 /* ${DSYM_PHASE_NAME} */,`);
    expect(phases).toHaveLength(4);
    expect(out.indexOf('PBXShellScriptBuildPhase section')).toBeLessThan(out.indexOf('PBXSourcesBuildPhase section'));
    expect(patchIosDsymUpload(out)).toBe(out);
  });

  it('keeps one reference to the phase when its comment was renamed in the project', () => {
    const renamed = patchIosDsymUpload(PBX).replace('B5EE0D5E00000000000A0001 /* Bugsee: Upload dSYMs */,', 'B5EE0D5E00000000000A0001 /* Upload symbols */,');
    expect(renamed).toContain('/* Upload symbols */,');
    const out = patchIosDsymUpload(renamed);
    const phases = /buildPhases = \(\n([\s\S]*?)\t\t\t\);/.exec(out)![1].trim().split('\n').map((l) => l.trim());
    expect(phases.filter((l) => l.startsWith('B5EE0D5E00000000000A0001'))).toEqual(['B5EE0D5E00000000000A0001 /* Bugsee: Upload dSYMs */,']);
    expect(phases.at(-1)).toContain('Bugsee: Upload dSYMs');
    expect(patchIosDsymUpload(out)).toBe(out);
  });

  it('writes a phase that runs the shipped script, hides the environment and carries no token', () => {
    const out = patchIosDsymUpload(PBX);
    const phase = /B5EE0D5E00000000000A0001 \/\* [^*]* \*\/ = \{[\s\S]*?\n\t\t\};/.exec(out)![0];
    expect(phase).toContain('node_modules/bugsee-capacitor/scripts/bugsee-upload-dsyms.sh');
    expect(phase).toContain('showEnvVarsInLog = 0;');
    // the app's own dSYM is an input, so Xcode writes it before the phase runs
    for (const input of DSYM_PHASE_INPUTS) expect(phase).toContain(`\t\t\t\t"${input}",`);
    expect(DSYM_PHASE_INPUTS[0]).toContain('${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/');
    expect(phase).toContain('alwaysOutOfDate = 1;');
    expect(phase).toContain('shellPath = /bin/sh;');
    expect(out).not.toMatch(/BGSAPT|app[_-]?token\s*=/i);
    // the shell text is escaped as one pbxproj string: no raw newline inside it
    expect(/shellScript = "([^"\\]|\\.)*";/.test(phase)).toBe(true);
  });

  it('sets the sandbox off on both target configurations and dSYMs on the target Release, not on the project ones', () => {
    const out = patchIosDsymUpload(PBX);
    for (const id of ['504EC3171FED79650016851F', '504EC3181FED79650016851F']) expect(settingsOf(out, id)).toContain('ENABLE_USER_SCRIPT_SANDBOXING = NO;');
    expect(settingsOf(out, '504EC3171FED79650016851F')).not.toContain('DEBUG_INFORMATION_FORMAT');
    expect(settingsOf(out, '504EC3181FED79650016851F')).toContain('DEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";');
    for (const id of ['504EC3141FED79650016851F', '504EC3151FED79650016851F']) expect(settingsOf(out, id)).not.toContain('ENABLE_USER_SCRIPT_SANDBOXING');
    // keys stay sorted and the multi-line array is untouched
    const release = settingsOf(out, '504EC3181FED79650016851F');
    expect(release).toContain('\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;\n\t\t\t\tDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";\n\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = NO;\n\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (');
  });

  it('replaces a sandbox setting that is already YES', () => {
    const yes = PBX.replace('\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";\n\t\t\t\tSWIFT_VERSION = 5.0;\n\t\t\t};\n\t\t\tname = Debug;', '\t\t\t\tENABLE_USER_SCRIPT_SANDBOXING = YES;\n\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";\n\t\t\t\tSWIFT_VERSION = 5.0;\n\t\t\t};\n\t\t\tname = Debug;');
    expect(yes).toContain('SANDBOXING = YES');
    const out = patchIosDsymUpload(yes);
    expect(out).not.toContain('SANDBOXING = YES');
    expect(out.match(/ENABLE_USER_SCRIPT_SANDBOXING = NO;/g)).toHaveLength(2);
  });

  it('adds to an existing shell phase section and keeps the phase last when something was appended after it', () => {
    const once = patchIosDsymUpload(PBX_PODS);
    expect(once.match(/\/\* Begin PBXShellScriptBuildPhase section \*\//g)).toHaveLength(1);
    expect(once.match(/isa = PBXShellScriptBuildPhase;/g)).toHaveLength(2);
    expect(once).toContain('[CP] Embed Pods Frameworks');
    const later = once.replace('\t\t\t\tB5EE0D5E00000000000A0001 /* Bugsee: Upload dSYMs */,\n', '\t\t\t\tB5EE0D5E00000000000A0001 /* Bugsee: Upload dSYMs */,\n\t\t\t\tAAAAAAAAAAAAAAAAAAAAAAAA /* Later */,\n');
    const moved = patchIosDsymUpload(later);
    const phases = /buildPhases = \(\n([\s\S]*?)\t\t\t\);/.exec(moved)![1].trim().split('\n').map((l) => l.trim());
    expect(phases.at(-1)).toContain('Bugsee: Upload dSYMs');
    expect(phases.filter((l) => l.includes('Bugsee: Upload dSYMs'))).toHaveLength(1);
    expect(phases).toContain('AAAAAAAAAAAAAAAAAAAAAAAA /* Later */,');
  });

  it('refreshes an older copy of the phase instead of duplicating it', () => {
    const out = patchIosDsymUpload(PBX);
    const stale = out.replace('bugsee-upload-dsyms.sh', 'old-name.sh');
    const fresh = patchIosDsymUpload(stale);
    expect(fresh).toBe(out);
  });

  it('throws on a file that is not an application project, instead of writing garbage', () => {
    expect(() => patchIosDsymUpload('hello')).toThrow();
    expect(() => patchIosDsymUpload(PBX.replace('com.apple.product-type.application', 'com.apple.product-type.framework'))).toThrow();
    expect(() => patchIosDsymUpload(PBX.replace('/* Begin PBXSourcesBuildPhase section */', '/* x */'))).toThrow();
    expect(() => patchIosDsymUpload(PBX.replace(/buildConfigurations = \(\n\t\t\t\t504EC3171FED79650016851F[\s\S]*?\t\t\t\);/, 'buildConfigurations = (\n\t\t\t);'))).toThrow();
  });

  it('keeps the doc and the phase in step', () => {
    const doc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/ios-dsym-upload.md'), 'utf8');
    const indented = DSYM_PHASE_SCRIPT.trimEnd().split('\n').map((l) => `   ${l}`).join('\n');
    expect(doc).toContain(indented);
    expect(doc).toContain(DSYM_PHASE_NAME);
    for (const input of DSYM_PHASE_INPUTS) expect(doc).toContain(input);
  });
});

describe('iOS Archive post-action (#100)', () => {
  const block = (text: string, id: string) => new RegExp(`${id}[^\\n]*= \\{[\\s\\S]*?\\n\\t\\t\\};`).exec(text)![0];

  it('sets the skip setting on the Release configuration only, once', () => {
    const out = patchIosPostActionSettings(PBX);
    expect(out.match(new RegExp(`${SKIP_DSYM_PHASE_SETTING} = YES;`, 'g'))).toHaveLength(1);
    expect(block(out, '504EC3181FED79650016851F')).toContain(`${SKIP_DSYM_PHASE_SETTING} = YES;`);
    expect(block(out, '504EC3171FED79650016851F')).not.toContain(SKIP_DSYM_PHASE_SETTING);
    expect(patchIosPostActionSettings(out)).toBe(out);
    // The project-level Release configuration is not the app target's.
    expect(out.match(/BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE/g)).toHaveLength(1);
  });

  it('throws on a project it does not understand', () => {
    expect(() => patchIosPostActionSettings('hello')).toThrow();
    expect(() => patchIosPostActionSettings(PBX.replace('com.apple.product-type.application', 'com.apple.product-type.framework'))).toThrow();
  });

  it('writes a shared scheme that runs the post-action on the Archive action, for the app target', () => {
    const xml = iosSchemeWithPostAction(PBX);
    const archive = /<ArchiveAction[\s\S]*?<\/ArchiveAction>/.exec(xml)![0];
    expect(archive).toContain('buildConfiguration = "Release"');
    expect(archive).toContain('<PostActions>');
    expect(archive).toContain('ExecutionActionType.ShellScriptAction');
    expect(archive).toContain(`title = "${POST_ACTION_TITLE}"`);
    expect(archive).toContain('shellToInvoke = "/bin/sh"');
    // "Provide build settings from" is the app target, so the script sees SRCROOT and ARCHIVE_PATH.
    expect(/<EnvironmentBuildable>[\s\S]*?<\/EnvironmentBuildable>/.exec(archive)![0]).toContain('BlueprintIdentifier = "504EC3031FED79650016851F"');
    expect(xml).toContain('BuildableName = "App.app"');
    expect(xml).toContain('BlueprintName = "App"');
    expect(xml.match(/BlueprintIdentifier = "504EC3031FED79650016851F"/g)!.length).toBeGreaterThanOrEqual(4);
    expect(xml).not.toMatch(/BUGSEE_APP_TOKEN\s*=/);
  });

  it('writes a script that decodes to POST_ACTION_SCRIPT', () => {
    const xml = iosSchemeWithPostAction(PBX);
    const raw = /scriptText = "([^"]*)"/.exec(xml)![1];
    const decoded = raw.replace(/&#10;/g, '\n').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    expect(decoded).toBe(POST_ACTION_SCRIPT);
  });

  it('the scheme script writes its not-found warning to the log file, since xcodebuild prints nothing of a post-action, and succeeds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scheme-script-'));
    try {
      const r = spawnSync('/bin/sh', ['-c', POST_ACTION_SCRIPT], { env: { PATH: '/usr/bin:/bin', SRCROOT: join(dir, 'nowhere', 'a'), PROJECT_TEMP_DIR: dir }, encoding: 'utf8' });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('warning: Bugsee:');
      expect(r.stdout).toContain('bugsee-post-action.sh was not found');
      expect(readFileSync(join(dir, 'bugsee-post-action.log'), 'utf8')).toBe(r.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws when there is no application target', () => {
    expect(() => iosSchemeWithPostAction('hello')).toThrow();
    expect(() => iosSchemeWithPostAction(PBX.replace('com.apple.product-type.application', 'com.apple.product-type.framework'))).toThrow();
  });

  it('keeps the doc and the post-action in step', () => {
    const doc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/ios-build-registration.md'), 'utf8');
    const indented = POST_ACTION_SCRIPT.trimEnd().split('\n').map((l) => `   ${l}`).join('\n');
    expect(doc).toContain(indented);
    expect(doc).toContain(SKIP_DSYM_PHASE_SETTING);
  });
});
