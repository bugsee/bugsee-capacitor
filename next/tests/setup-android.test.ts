// The Android half of `bugsee-capacitor setup`: the edits to the root and app build.gradle (moved here from the Playground's patcher, which now
// calls the same code), their undo, and the refusals.
import { describe, expect, it } from 'vitest';
import { agpVersion, appliesBugseeByHand, checkToolVersions, patchAppGradle, patchRootGradle, unpatchAppGradle, unpatchRootGradle, wrapperGradleVersion } from '../packages/plugin/setup/android.mjs';
import { SetupRefusal } from '../packages/plugin/setup/text.mjs';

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
  it('adds the Bugsee and Kotlin Gradle plugins beside the Android Gradle plugin, once, each line marked', () => {
    const once = patchRootGradle(ROOT_GRADLE, '4.1.2', '2.2.20');
    expect(once).toContain("classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20' // added by bugsee-capacitor setup");
    expect(once).toContain("classpath 'com.bugsee:bugsee-android-gradle-plugin:4.1.2' // added by bugsee-capacitor setup");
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
    expect(patchRootGradle(out, '4.1.2', '2.2.20')).toBe(out);
    expect(unpatchRootGradle(out)).toBe(own);
  });
  it('recognises the parenthesised classpath("...") form for the Android, the Kotlin and the Bugsee line, and writes that form', () => {
    const paren = ROOT_GRADLE.replace("classpath 'com.android.tools.build:gradle:8.13.0'", 'classpath("com.android.tools.build:gradle:8.13.0")').replace("classpath 'com.google.gms:google-services:4.4.4'", 'classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.0.0")\n        classpath("com.google.gms:google-services:4.4.4")');
    const out = patchRootGradle(paren, '4.1.2', '2.2.20');
    expect(out).toContain('classpath("com.bugsee:bugsee-android-gradle-plugin:4.1.2") // added by bugsee-capacitor setup');
    expect(out.match(/kotlin-gradle-plugin/g)).toHaveLength(1);
    expect(patchRootGradle(out, '4.1.2', '2.2.20')).toBe(out);
    expect(unpatchRootGradle(out)).toBe(paren);
    // a parenthesised project that has no Kotlin line gets one in the same form
    const noKotlin = ROOT_GRADLE.replace("classpath 'com.android.tools.build:gradle:8.13.0'", 'classpath("com.android.tools.build:gradle:8.13.0")');
    expect(patchRootGradle(noKotlin, '4.1.2', '2.2.20')).toContain('classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20") // added by bugsee-capacitor setup');
  });
  it('leaves a Bugsee line the project wrote itself alone, and undo does not remove it', () => {
    const own = ROOT_GRADLE.replace("classpath 'com.google.gms", "classpath 'com.bugsee:bugsee-android-gradle-plugin:4.0.9'\n        classpath 'com.google.gms");
    const out = patchRootGradle(own, '4.1.2', '2.2.20');
    expect(out.match(/bugsee-android-gradle-plugin/g)).toHaveLength(1);
    expect(out).toContain('4.0.9');
    expect(unpatchRootGradle(out)).toBe(own);
  });
  it('recognises a Kotlin Gradle plugin declared in a plugins block or with the group: name: form', () => {
    for (const own of ["plugins { id 'org.jetbrains.kotlin.android' version '1.9.24' apply false }\n", "plugins {\n    id(\"org.jetbrains.kotlin.jvm\") version \"2.0.0\" apply false\n}\n"]) {
      const src = own + ROOT_GRADLE;
      const out = patchRootGradle(src, '4.1.2', '2.2.20');
      expect(out).not.toContain('kotlin-gradle-plugin');
      expect(unpatchRootGradle(out)).toBe(src);
    }
    const group = ROOT_GRADLE.replace("classpath 'com.google.gms", "classpath group: 'org.jetbrains.kotlin', name: 'kotlin-gradle-plugin', version: '1.9.24'\n        classpath 'com.google.gms");
    expect(patchRootGradle(group, '4.1.2', '2.2.20')).not.toContain('kotlin-gradle-plugin:2.2.20');
  });
  it('takes only the Kotlin Gradle plugin itself for one: not kotlinx, the standard library or the plugin API', () => {
    const add = (line: string) => ROOT_GRADLE.replace("classpath 'com.google.gms", `${line}\n        classpath 'com.google.gms`);
    for (const line of ['classpath "org.jetbrains.kotlin.plugin.serialization:org.jetbrains.kotlin.plugin.serialization.gradle.plugin:1.9.24"', "classpath 'org.jetbrains.kotlinx:kover-gradle-plugin:0.8.0'", 'classpath "org.jetbrains.kotlin:kotlin-stdlib:1.9.24"', "classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin-api:1.9.24'", "classpath group: 'org.jetbrains.kotlinx', name: 'kotlinx-serialization-json', version: '1.6.0'"]) {
      expect(patchRootGradle(add(line), '4.1.2', '2.2.20'), line).toContain("classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20'");
    }
    for (const line of ['classpath "org.jetbrains.kotlin.android:org.jetbrains.kotlin.android.gradle.plugin:1.9.24"', 'classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlin_version"', 'classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.24")', "classpath name: 'kotlin-gradle-plugin', group: 'org.jetbrains.kotlin', version: '1.9.24'"]) {
      const src = add(line);
      expect(patchRootGradle(src, '4.1.2', '2.2.20'), line).not.toContain('kotlin-gradle-plugin:2.2.20');
    }
  });
  it('does not take a commented-out plugins line for a Kotlin plugin', () => {
    const commented = "plugins {\n    // id 'org.jetbrains.kotlin.android' version '1.9.24' apply false\n}\n" + ROOT_GRADLE;
    expect(patchRootGradle(commented, '4.1.2', '2.2.20')).toContain("classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20'");
  });
  it('ignores a commented-out classpath line', () => {
    const commented = ROOT_GRADLE.replace("classpath 'com.google.gms", "// classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.24'\n        classpath 'com.google.gms");
    expect(patchRootGradle(commented, '4.1.2', '2.2.20')).toContain("classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20'");
  });
  it('undo restores the original byte for byte, also with CRLF line endings and a changed version', () => {
    for (const src of [ROOT_GRADLE, ROOT_GRADLE.replace(/\n/g, '\r\n')]) {
      expect(unpatchRootGradle(patchRootGradle(src, '4.1.2', '2.2.20'))).toBe(src);
      expect(unpatchRootGradle(patchRootGradle(patchRootGradle(src, '4.1.1', '2.2.20'), '4.1.2', '2.2.20'))).toBe(src);
    }
    expect(patchRootGradle(ROOT_GRADLE.replace(/\n/g, '\r\n'), '4.1.2', '2.2.20')).not.toMatch(/[^\r]\n/);
  });
  it('refuses a file without the Android Gradle plugin line, and a version that is not a plain version', () => {
    expect(() => patchRootGradle('buildscript {}', '4.1.2', '2.2.20')).toThrow(SetupRefusal);
    expect(() => patchRootGradle("plugins { id 'com.android.application' version '8.13.0' apply false }\n", '4.1.2', '2.2.20')).toThrow(/by hand/);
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
  it('undo restores the original byte for byte, with LF and CRLF line endings', () => {
    for (const src of [APP_GRADLE, APP_GRADLE.replace(/\n/g, '\r\n'), "apply plugin: 'com.android.application'\nandroid {}\n"]) {
      const once = patchAppGradle(src);
      expect(once).not.toBe(src);
      expect(patchAppGradle(once)).toBe(once);
      expect(unpatchAppGradle(once)).toBe(src);
    }
    expect(unpatchAppGradle(APP_GRADLE)).toBe(APP_GRADLE);
  });
  it('CRLF files get CRLF lines only', () => {
    expect(patchAppGradle(APP_GRADLE.replace(/\n/g, '\r\n'))).not.toMatch(/[^\r]\n/);
  });
  it('refreshes the block an earlier version of the code wrote', () => {
    const old = APP_GRADLE.replace("\n\n", "\n\n// >>> bugsee gradle plugin (generated by prepare-native.mjs)\napply plugin: 'com.bugsee.android.gradle'\n// <<< bugsee gradle plugin\n\n");
    const out = patchAppGradle(old);
    expect(out).toContain('generated by bugsee-capacitor setup');
    expect(out.match(/com\.bugsee\.android\.gradle'/g)).toHaveLength(1);
  });
  it('adds nothing when the project applies the plugin itself, and undo leaves it', () => {
    const own = APP_GRADLE.replace("'com.android.application'\n", "'com.android.application'\napply plugin: 'com.bugsee.android.gradle'\n");
    expect(appliesBugseeByHand(own)).toBe(true);
    expect(patchAppGradle(own)).toBe(own);
    expect(unpatchAppGradle(own)).toBe(own);
    expect(appliesBugseeByHand(patchAppGradle(APP_GRADLE))).toBe(false);
  });
  it('puts the block after the real application plugin line, not after a commented-out copy of it', () => {
    const commented = APP_GRADLE.replace("apply plugin: 'com.android.application'\n", "// apply plugin: 'com.android.application' (old)\napply plugin: 'com.android.application'\n");
    expect(commented).not.toBe(APP_GRADLE);
    const out = patchAppGradle(commented);
    expect(out.indexOf("apply plugin: 'com.android.application'\n")).toBeLessThan(out.indexOf('>>> bugsee gradle plugin'));
    expect(out.indexOf('// apply plugin')).toBeLessThan(out.indexOf("\napply plugin: 'com.android.application'"));
    expect(unpatchAppGradle(out)).toBe(commented);
    expect(() => patchAppGradle("// apply plugin: 'com.android.application'\nandroid {}\n")).toThrow(/does not start with/);
  });
  it('copes with a byte order mark before the first line', () => {
    const bom = '\uFEFF' + APP_GRADLE;
    const out = patchAppGradle(bom);
    expect(out.startsWith('\uFEFF')).toBe(true);
    expect(out).toContain('generated by bugsee-capacitor setup');
    expect(patchAppGradle(out)).toBe(out);
    expect(unpatchAppGradle(out)).toBe(bom);
  });
  it('does not take a commented-out apply line for the plugin applied by hand', () => {
    const commented = APP_GRADLE.replace("'com.android.application'\n", "'com.android.application'\n// apply plugin: 'com.bugsee.android.gradle'  // off for now\n/* apply plugin: 'com.bugsee.android.gradle' */\n * apply plugin: 'com.bugsee.android.gradle'\n");
    expect(appliesBugseeByHand(commented)).toBe(false);
    const out = patchAppGradle(commented);
    expect(out).toContain('generated by bugsee-capacitor setup');
    expect(unpatchAppGradle(out)).toBe(commented);
  });
  it('never writes a token: it only reads the environment at build time', () => {
    const out = patchAppGradle(APP_GRADLE);
    expect(out).toContain("System.getenv('BUGSEE_APP_TOKEN')");
    expect(out).not.toMatch(/appToken\(['"]/);
    expect(out).not.toContain('app_token');
  });
  it('says in the block where the plugin finds a token, the manifest fallback included, and that it uploads nothing only without all of them', () => {
    const out = patchAppGradle(APP_GRADLE);
    const comments = out.split('\n').filter((l) => /^\s*\/\/ /.test(l) && !l.includes('bugsee gradle plugin') && !l.includes('BUGSEE_ENDPOINT')).join('\n');
    expect(comments).toContain("By default the plugin's token comes from this block");
    expect(comments).toContain('this block, else android/bugsee.properties, else a com.bugsee.android.APP_TOKEN meta-data entry of the merged manifest (the plugin can be configured to read the settings file first)');
    expect(comments).toMatch(/With none of them \(BUGSEE_APP_TOKEN unset or blank too\) the plugin uploads nothing\./);
    expect(comments).not.toMatch(/With no token \(this variable unset and no android\/bugsee\.properties\)/);
  });
  it('reads an optional endpoint from the environment, set only when present, and never writes one', () => {
    const out = patchAppGradle(APP_GRADLE);
    expect(out).toContain('by default it wins over a plugin.endpoint in android/bugsee.properties (the plugin can be configured to read the settings file first)');
    expect(out).toContain("def bugseeEndpoint = System.getenv('BUGSEE_ENDPOINT')");
    expect(out).toContain('if (bugseeEndpoint != null && !bugseeEndpoint.trim().isEmpty()) endpoint = bugseeEndpoint.trim()');
    expect(out).not.toMatch(/endpoint\s*=\s*['"]/);
    expect(out).not.toMatch(/https?:\/\//);
    expect(patchAppGradle(out)).toBe(out);
    expect(unpatchAppGradle(out)).toBe(APP_GRADLE);
  });
  it('replaces a block an earlier version wrote (token only) with the current one, and undoes it', () => {
    const out = patchAppGradle(APP_GRADLE);
    const old = out.replace(/    \/\/ To upload to another[^\n]*\n.*bugseeEndpoint[^\n]*\n.*bugseeEndpoint[^\n]*\n/, '');
    expect(old).not.toContain('BUGSEE_ENDPOINT');
    expect(patchAppGradle(old)).toBe(out);
    expect(unpatchAppGradle(old)).toBe(APP_GRADLE);
  });
  it('refuses a file that is not an application build file, an unterminated block and an apply line on the last line', () => {
    expect(() => patchAppGradle("apply plugin: 'com.android.library'")).toThrow(SetupRefusal);
    expect(() => patchAppGradle("plugins { id 'com.android.application' }\n")).toThrow(/by hand/);
    expect(() => patchAppGradle(APP_GRADLE + '// >>> bugsee gradle plugin (generated by bugsee-capacitor setup)\n')).toThrow(/unterminated/);
    expect(() => patchAppGradle("apply plugin: 'com.android.application'")).toThrow(/last line/);
  });
});

describe('the Gradle and Android Gradle plugin floor', () => {
  it('reads the versions', () => {
    expect(agpVersion(ROOT_GRADLE)).toEqual([8, 13, 0]);
    expect(agpVersion("classpath \"com.android.tools.build:gradle:$agp\"")).toBeNull();
    expect(wrapperGradleVersion('distributionUrl=https\\://services.gradle.org/distributions/gradle-8.14.3-all.zip\n')).toEqual([8, 14, 3]);
    expect(wrapperGradleVersion('x=y')).toBeNull();
  });
  it('reads the version from the real classpath line, not from a commented-out one', () => {
    expect(agpVersion("// classpath 'com.android.tools.build:gradle:7.0.0'\n" + ROOT_GRADLE)).toEqual([8, 13, 0]);
  });
  it('refuses an Android Gradle plugin or a Gradle older than the Bugsee plugin supports, and accepts what it supports or cannot read', () => {
    const wrapper = (v: string) => `distributionUrl=https\\://services.gradle.org/distributions/gradle-${v}-all.zip\n`;
    expect(() => checkToolVersions(ROOT_GRADLE.replace('8.13.0', '8.2.1'), wrapper('8.14.3'))).toThrow(/8\.2\.1.*8\.6\.0/);
    expect(() => checkToolVersions(ROOT_GRADLE, wrapper('8.2.1'))).toThrow(/Gradle wrapper is 8\.2\.1/);
    expect(() => checkToolVersions(ROOT_GRADLE.replace('8.13.0', '8.6.0'), wrapper('8.7'))).not.toThrow();
    expect(() => checkToolVersions(ROOT_GRADLE.replace('8.13.0', '$agp'), null)).not.toThrow();
  });
});
