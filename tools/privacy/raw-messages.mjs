#!/usr/bin/env node
// Raw-message scanner (design rule 7). Nothing from a native error message or a user value may reach a
// reject or a log. This scans a package AS IT SHIPS and fails on what it finds.
//
//   node tools/privacy/raw-messages.mjs <package-dir> [--strict] [--json]
//     <package-dir> is resolved against the cwd, then against the repository root (so `packages/plugin` works from any directory).
//     exit 0 = clean, 1 = findings or unreadable files, 2 = usage (an unknown `--` option is a usage error, so a misspelt --strict can
//     never run non-strict) / package not found.
//     DEFAULT: a shipped file in a language or extension the scanner cannot read is a FAILURE (exit 1), never a skip.
//     --strict additionally fails on the three allow-listed build-script gaps below and on listed paths that do not exist. Each can be
//     waived explicitly, so CI is usable and the waiver is visible in the command line:
//       --allow-absent                      listed paths that do not exist yet (dist/ before a build, a native dir not written yet)
//       --allow-gaps=.gradle,.podspec,.sh   exactly these allow-listed extensions (anything not named still fails)
//     CI line for this package: node tools/privacy/raw-messages.mjs packages/plugin --strict --allow-absent --allow-gaps=.gradle,.podspec,.sh
//
// WHAT IS SCANNED: the package.json `files` list (dist/, android/src/main/, ios/Sources/, Package.swift, ...) plus `src/`.
//   A listed path that does not exist is a warning (dist/ before a build); `--strict` makes it a failure.
//   Languages read: TypeScript/JavaScript (.ts .tsx .mts .cts .js .jsx .mjs .cjs, so also .d.ts and emitted dist), Java (.java),
//   Kotlin (.kt .kts), Swift (.swift), Objective-C (.m .mm .h).
//   A file whose extension is neither readable, nor a known data type, nor a listed gap is an UNREADABLE failure: the scanner never
//   skips what it cannot read. A file the lexer cannot finish (unterminated string/comment) is also a failure, not a skip.
//   ALLOW-LIST of three unread extensions, `.gradle` (Groovy), `.podspec` (Ruby) and `.sh` (the Xcode build-phase script): NOT scanned, listed in the output, and a failure under
//   --strict. Reason they are allowed by default: they are build-time scripts that run on the developer's machine inside Gradle/CocoaPods/Xcode,
//   never in the app process whose log output the SDK captures, and the package's own scripts hold no error handling that reaches a
//   reject. A change that adds code to one of them must be reviewed by hand; a test pins this allow-list to exactly these three.
//   Data types treated as inert (cannot reject or log): .json .md .txt .xml .plist .map .pro .png .jpg .jpeg .gif .webp .svg, and
//   the extension-less LICENSE / NOTICE / README / CHANGELOG.
//
// WHAT IT FLAGS (rule ids):
//   message-accessor     Java/Kotlin getMessage() getLocalizedMessage() printStackTrace() getStackTraceString() stackTraceToString(),
//                        Kotlin `.message`/`.localizedMessage`, and `.toString()` on an error name; Swift/ObjC localizedDescription,
//                        localizedFailureReason, localizedRecoverySuggestion, debugDescription, `.reason`/`.description` on an error name;
//                        TS `.message` `.stack` `['message']` `.toString()` on an error name.
//   reflective-message   the string "getMessage" / "getLocalizedMessage" / "localizedDescription" (reflection / KVC evasion).
//   error-in-sink-call   an error name passed to a reject/log/print/format/put call: Java/Kotlin reject, Log.*, Timber.*, logger.*,
//                        println, String.valueOf/format, append, put; Swift/ObjC NSLog, print, os_log, Logger, `%@` formats,
//                        String(describing:)/String(reflecting:)/String(format:), stringWithFormat:, reject, fatalError;
//                        TS console.*, .error/.warn/.log/..., reject, Promise.reject, new Error(...), String(...), JSON.stringify.
//   error-concat         a string literal concatenated with an error name (`"x" + e`, `e + "x"`, `+= e`).
//   error-interpolation  an error name inside "$e", "${e}", "\(error)", `${e}`.
//   An "error name" = a conventional name (e, ex, err, error, exception, throwable, thrown, nsError, underlyingError, cause) or a name
//   bound by catch / .catch / a typed Throwable|Exception|Error|NSError|NSException declaration, plus single-hop aliases of those.
//   ALLOWED (stripped before matching): the class name only: e.getClass().getSimpleName()/getName(), e.javaClass.simpleName,
//   e::class.simpleName, type(of: error), NSStringFromClass([e class]), [e class], errorClassName(e).
//
// COMMENTS: the rules do NOT apply inside comments. A comment is not code and cannot reach a reject or a log; flagging it would punish
//   documentation (this header would fail itself). Comments are blanked by a real lexer (nesting for Kotlin/Swift, strings and
//   regex literals respected) so a `//` inside a string does not hide the rest of the line and a comment between tokens
//   (`e/**/.getMessage()`) is replaced by a space, which the rules tolerate. STRINGS are different: a literal's text is masked
//   for the structural rules (prose in a message does not trigger them) EXCEPT interpolated code inside it (`${..}` `$name` `\(..)`),
//   which is scanned, and the reflective-message rule which reads literal text.
//
// KNOWN GAPS (honest list; none is silently covered):
//   - Indirection: a helper that receives the error and rejects with it is flagged only inside the helper if it uses an accessor or
//     passes the name to a sink; an error stored in a field, a collection or a differently named variable (beyond one alias hop) is not
//     tracked. `throw e` / rethrow of a raw error is not flagged. Building a message in a variable first
//     (`msg = prefix + err_text; reject(msg)`) is not flagged unless the error name itself appears in the concatenation.
//   - Kotlin trailing-lambda sinks (`log { "$e" }` is caught by the template rule, `log { e }` is not), Swift result builders and
//     property wrappers, Java text blocks and Kotlin raw strings are lexed but their templates are only scanned for the forms above.
//   - Regex-literal detection in JS is heuristic (previous-token rule); a regex the heuristic misreads as division can desynchronise the
//     lexer, which surfaces as an unterminated-string failure rather than a miss.
//   - Objective-C preprocessor lines with an apostrophe (`#error don't`) are read as a char literal and fail to lex (reported).
//   - Groovy (.gradle), Ruby (.podspec) and shell (.sh) build scripts are NOT scanned (listed as known gaps in the output); they are build-time files.
//   - Kotlin implicit `it` and Swift `$0..$3` are treated as the failure ONLY inside the lambda/closure that follows an error callback, and
//     only when used BARE (`$it`, `print($0)`; `it.id` / `$0.count` are not the failure). Error callbacks: Kotlin onFailure exceptionOrNull
//     addOnFailureListener onFailureListener catch mapError recover recoverCatching onError fold subscribeBy doOnError failureListener
//     getOrElse onErrorReturn onErrorResume CoroutineExceptionHandler set(Default)UncaughtExceptionHandler uncaughtException exceptionally
//     whenComplete handle; Java exceptionally whenComplete handle addOnFailureListener onFailure onFailureListener
//     set(Default)UncaughtExceptionHandler uncaughtException onError onException onErrorReturn onErrorResume; Swift mapError catch sink
//     receiveCompletion onFailure failure completion completionHandler handler replaceError tryCatch recover (also as a labelled argument,
//     `completionHandler: { ... }`). The LAST explicit parameter of the lambda that follows is the failure (`{ _, t -> }`, `(r, thr) ->`,
//     `{ data, resp, why in`). `it.message`, `it.localizedMessage`, `it.stackTraceToString()` are flagged everywhere; `it.toString()` only in
//     those scopes. NOT flagged: a bare `it` / `$0` in any OTHER lambda
//     (`list.forEach { Log.d(T, "$it") }`, `x?.let { log(it) }`), and a callback whose name is not listed. Kotlin invokeOnCompletion is
//     an error callback. Java Tasks: `getException()` / `getCause()` inside a sink call, and Kotlin `.exception`, are flagged.
//   - Swift generic callbacks (completion, completionHandler, handler, sink) hand the closure parameter to the rules only for SINK-CALL
//     passes (`print(why)`); concatenation, interpolation and accessors on it are not followed (a `Result`/response is common there). Known
//     false positive that remains: `completion: { r in print(r) }` is flagged whatever `r` is.
//   - Objective-C: `NSString *x = err.userInfo[...]`, `id x = [err.userInfo objectForKey:...]` follow one hop (`.code`/`.domain` do not);
//     a derivation through a message send to a method (`[Helper describe:err]`) is not followed.
//   - Objective-C: a variant of `(long)e4.code` inside a `reject:code:` send that the scanner flags (reported by review) was NOT reproduced; the forms
//     `[call reject:@"x" code:(long)e4.code]` and `code:[NSString stringWithFormat:@"%ld", (long)e4.code]` are accepted and tested. Swift `.code` /
//     `.domain` after an `as` cast is accepted; a `.code` reached through a helper or a second cast is not recognised.
//   - Function-reference handlers `.catch(console.error)`, `.catch(reject)`, `.then(ok, reject)` are flagged; any other handler passed by name
//     (`.catch(handleError)`) is not followed into its body.
//   - LEFTOVERS not caught: error text read via `getClass().getMethod(...)` or other reflection except the three literal names; text taken
//     from a Throwable by a user-defined helper or extension (`t.describe()`); a failure stored in a field and logged elsewhere.
//   - Names DERIVED from an error by member access (`val msg = t.cause`, `Throwable c = e.getCause()`) are followed one hop and iterate;
//     derivation through a method call result (`val m = describe(t)`) is not. `.code`, `.domain`, `.name`, `getClass()`, `javaClass` do not derive.
//   - A member access is not a variable: `r.error`, `res.err`, `this.failure` are NOT treated as the error (false positives otherwise);
//     the error-valued members `.exception`, `.cause`, `.throwable` are. Destructuring or passing `res.err` onward is therefore not caught.
//   - Vocabulary of conventional error names: e ex err error exception throwable thrown nsError underlyingError cause failure oops. The words
//     failed / fail / problem / fault are deliberately NOT in it (they are usually counters or flags); a failure so named needs a typed
//     binding (catch, `: Throwable`, `: NSError`) or an alias from a known name.
//   - TS: `window.onerror = (msg, ...)` parameters, `addEventListener('error' | 'unhandledrejection', (ev) => ...)`, `.reason` inside a sink
//     call, `[oops].join()`, and `const x = await p.catch((r) => r)` are followed. NOT caught: `Promise.allSettled(...)` results stored in a
//     variable and read later (`rs.forEach((r) => ... r.reason)` is caught only when `.reason` is inside the sink call itself), and error
//     values smuggled through `any`-typed event payloads or custom event emitters.
//   - Swift untyped closure parameters are recognised only by the conventional-name vocabulary (failure, fail, failed, oops, problem,
//     fault, ...) or as the last parameter of a dataTask/uploadTask/downloadTask completion; any other name needs a typed declaration or an
//     alias from a known name. Swift `if let X = <expr naming an error>` and `guard let` bindings are followed one hop.
//   - TS: the rejection parameter of `.then(ok, fn)` (second argument), `catch ({ message })`, `const { message } = oops` and plain
//     re-assignment (`let z; z = oops`) are followed; destructuring from a call result or a property (`const { message } = res.err`) is not.
//   - Rules are text patterns, not a type check: a variable literally named `error` that holds a plain string and is passed to a log
//     call IS flagged (false positive, fail closed). Name such variables something else.
//   - A native binary or generated file with a data extension is trusted to be data.
import { readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { join, extname, basename, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const NEXT_ROOT = resolve(HERE, '..', '..');

export const LANG_BY_EXT = {
  '.ts': 'ts', '.tsx': 'ts', '.mts': 'ts', '.cts': 'ts', '.js': 'ts', '.jsx': 'ts', '.mjs': 'ts', '.cjs': 'ts',
  '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.swift': 'swift', '.m': 'objc', '.mm': 'objc', '.h': 'objc',
};
export const INERT_EXT = new Set(['.json', '.md', '.txt', '.xml', '.plist', '.map', '.pro', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
export const INERT_NAMES = new Set(['LICENSE', 'NOTICE', 'README', 'CHANGELOG']);
export const GAP_EXT = new Set(['.gradle', '.podspec', '.sh']);

export class LexError extends Error {
  constructor(what, line) {
    super(`${what} (line ${line})`);
    this.name = 'LexError';
  }
}

// --------------------------------------------------------------------------------------------------------------------- lexer

const IDENT = /[A-Za-z0-9_$]/;
const REGEX_PREV = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'delete', 'throw', 'new', 'instanceof', 'yield', 'await']);

/**
 * Returns { code, skel }, both the same length as `text` (indices line up):
 *   code = text with comments blanked;
 *   skel = code with string-literal CONTENT masked (delimiters, newlines and interpolated code kept), regex-literal content masked.
 */
export function lex(text, lang) {
  const n = text.length;
  const code = text.split('');
  const skel = text.split('');
  const lineAt = (i) => text.slice(0, i).split('\n').length;
  const blank = (arr, from, to) => {
    for (let k = from; k < to; k++) if (text[k] !== '\n') arr[k] = ' ';
  };
  const nested = lang === 'kotlin' || lang === 'swift';
  const has = (s, i) => text.startsWith(s, i);

  function blockComment(i) {
    let j = i + 2;
    let depth = 1;
    while (j < n) {
      if (has('*/', j)) {
        depth--;
        j += 2;
        if (depth === 0) {
          blank(code, i, j);
          blank(skel, i, j);
          return j;
        }
      } else if (nested && has('/*', j)) {
        depth++;
        j += 2;
      } else j++;
    }
    throw new LexError('unterminated block comment', lineAt(i));
  }

  function stringStart(i) {
    const c = text[i];
    if (lang === 'swift') {
      let h = 0;
      while (text[i + h] === '#') h++;
      if (text[i + h] === '"') {
        const triple = has('"""', i + h);
        const q = triple ? '"""' : '"';
        return { open: h + q.length, close: q + '#'.repeat(h), esc: '\\' + '#'.repeat(h), interp: 'swift', multi: triple };
      }
      return null;
    }
    if (lang === 'ts') {
      if (c === '`') return { open: 1, close: '`', esc: '\\', interp: 'js', multi: true };
      if (c === '"' || c === "'") return { open: 1, close: c, esc: '\\', interp: null, multi: false };
      return null;
    }
    if (c === '"') {
      if (has('"""', i) && (lang === 'java' || lang === 'kotlin')) {
        return { open: 3, close: '"""', esc: lang === 'java' ? '\\' : null, interp: lang === 'kotlin' ? 'kotlin' : null, multi: true };
      }
      return { open: 1, close: '"', esc: '\\', interp: lang === 'kotlin' ? 'kotlin' : null, multi: false };
    }
    if (c === "'") return { open: 1, close: "'", esc: '\\', interp: null, multi: false };
    return null;
  }

  function scanString(i, s) {
    let j = i + s.open;
    while (j < n) {
      if (has(s.close, j)) return j + s.close.length;
      const c = text[j];
      if (s.esc && has(s.esc, j)) {
        if (s.interp === 'swift' && text[j + s.esc.length] === '(') {
          const k = scanCode(j + s.esc.length + 1, ')');
          j = k + 1;
          continue;
        }
        const next = j + s.esc.length;
        for (let k = j; k <= next && k < n; k++) if (text[k] !== '\n') skel[k] = ' ';
        j = next + 1;
        continue;
      }
      if ((s.interp === 'kotlin' || s.interp === 'js') && c === '$') {
        if (text[j + 1] === '{') {
          const k = scanCode(j + 2, '}');
          j = k + 1;
          continue;
        }
        if (s.interp === 'kotlin' && /[A-Za-z_]/.test(text[j + 1] ?? '')) {
          j += 1;
          while (j < n && IDENT.test(text[j])) j++;
          continue;
        }
      }
      if (!s.multi && c === '\n') throw new LexError('unterminated string literal', lineAt(i));
      if (c !== '\n') skel[j] = ' ';
      j++;
    }
    throw new LexError('unterminated string literal', lineAt(i));
  }

  function regexLiteral(i) {
    let j = i + 1;
    let cls = false;
    while (j < n) {
      const c = text[j];
      if (c === '\n') return -1;
      if (c === '\\') j += 2;
      else {
        if (c === '[') cls = true;
        else if (c === ']') cls = false;
        else if (c === '/' && !cls) {
          for (let k = i + 1; k < j; k++) skel[k] = ' ';
          j++;
          while (j < n && /[a-z]/i.test(text[j])) j++;
          return j;
        }
        j++;
      }
    }
    return -1;
  }

  function scanCode(i, closer) {
    const open = closer === ')' ? '(' : closer === '}' ? '{' : null;
    let depth = 0;
    let prevSig = '';
    let prevWord = '';
    while (i < n) {
      const c = text[i];
      if (c === '/' && text[i + 1] === '/') {
        let j = i;
        while (j < n && text[j] !== '\n') j++;
        blank(code, i, j);
        blank(skel, i, j);
        i = j;
        continue;
      }
      if (c === '/' && text[i + 1] === '*') {
        i = blockComment(i);
        continue;
      }
      if (closer) {
        if (c === open) depth++;
        else if (c === closer) {
          if (depth === 0) return i;
          depth--;
        }
      }
      const s = stringStart(i);
      if (s) {
        i = scanString(i, s);
        prevSig = '"';
        prevWord = '';
        continue;
      }
      if (lang === 'ts' && c === '/' && (REGEX_PREV.has(prevSig) || (prevSig === 'a' && REGEX_WORDS.has(prevWord)))) {
        const end = regexLiteral(i);
        if (end > 0) {
          i = end;
          prevSig = '"';
          prevWord = '';
          continue;
        }
      }
      if (IDENT.test(c)) {
        let j = i;
        while (j < n && IDENT.test(text[j])) j++;
        prevWord = text.slice(i, j);
        prevSig = 'a';
        i = j;
        continue;
      }
      if (!/\s/.test(c)) {
        prevSig = c;
        prevWord = '';
      }
      i++;
    }
    if (closer) throw new LexError('unterminated interpolation', lineAt(n - 1));
    return i;
  }

  scanCode(0, null);
  return { code: code.join(''), skel: skel.join('') };
}

// ---------------------------------------------------------------------------------------------------------------------- rules

const CONVENTIONAL = ['e', 'ex', 'err', 'error', 'exception', 'throwable', 'thrown', 'nsError', 'underlyingError', 'cause', 'failure', 'oops'];
const escRe = (s) => s.replace(/[$.*+?^${}()|[\]\\]/g, '\\$&');

function splitTop(text) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Identifiers bound by a JS destructuring list `a, b: c = 1, ...rest` (the bound local of each entry). */
function destructuredNames(list) {
  const names = [];
  for (const entry of splitTop(list)) {
    const noDefault = entry.split('=')[0];
    const local = noDefault.includes(':') ? noDefault.split(':').pop() : noDefault;
    const m = /([A-Za-z_$][\w$]*)\s*$/.exec(local.replace(/^\s*\.\.\./, ''));
    if (m) names.push(m[1]);
  }
  return names;
}

function collectNames(skel, lang, code = skel) {
  const names = new Set(CONVENTIONAL);
  const add = (re, group = 1) => {
    for (const m of skel.matchAll(re)) if (m[group]) names.add(m[group]);
  };
  if (lang === 'ts') {
    add(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g);
    for (const m of skel.matchAll(/\bcatch\s*\(\s*\{([^}]*)\}/g)) destructuredNames(m[1]).forEach((n) => names.add(n));
    add(/\.catch\s*\(\s*(?:async\s*)?(?:function\s*\w*\s*)?\(?\s*([A-Za-z_$][\w$]*)/g);
    // window.onerror = (msg, src, line, col, err) => ...: every parameter carries error text
    for (const m of skel.matchAll(/\bonerror\s*=\s*(?:async\s*)?(?:function\s*\w*\s*)?\(?\s*([\w$\s,]*?)\s*\)?\s*(?:=>|\{)/g)) {
      m[1].split(',').map((x) => x.trim()).filter(Boolean).forEach((n) => names.add(n));
    }
    // addEventListener('error' | 'unhandledrejection', (ev) => ...): the event is the failure (string literal: read from `code`)
    for (const m of code.matchAll(/addEventListener\s*\(\s*["'](?:error|unhandledrejection)["']\s*,\s*(?:async\s*)?(?:function\s*\w*\s*)?\(?\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
    // const res = await p.catch((r) => r): the awaited value IS the rejection reason
    for (const m of skel.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?[^;\n]*\.catch\s*\(\s*(?:async\s*)?\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>\s*\2\s*\)/g)) names.add(m[1]);
    // .then(onOk, (oops) => ...): the SECOND argument's parameter is the rejection value
    for (const m of skel.matchAll(/\.then\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const [a, b] = argSpan(skel, open, '(');
      const second = splitTop(skel.slice(a, b))[1];
      if (second === undefined) continue;
      const pd = /^\s*(?:async\s*)?(?:function\s*\w*\s*)?\(\s*\{([^}]*)\}/.exec(second);
      if (pd) destructuredNames(pd[1]).forEach((n) => names.add(n));
      const pm = /^\s*(?:async\s*)?(?:function\s*\w*\s*)?\(?\s*([A-Za-z_$][\w$]*)/.exec(second);
      if (pm && pm[1] !== 'function' && pm[1] !== 'async') names.add(pm[1]);
    }
  } else if (lang === 'java') {
    add(/\bcatch\s*\(\s*(?:final\s+)?[\w.]+(?:\s*\|\s*[\w.]+)*\s+([A-Za-z_]\w*)\s*\)/g);
    add(/\b(?:Throwable|\w*Exception|\w*Error)\s+([A-Za-z_]\w*)\b/g);
  } else if (lang === 'kotlin') {
    add(/\bcatch\s*\(\s*([A-Za-z_]\w*)\s*:/g);
    add(/\b([A-Za-z_]\w*)\s*:\s*(?:Throwable|\w*Exception|\w*Error)\b/g);
  } else if (lang === 'swift') {
    add(/\bcatch\s+let\s+([A-Za-z_]\w*)/g);
    add(/\bcatch\s+[A-Za-z_][\w.]*\s*\(\s*(?:let|var)\s+([A-Za-z_]\w*)/g); // catch Pattern(let X)
    add(/\.failure\s*\(\s*(?:let|var)\s+([A-Za-z_]\w*)/g); // case .failure(let X)
    add(/\blet\s+\.failure\s*\(\s*([A-Za-z_]\w*)/g); // case let .failure(X) / if case let .failure(X)
    add(/\b([A-Za-z_]\w*)\s*:\s*(?:any\s+)?(?:NS)?(?:Error|Exception)\??/g);
    add(/\blet\s+([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*[^=\n]*\bas\??\s+(?:NS)?Error\b/g);
    // completion handlers of URLSession tasks: the LAST closure parameter is the error, whatever it is called
    for (const m of skel.matchAll(/\b(?:dataTask|uploadTask|downloadTask)\s*\([^)]*\)\s*\{\s*\(?\s*([\w\s,_]+?)\s*\)?\s+in\b/g)) {
      const last = m[1].split(',').pop().trim();
      if (/^[A-Za-z_]\w*$/.test(last)) names.add(last);
    }
  } else {
    add(/@catch\s*\(\s*\w+\s*\*?\s*([A-Za-z_]\w*)\s*\)/g);
    add(/\bNS(?:Error|Exception)\s*\*+\s*(?:__\w+\s*)?([A-Za-z_]\w*)/g);
  }
  // Single-hop aliases and `if let` / `guard let` bindings from an error name, to a small fixpoint.
  for (let pass = 0; pass < 3; pass++) {
    const alt = [...names].map(escRe).join('|');
    const before = names.size;
    add(new RegExp(`\\b(?:let|var|val|const)\\s+([A-Za-z_$][\\w$]*)\\s*(?::\\s*[\\w?<>.]+\\s*)?=\\s*(?:${alt})\\s*(?:as[?!]?\\s+\\w+\\s*)?(?=[;\\n)]|$)`, 'g'));
    add(new RegExp(`\\b[A-Z]\\w*(?:<[^>]*>)?\\s+([A-Za-z_]\\w*)\\s*=\\s*(?:${alt})\\s*;`, 'g'));
    // names DERIVED from an error by member access (`val msg = t.cause`, `Throwable c = e.getCause()`): still error-shaped, except class/code/domain
    const derivedTail = '\\s*\\??\\.(?!\\s*(?:getClass|javaClass|code|domain|name)\\b)';
    add(new RegExp(`\\b(?:let|var|val|const)\\s+([A-Za-z_$][\\w$]*)\\s*(?::\\s*[\\w?<>.]+\\s*)?=\\s*(?:${alt})${derivedTail}`, 'g'));
    add(new RegExp(`\\b[A-Z]\\w*(?:<[^>]*>)?\\s+([A-Za-z_]\\w*)\\s*=\\s*(?:${alt})${derivedTail}`, 'g'));
    if (lang === 'objc') {
      // NSString *x = err.userInfo[...]; / id x = [err.userInfo objectForKey:...];
      add(new RegExp(`(?:\\b[A-Z]\\w*\\s*\\*+|\\bid\\b)\\s*([A-Za-z_]\\w*)\\s*=\\s*\\[*\\s*(?:${alt})\\s*\\.(?!\\s*(?:code|domain)\\b)`, 'g'));
    }
    // plain re-assignment (`let z; z = oops`), not ==, !=, <=, >=
    add(new RegExp(`(?<![=!<>.\\w$])([A-Za-z_$][\\w$]*)\\s*=(?!=)\\s*(?:${alt})\\s*(?:as[?!]?\\s+\\w+\\s*)?(?=[;\\n)]|$)`, 'g'));
    if (lang === 'swift') {
      for (const m of skel.matchAll(/\b(?:if|guard|while)\s+(?:let|var)\s+([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*([^{\n]*)/g)) {
        if (new RegExp(`(?<![\\w$])(?:${alt})(?![\\w$])`).test(m[2])) names.add(m[1]);
      }
    }
    if (names.size === before) break;
  }
  return [...names];
}

/** Callbacks whose lambda/closure receives the failure implicitly (Kotlin `it`, Swift `$0`..`$3`). Returns [{start,end,extra}]. */
/** Swift callbacks whose closure parameter is often NOT a failure (a Result, a response): their parameter counts only when passed to a sink call. */
const GENERIC_CALLBACKS = new Set(['completion', 'completionHandler', 'handler', 'sink']);
const ERROR_CALLBACKS = {
  kotlin: ['onFailure', 'exceptionOrNull', 'addOnFailureListener', 'onFailureListener', 'catch', 'mapError', 'recover', 'recoverCatching', 'onError', 'fold', 'subscribeBy', 'doOnError',
    'failureListener', 'getOrElse', 'onErrorReturn', 'onErrorResume', 'CoroutineExceptionHandler', 'setUncaughtExceptionHandler', 'setDefaultUncaughtExceptionHandler', 'uncaughtException',
    'exceptionally', 'whenComplete', 'handle', 'invokeOnCompletion'],
  java: ['exceptionally', 'whenComplete', 'handle', 'addOnFailureListener', 'onFailure', 'onFailureListener', 'setUncaughtExceptionHandler', 'setDefaultUncaughtExceptionHandler',
    'uncaughtException', 'onError', 'onException', 'onErrorReturn', 'onErrorResume'],
  swift: ['mapError', 'catch', 'sink', 'receiveCompletion', 'onFailure', 'failure', 'completion', 'completionHandler', 'handler', 'replaceError', 'tryCatch', 'recover'],
};

/** The last parameter of the first lambda/closure in `body` (the failure in `{ _, t -> }`, `(r, thr) ->`, `{ data, resp, why in`), or undefined. */
function lastLambdaParam(body, lang) {
  const re = lang === 'swift'
    ? /\{\s*(?:\[[^\]]*\]\s*)?\(?\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*\)?\s+in\b/
    : /[({]\s*\(?\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*\)?\s*->/;
  const m = re.exec(body);
  return m ? m[1].split(',').pop().trim() : undefined;
}
function errorScopes(skel, lang) {
  const callbacks = ERROR_CALLBACKS[lang];
  if (!callbacks) return [];
  const implicit = lang === 'kotlin' ? ['it'] : lang === 'swift' ? ['$0', '$1', '$2', '$3'] : [];
  const scopes = [];
  const re = new RegExp(`(?<![\\w$])(?:${callbacks.join('|')})(?![\\w$])`, 'g');
  for (const m of skel.matchAll(re)) {
    let i = m.index + m[0].length;
    const startAt = i;
    const skipWs = () => {
      while (i < skel.length && /\s/.test(skel[i])) i++;
    };
    skipWs();
    if (lang === 'swift' && skel[i] === ':') {
      i++; // a labelled closure argument: `completionHandler: { ... }`, `receiveCompletion: { ... }`
      skipWs();
    }
    let end = startAt;
    if (skel[i] === '(') {
      const [, b] = argSpan(skel, i, '(');
      end = b + 1;
      i = end;
      skipWs();
      // exceptionOrNull()?.let { ... } / .also { ... }: the lambda hangs off a scope function
      const chain = /^\??\s*\.\s*(?:let|also|run|apply)\b\s*/.exec(skel.slice(i, i + 40));
      if (chain) {
        i += chain[0].length;
        skipWs();
      }
    }
    if (skel[i] === '{') {
      let depth = 0;
      let k = i;
      for (; k < skel.length; k++) {
        if (skel[k] === '{') depth++;
        else if (skel[k] === '}') {
          depth--;
          if (depth === 0) break;
        }
      }
      end = Math.min(skel.length, k + 1);
    }
    if (end > startAt) {
      const body = skel.slice(startAt, end);
      const extra = [];
      const last = lastLambdaParam(body, lang);
      if (last && last !== '_') extra.push(last);
      scopes.push({ start: startAt, end, extra, implicit, onlySink: lang === 'swift' && GENERIC_CALLBACKS.has(m[0]) });
    }
  }
  return scopes;
}

function allowedStripped(skel, lang, alt) {
  const forms = [];
  if (lang === 'java') forms.push(`(?:${alt})\\s*\\.\\s*getClass\\s*\\(\\s*\\)\\s*\\.\\s*(?:getSimpleName|getName)\\s*\\(\\s*\\)`);
  if (lang === 'kotlin') {
    forms.push(`(?:${alt})\\s*\\.\\s*javaClass\\s*\\.\\s*(?:simpleName|name)\\b`);
    forms.push(`(?:${alt})\\s*::\\s*class\\s*(?:\\.\\s*java\\s*)?\\.\\s*(?:simpleName|qualifiedName|name)\\b`);
  }
  if (lang === 'swift') forms.push(`type\\s*\\(\\s*of\\s*:\\s*(?:${alt})\\s*\\)`);
  if (lang === 'objc') {
    forms.push(`NSStringFromClass\\s*\\(\\s*\\[\\s*(?:${alt})\\s+class\\s*\\]\\s*\\)`);
    forms.push(`\\[\\s*(?:${alt})\\s+class\\s*\\]`);
  }
  if (lang === 'ts') forms.push(`errorClassName\\s*\\(\\s*(?:${alt})\\s*\\)`);
  if (forms.length === 0) return skel;
  return skel.replace(new RegExp(forms.join('|'), 'g'), (m) => m.replace(/[^\n]/g, ' '));
}

function sinkCallees(lang) {
  switch (lang) {
    case 'ts':
      return [String.raw`console\s*\.\s*\w+`, String.raw`\.\s*(?:error|warn|warning|info|log|debug|trace)`, String.raw`\breject\w*`, String.raw`Promise\s*\.\s*reject`,
        String.raw`new\s+\w*Error`, String.raw`\b\w*Error`, String.raw`\bString`, String.raw`JSON\s*\.\s*stringify`, String.raw`\binspect`, String.raw`\bnotifyListeners`];
    case 'java':
    case 'kotlin':
      return [String.raw`\breject\w*`, String.raw`\bLog\s*\.\s*\w+`, String.raw`\bTimber\s*\.\s*\w+`, String.raw`\b\w*[Ll]og(?:ger)?\s*\.\s*\w+`, String.raw`\bprintln`, String.raw`\bprint`,
        String.raw`String\s*\.\s*(?:valueOf|format)`, String.raw`\bformat`, String.raw`\bnotifyListeners`, String.raw`\bresolve`, String.raw`\.\s*put(?:Opt)?`, String.raw`\.\s*append`,
        String.raw`Objects\s*\.\s*toString`, String.raw`System\s*\.\s*(?:out|err)\s*\.\s*print\w*`];
    case 'swift':
      return [String.raw`\bNSLog`, String.raw`\bprint`, String.raw`\bdebugPrint`, String.raw`\bdump`, String.raw`\bos_log`, String.raw`\bLogger\s*\.\s*\w+`, String.raw`\blogger\s*\.\s*\w+`,
        String.raw`\.\s*(?:error|warning|info|debug|fault|notice|log)`, String.raw`\breject\w*`, String.raw`\bresolve`, String.raw`\bnotifyListeners`, String.raw`\bfatalError`,
        String.raw`\bpreconditionFailure`, String.raw`\bassertionFailure`, String.raw`String(?=\s*\(\s*(?:describing|reflecting|format)\s*:)`, String.raw`NSString(?=\s*\(\s*format\s*:)`];
    default:
      return [String.raw`\bNSLog`, String.raw`\bos_log\w*`, String.raw`\bRCTLog\w*`, String.raw`\bNSAssert`, String.raw`\breject\w*`, String.raw`\bresolve`, String.raw`\bnotifyListeners`,
        String.raw`\bstringWithFormat`, String.raw`\binitWithFormat`, String.raw`\bappendFormat`, String.raw`\bNSLogv`];
  }
}

/** Span of the argument list that starts at the open char right after `from`; returns [start, end) or null. */
function argSpan(skel, from, kind) {
  if (kind === '(') {
    let depth = 0;
    for (let i = from; i < skel.length; i++) {
      const c = skel[i];
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) return [from + 1, i];
      }
    }
    return [from + 1, skel.length];
  }
  // objc message send: from the ':' to the enclosing ']'
  let depth = 0;
  for (let i = from; i < skel.length; i++) {
    const c = skel[i];
    if (c === '[') depth++;
    else if (c === ']') {
      if (depth === 0) return [from + 1, i];
      depth--;
    }
  }
  return [from + 1, skel.length];
}

export function scanText(text, lang, file = '<text>') {
  const { code, skel } = lex(text, lang);
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (idx) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const srcLines = text.split('\n');
  const seen = new Set();
  const findings = [];
  const report = (idx, rule) => {
    const line = lineOf(idx);
    const k = `${line}:${rule}`;
    if (seen.has(k)) return;
    seen.add(k);
    findings.push({ file, line, rule, text: (srcLines[line - 1] ?? '').trim().slice(0, 160) });
  };
  const baseNames = collectNames(skel, lang, code);
  runRules(skel, code, lang, baseNames, [], 0, report);
  for (const sc of errorScopes(skel, lang)) {
    runRules(skel.slice(sc.start, sc.end), code.slice(sc.start, sc.end), lang, [...baseNames, ...sc.extra], sc.implicit, sc.start, report, sc.onlySink);
  }
  return findings.sort((x, y) => x.line - y.line || (x.rule < y.rule ? -1 : 1));
}

function runRules(skel, code, lang, names, implicit, base, reportAt, onlySink = false) {
  const alt = names.map(escRe).join('|');
  // Implicit names (Kotlin `it`, Swift `$0`) count as the failure only when used BARE: `it.id` / `$0.count` are not the failure itself.
  const altS = [...names.map(escRe), ...implicit.map((n) => `${escRe(n)}(?!\\s*\\??\\s*\\.)`)].join('|');
  const s = allowedStripped(skel, lang, alt);
  const report = (idx, rule) => reportAt(base + idx, rule);
  const each = (re, text_, rule) => {
    for (const m of text_.matchAll(re)) report(m.index, rule);
  };

  // reflective-message: reads literal text, so it runs on `code` (comments blanked, strings kept)
  each(/["'`](?:getMessage|getLocalizedMessage|localizedDescription)["'`]/g, code, 'reflective-message');

  // message-accessor (skipped for generic Swift callbacks: only a sink-call pass counts there)
  if (!onlySink) {
  if (lang === 'java' || lang === 'kotlin') {
    each(/\.\s*(?:getMessage|getLocalizedMessage|printStackTrace|stackTraceToString)\s*\(/g, s, 'message-accessor');
    each(/\bgetStackTraceString\s*\(/g, s, 'message-accessor');
    each(new RegExp(`\\b(?:${alt})\\s*\\??\\s*\\.\\s*(?:message|localizedMessage|toString\\s*\\()`, 'g'), s, 'message-accessor');
    // Kotlin implicit `it`: `.message`/`.localizedMessage`/`.stackTraceToString()` are flagged everywhere; `.toString()` and bare `it`
    // only inside the error callbacks found by errorScopes (or as an argument of a sink call, below).
    if (lang === 'kotlin') {
      const tail = implicit.includes('it') ? 'message|localizedMessage|toString\\s*\\(|stackTraceToString\\s*\\(' : 'message|localizedMessage|stackTraceToString\\s*\\(';
      each(new RegExp(`(?<![\\w$.])it\\s*\\??\\s*\\.\\s*(?:${tail})`, 'g'), s, 'message-accessor');
    }
  } else if (lang === 'swift' || lang === 'objc') {
    each(/\b(?:localizedDescription|localizedFailureReason|localizedRecoverySuggestion|debugDescription)\b/g, s, 'message-accessor');
    each(new RegExp(`(?<![\\w$])(?:${alt})\\s*\\??\\s*\\.\\s*(?:reason|description|callStackSymbols)\\b`, 'g'), s, 'message-accessor');
    each(new RegExp(`\\[\\s*(?:${alt})\\s+(?:reason|description|callStackSymbols)\\s*\\]`, 'g'), s, 'message-accessor');
    // (error as CustomStringConvertible).description / (err as NSError).userInfo: a cast between the name and the member
    each(new RegExp(`\\(\\s*(?:${alt})\\s+as[?!]?\\s+[\\w.]+\\s*\\)\\s*\\??\\s*\\.\\s*(?:description|debugDescription|userInfo|localizedDescription|reason)\\b`, 'g'), s, 'message-accessor');
  } else {
    each(new RegExp(`\\b(?:${alt})\\s*\\??\\s*\\.\\s*(?:message|stack|reason|toString\\s*\\()`, 'g'), s, 'message-accessor');
    each(new RegExp(`\\[\\s*(?:${alt})\\s*\\]\\s*\\.\\s*(?:join|toString)\\s*\\(`, 'g'), s, 'error-stringified');
    each(new RegExp(`\\b(?:${alt})\\s*\\??\\s*\\[\\s*["'\`](?:message|stack)["'\`]\\s*\\]`, 'g'), code, 'message-accessor');
    // function-reference forms: p.catch(console.error), p.catch(reject), p.then(ok, reject): the failure is handed straight to a sink
    const SINK_REF = /^\s*(?:console\s*\.\s*\w+(?:\s*\.\s*bind\s*\([^)]*\))?|reject\w*|Promise\s*\.\s*reject|logger\s*\.\s*\w+|log|warn|print|notifyListeners)\s*$/;
    for (const m of s.matchAll(/\.\s*(catch|then)\s*\(/g)) {
      const [a, b] = argSpan(s, m.index + m[0].length - 1, '(');
      const args = splitTop(s.slice(a, b));
      const handler = m[1] === 'catch' ? args[0] : args[1];
      if (handler !== undefined && SINK_REF.test(handler)) report(a, 'error-in-sink-call');
    }
    // destructuring an error: const { message } = oops
    each(new RegExp(`\\b(?:const|let|var)\\s*\\{[^}]*\\}\\s*=\\s*(?:${alt})(?![\\w$])`, 'g'), s, 'message-accessor');
  }

  }

  // error-in-sink-call
  const nameRe = new RegExp(`(?<![\\w$])(${altS})(?![\\w$])`, 'g');
  // `r.error` is a member of something else, not a variable; but `.exception` / `.cause` / `.throwable` members ARE error-valued.
  const MEMBER_ERRORS = new Set(['exception', 'cause', 'throwable']);
  for (const callee of sinkCallees(lang)) {
    const kinds = lang === 'objc' ? ['(', ':'] : ['('];
    for (const kind of kinds) {
      const re = new RegExp(`(?:${callee})\\s*(\\${kind})`, 'g');
      for (const m of s.matchAll(re)) {
        const open = m.index + m[0].length - 1;
        const [a, b] = argSpan(s, open, kind);
        const span = s.slice(a, b);
        if (lang === 'ts' && /\.\s*reason\b/.test(span)) report(a, 'error-in-sink-call');
        if (lang === 'kotlin' && /(?<![\w$.])it\s*\??\s*\.\s*(?:message\b|localizedMessage\b)/.test(span)) report(a, 'error-in-sink-call');
        // Java Tasks: task.getException() / x.getCause() are Throwables
        if ((lang === 'java' || lang === 'kotlin') && /\b(?:getException|getCause)\s*\(\s*\)/.test(span)) report(a, 'error-in-sink-call');
        for (const nm of span.matchAll(nameRe)) {
          const before = span.slice(0, nm.index).trimEnd().slice(-1);
          if (before === '.' && !MEMBER_ERRORS.has(nm[1])) continue;
          const after = span.slice(nm.index + nm[0].length);
          const isKey = lang !== 'objc' && /^\s*:(?!:)/.test(after) && (before === '{' || before === ',' || before === '(' || before === '');
          const codeOnly = /^(?:\s+as[?!]?\s+[\w.]+\s*\))?\s*\??\s*\.\s*(?:code|domain)\b/.test(after);
          if (isKey || codeOnly) continue;
          report(a + nm.index, 'error-in-sink-call');
          break;
        }
      }
    }
  }

  if (onlySink) return;
  // error-concat
  each(new RegExp(`["'\`]\\s*\\+\\s*(?<![\\w$.])(?:${altS})(?![\\w$])`, 'g'), s, 'error-concat');
  each(new RegExp(`(?<![\\w$.])(?:${altS})\\s*\\+(?![+=])\\s*["'\`]`, 'g'), s, 'error-concat');
  each(new RegExp(`\\+=\\s*(?<![\\w$.])(?:${altS})(?![\\w$])`, 'g'), s, 'error-concat');

  // error-interpolation
  if (lang === 'kotlin') {
    each(new RegExp(`\\$(?:${altS})(?![\\w$])`, 'g'), s, 'error-interpolation');
    each(new RegExp(`\\$\\{\\s*(?<![\\w$.])(?:${altS})\\s*\\}`, 'g'), s, 'error-interpolation');
  } else if (lang === 'ts') {
    each(new RegExp(`\\$\\{\\s*(?:${altS})\\s*\\}`, 'g'), s, 'error-interpolation');
  } else if (lang === 'swift') {
    each(new RegExp(`\\\\#*\\(\\s*(?:${altS})(?![\\w$])(?!\\s*\\.\\s*(?:domain|code)\\b)`, 'g'), s, 'error-interpolation');
  }
}

// ------------------------------------------------------------------------------------------------------------------- package

function walkFiles(dir, out) {
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name === '.git') continue;
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) out.push({ path: p, symlink: true });
    else if (st.isDirectory()) walkFiles(p, out);
    else out.push({ path: p });
  }
}

export function classify(file) {
  const base = basename(file);
  const ext = extname(file).toLowerCase();
  if (LANG_BY_EXT[ext]) return { kind: 'scan', lang: LANG_BY_EXT[ext] };
  if (GAP_EXT.has(ext)) return { kind: 'gap' };
  if (INERT_EXT.has(ext) || INERT_NAMES.has(base)) return { kind: 'inert' };
  return { kind: 'unreadable' };
}

export function scanPackage(pkgDir, { strict = false, allowAbsent = false, allowGaps = [] } = {}) {
  const root = resolve(pkgDir);
  const pkgJson = join(root, 'package.json');
  if (!existsSync(pkgJson)) throw new Error('no package.json in the package directory');
  const pkg = JSON.parse(readFileSync(pkgJson, 'utf8'));
  const listed = Array.isArray(pkg.files) ? pkg.files : [];
  const entries = [...new Set([...listed, 'src'])];
  const files = [];
  const absent = [];
  for (const entry of entries) {
    const p = join(root, entry);
    if (!existsSync(p)) {
      absent.push(entry);
      continue;
    }
    const st = lstatSync(p);
    if (st.isDirectory()) walkFiles(p, files);
    else files.push({ path: p, symlink: st.isSymbolicLink() });
  }
  const seen = new Set();
  const result = { findings: [], scanned: [], gaps: [], inert: [], unreadable: [], absent, ok: true };
  for (const f of files) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    const rel = relative(root, f.path).split(sep).join('/');
    if (f.symlink) {
      result.unreadable.push({ file: rel, why: 'symbolic link (target not verified)' });
      continue;
    }
    const c = classify(f.path);
    if (c.kind === 'gap') result.gaps.push(rel);
    else if (c.kind === 'inert') result.inert.push(rel);
    else if (c.kind === 'unreadable') result.unreadable.push({ file: rel, why: 'language or extension the scanner cannot read' });
    else {
      try {
        const text = readFileSync(f.path, 'utf8');
        result.findings.push(...scanText(text, c.lang, rel));
        result.scanned.push(rel);
      } catch (thrown) {
        // Only the lexer's own message (a fixed phrase and a line number) is reported; nothing from the file content.
        result.unreadable.push({ file: rel, why: thrown instanceof LexError ? thrown.message : 'unreadable file' });
      }
    }
  }
  result.ok = result.findings.length === 0 && result.unreadable.length === 0 && result.scanned.length > 0 && !(strict && ((!allowAbsent && absent.length > 0) || result.gaps.some((g) => !allowGaps.includes(extname(g).toLowerCase()))));
  return result;
}

export function main(argv) {
  const known = (a) => a === '--strict' || a === '--json' || a === '--allow-absent' || a.startsWith('--allow-gaps=');
  const unknown = argv.filter((a) => a.startsWith('--') && !known(a));
  if (unknown.length > 0) {
    process.stderr.write('raw-messages: unknown option (known: --strict --json --allow-absent --allow-gaps=<ext,...>)\n');
    return 2;
  }
  const args = argv.filter((a) => !a.startsWith('--'));
  const strict = argv.includes('--strict');
  const allowAbsent = argv.includes('--allow-absent');
  const gapsArg = argv.find((a) => a.startsWith('--allow-gaps='));
  const allowGaps = gapsArg ? gapsArg.slice('--allow-gaps='.length).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean) : [];
  const asJson = argv.includes('--json');
  if (args.length !== 1) {
    process.stderr.write('usage: raw-messages.mjs <package-dir> [--strict] [--json]\n');
    return 2;
  }
  const dir = [resolve(args[0]), resolve(NEXT_ROOT, args[0])].find((d) => existsSync(join(d, 'package.json')));
  if (!dir) {
    process.stderr.write('raw-messages: package directory not found (no package.json)\n');
    return 2;
  }
  let r;
  try {
    r = scanPackage(dir, { strict, allowAbsent, allowGaps });
  } catch {
    process.stderr.write('raw-messages: cannot read the package\n');
    return 2;
  }
  if (asJson) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else {
    for (const f of r.findings) process.stdout.write(`${f.file}:${f.line}  ${f.rule}  ${f.text}\n`);
    for (const u of r.unreadable) process.stdout.write(`${u.file}  UNREADABLE  ${u.why}\n`);
    for (const g of r.gaps) process.stdout.write(`${g}  not scanned (known gap)\n`);
    for (const a of r.absent) process.stdout.write(`${a}  absent${strict && !allowAbsent ? ' (strict: failure)' : ' (warning)'}\n`);
    process.stdout.write(`raw-messages: ${r.scanned.length} files scanned, ${r.findings.length} findings, ${r.unreadable.length} unreadable\n`);
  }
  if (r.scanned.length === 0) {
    process.stderr.write('raw-messages: nothing was scanned\n');
    return 1;
  }
  return r.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
