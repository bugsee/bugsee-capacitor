import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { androidVersion, format, iosVersion, readNativeVersion } from './native-version.mjs';

const SCRIPT = fileURLToPath(new URL('./native-version.mjs', import.meta.url));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'native-version-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const gradle = (config: string) => `apply plugin: 'com.android.application'\nandroid {\n    namespace "x"\n    defaultConfig {\n        applicationId "x"\n${config}\n    }\n}\n`;

const after = (line: string) => androidVersion(gradle(`        ${line}\n        versionCode 7\n        versionName "1.2"`));
describe('androidVersion', () => {
  it('reads the Capacitor template (Groovy, no equals sign)', () => {
    expect(androidVersion(gradle('        versionCode 1\n        versionName "1.0"'))).toEqual({ version: '1.0', build: '1' });
  });
  it('reads the Kotlin DSL and the assignment forms', () => {
    expect(androidVersion(gradle('        versionCode = 42\n        versionName = "2.5.0-rc.1"'))).toEqual({ version: '2.5.0-rc.1', build: '42' });
    expect(androidVersion(gradle("        versionCode = 7\n        versionName = '3.1'"))).toEqual({ version: '3.1', build: '7' });
  });
  it('ignores commented-out values', () => {
    const text = gradle('        // versionCode 9\n        /* versionName "9.9" */\n        versionCode 3 // build\n        versionName "1.2" // https://example.com');
    expect(androidVersion(text)).toEqual({ version: '1.2', build: '3' });
  });
  it('reads only defaultConfig: a value in a flavor or build type is refused, also when every flavor repeats it', () => {
    expect(() => androidVersion(gradle('        versionCode 5\n        versionName "1.0"\n        productFlavors { a { versionCode 5 } }'))).toThrow(/versionCode is set in "a", not in defaultConfig/);
    expect(() => androidVersion(gradle('        versionCode 3\n        productFlavors {\n            free { versionName "2.0" }\n            paid { }\n        }'))).toThrow(/versionName is set in "free"/);
    expect(() => androidVersion('versionCode 1\nversionName "1.0"')).toThrow(/set in the top level/);
  });
  it('sees every assignment of a key, also several on one line', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        productFlavors { free { versionCode 1 }; paid { versionCode 2 } }'))).toThrow(/versionCode is set in "free"/);
  });
  it('refuses a versionCode with a leading zero (Groovy reads it as octal)', () => {
    expect(() => androidVersion(gradle('        versionCode 010\n        versionName "1.0"'))).toThrow(/versionCode is not a literal/);
    expect(androidVersion(gradle('        versionCode 0\n        versionName "1.0"')).build).toBe('0');
  });
  it('refuses an expression that starts with a literal', () => {
    expect(() => androidVersion(gradle('        versionCode 3 + 1\n        versionName "1.0"'))).toThrow(/versionCode is not a literal/);
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0" + "-beta"'))).toThrow(/versionName is not a literal/);
    expect(() => androidVersion(gradle('        versionCode = 1\n        versionName = "1.0" + suffix'))).toThrow(/versionName is not a literal/);
    expect(androidVersion('defaultConfig { versionCode 1; versionName "1.0" }')).toEqual({ version: '1.0', build: '1' });
  });
  it('refuses an output version override', () => {
    expect(() => androidVersion(gradle('        versionCode 3\n        versionName "1.2"\n        applicationVariants.all { v -> v.outputs.each { it.versionCodeOverride = 1003 } }'))).toThrow(/versionCodeOverride or versionNameOverride is set/);
  });
  it('reads comment markers inside strings and inside the other kind of comment correctly', () => {
    const text = gradle('        versionCode 3 // libs/*.aar are local\n        versionName "1.2"\n        productFlavors { beta { versionCode 4 } }\n        /* end */');
    expect(() => androidVersion(text)).toThrow(/versionCode is set in "beta"/);
    expect(androidVersion(gradle('        exclude "META-INF/*"\n        buildConfigField "String", "U", "\\"http://x\\""\n        versionCode 3\n        versionName "1.2"\n    /* c */'))).toEqual({ version: '1.2', build: '3' });
  });
  it('refuses a setter call, which can assign a version anywhere', () => {
    expect(() => androidVersion(gradle('        versionCode 3\n        versionName "1.2"\n        buildTypes { release { setVersionName("9.9") } }'))).toThrow(/setVersionCode or setVersionName is called/);
  });
  it('refuses a versionNameSuffix, which makes the installed version differ from defaultConfig', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildTypes { debug { versionNameSuffix "-debug" } }'))).toThrow(/versionNameSuffix is set/);
  });
  it('does not take a word inside a string for a key (buildConfigField "versionName")', () => {
    const text = gradle('        versionCode 4\n        versionName "1.2"\n        buildConfigField "String", "versionName", "\\"x\\""\n        buildConfigField "String", "versionCode", "\\"7\\""\n        buildConfigField("String", "versionNameSuffix", "\\"-x\\"")');
    expect(androidVersion(text)).toEqual({ version: '1.2', build: '4' });
    // The real thing next to it is still seen.
    expect(() => androidVersion(gradle('        versionCode 4\n        versionName "1.2"\n        buildConfigField "String", "versionName", "\\"x\\""\n        versionNameSuffix "-x"'))).toThrow(/versionNameSuffix is set/);
  });
  it('refuses a string it cannot scan (slashy, triple-quoted) rather than let it hide an assignment', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildTypes { release { def s = /it\'s/ ; versionName "9.9" } }'))).toThrow(/slashy or dollar-slashy/);
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        def t = """a\nb"""'))).toThrow(/triple-quoted/);
  });
  it('refuses a slashy or dollar-slashy string instead of misreading a comment marker inside it', () => {
    const refused = /slashy or dollar-slashy/;
    const refusedOrInterp = /slashy or dollar-slashy|interpolation other than a plain name/;
    expect(() => after('def r = /a/*2')).toThrow(refused);
    expect(() => after('def r = /http:\\/\\/x\\/\\/y/')).toThrow(refused);
    expect(() => after('def r = /a//b/')).toThrow(refused);
    expect(() => after('def r = $/a/*2 // b/$')).toThrow(refused);
    expect(() => after("def r = $/it's \"x\"/$")).toThrow(refused);
    expect(() => after('println(/x/)')).toThrow(refused);
    expect(() => after('def r = x ==~ /a/*2/')).toThrow(refused);
    expect(() => after('return /a/*2')).toThrow(refused);
    expect(() => after('foo /a/*2')).toThrow(refused);
    expect(() => after('return/a/*2')).toThrow(refused);
    expect(() => after('def b = "x" in/a/*2')).toThrow(refused);
    expect(() => after('def x = 1\n        / a/*2')).toThrow(refused);
    expect(() => androidVersion(gradle('        versionCode 7\n        versionName "1.0"\n        def a = 1 /*\n*/ / b/*2\n        versionName "2.0"\n        def z = 1 /* */'))).toThrow(refused);
    expect(after('def a = 1 /*\n*/ b / 2')).toEqual({ version: '1.2', build: '7' });
    expect(after('def a = 1 /* one line */ / 2')).toEqual({ version: '1.2', build: '7' });
    expect(() => after('def s = "${/"/*2}"')).toThrow(refusedOrInterp);
    expect(() => after('def a = "${ [1].collect { it }.join(" /* ") }"')).toThrow(refusedOrInterp);
    expect(() => after('def a = "${ /}/ + " /* " }"')).toThrow(refusedOrInterp);
    expect(() => after('var/a/*2')).toThrow(refused);
    expect(() => after('def b = 1Lin/ a/*2')).toThrow(refused);
    for (const pad of [1, 77, 78, 79, 80, 81, 170]) expect(() => after(`def b = "x" in${' '.repeat(pad)}/ a/*2`)).toThrow(refused);
    expect(() => after(`def b = 1Lin${' '.repeat(77)}/ a/*2`)).toThrow(refused);
    expect(() => after('def b = 1_0Lin/ a/*2')).toThrow(refused);
    expect(() => after('def b = 1.5din/ a/*2')).toThrow(refused);
    expect(() => androidVersion(gradle('        versionCode 7\n        versionName "1.2"\n        def u = 1 /* not closed'))).toThrow(/no closing/);
    // Kotlin block comments nest (Groovy ones do not): a "/*" inside a block comment of a .kts file is refused, in any position around the version keys.
    const kts = (config: string) => androidVersion(gradle(config), 'build.gradle.kts');
    const nested = /"\/\*" inside a block comment.*Set BUGSEE_APP_VERSION and BUGSEE_APP_BUILD by hand/;
    expect(() => kts('        /* a /* b */ c */\n        versionCode = 7\n        versionName = "1.2"')).toThrow(nested);
    expect(() => kts('        /* a /* b */\n        versionCode = 9 */\n        versionCode = 7\n        versionName = "1.2"')).toThrow(nested);
    expect(() => kts('        versionCode = 7\n        versionName = "1.2"\n        /* a /* b */ c */')).toThrow(nested);
    expect(() => kts('        /* a /*/ c */\n        versionCode = 7\n        versionName = "1.2"')).toThrow(nested);
    expect(() => kts('        /*\n        /* b */\n        */\n        versionCode = 7\n        versionName = "1.2"')).toThrow(nested);
    // Not nested: plain block comments, "/*" in a line comment or a string, "/**/" and "/***/" still read.
    expect(kts('        /* a */ versionCode = 7 /** b **/\n        // /* x\n        versionName = "1.2" /**/ /***/\n        buildConfigField("String", "A", "/* x")')).toEqual({ version: '1.2', build: '7' });
    // Groovy (and a name that does not end in .kts) keeps the non-nesting reading, unless asked.
    expect(androidVersion(gradle('        /* a /* b */\n        versionCode 7\n        versionName "1.2"'))).toEqual({ version: '1.2', build: '7' });
    expect(() => androidVersion(gradle('        /* a /* b */\n        versionCode 7\n        versionName "1.2"'), 'build.gradle', { kotlin: true })).toThrow(nested);
    expect(() => after('def a = "\\${x} ${y.z}" + 1')).not.toThrow();
    expect(() => androidVersion(gradle('        def r = /a/*2\n        versionCode 7\n        versionName "1.2" /* c */ // d'))).toThrow(refused);
  });
  it('refuses a lone carriage return, which Groovy treats as a line break', () => {
    const lone = /carriage return/;
    expect(() => androidVersion(gradle('        versionCode 7\n        versionName \'1.2\'\n        def x = 1\r/ a/*2\r        versionCode 9 // */'))).toThrow(lone);
    expect(() => androidVersion(gradle('        versionCode 7\n        versionName "1.2"\n        // c\r        versionCode 9'))).toThrow(lone);
    expect(androidVersion(gradle('        versionCode 7\n        versionName "1.2"').replace(/\n/g, '\r\n'))).toEqual({ version: '1.2', build: '7' });
  });
  it('scans a large file with many divisions in linear time', () => {
    const many = Array.from({ length: 100_000 }, () => '        def q = a/a').join('\n');
    const started = Date.now();
    expect(after(many)).toEqual({ version: '1.2', build: '7' });
    expect(after(`def q = ${'a/'.repeat(100_000)}a`)).toEqual({ version: '1.2', build: '7' });
    expect(after(`def q = ${'a'.repeat(200_000)})/2`)).toEqual({ version: '1.2', build: '7' });
    expect(() => after(`def q = ${'a'.repeat(200_000)}/2`)).toThrow(/slashy or dollar-slashy/);
    expect(Date.now() - started).toBeLessThan(20_000);
  });
  it('still reads a project whose code has a division, comments, and slashes only in strings and comments', () => {
    expect(after('def h = 10 / 2')).toEqual({ version: '1.2', build: '7' });
    expect(after('def h = (10)/2\n        def k = n/2\n        def m = 1.5/2 + 0x1F/2 + 10L / 2 + 1.5d/2 + x$y / 2')).toEqual({ version: '1.2', build: '7' });
    expect(after('def u = "a/*b" + \'c//d\' // /x/*\n        /* /y/ */')).toEqual({ version: '1.2', build: '7' });
  });
  it('refuses a version key that a string or an interpolation hides outside buildConfigField and resValue', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildTypes { release { println "${versionName = \'9.9\'}" } }'))).toThrow(/appears inside a string|quote inside a|interpolation other than a plain name/);
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildTypes { release { def s = /\'/; versionName "9.9"; def t = /\'/ } }'))).toThrow(/slashy or dollar-slashy|appears inside a string/);
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildConfigField "String", "V", "${versionName = 1}"'))).toThrow(/appears inside a string|interpolation other than a plain name/);
    expect(androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        resValue "string", "versionName", "x"'))).toEqual({ version: '1.0', build: '1' });
  });
  it('refuses a hidden key after a buildConfigField call on the same line', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildConfigField "String", "A", "\\"a\\""; def s = /\'/; versionName "9.9"; def t = /\'/'.replace('""; def', '"" ; def')))).toThrow(/slashy or dollar-slashy|appears inside a string/);
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildTypes { release {\n            buildConfigField "String", "A", "1"; def s = /"/; versionCode 9; def u = /"/\n        } }'))).toThrow(/slashy or dollar-slashy|appears inside a string/);
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildConfigField "String", "versionName", "x"; versionName "2.0"'))).toThrow(/appears inside a string|interpolation other than a plain name/);
  });
  it('refuses a triple-quote that makes the line scanner pair the wrong quotes', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildTypes { release { def t = """x"\nbuildConfigField """+ { versionName \'9.9\' }.call() + \'"\' + \'\\\'\' } }'))).toThrow(/triple-quoted/);
  });
  it('refuses a version key hidden in a call that is more than string arguments', () => {
    const rel = (line: string) => androidVersion(gradle(`        versionCode 1\n        versionName "1.0"\n        buildTypes { release {\n            ${line}\n        } }`));
    expect(() => rel('buildConfigField "String", "A", "\\"" + setProperty("versionNameSuffix", "-x") + "\\""')).toThrow(/appears inside a string|setVersion|versionNameSuffix/);
    expect(() => rel('buildConfigField("String", "A", "\\"" + delegate."versionNameSuffix"("-x") + "\\"")')).toThrow(/appears inside a string|versionNameSuffix/);
    expect(() => rel('buildConfigField "String", "A", "B" + (it."versionCode" = 9)')).toThrow(/appears inside a string|interpolation other than a plain name/);
  });
  it('refuses a hidden key on a line with a slash or a semicolon, since a multi-line slashy string could close there', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildTypes { release {\n            def s = /abc\n            buildConfigField "S/; versionNameSuffix \'-x\' //", "x"\n        } }'))).toThrow(/slashy or dollar-slashy|appears inside a string/);
    // A read-only interpolation cannot assign, so a slash or a semicolon on its line does not matter.
    expect(androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        archivesBaseName = "out/${versionName}"; x = 1'))).toEqual({ version: '1.0', build: '1' });
  });
  it('refuses a unicode escape anywhere, which the string scan does not read', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        buildTypes { release {\n            buildConfigField "String", "A\\u0022; versionCode 9; def z = \\u0022"\n        } }'))).toThrow(/unicode escape/);
  });
  it('reads read-only interpolations of the version outside buildConfigField (APK renaming)', () => {
    const text = gradle('        versionCode 1\n        versionName "1.0"\n        archivesBaseName = "app-${versionName}-${versionCode}"');
    expect(androidVersion(text)).toEqual({ version: '1.0', build: '1' });
    expect(androidVersion(gradle('        versionCode 1\n        versionName "1.0"\n        applicationVariants.all { variant ->\n            variant.outputs.all { outputFileName = "app-${variant.versionName}.apk" }\n        }'))).toEqual({ version: '1.0', build: '1' });
  });
  it('reads a buildConfigField that only reads the version in an interpolation, and refuses other interpolations', () => {
    const ok = (line: string) => androidVersion(gradle(`        versionCode 2\n        versionName "1.1"\n        ${line}`));
    expect(ok('buildConfigField "String", "V", "\\"${versionName}\\""')).toEqual({ version: '1.1', build: '2' });
    expect(ok('buildConfigField("String", "V", "\\"${defaultConfig.versionName}\\"")')).toEqual({ version: '1.1', build: '2' });
    expect(() => ok('buildConfigField "String", "V", "${versionName = 5}"')).toThrow(/appears inside a string|interpolation other than a plain name/);
    expect(() => ok('buildConfigField "String", "A_${x = 1}", "\\"versionName\\""')).toThrow(/appears inside a string|interpolation other than a plain name/);
  });
  it('refuses a quote inside an interpolation on a line that names a version key', () => {
    expect(() => androidVersion(gradle('        versionCode 1\n        buildConfigField "String", "V", "${m["versionName"]}"'))).toThrow(/quote inside a|interpolation other than a plain name|slashy or dollar-slashy/);
  });
  it('reads a Kotlin buildConfigField with an interpolation inside defaultConfig', () => {
    expect(androidVersion(gradle('        versionCode = 2\n        versionName = "1.1"\n        buildConfigField("String", "V", "\\"$versionName\\"")'))).toEqual({ version: '1.1', build: '2' });
  });
  it('decodes backslash escapes in a version name and refuses an escape it does not know', () => {
    expect(androidVersion(gradle('        versionCode 1\n        versionName "1.0 \\"beta\\""')).version).toBe('1.0 "beta"');
    expect(androidVersion(gradle("        versionCode 1\n        versionName 'it\\'s \\\\ 1\\$'")).version).toBe("it's \\ 1$");
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0\\u002d2"'))).toThrow(/unicode escape/);
    expect(androidVersion(gradle('        versionCode 1\n        versionName "a\\$b"')).version).toBe('a$b');
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0\\q"'))).toThrow(/versionName is not a literal/);
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.0\\"'))).toThrow(/not closed on its line/);
    // An unescaped $ is still an interpolation.
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "1.$x"'))).toThrow(/versionName is not a literal/);
  });
  it('refuses a value that is not a literal, and a missing one', () => {
    expect(() => androidVersion(gradle('        versionCode rootProject.ext.code\n        versionName "1.0"'))).toThrow(/versionCode is not a literal/);
    expect(() => androidVersion(gradle('        versionCode 1\n        versionName "${project.name}"'))).toThrow(/versionName is not a literal/);
    expect(() => androidVersion(gradle('        versionCode 1'))).toThrow(/no versionName found/);
  });
});

