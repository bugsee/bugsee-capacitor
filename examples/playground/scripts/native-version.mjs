#!/usr/bin/env node
// The version and build number the installed native app reports, read from the Capacitor native projects, so a JavaScript source-map
// upload can carry the same two values (see docs/source-maps.md). One file, no dependencies: copy it into your own project.
//
//   node native-version.mjs android|ios [--root <dir with android/ and ios/>] [--target <Xcode target>] [--configuration <Debug|Release>]
//                           [--format shell|args|json]
//
//   shell (default)  export BUGSEE_APP_VERSION='1.2.3' and export BUGSEE_APP_BUILD='45' lines:   native="$(node native-version.mjs android)" && eval "$native"
//   args             --version '1.2.3' --build '45', for `bugsee-cli debug-files upload`
//   json             {"version":"1.2.3","build":"45"}
//
// Android: versionName / versionCode of android/app/build.gradle (or build.gradle.kts), as literals.
// iOS: the application target of ios/App/App.xcodeproj: Info.plist CFBundleShortVersionString / CFBundleVersion when the plist holds a literal,
// otherwise the MARKETING_VERSION / CURRENT_PROJECT_VERSION build settings (the ones the plist refers to, or the ones the target uses when the plist
// is generated), taken from the target and, when it has none, from the project.
// It never guesses: a value it cannot read as a literal, or one that differs between configurations, is an error that says what to set by hand.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fail = (message) => {
  throw new Error(message);
};
const HAND = 'Set BUGSEE_APP_VERSION and BUGSEE_APP_BUILD by hand.';

const KEYWORDS = new Set(['abstract', 'as', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'def', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'in', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'non', 'package', 'permits', 'private', 'protected', 'public', 'record', 'return', 'sealed', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'throw', 'threadsafe', 'throws', 'trait', 'transient', 'try', 'var', 'void', 'volatile', 'while', 'yield']);

/**
 * Gradle source without comments, read in one pass so that a comment marker inside a string or inside the other kind of comment is not misread.
 * A slashy (`/.../`) or dollar-slashy (`$/.../$`) string is not read: a `/` in code that could open one (anything but a division with a value before it
 * on the same line (a name that is not a keyword, a number, `)`, `]` or a string) and whitespace after it when some is before it, or a comment) is refused, since a `/*` or `//` inside such a string would otherwise be taken for a comment.
 */
