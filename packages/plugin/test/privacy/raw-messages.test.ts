import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs tool without type declarations
import { GAP_EXT, LexError, classify, lex, main, scanPackage, scanText } from '../../../../tools/privacy/raw-messages.mjs';

type Lang = 'java' | 'kotlin' | 'swift' | 'objc' | 'ts';
interface Finding { rule: string; line: number }
const scan = (lang: Lang, src: string): Finding[] => scanText(src, lang, 'fixture') as Finding[];
const rules = (lang: Lang, src: string): string[] => scan(lang, src).map((f) => f.rule);

const NEXT = resolve(__dirname, '../../../..');
const CLI = join(NEXT, 'tools/privacy/raw-messages.mjs');

/** [name, source] pairs. Every HOSTILE case must produce at least one finding; every CLEAN case none. */
const HOSTILE: Record<Lang, [string, string][]> = {
  java: [
    ['getMessage into reject', 'try { x(); } catch (Exception e) { call.reject(e.getMessage()); }'],
    ['concat of a caught throwable into a log', 'try { x(); } catch (Exception e) { Log.e(TAG, "failed: " + e); }'],
    ['obfuscated spacing', 'try {} catch (Exception e) { String m = e . getMessage ( ) ; }'],
    ['member chain split over lines', 'try {} catch (Exception e) { String m = e\n   .\n   getMessage(); }'],
    ['comment between receiver and member', 'try {} catch (Exception e) { String m = e/* hide */.getMessage(); }'],
    ['line comment marker inside a string before the call', 'String m = "// not a comment" + e.getMessage();'],
    ['block comment marker inside a string before the call', 'String m = "/* not a comment " + e.getMessage(); // */'],
    ['getLocalizedMessage', 'try {} catch (Exception e) { log(e.getLocalizedMessage()); }'],
    ['printStackTrace', 'try {} catch (Exception e) { e.printStackTrace(); }'],
    ['throwable as the third Log argument', 'try {} catch (Exception e) { Log.w(TAG, "x", e); }'],
    ['throwable as an argument to reject', 'try {} catch (Exception e) { call.reject("bugsee.x.failed", e); }'],
    ['String.format with the throwable', 'try {} catch (Exception e) { String s = String.format("%s", e); }'],
    ['one-hop alias', 'try {} catch (Exception e) { Throwable t = e; Log.e("t", t.toString()); }'],
    ['custom catch variable name', 'try {} catch (IOException boom) { call.reject("x" + boom); }'],
    ['multi-catch variable', 'try {} catch (IOException | RuntimeException ex) { Log.e(TAG, ex + ""); }'],
    ['reflective getMessage', 'Method m = Throwable.class.getMethod("getMessage");'],
    ['getStackTraceString', 'try {} catch (Exception e) { Log.e(TAG, Log.getStackTraceString(e)); }'],
    ['System.out.println(e)', 'try {} catch (Exception e) { System.out.println(e); }'],
    ['call split over lines', 'try {} catch (Exception e) {\n  Log.e(\n    TAG,\n    "failed",\n    e\n  );\n}'],
    ['char literal quote does not desynchronise the lexer', "char q = '\"'; String m = e.getMessage();"],
    ['escaped quote in a string', 'String s = "a \\" // still string"; String m = e.getMessage();'],
    ['after a text block', 'String t = """\n  // inside\n  """; String m = e.getMessage();'],
  ],
  kotlin: [
    ['message in a template', 'catch (e: Exception) { call.reject("x ${e.message}") }'],
    ['simple template', 'catch (e: Exception) { Log.e(TAG, "failed $e") }'],
    ['braced template of the bare name', 'catch (e: Exception) { println("${e}") }'],
    ['safe-call message', 'catch (e: Exception) { val m = e?.message }'],
    ['localizedMessage', 'catch (e: Exception) { val m = e.localizedMessage }'],
    ['stackTraceToString', 'catch (e: Throwable) { val m = e.stackTraceToString() }'],
    ['Log with the throwable', 'catch (t: Throwable) { Log.e(TAG, "m", t) }'],
    ['raw string template', 'catch (e: Exception) { val s = """${e.message}""" }'],
    ['after a properly nested comment', '/* a /* b */ c */ catch (e: Exception) { call.reject(e.message) }'],
    ['getMessage in kotlin', 'catch (e: Exception) { e.getMessage() }'],
    ['nested template string', 'catch (e: Exception) { val s = "a ${ "b" + e.message }" }'],
    ['toString of the throwable', 'catch (e: Exception) { val s = e.toString() }'],
    ['runCatching + onFailure + it.message', 'runCatching { work() }.onFailure { call.reject(it.message) }'],
    ['onFailure + "$it"', 'runCatching { work() }.onFailure { Log.e(TAG, "failed $it") }'],
    ['onFailure + ${it}', 'runCatching { work() }.onFailure { Log.e(TAG, "failed ${it}") }'],
    ['exceptionOrNull()?.let + concatenation', 'val r = res.exceptionOrNull()?.let { call.reject("x" + it) }'],
    ['addOnFailureListener + localizedMessage', 'task.addOnFailureListener { call.reject(it.localizedMessage) }'],
    ['addOnFailureListener + Log with the throwable', 'task.addOnFailureListener { Log.e(TAG, "m", it) }'],
    ['Flow.catch + println(it)', 'flow.catch { println(it) }'],
    ['mapError + template', 'r.mapError { Log.w(TAG, "$it") }'],
    ['recover with an explicit parameter', 'r.recover { oops -> Log.w(TAG, "x", oops) }'],
    ['onFailure with a method reference body spanning lines', 'runCatching { work() }\n  .onFailure {\n    Log.d(TAG, "x")\n    call.reject("a" + it)\n  }'],
  ],
  swift: [
    ['localizedDescription into reject', 'catch { call.reject(error.localizedDescription) }'],
    ['interpolation', 'catch { print("failed \\(error)") }'],
    ['%@ of an NSError', 'catch { NSLog("%@", error as NSError) }'],
    ['String(describing:)', 'catch { let s = String(describing: error) }'],
    ['fatalError interpolation', 'catch { fatalError("\\(error)") }'],
    ['spaced localizedDescription', 'catch { let s = error  .  localizedDescription }'],
    ['custom pound-delimited raw string', 'catch { let s = #"x \\#(error)"# }'],
    ['multi-line string', 'catch {\n  let s = """\n  a \\(error)\n  """\n}'],
    ['named catch binding', 'catch let failure { call.reject("x", failure.localizedDescription) }'],
    ['one-hop alias', 'catch { let e2 = error; print(e2) }'],
    ['userInfo into NSLog', 'catch { NSLog("x %@", (error as NSError).userInfo) }'],
    ['Logger interpolation', 'catch { Logger.error("\\(error)") }'],
    ['call.reject with the error as an argument', 'catch { call.reject("bugsee.x.failed", nil, error) }'],
    ['nested interpolation containing a string', 'catch { let s = "a \\(foo("b") + error.localizedDescription)" }'],
    ['reflective valueForKey', 'let s = ns.value(forKey: "localizedDescription")'],
    ['typed NSError parameter', 'func f(problem: NSError) { print(problem) }'],
    ['String(reflecting:)', 'catch { let s = String(reflecting: error) }'],
    ['URLSession completion with the error as the last parameter, any name', 'session.dataTask(with: url) { data, resp, f in call.reject("\\(f)") }'],
    ['untyped closure parameter named failure', 'handler { data, resp, failure in call.reject("\\(failure)") }'],
    ['$0 in mapError', 'publisher.mapError { print($0) }'],
    ['"\\($0)" in sink completion', 'publisher.sink(receiveCompletion: { print("\\($0)") }, receiveValue: { _ in })'],
    ['case .failure(let X)', 'switch result { case .failure(let f): call.reject("x", nil, f) default: break }'],
    ['if case let .failure(X)', 'if case let .failure(boom) = result { print(boom) }'],
    ['catch Pattern(let X)', 'do { try go() } catch MyError.bad(let inner) { print(inner) }'],
    ['catch let X passed whole (no accessor to give it away)', 'do { try go() } catch let boom { call.reject("x", nil, boom) }'],
    ['name bound with if let from an error expression', 'if let z = result.error { print("\\(z)") }'],
    ['guard let from an error expression', 'guard let z = response.error else { return }; NSLog("%@", z as NSError)'],
  ],
  objc: [
    ['%@ of an NSError in NSLog', '@catch (NSException *ex) {} NSLog(@"x %@", error);'],
    ['localizedDescription', 'NSLog(@"%@", error.localizedDescription);'],
    ['message-send localizedDescription', 'NSString *s = [error localizedDescription];'],
    ['stringWithFormat with the error', 'NSString *s = [NSString stringWithFormat:@"x %@", err];'],
    ['NSException reason', '@catch (NSException *exception) { NSString *r = [exception reason]; }'],
    ['spaced message send', 'NSString *s = [ error   localizedDescription ];'],
    ['multi-line NSLog', 'NSLog(@"a %@",\n      @"b",\n      error);'],
    ['reject with the error', '[call reject:@"x" error:error];'],
    ['typed NSError pointer', 'void f(NSError *problem) { NSLog(@"%@", problem); }'],
    ['apostrophe-free char then call', "char c = 'x'; NSLog(@\"%@\", error);"],
    ['reflective', 'id s = [e valueForKey:@"localizedDescription"];'],
    ['exception description', '@catch (NSException *ex) { NSLog(@"%@", ex.description); }'],
  ],
  ts: [
    ['message in a template literal', 'try {} catch (e) { reject(`failed: ${e.message}`); }'],
    ['String(e)', 'try {} catch (e) { const s = String(e); }'],
    ['console.error(e)', 'try {} catch (e) { console.error(e); }'],
    ['reject(error.message)', 'try {} catch (error) { reject(error.message); }'],
    ['bracket access', "try {} catch (e) { const m = e['message']; }"],
    ['spaced bracket access', 'try {} catch (e) { const m = e [ "message" ]; }'],
    ['new Error(String(e))', 'try {} catch (e) { throw new Error(String(e)); }'],
    ['console.log("x", err)', 'try {} catch (err) { console.log("x", err); }'],
    ['bare name in a template', 'try {} catch (e) { const s = `x ${e}`; }'],
    ['string concat', 'try {} catch (e) { const s = "a" + e; }'],
    ['custom catch binding in a promise chain', 'p.catch(boom => console.warn(boom));'],
    ['one-hop alias', 'try {} catch (e) { const x = e; console.log(x); }'],
    ['JSON.stringify(e)', 'try {} catch (e) { const s = JSON.stringify(e); }'],
    ['Promise.reject(e)', 'try {} catch (e) { return Promise.reject(e); }'],
    ['stack', 'try {} catch (e) { console.log(e.stack); }'],
    ['optional chaining message', 'try {} catch (e) { const m = e?.message; }'],
    ['regex literal with a quote before the leak', 'const t = s.replace(/"/g, ""); try {} catch (e) { console.log(e.message); }'],
    ['division before the leak', 'const r = a / b / c; try {} catch (e) { console.log(e.message); }'],
    ['comment between receiver and member', 'try {} catch (e) { const m = e/* x */.message; }'],
    ['member split over lines', 'try {} catch (e) { const m = e\n  .\n  message; }'],
    ['after a template literal containing a comment marker', 'const t = `// not a comment`; try {} catch (e) { console.log(e.message); }'],
    ['reflective', "const m = Reflect.get(e, 'getMessage');"],
    ['+= concatenation', 'try {} catch (e) { let s = ""; s += e; }'],
    ['toString', 'try {} catch (e) { const s = e.toString(); }'],
    ['.then(ok, (oops) => ...)', 'p.then(ok, (oops) => reject(String(oops)));'],
    ['.then(ok, oops => ...) with a nested first argument', 'p.then((a, b) => foo(a, b), oops => console.log(oops));'],
    ['.then(ok, function (why) ...)', 'p.then(ok, function (why) { reject(String(why)); });'],
    ['.then(ok, ({ message }) => ...)', 'p.then(ok, ({ message }) => reject(message));'],
    ['const { message } = oops', 'try {} catch (oops) { const { message } = oops; reject(message); }'],
    ['renamed destructuring', 'try {} catch (oops) { const { message: m = "x" } = oops; log.error(m); }'],
    ['catch ({ message })', 'try {} catch ({ message }) { reject(message); }'],
    ['let z; z = oops', 'let z; try {} catch (oops) { z = oops; } console.log(z);'],
  ],
};