const PLIST = (v: string, b: string) => `<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>${v}</string>\n\t<key>CFBundleVersion</key>\n\t<string>${b}</string>\n</dict>\n</plist>\n`;
const SETTINGS = (s: string) => s.split('\n').map((l) => `\t\t\t\t${l}`).join('\n');
/** A small pbxproj: one application target `App` with the given per-configuration build settings, plus a test target. */
function pbx(configs: Record<string, string>, project: Record<string, string> = {}, extra = ''): string {
  const cfg = (id: string, name: string, s: string) => `\t\t${id} /* ${name} */ = {\n\t\t\tisa = XCBuildConfiguration;\n\t\t\tbuildSettings = {\n${SETTINGS(s)}\n\t\t\t};\n\t\t\tname = ${name};\n\t\t};\n`;
  const names = Object.keys(configs);
  const pnames = Object.keys(project);
  return `// !$*UTF8*$!\n{\n\tobjects = {\n\n/* Begin PBXNativeTarget section */\n\t\tAAAA0001 /* App */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tbuildConfigurationList = CCCC0001 /* Build configuration list for PBXNativeTarget "App" */;\n\t\t\tname = App;\n\t\t\tproductType = "com.apple.product-type.application";\n\t\t};\n\t\tAAAA0002 /* AppTests */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tbuildConfigurationList = CCCC0003 /* x */;\n\t\t\tname = AppTests;\n\t\t\tproductType = "com.apple.product-type.bundle.unit-test";\n\t\t};\n${extra}/* End PBXNativeTarget section */\n\n/* Begin PBXProject section */\n\t\tBBBB0001 /* Project object */ = {\n\t\t\tisa = PBXProject;\n\t\t\tbuildConfigurationList = CCCC0002 /* Build configuration list for PBXProject "App" */;\n\t\t};\n/* End PBXProject section */\n\n/* Begin XCBuildConfiguration section */\n${names.map((n, i) => cfg(`DDDD000${i + 1}`, n, configs[n])).join('')}${pnames.map((n, i) => cfg(`EEEE000${i + 1}`, n, project[n])).join('')}${cfg('FFFF0001', 'Debug', 'MARKETING_VERSION = 9.9;\nCURRENT_PROJECT_VERSION = 99;')}/* End XCBuildConfiguration section */\n\n/* Begin XCConfigurationList section */\n\t\tCCCC0001 /* l */ = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n${names.map((n, i) => `\t\t\t\tDDDD000${i + 1} /* ${n} */,\n`).join('')}\t\t\t);\n\t\t};\n\t\tCCCC0002 /* l */ = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n${pnames.map((n, i) => `\t\t\t\tEEEE000${i + 1} /* ${n} */,\n`).join('')}\t\t\t);\n\t\t};\n\t\tCCCC0003 /* l */ = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n\t\t\t\tFFFF0001 /* Debug */,\n\t\t\t);\n\t\t};\n/* End XCConfigurationList section */\n\t};\n}\n`;
}
const none = () => undefined;
const TEMPLATE = 'INFOPLIST_FILE = App/Info.plist;\nMARKETING_VERSION = 1.4;\nCURRENT_PROJECT_VERSION = 12;';
const placeholders = (p: string) => (p === 'App/Info.plist' ? PLIST('$(MARKETING_VERSION)', '$(CURRENT_PROJECT_VERSION)') : undefined);