function stripGradleComments(text, where, kotlin) {
  const refuse = () => fail(`${where}: a slashy or dollar-slashy string (or a "/" that could open one), which this helper does not read. ${HAND}`);
  let out = '';
  // The last TAIL characters of the current line of `out`, kept as `out` grows so that a `/` never reads back through the whole output (linear time).
  const TAIL = 80;
  let tail = '';
  const emit = (str) => {
    out += str;
    tail = str.includes('\n') ? str.slice(str.lastIndexOf('\n') + 1) : tail + str;
    if (tail.length > TAIL) tail = tail.slice(-TAIL);
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      // Only a plain `${name}` or a dotted `${a.b.c}` is read in a double-quoted string: any other interpolation is code (a closure, a slashy string, a quote) that this scan cannot follow.
      if (c === '"') for (const m of text.slice(i, j).matchAll(/\\.|\$\{(?!\s*[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*\})/g)) if (m[0][0] === '$') fail(`${where}: a string with an interpolation other than a plain name, which this helper does not read. ${HAND}`);
      emit(text.slice(i, j + 1));
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      // Groovy reads a `/*` with no `*/` after it as a division and a star, not as a comment.
      if (end < 0) fail(`${where}: a "/*" with no closing "*/", which this helper does not read. ${HAND}`);
      // Kotlin block comments nest, Groovy ones do not, and the scan does not count depth: a `/*` inside a block comment of a Kotlin script (also one that shares its `*` with the closing `*/`, as in `/* a /*/`) is refused.
      if (kotlin && text.slice(i + 2, end + 1).includes('/*')) fail(`${where}: a "/*" inside a block comment, and Kotlin block comments nest, which this helper does not read. ${HAND}`);
      const multiLine = text.slice(i, end).includes('\n');
      i = end + 2;
      // A comment that spans lines clears the look-back: a `/` whose only operand came before such a comment is refused (Groovy reads a division there, but nothing is gained by trusting that).
      emit(' ');
      if (multiLine) tail = '';
    } else if (c === '/' || (c === '$' && text[i + 1] === '/')) {
      // Division reads `a / b` (or `a/b`): an operand before it, and whitespace after it when whitespace is before it.
      // Only the current line is looked at (an operand on an earlier line does not count), which also keeps the scan linear in the size of the file (see `emit`).
      const before = tail.trimEnd();
      const gap = tail.slice(before.length);
      // A keyword before it (`return /a/`, `x in/a/`) is not an operand: Groovy reads a slashy string there. Nor is one on an earlier line: a new statement starts.
      // The whole run of word characters counts: `1Lin` is the number `1L` and the keyword `in`, so a run that starts with a digit must be one plain number literal.
      const run = /\w*$/.exec(before)[0];
      // A run that reaches the start of a full tail may have started (and be a keyword) before it, so it cannot be checked: refused.
      if (run.length === before.length && tail.length >= TAIL) refuse();
      const value = /^\d/.test(run) ? /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:[eE]\d+)?)[lLiIgGdDfF]?$/.test(run) : !KEYWORDS.has(run);
      const operand = /[\w)\]"']$/.test(before) && (/[)\]"']$/.test(before) || value) && before !== '';
      if (c === '$' || !operand || (gap !== '' && !/\s/.test(text[i + 1] ?? ' '))) refuse();
      emit(c);
      i++;
    } else {
      emit(c);
      i++;
    }
  }
  return out;
}

/** `text` with the inside of every string replaced by spaces (same length), so a key scan does not match a word that only appears in a string. */
function maskStrings(text) {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      const end = Math.min(j + 1, text.length);
      out += c + ' '.repeat(Math.max(0, end - i - 2)) + (text[j] === c ? c : ' ');
      i = end;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** True when a quote opens a string that does not end on its line (a fallback: triple-quoted and slashy strings are refused before this check runs). */
function hasUnclosedQuote(text) {
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      if (text[j] !== c) return true;
      i = j + 1;
    } else i++;
  }
  return false;
}

const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '\\': '\\', '"': '"', "'": "'", $: '$' };
/** The value of the body of a quoted Groovy or Kotlin string (`\"`, `\\`, `\$` and the usual control escapes; `\u` is refused: not read, to keep the string scan simple); undefined for any other escape. */
function decodeEscapes(body) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') {
      out += body[i];
      continue;
    }
    const n = body[++i];
    if (n !== undefined && Object.hasOwn(ESCAPES, n)) out += ESCAPES[n];
    else return undefined;
  }
  return out;
}