const CLEAN: Record<Lang, [string, string][]> = {
  java: [
    ['operation-only reject', 'call.reject("bugsee.launch.failed");'],
    ['class name only', 'try {} catch (Exception e) { Log.w(TAG, "failed: " + e.getClass().getSimpleName()); }'],
    ['class name via getName', 'try {} catch (Exception e) { Log.w(TAG, "failed: " + e.getClass().getName()); }'],
    ['the rule does not apply in a line comment', '// never call e.getMessage() or e.printStackTrace()\nint x = 1;'],
    ['the rule does not apply in a block comment', '/* e.getMessage() */ int x = 1;\n/**\n * Logs e.getLocalizedMessage()\n */\nint y = 2;'],
    ['prose in a string', 'String doc = "never call getMessage() here";'],
    ['unrelated names', 'int e = 5; int f = e + 1; call.resolve(new JSObject());'],
    ['a literal log line', 'Log.i(TAG, "setUserIdentifier() method called");'],
  ],
  kotlin: [
    ['javaClass.simpleName', 'catch (e: Exception) { Log.w(TAG, "failed ${e.javaClass.simpleName}") }'],
    ['class simpleName', 'catch (e: Exception) { println(e::class.simpleName) }'],
    ['nested comment hiding code', '/* a /* e.message */ still comment e.message */ val x = 1'],
    ['operation-only', 'call.reject("bugsee.stop.failed")'],
    ['dollar in a literal', 'val price = "cost: $5"'],
    ['onFailure with an operation-only reject', 'runCatching { work() }.onFailure { call.reject("bugsee.x.failed") }'],
    ['onFailure with the class name', 'runCatching { work() }.onFailure { Log.w(TAG, "failed " + it.javaClass.simpleName) }'],
    ['an `it` outside any error callback and outside an accessor', 'items.map { it.id }.forEach { call.resolve(wrap(it)) }'],
  ],
  swift: [
    ['type(of:)', 'catch { print("failed \\(type(of: error))") }'],
    ['operation-only reject', 'call.reject("bugsee.launch.failed")'],
    ['code and domain only', 'catch { print("\\(error.code)") }'],
    ['in a comment', '// error.localizedDescription is forbidden\n/* print(error) */\nlet x = 1'],
    ['nested block comment', '/* a /* error.localizedDescription */ b */ let x = 1'],
    ['prose in a string', 'let s = "do not use localizedDescription here"'],
    ['sink completion that ignores the failure', 'publisher.sink(receiveCompletion: { _ in print("done") }, receiveValue: { _ in })'],
    ['.failure without binding it', 'switch result { case .failure: call.reject("bugsee.x.failed") default: break }'],
    ['URLSession completion that uses only the data', 'session.dataTask(with: url) { data, resp, f in use(data) }'],
  ],
  objc: [
    ['class name only', 'NSLog(@"bugsee: failed %@", NSStringFromClass([error class]));'],
    ['literal log', 'NSLog(@"bugsee: launch failed");'],
    ['in a comment', '// [error localizedDescription]\n/* NSLog(@"%@", error); */\nint x = 1;'],
    ['prose in a string', 'NSString *s = @"localizedDescription is forbidden";'],
  ],
  ts: [
    ['errorClassName helper', 'try {} catch (e) { console.warn(`bugsee: failed (${errorClassName(e)})`); }'],
    ['operation-only reject', 'reject({ code: "bugsee.launch.failed" });'],
    ['rule does not apply in comments', '// console.log(e.message)\n/* String(e) */\nconst x = 1;'],
    ['regex literal then clean code', 'const t = s.replace(/"/g, ""); const u = a / b;'],
    ['unrelated use of "e" without a sink', 'const e = 5; const f = e + 1;'],
    ['a key named error in an object literal', 'const r = { error: false, ok: true }; console.log(r);'],
    ['template without the error', 'const s = `value ${count}`;'],
    ['.then with an operation-only rejection handler', 'p.then(ok, () => reject({ code: "bugsee.x.failed" }));'],
    ['.then whose second argument never touches the value', 'p.then(ok, (oops) => reject({ code: "bugsee.x.failed" }));'],
    ['catch destructuring without use', 'try {} catch ({ message }) { reject({ code: "bugsee.x.failed" }); }'],
  ],
};