describe('iosVersion', () => {
  it('reads the settings the Capacitor Info.plist refers to, from the application target (not the test target)', () => {
    expect(iosVersion(pbx({ Debug: TEMPLATE, Release: TEMPLATE }), placeholders)).toEqual({ version: '1.4', build: '12' });
  });
  it('prefers a literal in the Info.plist', () => {
    const plist = (p: string) => (p === 'App/Info.plist' ? PLIST('3.0.1', '300') : undefined);
    expect(iosVersion(pbx({ Debug: TEMPLATE, Release: TEMPLATE }), plist)).toEqual({ version: '3.0.1', build: '300' });
  });
  it('uses the build settings of a generated Info.plist, and falls back to the project settings', () => {
    const generated = 'GENERATE_INFOPLIST_FILE = YES;';
    expect(iosVersion(pbx({ Debug: `${generated}\nMARKETING_VERSION = "2.0";\nCURRENT_PROJECT_VERSION = 8;` }), none)).toEqual({ version: '2.0', build: '8' });
    expect(iosVersion(pbx({ Debug: generated }, { Debug: 'MARKETING_VERSION = 5.1;\nCURRENT_PROJECT_VERSION = 51;' }), none)).toEqual({ version: '5.1', build: '51' });
  });
  it('resolves one level of $(SETTING) references between build settings', () => {
    expect(iosVersion(pbx({ Debug: 'GENERATE_INFOPLIST_FILE = YES;\nMARKETING_VERSION = "$(BASE).1";\nBASE = 4.2;\nCURRENT_PROJECT_VERSION = 3;' }), none)).toEqual({ version: '4.2.1', build: '3' });
  });
  it('can select one configuration; refuses configurations that disagree', () => {
    const configs = { Debug: TEMPLATE, Release: TEMPLATE.replace('= 12', '= 13') };
    expect(iosVersion(pbx(configs), placeholders, { configuration: 'Release' })).toEqual({ version: '1.4', build: '13' });
    expect(() => iosVersion(pbx(configs), placeholders)).toThrow(/build differs/);
    expect(() => iosVersion(pbx(configs), placeholders, { configuration: 'Beta' })).toThrow(/no configuration "Beta"/);
  });
  it('refuses a reference it cannot resolve (an .xcconfig value) and a plist without the key', () => {
    expect(() => iosVersion(pbx({ Debug: 'INFOPLIST_FILE = App/Info.plist;\nCURRENT_PROJECT_VERSION = 1;' }), placeholders)).toThrow(/MARKETING_VERSION.*not a literal build setting/);
    expect(() => iosVersion(pbx({ Debug: TEMPLATE }), () => '<plist><dict></dict></plist>')).toThrow(/has no CFBundleShortVersionString/);
    expect(() => iosVersion(pbx({ Debug: TEMPLATE }), () => PLIST('$(FOO)', '1'))).toThrow(/\$\(FOO\)/);
  });
  it('keeps every configuration when a name holds a parenthesis, and decodes XML escapes in the plist', () => {
    const configs = { 'Debug (Dev)': TEMPLATE, Release: TEMPLATE.replace('= 12', '= 13') };
    expect(() => iosVersion(pbx(configs), placeholders)).toThrow(/build differs/);
    expect(iosVersion(pbx(configs), placeholders, { configuration: 'Release' })).toEqual({ version: '1.4', build: '13' });
    expect(iosVersion(pbx({ Debug: TEMPLATE }), () => PLIST('1.0 &amp; more', '5'))).toEqual({ version: '1.0 & more', build: '5' });
  });
  it('refuses a project value the target may override through its .xcconfig', () => {
    const withBase = pbx({ Debug: 'GENERATE_INFOPLIST_FILE = YES;' }, { Debug: 'MARKETING_VERSION = 1.0;\nCURRENT_PROJECT_VERSION = 1;' }).replace('buildSettings = {\n\t\t\t\tGENERATE', 'baseConfigurationReference = ABCD0001 /* x.xcconfig */;\n\t\t\tbuildSettings = {\n\t\t\t\tGENERATE');
    expect(withBase).toContain('baseConfigurationReference');
    expect(() => iosVersion(withBase, none)).toThrow(/uses an .xcconfig, which is not read/);
  });
  it('refuses a setting reached through another setting that an .xcconfig may override', () => {
    const base = 'baseConfigurationReference = ABCD0001 /* x.xcconfig */;\n\t\t\tbuildSettings = {\n\t\t\t\tGENERATE';
    const text = pbx({ Debug: 'GENERATE_INFOPLIST_FILE = YES;\nMARKETING_VERSION = "$(APP_VERSION)";\nCURRENT_PROJECT_VERSION = 1;' }, { Debug: 'APP_VERSION = 1.0;' }).replace('buildSettings = {\n\t\t\t\tGENERATE', base);
    expect(() => iosVersion(text, none)).toThrow(/uses an .xcconfig, which is not read, and sets no APP_VERSION/);
  });
  it('refuses an SDK-conditional version setting', () => {
    expect(() => iosVersion(pbx({ Debug: `${TEMPLATE}\n"MARKETING_VERSION[sdk=iphoneos*]" = 2.0;` }), placeholders)).toThrow(/MARKETING_VERSION\[sdk=iphoneos\*\] is a conditional setting/);
    expect(() => iosVersion(pbx({ Debug: TEMPLATE }, { Debug: '"CURRENT_PROJECT_VERSION[sdk=iphoneos*]" = 9;' }), placeholders)).toThrow(/conditional setting/);
  });
  it('refuses a conditional setting whose condition holds a dot', () => {
    expect(() => iosVersion(pbx({ Debug: `${TEMPLATE}\n"MARKETING_VERSION[sdk=iphoneos17.0]" = 2.0;` }), placeholders)).toThrow(/conditional setting/);
  });
  it('ignores a commented-out plist key and trims a plist literal', () => {
    const plist = (p: string) => (p === 'App/Info.plist' ? `<plist><dict><!-- <key>CFBundleVersion</key><string>9</string> -->\n<key>CFBundleShortVersionString</key><string> 2.1 </string><key>CFBundleVersion</key><string>7</string></dict></plist>` : undefined);
    expect(iosVersion(pbx({ Debug: TEMPLATE }), plist)).toEqual({ version: '2.1', build: '7' });
  });
  it('refuses a target whose .xcconfig may set the Info.plist', () => {
    const text = pbx({ Debug: 'MARKETING_VERSION = 1.0;' }).replace('buildSettings = {\n\t\t\t\tMARKETING', 'baseConfigurationReference = ABCD0001 /* x.xcconfig */;\n\t\t\tbuildSettings = {\n\t\t\t\tMARKETING');
    expect(() => iosVersion(text, none)).toThrow(/sets neither INFOPLIST_FILE nor GENERATE_INFOPLIST_FILE/);
  });
  it('refuses a generated plist when the target .xcconfig may name an Info.plist, also with literal versions in the target', () => {
    const base = 'baseConfigurationReference = ABCD0001 /* x.xcconfig */;\n\t\t\tbuildSettings = {\n\t\t\t\tGENERATE';
    const text = pbx({ Debug: 'GENERATE_INFOPLIST_FILE = YES;\nMARKETING_VERSION = 2.0;\nCURRENT_PROJECT_VERSION = 8;' }).replace('buildSettings = {\n\t\t\t\tGENERATE', base);
    expect(() => iosVersion(text, none)).toThrow(/sets no INFOPLIST_FILE in the project file/);
    // The same project without an .xcconfig is read, and with INFOPLIST_FILE in the target the plist is read as before.
    expect(iosVersion(pbx({ Debug: 'GENERATE_INFOPLIST_FILE = YES;\nMARKETING_VERSION = 2.0;\nCURRENT_PROJECT_VERSION = 8;' }), none)).toEqual({ version: '2.0', build: '8' });
    const withPlist = pbx({ Debug: `${TEMPLATE}\nGENERATE_INFOPLIST_FILE = YES;` }).replace('buildSettings = {\n\t\t\t\tINFOPLIST', base.replace('GENERATE', 'INFOPLIST'));
    expect(iosVersion(withPlist, placeholders)).toEqual({ version: '1.4', build: '12' });
  });
  it('refuses a generated plist when only the project .xcconfig may name an Info.plist', () => {
    const text = pbx({ Debug: 'GENERATE_INFOPLIST_FILE = YES;\nMARKETING_VERSION = 2.0;\nCURRENT_PROJECT_VERSION = 8;' }, { Debug: 'SDKROOT = iphoneos;' }).replace('buildSettings = {\n\t\t\t\tSDKROOT', 'baseConfigurationReference = ABCD0002 /* p.xcconfig */;\n\t\t\tbuildSettings = {\n\t\t\t\tSDKROOT');
    expect(() => iosVersion(text, none)).toThrow(/the project uses an .xcconfig/);
  });
  it('refuses a plist without the key when INFOPLIST_FILE is only set at project level and the target uses an .xcconfig', () => {
    const text = pbx({ Debug: 'MARKETING_VERSION = 1.0;\nCURRENT_PROJECT_VERSION = 1;' }, { Debug: 'INFOPLIST_FILE = App/Info.plist;' }).replace('buildSettings = {\n\t\t\t\tMARKETING', 'baseConfigurationReference = ABCD0001 /* x.xcconfig */;\n\t\t\tbuildSettings = {\n\t\t\t\tMARKETING');
    expect(() => iosVersion(text, () => '<plist><dict></dict></plist>')).toThrow(/uses an .xcconfig, which is not read/);
  });
  it('refuses an INFOPLIST_FILE that only the project sets when the target uses an .xcconfig', () => {
    const text = pbx({ Debug: 'MARKETING_VERSION = 1.0;\nCURRENT_PROJECT_VERSION = 1;\nGENERATE_INFOPLIST_FILE = NO;' }, { Debug: 'INFOPLIST_FILE = App/Info.plist;' }).replace('buildSettings = {\n\t\t\t\tMARKETING', 'baseConfigurationReference = ABCD0001 /* x.xcconfig */;\n\t\t\tbuildSettings = {\n\t\t\t\tMARKETING');
    expect(() => iosVersion(text, () => PLIST('3.0', '30'))).toThrow(/only in the project settings/);
  });
  it('refuses a generated plist when the generation flag comes from the project and the target uses an .xcconfig', () => {
    const text = pbx({ Debug: 'INFOPLIST_FILE = App/Info.plist;\nMARKETING_VERSION = 1.0;\nCURRENT_PROJECT_VERSION = 1;' }, { Debug: 'GENERATE_INFOPLIST_FILE = YES;' }).replace('buildSettings = {\n\t\t\t\tINFOPLIST', 'baseConfigurationReference = ABCD0001 /* x.xcconfig */;\n\t\t\tbuildSettings = {\n\t\t\t\tINFOPLIST');
    expect(() => iosVersion(text, () => '<plist><dict></dict></plist>')).toThrow(/sets no GENERATE_INFOPLIST_FILE in the project file/);
  });
  it('refuses a project without an Info.plist path that does not generate one, and a preprocessed plist', () => {
    expect(() => iosVersion(pbx({ Debug: 'MARKETING_VERSION = 1.0;\nCURRENT_PROJECT_VERSION = 1;' }), none)).toThrow(/no INFOPLIST_FILE, and GENERATE_INFOPLIST_FILE is not YES/);
    expect(() => iosVersion(pbx({ Debug: `${TEMPLATE}\nINFOPLIST_PREPROCESS = YES;` }), placeholders)).toThrow(/INFOPLIST_PREPROCESS is on/);
  });
  it('refuses a plist value with a bare $', () => {
    expect(() => iosVersion(pbx({ Debug: TEMPLATE }), () => PLIST('$MARKETING_VERSION', '1'))).toThrow(/not a literal/);
  });
  it('refuses an Info.plist that the target names but that is not there', () => {
    expect(() => iosVersion(pbx({ Debug: TEMPLATE }), none)).toThrow(/App\/Info.plist \(INFOPLIST_FILE\) not found/);
  });
  it('needs --target when there are several application targets', () => {
    const second = '\t\tAAAA0009 /* Other */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tbuildConfigurationList = CCCC0001;\n\t\t\tname = Other;\n\t\t\tproductType = "com.apple.product-type.application";\n\t\t};\n';
    const text = pbx({ Debug: TEMPLATE }, {}, second);
    expect(() => iosVersion(text, placeholders)).toThrow(/several application targets \(App, Other\)/);
    expect(iosVersion(text, placeholders, { target: 'Other' })).toEqual({ version: '1.4', build: '12' });
    expect(() => iosVersion(text, placeholders, { target: 'Nope' })).toThrow(/no application target "Nope"/);
  });
});

