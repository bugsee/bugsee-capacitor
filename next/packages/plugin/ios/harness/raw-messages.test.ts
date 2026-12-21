// Raw-message scanner for the iOS plugin, run over the sources AS PUBLISHED (ios/Sources/**).
// Nothing from a native error (localizedDescription, an NSError printed with %@, String(describing:
// error)) or a user value may reach a reject or a log. Rejects carry `failure.code`; the only
// log call exists at all: the plugin writes no log lines.
// Known gaps (listed): this is a line/regex scanner, not a Swift parser. It cannot
// prove a StaticString is not itself built from a secret (it is a literal at every call site, and
// the call sites are checked), and it scans comments-stripped code only. The podspec's Ruby is not
// scanned here (it prints nothing but fixed text; see its header).
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const sourcesDir = resolve(__dirname, '../Sources');

interface Source { path: string; text: string }
interface Violation { path: string; line: number; rule: string; text: string }

function stripComments(text: string): string {
  // Block comments keep their newlines so line numbers survive; // comments are cut (naive about
  // `//` inside string literals, which is fine for this code base: URLs are not used in sources).
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n');
}

const PLUGIN_FILE = 'BugseeWrapperBridge.swift';

const lineRules: { rule: string; re: RegExp; skipIn?: string[] }[] = [
  { rule: 'error text accessor', re: /\b(localizedDescription|localizedFailureReason|localizedRecoverySuggestion|debugDescription)\b/ },
  { rule: 'String(describing:/reflecting:)', re: /\bString\s*\(\s*(describing|reflecting)\s*:/ },
  { rule: '.description of a value', re: /\.description\b/ },
  { rule: 'NSError in the plugin', re: /\bNSError\b/ },
  { rule: 'exception reason/userInfo', re: /\.(reason|userInfo)\b/ },
  { rule: 'interpolating an error-like value', re: /\\\(\s*(error|err|e|exception|ex|nserror)\b/i },
  { rule: 'format string', re: /%@|%s\b|String\s*\(\s*format\s*:/ },
  { rule: 'logging call', re: /(?<![.\w])(NSLog|print|debugPrint|dump|os_log|fputs|fprintf|printf|syslog)\s*\(|\bLogger\s*\(|\bOSLog\b/ },
  { rule: 'promise completion captures self weakly (a call must always settle)', re: /\{\s*\[weak self\]\s+r\s+in/ },
  { rule: 'reject with anything but the failure code', re: /\.reject\s*\((?!\s*failure\.code\s*,\s*failure\.code\s*\))/ },
];

export function scan(files: Source[]): Violation[] {
  const out: Violation[] = [];
  for (const f of files) {
    const name = f.path.split('/').pop() as string;
    const code = stripComments(f.text);
    const lines = code.split('\n');
    lines.forEach((text, i) => {
      for (const r of lineRules) {
        if (r.skipIn?.includes(name)) continue;
        if (r.re.test(text)) out.push({ path: f.path, line: i + 1, rule: r.rule, text: text.trim() });
      }
    });
    // catch blocks that bind or read `error`
    for (const m of code.matchAll(/\bcatch\b[^{]*\{[^}]*\berror\b/g)) {
      out.push({ path: f.path, line: code.slice(0, m.index).split('\n').length, rule: 'catch reads the error', text: m[0].slice(0, 60) });
    }
    for (const m of code.matchAll(/\bcatch\s+(let|var)\s+\w+/g)) {
      out.push({ path: f.path, line: code.slice(0, m.index).split('\n').length, rule: 'catch binds the error', text: m[0] });
    }
    // cap sync takes the first class-name marker of every file as a plugin class: one file only
    if (name !== PLUGIN_FILE && /@objc\s*\(/.test(code)) {
      out.push({ path: f.path, line: 1, rule: 'objc class-name marker outside the plugin file', text: '' });
    }
  }
  return out;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (e.endsWith('.swift')) out.push(p);
  }
  return out;
}

// GeneratedOptions.swift is a data table of option-key literals (one name contains `.description-`, which survives the prefix stripping); it has no error handling,
// and this line-based scan would read that literal as a `.description` accessor.
const DATA_ONLY = new Set(['BugseePlugin/GeneratedOptions.swift']);

function published(): Source[] {
  return walk(sourcesDir).filter((p) => !DATA_ONLY.has(relative(sourcesDir, p))).map((p) => ({ path: relative(sourcesDir, p), text: readFileSync(p, 'utf8') }));
}

describe('iOS raw-message scanner', () => {
  it('finds the published sources it is supposed to scan', () => {
    const names = published().map((f) => f.path.split('/').pop());
    for (const n of [PLUGIN_FILE, 'BridgeCore.swift', 'WrapperAdapter.swift', 'SecureRectangles.swift', 'DataRequestBroker.swift']) {
      expect(names).toContain(n);
    }
  });

  it('the shipped sources are clean', () => {
    expect(scan(published())).toEqual([]);
  });

  describe('every rule fires on a hostile fixture', () => {
    const fx = (text: string, name = 'X.swift'): Violation[] => scan([{ path: name, text }]);
    const cases: [string, string][] = [
      ['error text accessor', 'call.reject(error.localizedDescription)'],
      ['String(describing:/reflecting:)', 'let s = String(describing: error)'],
      ['.description of a value', 'let s = value.description'],
      ['NSError in the plugin', 'let e = x as NSError'],
      ['exception reason/userInfo', 'let r = exception.reason'],
      ['interpolating an error-like value', 'let s = "failed \\(error)"'],
      ['format string', 'let s = String(format: "%@", v)'],
      ['logging call', 'NSLog("hello")'],
      ['logging call', 'print(token)'],
      ['reject with anything but the failure code', 'call.reject("bad: \\(v)")'],
      ['promise completion captures self weakly (a call must always settle)', 'core.stop { [weak self] r in self?.finish(call, r) }'],
      ['catch reads the error', 'do { try f() } catch { log(error) }'],
      ['catch binds the error', 'do { try f() } catch let e { }'],
    ];
    for (const [rule, text] of cases) {
      it(`${rule}: ${text}`, () => expect(fx(text).map((v) => v.rule)).toContain(rule));
    }
    it('objc class-name marker outside the plugin file', () => {
      expect(fx('@objc(Other) class Other {}').map((v) => v.rule)).toContain('objc class-name marker outside the plugin file');
      expect(fx('@objc(Other) class Other {}', PLUGIN_FILE)).toEqual([]);
    });
    it('comments are not code', () => {
      expect(fx('// call.reject(error.localizedDescription)\n/* print(x) */')).toEqual([]);
    });
    it('the accepted forms pass', () => {
      expect(fx('call.reject(failure.code, failure.code)')).toEqual([]);
    });
  });

  it('mutation: the real sources fail once a leak is injected', () => {
    const real = published();
    const core = real.find((f) => f.path.endsWith('BridgeCore.swift')) as Source;
    const mutated = real.map((f) => (f === core ? { ...f, text: f.text + '\nfunc leak(_ e: Error) { NSLog("%@", e.localizedDescription) }\n' } : f));
    const v = scan(mutated);
    expect(v.length).toBeGreaterThan(0);
    expect(v.every((x) => x.path.endsWith('BridgeCore.swift'))).toBe(true);
    // and the plugin's reject path: changing it to any message form fails too
    const plugin = real.find((f) => f.path.endsWith(PLUGIN_FILE)) as Source;
    const rejected = real.map((f) => (f === plugin ? { ...f, text: f.text.replace('call.reject(failure.code, failure.code)', 'call.reject("x")') } : f));
    expect(scan(rejected).map((x) => x.rule)).toContain('reject with anything but the failure code');
  });
});