describe('hostile fixtures: every one must be flagged', () => {
  for (const lang of Object.keys(HOSTILE) as Lang[]) {
    describe(lang, () => {
      it.each(HOSTILE[lang])('%s', (_name, src) => {
        expect(scan(lang, src).length, `expected a finding in: ${src}`).toBeGreaterThan(0);
      });
    });
  }
});

describe('clean fixtures: none may be flagged', () => {
  for (const lang of Object.keys(CLEAN) as Lang[]) {
    describe(lang, () => {
      it.each(CLEAN[lang])('%s', (_name, src) => {
        expect(scan(lang, src)).toEqual([]);
      });
    });
  }
});

describe('rule ids and locations', () => {
  it('reports the right rule and 1-based line', () => {
    const f = scan('java', 'int a = 1;\nint b = 2;\ntry {} catch (Exception e) {\n  call.reject(e.getMessage());\n}');
    expect(f.map((x) => [x.rule, x.line])).toContainEqual(['message-accessor', 4]);
    expect(f.every((x) => x.line === 4)).toBe(true);
  });
  it('the finding carries the source line (code), not a message value', () => {
    const f = scanText('catch (Exception e) { call.reject(e.getMessage()); }', 'java', 'A.java') as { file: string; text: string }[];
    expect(f[0]!.file).toBe('A.java');
    expect(f[0]!.text).toContain('getMessage');
  });
  it('distinguishes the rules', () => {
    expect(rules('java', 'x = "a" + e;')).toEqual(['error-concat']);
    expect(rules('kotlin', 'val s = "a $e"')).toEqual(['error-interpolation']);
    expect(rules('swift', 'let s = "a \\(error)"')).toEqual(['error-interpolation']);
    expect(rules('ts', 'const s = `a ${e}`;')).toEqual(['error-interpolation']);
    expect(rules('ts', 'console.log(e);')).toEqual(['error-in-sink-call']);
    expect(rules('java', 'Method m = x.getMethod("getMessage");')).toEqual(['reflective-message']);
    expect(rules('ts', 'const m = e.message;')).toEqual(['message-accessor']);
  });
  it('one finding per rule per line (no flood)', () => {
    expect(scan('java', 'a(e.getMessage(), e.getMessage(), e.getLocalizedMessage());')).toHaveLength(1);
  });
});