describe('format and the command line', () => {
  it('prints shell, args and json, quoting what a shell would split', () => {
    const v = { version: "1.0 beta's", build: '4' };
    expect(format(v)).toBe(`export BUGSEE_APP_VERSION='1.0 beta'\\''s'\nexport BUGSEE_APP_BUILD='4'`);
    expect(format(v, 'args')).toBe(`--version '1.0 beta'\\''s' --build '4'`);
    expect(JSON.parse(format(v, 'json'))).toEqual(v);
    expect(() => format({ version: 'a\nb', build: '1' })).toThrow(/control character/);
    expect(() => format(v, 'xml')).toThrow(/--format/);
  });
  it('the args output becomes separate, unquoted arguments through eval', () => {
    const out = execFileSync('sh', ['-c', `native="$(node ${SCRIPT} android --format args --root "$1")"; eval "printf '%s|' $native"`, 'sh', project({ 'android/app/build.gradle': gradle("        versionCode 30\n        versionName \"1.0 beta\"") })], { encoding: 'utf8' });
    expect(out).toBe('--version|1.0 beta|--build|30|');
  });
  it('runs through a symlinked path (the guard compares real paths)', () => {
    const root = project({ 'android/app/build.gradle': gradle('        versionCode 5\n        versionName "1.5"') });
    const link = join(project({}), 'link');
    symlinkSync(join(SCRIPT, '..'), link);
    expect(execFileSync('node', [join(link, 'native-version.mjs'), 'android', '--format', 'json', '--root', root], { encoding: 'utf8' }).trim()).toBe('{"version":"1.5","build":"5"}');
  });
  it('eval of the shell output sets the two variables', () => {
    const root = project({ 'android/app/build.gradle': gradle("        versionCode 30\n        versionName \"1.0 beta's\"") });
    const out = execFileSync('sh', ['-c', `v="$(node ${SCRIPT} android --root ${root})" && eval "$v" && printf '%s|%s' "$BUGSEE_APP_VERSION" "$BUGSEE_APP_BUILD"`], { encoding: 'utf8' });
    expect(out).toBe("1.0 beta's|30");
  });
  it('a failing helper stops a set -e script when assigned before eval (the documented form)', () => {
    const root = project({ 'android/app/build.gradle': gradle('        versionCode rootProject.ext.code\n        versionName "1.0"') });
    let status = 0;
    try {
      execFileSync('sh', ['-c', `set -e; v="$(node ${SCRIPT} android --root ${root})"; eval "$v"; echo continued`], { stdio: 'pipe' });
    } catch (e) {
      status = (e as { status: number }).status;
    }
    expect(status).not.toBe(0);
  });
  it('reads the files under a root, and exits 1 with a message when it cannot', () => {
    const root = project({ 'android/app/build.gradle.kts': 'defaultConfig { versionCode = 2\n versionName = "0.3" }', 'ios/App/App.xcodeproj/project.pbxproj': pbx({ Debug: TEMPLATE }), 'ios/App/App/Info.plist': PLIST('$(MARKETING_VERSION)', '$(CURRENT_PROJECT_VERSION)') });
    expect(readNativeVersion('android', root)).toEqual({ version: '0.3', build: '2' });
    expect(readNativeVersion('ios', root)).toEqual({ version: '1.4', build: '12' });
    expect(() => readNativeVersion('android', project({}))).toThrow(/no build.gradle/);
    expect(() => readNativeVersion('ios', project({}))).toThrow(/expected one .xcodeproj/);
    let status = 0;
    let stderr = '';
    try {
      execFileSync('node', [SCRIPT, 'android', '--root', project({})], { stdio: 'pipe' });
    } catch (e) {
      status = (e as { status: number }).status;
      stderr = String((e as { stderr: Buffer }).stderr);
    }
    expect(status).toBe(1);
    expect(stderr).toMatch(/^native-version: .*BUGSEE_APP_VERSION/);
  });
});