/** The name of the innermost block that holds `index` (`defaultConfig`, `free`, ...), or '' at the top level. */
function enclosingBlock(text, index) {
  const stack = [];
  let start = 0;
  for (let i = 0; i < index; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      i++;
      while (i < index && text[i] !== c && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
    } else if (c === '{') {
      stack.push(/([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*$/.exec(text.slice(start, i))?.[1] ?? '');
      start = i + 1;
    } else if (c === '}') {
      stack.pop();
      start = i + 1;
    } else if (c === '\n' || c === ';') start = i + 1;
  }
  return stack[stack.length - 1] ?? '';
}

function distinct(values, what, where) {
  const set = [...new Set(values)];
  if (set.length === 0) fail(`${where}: no ${what} found. ${HAND}`);
  if (set.length > 1) fail(`${where}: ${what} differs (${set.map((v) => JSON.stringify(v)).join(', ')}), so the installed app depends on the variant. ${HAND}`);
  return set[0];
}

/** `{ version, build }` from the text of an app module's build.gradle or build.gradle.kts. */
export function androidVersion(gradleText, where = 'build.gradle', { kotlin = where.endsWith('.kts') } = {}) {
  // Groovy ends a line at a lone carriage return too, while this scan counts only \n: a comment or a slashy string could end or begin there unseen.
  if (/\r(?!\n)/.test(gradleText)) fail(`${where}: a carriage return that is not part of a line break, which this helper does not read. ${HAND}`);
  const text = stripGradleComments(gradleText, where, kotlin);
  // Triple-quoted strings are not read (a slashy one is refused earlier, in the comment stripper): a quote that is not closed on its line could hide a real assignment from the key scan.
  if (/"""|'''/.test(text)) fail(`${where}: a triple-quoted string, which this helper does not read. ${HAND}`);
  if (hasUnclosedQuote(text)) fail(`${where}: a string that is not closed on its line, which this helper does not read. ${HAND}`);
  const code = maskStrings(text);
  // A unicode escape could stand for a quote or a backslash; the string scan does not read it, so it refuses (conservative).
  if (/\\u[0-9a-fA-F]{4}/.test(text)) fail(`${where}: a unicode escape, which this helper does not read. ${HAND}`);
  // A quote inside an interpolation on a line with a version key makes the line scan pair the wrong quotes.
  for (const l of text.split('\n')) if (/\bversion(?:Name|Code)\b/.test(l) && /\$\{[^}\n]*["']/.test(l)) fail(`${where}: a quote inside a \${...} interpolation on a line that names versionName or versionCode, which this helper does not read. ${HAND}`);
  // A version key that the masking hid must sit in a buildConfigField or resValue argument list (and not in a `${...}`, which is code): anything else
  // (a `${versionName = ...}` interpolation; a slashy string is refused earlier, but this stays as a second line of defence) could hide a real assignment.
  for (const k of text.matchAll(/\b(?:versionName|versionCode|setVersionName|setVersionCode)\w*/g)) {
    if (code.startsWith(k[0], k.index)) continue;
    const prefix = text.slice(text.lastIndexOf('\n', k.index) + 1, k.index);
    const lineStart = text.lastIndexOf('\n', k.index) + 1;
    const line = text.slice(lineStart, text.indexOf('\n', k.index) < 0 ? text.length : text.indexOf('\n', k.index));
    const maskedLine = code.slice(lineStart, lineStart + line.length);
    // `${versionName}` and `${defaultConfig.versionName}` only read the value (the key is the end of a dotted name and `}` follows): that interpolation form is
    // allowed, also several on one line; any other `${` before the key is code that could assign it.
    const readForm = /\$\{\s*(?:[A-Za-z_]\w*\.)*$/;
    const read = readForm.test(prefix) && /^\s*\}/.test(text.slice(k.index + k[0].length));
    const others = (read ? prefix.replace(readForm, '') : prefix).replace(/\$\{\s*(?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*\s*\}/g, '');
    // Either a read-only interpolation (it cannot assign, whatever surrounds it), or the key is in a buildConfigField or
    // resValue call whose arguments are nothing but string literals (no `+`, no method call, no backticked name next to it), on a raw line with no `;` and no `/`,
    // so that no second statement and no slashy string can open or close on it (a slashy string is refused earlier; this stays as a second line of defence).
    const call = /^\s*(?:buildConfigField|resValue)\s*\(?\s*(?:"\s*"|'\s*')(?:\s*,\s*(?:"\s*"|'\s*'))*\s*\)?\s*$/.test(maskedLine);
    if (others.includes('${') || !(read || (call && !/[;/]/.test(line)))) fail(`${where}: ${k[0]} appears inside a string, and not in the plain string arguments of a buildConfigField or resValue call alone on its line, nor in a read-only \${...}, which this helper does not read. ${HAND}`);
  }
  // Keys are looked for outside strings: `buildConfigField "String", "versionName", ...` is not an assignment.
  // An override replaces the value of one output (the ABI split pattern), so the installed code is not the one in defaultConfig.
  if (/\bversion(?:Code|Name)Override\b/.test(code)) fail(`${where}: versionCodeOverride or versionNameOverride is set, so the installed version depends on the variant. ${HAND}`);
  // The setter form can assign a value anywhere (`release { setVersionName("9.9") }`), and the key scan below does not see it.
  if (/\bset(?:VersionCode|VersionName)\b/.test(code)) fail(`${where}: setVersionCode or setVersionName is called, so the installed version may depend on the variant. ${HAND}`);
  // A suffix is appended to the version of a build type or flavor, so the installed version is not the one in defaultConfig.
  if (/\bversionNameSuffix\b/.test(code)) fail(`${where}: versionNameSuffix is set, so the installed version depends on the variant. ${HAND}`);
  const read = (key, literal, what) => {
    // Every assignment of the key: `versionName "1.0"`, `versionName = "1.0"`, `versionCode 7`, `versionCode = 7`.
    const value = /\s*(?:=|\()?\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s;)}]*)(?=([^\n]*))/y;
    const all = [];
    for (const k of code.matchAll(new RegExp(`\\b${key}\\b`, 'g'))) {
      value.lastIndex = k.index + key.length;
      const m = value.exec(text);
      if (m) all.push({ 0: m[0], 1: m[1], 2: m[2], index: k.index });
    }
    // Whatever follows the value on its line must be a separator, a closing brace or nothing: `versionCode 3 + 1` is an expression, not 3.
    const found = all.filter((m) => m[1].trim() !== '');
    // Only defaultConfig is read: a value in a product flavor or build type applies to some variants, and a flavor without one inherits the default.
    for (const m of found) {
      const block = enclosingBlock(text, m.index);
      if (block !== 'defaultConfig') fail(`${where}: ${what} is set in ${block === '' ? 'the top level' : `"${block}"`}, not in defaultConfig, so the installed value may depend on the variant. ${HAND}`);
    }
    const values = found.map((m) => (/^\s*(?:$|[;)}])/.test(m[2]) ? m[1].trim() : `${m[1]}${m[2]}`.trim()));
    if (values.length === 0) fail(`${where}: no ${what} found. ${HAND}`);
    const parsed = values.map((v) => {
      const lit = literal(v);
      if (lit === undefined) fail(`${where}: ${what} is not a literal (${JSON.stringify(v)}), so it cannot be read without running Gradle. ${HAND}`);
      return lit;
    });
    return distinct(parsed, what, where);
  };
  // A quoted string: `$` starts an interpolation in a double-quoted one unless escaped, and an escape the helper does not know is refused.
  const quoted = (v) => {
    const m = /^"((?:[^"\\$]|\\.)*)"$/.exec(v) ?? /^'((?:[^'\\]|\\.)*)'$/.exec(v);
    return m === null ? undefined : decodeEscapes(m[1]);
  };
  const integer = (v) => (/^(?:0|[1-9]\d*)$/.test(v) ? v : undefined);
  return { version: read('versionName', quoted, 'versionName'), build: read('versionCode', integer, 'versionCode') };
}

// ---- iOS ---------------------------------------------------------------------------------------------------------------------------

/** The text between the braces that open at `from` (the index of a `{`), braces inside quoted strings ignored. */
function braceBlock(text, from) {
  let depth = 0;
  let quote = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === '"') quote = false;
    } else if (c === '"') quote = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(from + 1, i);
  }
  return fail('project.pbxproj: unbalanced braces');
}

/** Every object of a pbxproj as `{ id, body }`, by isa. */
function pbxObjects(text, isa) {
  const out = [];
  const head = /^\t\t([0-9A-Za-z]+)(?: \/\*[^*]*\*\/)? = \{/gm;
  for (let m = head.exec(text); m !== null; m = head.exec(text)) {
    const body = braceBlock(text, m.index + m[0].length - 1);
    if (new RegExp(`\\bisa = ${isa};`).test(body)) out.push({ id: m[1], body });
  }
  return out;
}

const xmlUnescape = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const unquote = (v) => (v.startsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v);
const field = (body, name) => {
  const m = new RegExp(`(?:^|[\\n\\t; ])${name} = ("(?:[^"\\\\]|\\\\.)*"|[^;\\s]+)(?: /\\*[^*]*\\*/)?;`).exec(body);
  return m ? unquote(m[1]) : undefined;
};

function buildSettings(body) {
  const at = body.indexOf('buildSettings = {');
  if (at < 0) return {};
  const block = braceBlock(body, at + 'buildSettings = '.length);
  const out = {};
  for (const m of block.matchAll(/^\s*(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*)) = ("(?:[^"\\]|\\.)*"|[^;]*?);$/gm)) out[m[1] ?? m[2]] = unquote(m[3].trim());
  return out;
}

/** Named build configurations of a configuration list: `{ name -> settings }`. */
function configurations(text, listId) {
  const list = pbxObjects(text, 'XCConfigurationList').find((o) => o.id === listId);
  if (!list) fail(`project.pbxproj: configuration list ${listId} not found`);
  const ids = [...(/buildConfigurations = \(([\s\S]*?)\);/.exec(list.body)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([0-9A-Za-z]{8,})/g)].map((m) => m[1]);
  const all = pbxObjects(text, 'XCBuildConfiguration');
  const out = {};
  for (const id of ids) {
    const c = all.find((o) => o.id === id);
    if (c) out[field(c.body, 'name') ?? id] = { settings: buildSettings(c.body), base: /baseConfigurationReference =/.test(c.body) };
  }
  return out;
}

/** Resolve `$(NAME)` / `${NAME}` (the plain forms only) against `settings`; anything else is an error. */
function resolveSetting(value, settings, what, where, check = () => {}) {
  let out = value;
  for (let i = 0; i < 5 && /\$[({]/.test(out); i++) {
    out = out.replace(/\$[({]([A-Za-z_][A-Za-z0-9_]*)[)}]/g, (all, name) => {
      check(name);
      const v = settings[name];
      if (v === undefined) fail(`${where}: ${what} refers to ${all}, which is not a literal build setting in the project file (an .xcconfig is not read). ${HAND}`);
      return v;
    });
  }
  if (/\$/.test(out)) fail(`${where}: ${what} is not a literal (${JSON.stringify(value)}). ${HAND}`);
  return out;
}

/** `{ version, build }` of the application target of a pbxproj; `readPlist(relativePath)` returns the text of an Info.plist or undefined. */
export function iosVersion(pbxText, readPlist, { target, configuration } = {}) {
  const where = 'project.pbxproj';
  const apps = pbxObjects(pbxText, 'PBXNativeTarget').filter((t) => field(t.body, 'productType') === 'com.apple.product-type.application');
  const named = target === undefined ? apps : apps.filter((t) => field(t.body, 'name') === target);
  if (named.length === 0) fail(`${where}: ${target === undefined ? 'no application target' : `no application target "${target}"`} found. ${HAND}`);
  if (named.length > 1) fail(`${where}: several application targets (${named.map((t) => field(t.body, 'name')).join(', ')}): pass --target. ${HAND}`);
  const t = named[0];
  const targetName = field(t.body, 'name') ?? 'the application target';
  const project = pbxObjects(pbxText, 'PBXProject')[0];
  const own = configurations(pbxText, field(t.body, 'buildConfigurationList'));
  const inherited = project ? configurations(pbxText, field(project.body, 'buildConfigurationList')) : {};
  // An SDK- or architecture-conditional setting (`"MARKETING_VERSION[sdk=iphoneos*]" = 2.0;`) is stored under its own key and would be missed.
  for (const config of [...Object.values(own), ...Object.values(inherited)]) {
    const conditional = Object.keys(config.settings).find((k) => /^(?:MARKETING_VERSION|CURRENT_PROJECT_VERSION|INFOPLIST_FILE|GENERATE_INFOPLIST_FILE)\[/.test(k));
    if (conditional !== undefined) fail(`${where}: ${conditional} is a conditional setting, so the installed value depends on the SDK. ${HAND}`);
  }
  const names = Object.keys(own).filter((n) => configuration === undefined || n === configuration);
  if (names.length === 0) fail(`${where}: no configuration${configuration === undefined ? '' : ` "${configuration}"`} on ${targetName}. ${HAND}`);

  const versions = [];
  const builds = [];
  for (const name of names) {
    const where2 = `${where} (${targetName}, ${name})`;
    const settings = { ...(inherited[name]?.settings ?? {}), ...own[name].settings };
    // With preprocessing on, the plist is run through the C preprocessor and a bare name in it may be a macro.
    if (/^(?:YES|TRUE|1)$/i.test(settings.INFOPLIST_PREPROCESS ?? '')) fail(`${where2}: INFOPLIST_PREPROCESS is on, so the plist values are not literals. ${HAND}`);
    if (own[name].base && own[name].settings.INFOPLIST_FILE === undefined && own[name].settings.GENERATE_INFOPLIST_FILE === undefined) fail(`${where2}: the target uses an .xcconfig, which is not read, and sets neither INFOPLIST_FILE nor GENERATE_INFOPLIST_FILE in the project file. ${HAND}`);
    // The target's .xcconfig outranks the project's settings: an INFOPLIST_FILE that only the project sets could be overridden there.
    if (own[name].base && own[name].settings.INFOPLIST_FILE === undefined && settings.INFOPLIST_FILE !== undefined) fail(`${where2}: the target uses an .xcconfig, which is not read, and sets INFOPLIST_FILE only in the project settings. ${HAND}`);
    const plistPath = settings.INFOPLIST_FILE === undefined ? undefined : resolveSetting(settings.INFOPLIST_FILE, { ...settings, SRCROOT: '.', PROJECT_DIR: '.' }, 'INFOPLIST_FILE', where2).replace(/^\.\//, '');
    const plist = plistPath === undefined ? undefined : readPlist(plistPath)?.replace(/<!--[\s\S]*?-->/g, '');
    if (plistPath !== undefined && plist === undefined) fail(`${where2}: ${plistPath} (INFOPLIST_FILE) not found. ${HAND}`);
    const pick = (plistKey, settingKey, what) => {
      const fromPlist = plist === undefined ? undefined : new RegExp(`<key>${plistKey}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1]?.trim();
      const raw = fromPlist ?? (settings.GENERATE_INFOPLIST_FILE === 'YES' ? `$(${settingKey})` : undefined);
      if (raw === undefined) {
        // An Info.plist without the key, or no Info.plist and none generated (its path may come from an .xcconfig): there is nothing to read.
        fail(`${where2}: ${plistPath === undefined ? 'no INFOPLIST_FILE, and GENERATE_INFOPLIST_FILE is not YES' : `${plistPath} has no ${plistKey}`}. ${HAND}`);
      }
      // The target's .xcconfig outranks the project's settings and is not read: a setting that would come from the project (directly or through another
      // setting) could be overridden there.
      const check = (ref) => {
        if (own[name].base && own[name].settings[ref] === undefined) fail(`${where2}: the target uses an .xcconfig, which is not read, and sets no ${ref} in the project file. ${HAND}`);
      };
      const value = resolveSetting(fromPlist === undefined ? raw : xmlUnescape(raw), settings, `${what} (${plistKey})`, where2, check);
      if (value === '') fail(`${where2}: ${what} is empty. ${HAND}`);
      // A generated value applies only to a key the plist lacks, and an .xcconfig that is not read could change which plist that is, or whether one is generated.
      if (fromPlist === undefined) {
        const own_ = own[name];
        // The target's .xcconfig could set INFOPLIST_FILE, whose literal for this key would win over the generated one.
        if (own_.base && own_.settings.INFOPLIST_FILE === undefined) fail(`${where2}: the target uses an .xcconfig, which is not read, and sets no INFOPLIST_FILE in the project file; the .xcconfig may name an Info.plist whose ${plistKey} wins over the generated one. ${HAND}`);
        // The target's .xcconfig could set GENERATE_INFOPLIST_FILE = NO, so that nothing generates this key.
        if (own_.base && own_.settings.GENERATE_INFOPLIST_FILE === undefined) fail(`${where2}: the target uses an .xcconfig, which is not read, and sets no GENERATE_INFOPLIST_FILE in the project file; the .xcconfig may turn the generation off. ${HAND}`);
        // The project's .xcconfig could set INFOPLIST_FILE when neither the target nor the project does.
        if (inherited[name]?.base && settings.INFOPLIST_FILE === undefined) fail(`${where2}: the project uses an .xcconfig, which is not read, and no INFOPLIST_FILE is set in the project file; the .xcconfig may name an Info.plist whose ${plistKey} wins over the generated one. ${HAND}`);
      }
      return value;
    };
    versions.push(pick('CFBundleShortVersionString', 'MARKETING_VERSION', 'the version'));
    builds.push(pick('CFBundleVersion', 'CURRENT_PROJECT_VERSION', 'the build'));
  }
  return { version: distinct(versions, 'version', `${where} (${targetName})`), build: distinct(builds, 'build', `${where} (${targetName})`) };
}

// ---- Files and command line ---------------------------------------------------------------------------------------------------------

/** Read the native projects under `root` (the folder holding `android/` and `ios/`). */
export function readNativeVersion(platform, root, options = {}) {
  if (platform === 'android') {
    const file = ['build.gradle', 'build.gradle.kts'].map((n) => join(root, 'android/app', n)).find((p) => existsSync(p));
    if (file === undefined) fail(`${join(root, 'android/app')}: no build.gradle or build.gradle.kts. Run "npx cap add android" first, or ${HAND}`);
    return androidVersion(readFileSync(file, 'utf8'), file);
  }
  if (platform === 'ios') {
    const dir = join(root, 'ios/App');
    const projects = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.xcodeproj')) : [];
    if (projects.length !== 1) fail(`${dir}: expected one .xcodeproj, found ${projects.length}. Run "npx cap add ios" first, or ${HAND}`);
    const base = join(dir, projects[0]);
    const readPlist = (rel) => {
      const p = join(dir, rel);
      return existsSync(p) ? readFileSync(p, 'utf8') : undefined;
    };
    const pbx = join(base, 'project.pbxproj');
    if (!existsSync(pbx)) fail(`${pbx} not found. ${HAND}`);
    return iosVersion(readFileSync(pbx, 'utf8'), readPlist, options);
  }
  return fail('the platform must be android or ios');
}

const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The text printed for `format`. A value with a control character cannot be quoted safely and is refused. */
export function format({ version, build }, kind = 'shell') {
  for (const v of [version, build]) if (/[\u0000-\u001f\u007f]/.test(v)) fail('a value holds a control character');
  if (kind === 'json') return JSON.stringify({ version, build });
  if (kind === 'args') return `--version ${q(version)} --build ${q(build)}`;
  if (kind === 'shell') return `export BUGSEE_APP_VERSION=${q(version)}\nexport BUGSEE_APP_BUILD=${q(build)}`;
  return fail('--format must be shell, args or json');
}

function main(argv) {
  const [platform, ...rest] = argv;
  const opts = { root: process.cwd(), format: 'shell' };
  const flags = { '--root': 'root', '--target': 'target', '--configuration': 'configuration', '--format': 'format' };
  for (let i = 0; i < rest.length; i += 2) {
    const key = flags[rest[i]];
    if (key === undefined || rest[i + 1] === undefined) fail(`unknown or incomplete option ${rest[i]}`);
    opts[key] = rest[i + 1];
  }
  const { root, format: kind, ...options } = opts;
  process.stdout.write(`${format(readNativeVersion(platform, resolve(root), options), kind)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`native-version: ${e.message}\n`);
    process.exit(1);
  }
}