describe('the lexer', () => {
  it('blanks comments and masks string content, keeping length and newlines', () => {
    const text = 'a // c\n"x" /* y\nz */ \'q\'';
    const { code, skel } = lex(text, 'java') as { code: string; skel: string };
    expect(code).toHaveLength(text.length);
    expect(skel).toHaveLength(text.length);
    expect(code.split('\n')).toHaveLength(3);
    expect(code).toBe('a     \n"x"     \n     \'q\'');
    expect(skel).toBe('a     \n" "     \n     \' \'');
  });
  it('keeps interpolated code visible in the skeleton for kotlin, swift and ts, and masks the literal text', () => {
    expect((lex('"abc ${e.message} def $e"', 'kotlin') as { skel: string }).skel).toBe('"    ${e.message}     $e"');
    expect((lex('"abc \\(error) def"', 'swift') as { skel: string }).skel).toBe('"    \\(error)    "');
    expect((lex('`abc ${e} def`', 'ts') as { skel: string }).skel).toBe('`    ${e}    `');
  });
  it('fails closed on unterminated input instead of guessing', () => {
    for (const [lang, src] of [['java', 'String s = "abc;\nint x;'], ['java', '/* open'], ['kotlin', '/* a /* b */'], ['ts', 'const s = `abc'], ['swift', 'let s = "a \\(b'], ['objc', "char c = 'x;\n"]] as const) {
      expect(() => lex(src, lang), src).toThrow(LexError);
    }
  });
  it('the LexError message is a fixed phrase and a line number, never source text', () => {
    try {
      lex('String s = "SECRET-TEXT\n', 'java');
    } catch (thrown) {
      expect((thrown as Error).message).not.toContain('SECRET');
      expect((thrown as Error).message).toMatch(/line \d+/);
    }
  });
  it('a template-literal expression containing a string with a brace does not end the expression early', () => {
    expect(rules('ts', 'const s = `a ${ "}" } b`; console.log(e.message);')).toContain('message-accessor');
  });
});

describe('KNOWN GAPS the header lists are real (so the list is honest)', () => {
  it('it.toString() into a sink outside an error scope is not flagged, and the header says so', () => {
    expect(scan('kotlin', 'x?.let { call.reject(it.toString()) }')).toEqual([]);
    expect(scan('kotlin', 'x.exceptionOrNull()?.let { call.reject(it.toString()) }').length).toBeGreaterThan(0);
    expect(readFileSync(join(NEXT, 'tools/privacy/raw-messages.mjs'), 'utf8')).toMatch(/`it\.toString\(\)` only in\s*\n\/\/\s*those scopes/);
  });
  it('a bare `it` passed to a log in a non-error lambda is not flagged, and the header says so', () => {
    expect(scan('kotlin', 'list.forEach { Log.d(TAG, "$it") }')).toEqual([]);
    expect(readFileSync(join(NEXT, 'tools/privacy/raw-messages.mjs'), 'utf8')).toMatch(/list\.forEach \{ Log\.d\(T, "\$it"\) \}/);
  });
  it('destructuring from a property of an error is not followed, and the header says so', () => {
    expect(scan('ts', 'const { message } = res.err; reject(message);')).toEqual([]);
    expect(readFileSync(join(NEXT, 'tools/privacy/raw-messages.mjs'), 'utf8')).toContain('const { message } = res.err');
  });
});

describe('classification', () => {
  it('reads the five languages, treats data as inert, lists build scripts as gaps, and refuses everything else', () => {
    for (const f of ['a.ts', 'a.d.ts', 'a.js', 'a.mjs', 'a.tsx']) expect(classify(f)).toEqual({ kind: 'scan', lang: 'ts' });
    expect(classify('A.java')).toEqual({ kind: 'scan', lang: 'java' });
    expect(classify('A.kt')).toEqual({ kind: 'scan', lang: 'kotlin' });
    expect(classify('Package.swift')).toEqual({ kind: 'scan', lang: 'swift' });
    for (const f of ['a.m', 'a.mm', 'a.h']) expect(classify(f)).toEqual({ kind: 'scan', lang: 'objc' });
    for (const f of ['a.json', 'AndroidManifest.xml', 'LICENSE', 'x.png', 'a.js.map']) expect(classify(f).kind).toBe('inert');
    for (const f of ['build.gradle', 'X.podspec', 'upload.sh']) expect(classify(f).kind).toBe('gap');
    for (const f of ['a.rb', 'a.py', 'a.cpp', 'a.c', 'a.scala', 'a.groovy', 'a.so', 'a.class', 'a.jar', 'noext', 'a.TS.bak']) expect(classify(f).kind, f).toBe('unreadable');
  });
});

const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

function makePkg(files: Record<string, string>, pkg: Record<string, unknown> = { files: ['dist/', 'android/src/main/', 'ios/Sources/', 'Package.swift'] }): string {
  const dir = mkdtempSync(join(tmpdir(), 'rawmsg-'));
  temps.push(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', ...pkg }));
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}

const CLEAN_FILES = {
  'src/a.ts': 'export const a = 1;\n',
  'dist/a.js': 'export const a = 1;\n',
  'android/src/main/java/x/A.java': 'class A { void f() { call.reject("bugsee.a.failed"); } }\n',
  'android/src/main/AndroidManifest.xml': '<manifest/>\n',
  'ios/Sources/P.swift': 'func f() { print("x") }\n',
  'Package.swift': '// swift-tools-version:5.9\nlet p = 1\n',
};

describe('package scan: as it ships (a clean package passes, each hostile fixture fails)', () => {
  it('a clean package passes', () => {
    const r = scanPackage(makePkg(CLEAN_FILES));
    expect(r.findings).toEqual([]);
    expect(r.unreadable).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.scanned.sort()).toEqual(['Package.swift', 'android/src/main/java/x/A.java', 'dist/a.js', 'ios/Sources/P.swift', 'src/a.ts']);
    expect(r.inert).toEqual(['android/src/main/AndroidManifest.xml']);
  });

  const where: Record<Lang, string> = {
    java: 'android/src/main/java/x/Bad.java',
    kotlin: 'android/src/main/java/x/Bad.kt',
    swift: 'ios/Sources/Bad.swift',
    objc: 'ios/Sources/Bad.m',
    ts: 'src/bad.ts',
  };
  for (const lang of Object.keys(HOSTILE) as Lang[]) {
    it.each(HOSTILE[lang])(`${lang}: %s fails the package scan`, (_n, src) => {
      const r = scanPackage(makePkg({ ...CLEAN_FILES, [where[lang]]: src }));
      expect(r.findings.length).toBeGreaterThan(0);
      expect(r.ok).toBe(false);
      expect(r.findings[0]!.file).toBe(where[lang]);
    });
  }

  it('scans the shipped directories beyond src (a leak in android/src/main or dist is found) but not unshipped ones', () => {
    const leak = 'class A { void f(Exception e) { call.reject(e.getMessage()); } }\n';
    expect(scanPackage(makePkg({ ...CLEAN_FILES, 'android/src/main/java/A.java': leak })).ok).toBe(false);
    expect(scanPackage(makePkg({ ...CLEAN_FILES, 'dist/x.js': 'try{}catch(e){console.log(e.message)}' })).ok).toBe(false);
    expect(scanPackage(makePkg({ ...CLEAN_FILES, 'android/src/test/java/A.java': leak })).ok).toBe(true); // not in `files`
    expect(scanPackage(makePkg({ ...CLEAN_FILES, 'test/a.ts': 'console.log(e.message)' })).ok).toBe(true);
  });

  it('FAILS on a language/extension it cannot read, naming the file and never its content', () => {
    for (const bad of ['android/src/main/cpp/n.cpp', 'ios/Sources/x.rb', 'dist/x.py', 'src/native.scala', 'ios/Sources/noext']) {
      const r = scanPackage(makePkg({ ...CLEAN_FILES, [bad]: 'SECRET-BODY' }));
      expect(r.ok, bad).toBe(false);
      expect(r.unreadable.map((u: { file: string }) => u.file)).toEqual([bad]);
      expect(JSON.stringify(r)).not.toContain('SECRET-BODY');
    }
  });

  it('FAILS on a file the lexer cannot finish (unterminated string), never skips it', () => {
    const r = scanPackage(makePkg({ ...CLEAN_FILES, 'src/broken.ts': 'const s = "abc\n' }));
    expect(r.ok).toBe(false);
    expect(r.unreadable[0].file).toBe('src/broken.ts');
    expect(JSON.stringify(r.unreadable)).not.toContain('abc');
  });

  it('lists known gaps (.gradle, .podspec) without failing', () => {
    const r = scanPackage(makePkg({ ...CLEAN_FILES, 'android/build.gradle': 'x', 'P.podspec': 'x' }, { files: ['dist/', 'android/src/main/', 'ios/Sources/', 'Package.swift', 'android/build.gradle', 'P.podspec'] }));
    expect(r.ok).toBe(true);
    expect(r.gaps.sort()).toEqual(['P.podspec', 'android/build.gradle']);
  });

  it('the allow-list of unread extensions is EXACTLY .gradle, .podspec and .sh', () => {
    expect([...GAP_EXT].sort()).toEqual(['.gradle', '.podspec', '.sh']);
    for (const ext of ['.rb', '.groovy', '.bash', '.py', '.c', '.cpp', '.kts.bak']) expect(classify(`x${ext}`).kind).toBe('unreadable');
  });

  it('--strict fails on the allow-listed gaps; the default does not; an unreadable language fails in BOTH modes', () => {
    const files = ['dist/', 'android/src/main/', 'ios/Sources/', 'Package.swift', 'android/build.gradle', 'P.podspec'];
    const dir = makePkg({ ...CLEAN_FILES, 'android/build.gradle': 'println "x"', 'P.podspec': 'puts 1' }, { files });
    expect(scanPackage(dir).ok).toBe(true);
    expect(scanPackage(dir, { strict: true }).ok).toBe(false);
    expect(scanPackage(dir, { strict: true }).gaps.sort()).toEqual(['P.podspec', 'android/build.gradle']);
    const bad = makePkg({ ...CLEAN_FILES, 'ios/Sources/x.rb': 'puts 1' });
    expect(scanPackage(bad).ok).toBe(false);
    expect(scanPackage(bad, { strict: true }).ok).toBe(false);
  });

  it('a symlink is unreadable (its target is not verified)', () => {
    const dir = makePkg(CLEAN_FILES);
    symlinkSync('/etc/hosts', join(dir, 'src', 'link.ts'));
    const r = scanPackage(dir);
    expect(r.ok).toBe(false);
    expect(r.unreadable[0].file).toBe('src/link.ts');
  });

  it('a missing listed path is a warning, a failure under --strict; an empty scan always fails', () => {
    const dir = makePkg({ 'src/a.ts': 'export {};\n' });
    expect(scanPackage(dir).absent.sort()).toEqual(['Package.swift', 'android/src/main/', 'dist/', 'ios/Sources/']);
    expect(scanPackage(dir).ok).toBe(true);
    expect(scanPackage(dir, { strict: true }).ok).toBe(false);
    expect(scanPackage(makePkg({}, { files: [] })).ok).toBe(false);
  });

  it('refuses a directory without package.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rawmsg-'));
    temps.push(dir);
    expect(() => scanPackage(dir)).toThrow();
  });
});

describe('CLI', () => {
  const run = (args: string[], cwd: string) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

  it('exits 0 on a clean package and prints a summary', () => {
    const r = run([makePkg(CLEAN_FILES)], tmpdir());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('0 findings');
  });
  it('exits non-zero on findings and prints file:line, rule and the source line', () => {
    const r = run([makePkg({ ...CLEAN_FILES, 'src/bad.ts': 'try {} catch (e) { console.log(e.message); }\n' })], tmpdir());
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/src\/bad\.ts:1 {2}message-accessor/);
  });
  it('exits non-zero on an unreadable file', () => {
    expect(run([makePkg({ ...CLEAN_FILES, 'src/x.rb': 'x' })], tmpdir()).status).toBe(1);
  });
  it('exits 2 on usage errors and a missing package', () => {
    expect(run([], tmpdir()).status).toBe(2);
    expect(run(['/definitely/not/here'], tmpdir()).status).toBe(2);
  });
  it('resolves `packages/plugin` from the repository root and, as a fallback, from any other directory', () => {
    expect(run(['packages/plugin'], NEXT).status).toBe(0);
    expect(run(['packages/plugin'], tmpdir()).status).toBe(0);
  });
  it('--strict exits 1 when a shipped .gradle / .podspec is present; the default exits 0', () => {
    const dir = makePkg({ ...CLEAN_FILES, 'android/build.gradle': 'x' }, { files: ['dist/', 'android/src/main/', 'ios/Sources/', 'Package.swift', 'android/build.gradle'] });
    expect(run([dir], tmpdir()).status).toBe(0);
    const strict = run([dir, '--strict'], tmpdir());
    expect(strict.status).toBe(1);
    expect(strict.stdout).toContain('android/build.gradle  not scanned (known gap)');
  });
  it('--strict is usable in CI: --allow-absent and --allow-gaps=... waive exactly what they name', () => {
    const files = ['dist/', 'android/src/main/', 'ios/Sources/', 'Package.swift', 'android/build.gradle', 'P.podspec'];
    const dir = makePkg({ ...CLEAN_FILES, 'android/build.gradle': 'x', 'P.podspec': 'x' }, { files: [...files, 'android/missing/'] });
    expect(run([dir, '--strict'], tmpdir()).status).toBe(1);
    expect(run([dir, '--strict', '--allow-absent'], tmpdir()).status).toBe(1); // gaps still fail
    expect(run([dir, '--strict', '--allow-gaps=.gradle,.podspec'], tmpdir()).status).toBe(1); // absent still fails
    expect(run([dir, '--strict', '--allow-gaps=.gradle'], tmpdir()).status).toBe(1); // .podspec not waived
    const ok = run([dir, '--strict', '--allow-absent', '--allow-gaps=.gradle,.podspec'], tmpdir());
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('android/missing/  absent (warning)');
  });
  it('the CI line for the real package passes: --strict --allow-absent --allow-gaps=.gradle,.podspec,.sh', () => {
    expect(run(['packages/plugin', '--strict', '--allow-absent', '--allow-gaps=.gradle,.podspec,.sh'], NEXT).status).toBe(0);
  });
  it('an unreadable language still fails with every waiver given', () => {
    const dir = makePkg({ ...CLEAN_FILES, 'ios/Sources/x.rb': 'x' });
    expect(run([dir, '--strict', '--allow-absent', '--allow-gaps=.gradle,.podspec,.rb'], tmpdir()).status).toBe(1);
  });
  it('a shipped unreadable language fails the CLI by default (exit 1) and the output names it', () => {
    const r = run([makePkg({ ...CLEAN_FILES, 'ios/Sources/x.rb': 'puts 1' })], tmpdir());
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('ios/Sources/x.rb  UNREADABLE');
  });
  it('an unknown -- option is a usage error (exit 2) in every position, so a misspelt --strict can never run non-strict', () => {
    const dir = makePkg(CLEAN_FILES);
    for (const bad of ['--strct', '--Strict', '--allow-absnet', '--allow-gap=.gradle', '--allow-gaps', '--no-strict', '--']) {
      const r = run([dir, bad], tmpdir());
      expect(r.status, bad).toBe(2);
      expect(r.stderr).toContain('unknown option');
      expect(r.stdout).toBe('');
    }
    expect(run([dir, '--strict', '--strct'], tmpdir()).status).toBe(2);
    expect(run(['--strct', dir], tmpdir()).status).toBe(2);
    expect(run([dir, '--strict'], tmpdir()).status).toBe(0);
  });
  it('--json prints machine-readable output', () => {
    const r = run([makePkg(CLEAN_FILES), '--json'], tmpdir());
    expect(JSON.parse(r.stdout).ok).toBe(true);
  });
  it('main() returns the same codes in-process', () => {
    expect(main([makePkg(CLEAN_FILES)])).toBe(0);
  });
});

describe('the privacy package itself passes its own scanner', () => {
  const dir = join(NEXT, 'packages/plugin/src/privacy');
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  it('every .ts file under src/privacy is clean', () => {
    const files = walk(dir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const f of files) expect(scan('ts', readFileSync(f, 'utf8')), f).toEqual([]);
  });
});
