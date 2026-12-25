// Customer error reporting (contract A30, A43): JS errors become one document (name, message, parsed frames, causes, signature, debug ids)
// that native reports through the SDK's exception API under the CapacitorWebException marker. Nothing here reads a native message; a hostile error object (throwing getters) never breaks the caller.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
import { replaceLoneSurrogates, toJsonText } from './privacy/index.js';
import { sha1Hex } from './sha1.js';

export interface Frame {
  readonly function: string;
  /** The script URL or path without its query string and fragment (`stripQuery`, A43): scheme, host and path as the engine wrote them. */
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** The debug id of the bundle this frame's file belongs to, when `globalThis._bugseeDebugIds` names one (A43). */
  readonly debug_id?: string;
}

export interface ExceptionNode {
  readonly name: string;
  readonly message: string;
  readonly frames: readonly Frame[];
  readonly cause?: ExceptionNode;
}

/** The document native forwards verbatim as the exception's reason (A43). */
export interface ExceptionDocument extends ExceptionNode {
  /** Stable across rebuilds (origin and bundler content hashes removed); different for handled and unhandled. */
  readonly signature: string;
  /** File (as sent in `frames`, query and fragment removed) to debug id, for the files named by a frame. Absent when there are none. */
  readonly debug_ids?: Readonly<Record<string, string>>;
}

/** What `logException` and `logUnhandledException` send over the bridge (A43): the document as JSON text, plus the options. */
export interface ExceptionPayload {
  readonly document: string;
  readonly domain?: string;
  readonly skipFrames?: number;
}

export interface ExceptionOptions {
  /** Recorded with the report. Ignored when empty. */
  readonly domain?: string;
  /** Top frames left out of the issue signature. Ignored when negative or not an integer. */
  readonly skipFrames?: number;
}

/** Frames in the whole document, the cause chain included (the root's frames first). */
export const MAX_FRAMES = 64;
export const MAX_MESSAGE = 4096;
/** Causes followed below the root. */
export const MAX_CAUSE_DEPTH = 4;
/** A frame's function name and file are cut to this many characters. */
export const MAX_FRAME_TEXT = 512;
/** The document text never exceeds this (native accepts up to 256 KiB); one that would is replaced by a minimal one (name, short message, no frames). */
export const MAX_DOCUMENT = 192 * 1024;
const MAX_NAME = 256;
const MAX_DOMAIN = 256;
/** Registrations of `_bugseeDebugIds` examined (each is parsed once, and the search stops when every frame file has an id). */
const MAX_DEBUG_ID_ENTRIES = 4096;
const MAX_DEBUG_ID = 256;
/** The largest `skipFrames` sent: both SDKs' bridges take it (iOS drops 1e9 and more, Android rejects above 2^31-1), and it already skips every frame. */
const MAX_SKIP_FRAMES_SENT = 999_999_999;
/** The marker native reports these exceptions under (A43). Never change it: the backend will route on it. */
export const EXCEPTION_MARKER = 'CapacitorWebException';

/** Only this much of a stack is inspected, and longer lines are skipped: the frame patterns backtrack on long non-matching input. */
export const MAX_STACK_TEXT = 64 * 1024;
export const MAX_FRAME_LINE = 2048;
const MAX_INT32 = 0x7fffffff;

const V8_FRAME = /^\s*at (?:(.*?) \()?(.+?):(\d+):(\d+)\)?\s*$/;
const LOCATION_FRAME = /^(?:(.*?)@)?(.+?):(\d+):(\d+)\s*$/;

/** A line or column native can hold (a 32-bit integer); anything else becomes 0 (unknown) so the report is still sent. */
function position(digits: string | undefined): number {
  const n = Number(digits);
  return Number.isSafeInteger(n) && n <= MAX_INT32 ? n : 0;
}

/** At most `max` UTF-16 units, never ending inside a surrogate pair, with any lone surrogate replaced (so two different texts cannot become one). */
function cut(value: string, max: number): string {
  let out = value;
  if (out.length > max) {
    const last = out.charCodeAt(max - 1);
    out = out.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
  }
  return replaceLoneSurrogates(out);
}

function frameFrom(m: RegExpExecArray): Frame {
  return { function: cut(m[1] ?? '', MAX_FRAME_TEXT), file: cut(m[2] ?? '', MAX_FRAME_TEXT), line: position(m[3]), column: position(m[4]) };
}

/** A scheme and `//`, matched at `lastIndex` (sticky: no slice of a long line per `@`): where a file starts after a function name that holds an `@`. */
const SCHEME_AT = /(?:blob:)?[a-z][a-z0-9+.-]*:\/\//iy;
/** An absolute or protocol-relative path, matched at `lastIndex`: a `/` that does not start SpiderMonkey's `/<` anonymous-function marker, or `//<`. */
const PATH_AT = /\/(?!\/?<)/y;

function matchesAt(pattern: RegExp, text: string, at: number): boolean {
  pattern.lastIndex = at;
  return pattern.test(text);
}

/**
 * A JavaScriptCore / SpiderMonkey frame line (#188). The first `@` normally separates the function from the file, but a function name
 * can hold an `@` too: JavaScriptCore names `{ '/users/@me': () => {} }` after its key (`/users/@me@capacitor://localhost/a.js:1:2`,
 * `?`, `#` and `@` included). So the line (before `:line:col`) is cut at the first `@` that is followed by a `scheme://`, except for a
 * later `@scheme://` when both hold: what follows the first `@` starts with a `scheme:` or the line starts with
 * a `scheme://`, and a `?` or `#` lies between the first `@` and that later one (it is then part of a query or fragment of the file:
 * `f@about:blank?r=x@https://y`).
 *
 * When there is no such `@`, a line that starts with a `scheme://` is the file with no function of its own (the form `file:1:2`), so an
 * `@` in its query (`https://h/a.js?u=a@b:1:2`), path (`http://localhost:5173/@vite/client:1:2`, `http://h/@/x.js:1:2`), fragment or
 * userinfo no longer puts part of the file into `function`. Any other line is cut at the first `@` followed by a `/` path (not `/<` or
 * `//<`, SpiderMonkey markers) when the text before it holds no `?` or `#` (a query may hold `@/`), and otherwise at its first `@`. The
 * userinfo of a URL is kept as written.
 *
 * The cases that are not told apart (relative or path-only file names, a function name that holds `@scheme://`, an `@` and a `?` before
 * a location, and others) are listed with examples in the Frame parsing bullet of `docs/bridge-contract.md`; each is pinned by a test.
 */
function locationFrame(line: string): Frame | undefined {
  const m = LOCATION_FRAME.exec(line);
  if (m === null) return undefined;
  const fn = m[1];
  if (fn === undefined) return frameFrom(m);
  const text = `${fn}@${m[2] ?? ''}`;
  const cutAt = (at: number): Frame => ({
    function: cut(text.slice(0, at), MAX_FRAME_TEXT),
    file: cut(text.slice(at + 1), MAX_FRAME_TEXT),
    line: position(m[3]),
    column: position(m[4]),
  });
  // an `@scheme://` inside a query or fragment that follows an earlier `@` (`f@about:blank?r=x@https://y`) is part of the file, not a boundary
  const firstAt = text.indexOf('@');
  const afterFirst = text.slice(firstAt + 1);
  const queryAfterFirst = afterFirst.search(/[?#]/);
  // only a file that starts with a `scheme:` (or a whole line that starts with a `scheme://`) can have a query: for a
  // name like `a@b?c`, the `?` is part of the name
  const fileLike = /^[a-z][a-z0-9+.-]*:/i.test(afterFirst) || matchesAt(SCHEME_AT, text, 0);
  const queryBoundary = queryAfterFirst < 0 || !fileLike ? Infinity : firstAt + 1 + queryAfterFirst;
  for (let i = firstAt; i >= 0 && i < queryBoundary; i = text.indexOf('@', i + 1)) if (matchesAt(SCHEME_AT, text, i + 1)) return cutAt(i);
  // a line that starts with a `scheme://` and has no `@scheme://` is a file with no function of its own
  if (matchesAt(SCHEME_AT, text, 0)) return { function: '', file: cut(text, MAX_FRAME_TEXT), line: position(m[3]), column: position(m[4]) };
  // a query or fragment may hold `@/`: a `/` path counts only before the first `?` or `#`
  const queryAt = text.search(/[?#]/);
  for (let i = text.indexOf('@'); i >= 0 && (queryAt < 0 || i < queryAt); i = text.indexOf('@', i + 1)) if (matchesAt(PATH_AT, text, i + 1)) return cutAt(i);
  return frameFrom(m);
}

/**
 * A script file name as it is sent (A43): everything from the first `?` or `#` removed, so a signed token, a dev-server stamp or a cache
 * buster in a script URL never reaches an exception document (a stack that the app itself logs, or a URL inside a message, is not touched). Scheme, host and path stay (`capacitor://localhost/assets/app.js`). An encoded `%3F` or
 * `%23` is part of the path and stays. The rule is the same for every file name: a `blob:` URL (its query or fragment, if any) is cut like
 * the others, a `data:` URL is cut at its first `?` or `#` (so what follows is dropped, never kept), and `<anonymous>`, `[native code]`
 * and an empty name have neither and are unchanged. A V8 eval frame (`eval at f (https://h/a.js?v=1:1:1), <anonymous>`) is cut the same way
 * and so loses its tail. A name that is only a query or a fragment becomes empty.
 */
export function stripQuery(file: string): string {
  const q = file.search(/[?#]/);
  return q >= 0 ? file.slice(0, q) : file;
}

/** Frames of a V8 (`at f (file:1:2)`) or JavaScriptCore / SpiderMonkey (`f@file:1:2`) stack, at most MAX_FRAMES, with the file as written (query included). Never throws. */
function parseFrames(stack: unknown): Frame[] {
  if (typeof stack !== 'string' || stack === '') return [];
  const lines = (stack.length > MAX_STACK_TEXT ? stack.slice(0, MAX_STACK_TEXT) : stack).split('\n').filter((l) => l.length <= MAX_FRAME_LINE);
  const v8 = lines.some((l) => /^\s*at /.test(l));
  const out: Frame[] = [];
  for (const line of lines) {
    if (out.length >= MAX_FRAMES) break;
    let frame: Frame | undefined;
    if (!v8) frame = locationFrame(line);
    else if (/^\s*at /.test(line)) {
      const m = V8_FRAME.exec(line);
      if (m) frame = frameFrom(m);
    }
    if (frame) out.push(frame);
  }
  return out;
}

/** Frames of a stack as they are sent: the same as `parseFrames`, with the query and fragment of every file name removed (`stripQuery`). */
export function parseStack(stack: unknown): Frame[] {
  return parseFrames(stack).map((f) => ({ ...f, file: stripQuery(f.file) }));
}

function read(get: () => unknown): unknown {
  try {
    return get();
  } catch {
    return undefined;
  }
}

function text(value: unknown, max: number): string {
  try {
    return cut(typeof value === 'string' ? value : String(value), max);
  } catch {
    return '';
  }
}

// ---- stable signature -------------------------------------------------------------------------------------

const ORIGIN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*/;
const VITE_HASH = /[-.]([A-Za-z0-9_-]{8})(\.[cm]?js)$/;
const WEBPACK_HASH = /[-.]([0-9a-f]{8,32})((?:\.chunk)?\.[cm]?js)$/;

/** A file without its origin, query, fragment and bundler content hash, so one error groups across builds and hosts. */
export function stableFile(file: string): string {
  const f = stripQuery(file.replace(ORIGIN, ''));
  const slash = f.lastIndexOf('/') + 1;
  let base = f.slice(slash);
  base = base.replace(VITE_HASH, (all, hash: string, ext: string) => (/[0-9A-Z]/.test(hash) ? ext : all));
  base = base.replace(WEBPACK_HASH, (all, hash: string, ext: string) => (/[0-9]/.test(hash) ? ext : all));
  return f.slice(0, slash) + base;
}

/** `skip` leaves that many top frames of the ROOT error out of the signature (the `skipFrames` option); they stay in the document. */
function signatureOf(root: ExceptionNode, handled: boolean, skip = 0): string {
  const parts: string[] = [handled ? 'handled' : 'unhandled'];
  for (let node: ExceptionNode | undefined = root; node; node = node.cause) {
    const frames = node === root && skip > 0 && skip < node.frames.length ? node.frames.slice(skip) : node.frames;
    parts.push(node.name);
    if (frames.length === 0) parts.push(node.message.replace(/[0-9]+/g, '#').slice(0, 256));
    for (const f of frames) parts.push(`${f.function}|${stableFile(f.file)}|${f.line}|${f.column}`);
  }
  return sha1Hex(parts.join('\n'));
}

// ---- debug ids ----------------------------------------------------------------------------------------------

/** The file of a registration's stack text (its top frame), by stack text; parsing each text once serves every later error. Bounded. */
const registrationFiles = new Map<string, string | null>();

function registrationFile(stack: string): string | null {
  const known = registrationFiles.get(stack);
  if (known !== undefined) return known;
  const file = parseFrames(stack)[0]?.file ?? null;
  if (registrationFiles.size >= MAX_DEBUG_ID_ENTRIES) registrationFiles.clear();
  registrationFiles.set(stack, file);
  return file;
}

/** Debug ids of the frame files, found by `ids.get(file)`: the registration of that exact file (query included) first, else the first one for the same file without query and fragment. */
interface DebugIds {
  readonly size: number;
  get(file: string): string | undefined;
}

/**
 * Debug ids of `wanted` (files as written in the frames), from `globalThis._bugseeDebugIds` (stack text to id). A registration's file is
 * the top frame of its stack text. A frame takes the id registered for its exact file (query and fragment included, so two builds of one
 * path told apart by a query keep their own ids); a file with no such registration takes the first one for the same path. Empty when
 * absent; when unreadable partway, the ids read so far are kept. Never throws.
 */
function readDebugIds(wanted: ReadonlySet<string>): DebugIds {
  const exact = new Map<string, string>();
  const byPath = new Map<string, string>();
  const reader: DebugIds = {
    get size() {
      return exact.size + byPath.size;
    },
    get: (file) => exact.get(file) ?? byPath.get(stripQuery(file)),
  };
  if (wanted.size === 0) return reader;
  const paths = new Set<string>();
  for (const file of wanted) paths.add(stripQuery(file));
  try {
    const registration = (globalThis as { _bugseeDebugIds?: unknown })._bugseeDebugIds;
    if (registration === null || typeof registration !== 'object') return reader;
    const stacks = Object.keys(registration);
    for (let i = 0; i < stacks.length && i < MAX_DEBUG_ID_ENTRIES && exact.size < wanted.size; i++) {
      const stack = stacks[i] as string;
      const id = (registration as Record<string, unknown>)[stack];
      if (typeof id !== 'string' || id === '' || id.length > MAX_DEBUG_ID) continue;
      const file = registrationFile(stack);
      if (file === null) continue;
      if (wanted.has(file) && !exact.has(file)) exact.set(file, id);
      const path = stripQuery(file);
      if (paths.has(path) && !byPath.has(path)) byPath.set(path, id);
    }
  } catch {
    // an unreadable registration means no debug ids
  }
  return reader;
}

// ---- the document -------------------------------------------------------------------------------------------

function nameOf(subject: unknown): string {
  const isObject = subject !== null && typeof subject === 'object';
  const rawName = isObject ? read(() => (subject as { name?: unknown }).name) : undefined;
  return typeof rawName === 'string' && rawName !== '' ? cut(rawName, MAX_NAME) : 'Error';
}

function nodeOf(subject: unknown, budget: { frames: number }, seen: Set<unknown>, depth: number): ExceptionNode {
  const isObject = subject !== null && typeof subject === 'object';
  // `instanceof` runs the value's own prototype lookup, which a revoked Proxy makes throw: such a value is described like any other non-Error
  const isError = read(() => subject instanceof Error) === true;
  const message = text(isError ? read(() => (subject as Error).message) : subject, MAX_MESSAGE);
  const all = isObject ? parseFrames(read(() => (subject as { stack?: unknown }).stack)) : [];
  const frames = all.slice(0, Math.max(0, budget.frames));
  budget.frames -= frames.length;
  const node = { name: nameOf(subject), message, frames };
  if (!isObject || depth >= MAX_CAUSE_DEPTH) return node;
  seen.add(subject);
  const cause = read(() => (subject as { cause?: unknown }).cause);
  if (cause === undefined || cause === null || seen.has(cause)) return node;
  return { ...node, cause: nodeOf(cause, budget, seen, depth + 1) };
}

/**
 * The node as it is sent: every frame's file without its query and fragment (A43), and its `debug_id` when the exact file as written
 * (query included, so the id stays exact per frame) has one. `used` maps the SENT file name to an id; two files that differ only by a
 * query share one key, which keeps the first id in frame order.
 */
function publish(node: ExceptionNode, ids: DebugIds, used: Record<string, string>): ExceptionNode {
  const frames = node.frames.map((f): Frame => {
    const file = stripQuery(f.file);
    const id = ids.size > 0 ? ids.get(f.file) : undefined;
    if (id === undefined) return file === f.file ? f : { ...f, file };
    if (!(file in used)) used[file] = id;
    return { ...f, file, debug_id: id };
  });
  return { name: node.name, message: node.message, frames, ...(node.cause ? { cause: publish(node.cause, ids, used) } : {}) };
}

function frameFiles(node: ExceptionNode | undefined, into: Set<string>): Set<string> {
  for (let n = node; n; n = n.cause) for (const f of n.frames) into.add(f.file);
  return into;
}

/** The document for any thrown value. A hostile value yields a plain `Error` with no frames. `skipFrames` only shapes the signature. */
export function buildDocument(subject: unknown, handled: boolean, skipFrames = 0): ExceptionDocument {
  const node = nodeOf(subject, { frames: MAX_FRAMES }, new Set(), 0);
  const ids = readDebugIds(frameFiles(node, new Set()));
  // no prototype: a frame file named `__proto__` is an ordinary key, not the object's prototype
  const used: Record<string, string> = Object.create(null) as Record<string, string>;
  const root = publish(node, ids, used);
  return { ...root, signature: signatureOf(root, handled, skipFrames), ...(Object.keys(used).length > 0 ? { debug_ids: used } : {}) };
}

/**
 * The document text, never longer than MAX_DOCUMENT. One over the limit (only a hostile mix of control characters, which JSON writes as
 * six characters each, very long names and many debug ids gets there) keeps its signature and its own frames and loses the causes and
 * the debug ids; if that is still too long it keeps only the name, a short message and the signature. The signature is always the one
 * of the full document.
 */
function documentText(subject: unknown, handled: boolean, skipFrames: number): string {
  const full = buildDocument(subject, handled, skipFrames);
  const text = toJsonText(full);
  if (text.length <= MAX_DOCUMENT) return text;
  const frames = full.frames.map(({ debug_id: _dropped, ...frame }): Frame => frame);
  const slim = toJsonText({ name: full.name, message: full.message, frames, signature: full.signature });
  if (slim.length <= MAX_DOCUMENT) return slim;
  return toJsonText({ name: full.name, message: cut(full.message, 256), frames: [], signature: full.signature });
}

/** The bridge payload for any thrown value (A43). `handled` only separates the signatures; which SDK entry point is used (error or crash report) is decided by the bridge method called (A55). */
export function buildPayload(subject: unknown, handled: boolean, options?: ExceptionOptions): ExceptionPayload {
  const domain = options?.domain;
  const skip = options?.skipFrames;
  return {
    document: documentText(subject, handled, typeof skip === 'number' && Number.isInteger(skip) && skip >= 0 ? skip : 0),
    ...(typeof domain === 'string' && domain !== '' ? { domain: cut(domain, MAX_DOMAIN) } : {}),
    ...(typeof skip === 'number' && Number.isInteger(skip) && skip >= 0 ? { skipFrames: Math.min(skip, MAX_SKIP_FRAMES_SENT) } : {}),
  };
}

export interface ErrorApi {
  /**
   * Files a handled exception. Rejects with a code only.
   *
   * Android: the report is filed on its own thread, not on the plugin thread, so it is not ordered against other calls. A call made
   * after it (`setAttribute`, `setUserIdentifier`) can run first and the report then carries that state, and a `stop()` issued right
   * after it without awaiting it can run before it is filed: await the promise to order it. Handled reports keep their order among themselves.
   * A queue that is full rejects `bugsee.logException.failed`; a report still queued when the wrapper stops the SDK (`stop()`, the stop inside `relaunch()`, or the one `launch()` runs to retry a failed stop or to clean up after a failed launch; whether or not the stop succeeds) rejects `bugsee.logException.stale`
   * and is not filed. iOS runs it in call order.
   */
  logException(error: unknown, options?: ExceptionOptions): Promise<void>;
  /**
   * Files an exception the app did not handle, as an ERROR report whose document carries the unhandled signature (contract A55). It does NOT
   * file a crash report and does not use the run's single crash slot: the iOS SDK keeps ONE stored crash report per run, and a crash-type
   * report filed here while the app keeps running would displace a later genuine native crash of the same run (issue 193). So a later native crash is kept.
   * In effect it is `logException` with one difference: the document's `signature` is built with "unhandled" instead of "handled" in its hashed input (the value is a hash, not a readable prefix), so an unhandled
   * report and a handled one of the same error are different issues (the public SDK API has no other marker for an unhandled error report). This call takes no `ExceptionOptions`.
   * Before contract A55 the call filed a crash report; it no longer does, on iOS and on Android alike, so it is no longer counted as a crash in crash-free statistics. Web: nothing is sent, as before.
   *
   * What still files crash reports: `setGlobalErrorsAsCrash(true)` makes the global capture (window errors, unhandled rejections) use the SDK's crash
   * path. That opt-in is unchanged: on iOS only the last crash report of a run is kept, so with it on a crash filed by the capture can still displace a later native crash.
   *
   * Ordering: it is filed through the same path as `logException` (on Android the handled lane, so reports keep their order among themselves and
   * await the promise to order it against other calls; a full queue rejects `bugsee.logUnhandledException.failed`, and a report still queued when the wrapper stops the SDK
   * (`stop()`, the stop inside `relaunch()`, or the one `launch()` runs to retry a failed stop or to clean up after a failed launch; whether or not the stop succeeds) rejects `bugsee.logUnhandledException.stale`). iOS runs it in call order.
   * Every call becomes its own report (no single-slot limit applies to error reports: seen on an iPhone for handled reports; not checked on Android).
   */
  logUnhandledException(error: unknown): Promise<void>;
  /** Crashes the app through the SDK, to check crash reporting. */
  testNativeCrash(): Promise<void>;
  /**
   * Throws an uncaught `Error` from a fresh task (a zero-delay timer), to check the JavaScript crash path end to end. It returns at once;
   * the error is thrown after the caller has returned, so it cannot be caught by the caller's own `try` / `catch`.
   * After `launch()` the global capture reports it once (an error report, or a crash report after `setGlobalErrorsAsCrash(true)`, A51; your own `logUnhandledException` calls are error reports since A55), unless the `com.bugsee.option.detect.crash` launch
   * option is `false`. Before launch, after `stop()` and on the web nothing is capturing, so the error only reaches the page's own handlers
   * (it is still thrown, so the app's handlers are tested too).
   */
  testJsCrash(): void;
}

export interface ErrorDeps {
  readonly bridge: () => BugseeWrapperBridge;
  readonly supported: boolean;
  readonly sink?: DiagnosticSink;
  /** Runs a callback in a fresh task. Default: `setTimeout(fn, 0)`. Tests pass their own. */
  readonly schedule?: (task: () => void) => void;
}

/** The message of the error `testJsCrash` throws. */
export const TEST_JS_CRASH_MESSAGE = 'Bugsee test JS crash';

/** What the facade needs besides the public API: the crash-type filing the opt-in global capture uses (A51, A55). Never part of the public object. */
export interface ErrorApis {
  readonly api: ErrorApi;
  /** Files a CRASH report through the bridge's `logUnhandledException` (only `setGlobalErrorsAsCrash(true)` does). */
  readonly crash: (error: unknown) => Promise<void>;
}

export function createErrorApi(deps: ErrorDeps): ErrorApis {
  /**
   * `publicOp` names the public call (reject codes and diagnostics use it); `bridgeOp` is the bridge method used; `handled` only picks the
   * signature of the document. Since A55 the public `logUnhandledException` goes through the bridge's `logException` (an error report with
   * the unhandled signature); only the opt-in global capture uses the bridge's `logUnhandledException` (a crash report).
   */
  const send = async (publicOp: 'logException' | 'logUnhandledException', bridgeOp: 'logException' | 'logUnhandledException', handled: boolean, thrown: unknown, options?: ExceptionOptions): Promise<void> => {
    if (!deps.supported) return;
    try {
      const json = toJsonText(buildPayload(thrown, handled, options));
      await deps.bridge()[bridgeOp]({ json });
    } catch (caught) {
      let code = codeOf(caught, publicOp);
      // A native reject names the bridge method; the caller called the public one.
      if (bridgeOp !== publicOp && code.startsWith(`bugsee.${bridgeOp}.`)) code = `bugsee.${publicOp}.${code.slice(`bugsee.${bridgeOp}.`.length)}`;
      try {
        deps.sink?.(`bugsee: ${publicOp} ${code}`);
      } catch {
        // a broken sink must not break the caller
      }
      throw new BugseeError(code);
    }
  };
  const api: ErrorApi = {
    logException: (error, options) => send('logException', 'logException', true, error, options),
    // A55: an ERROR report with the unhandled signature; never the run's single crash slot.
    logUnhandledException: (error) => send('logUnhandledException', 'logException', false, error),
    async testNativeCrash() {
      if (!deps.supported) return;
      try {
        await deps.bridge().testNativeCrash({});
      } catch (caught) {
        const code = codeOf(caught, 'testNativeCrash');
        throw new BugseeError(code);
      }
    },
    testJsCrash() {
      const schedule = deps.schedule ?? ((task) => void setTimeout(task, 0));
      schedule(() => {
        throw new Error(TEST_JS_CRASH_MESSAGE);
      });
    },
  };
  return { api, crash: (error) => send('logUnhandledException', 'logUnhandledException', false, error) };
}

export interface EventTargetLike {
  addEventListener(type: string, listener: (event: never) => void): void;
  removeEventListener(type: string, listener: (event: never) => void): void;
}

/** Global capture (A30): an identical report (same name, message and top frame) is dropped for this long after it was sent. Flutter's limit. */
export const CAPTURE_DUPLICATE_MS = 30_000;
/** Global capture: at most this many reports are sent in any rolling window of CAPTURE_WINDOW_MS. */
export const CAPTURE_MAX_PER_WINDOW = 10;
export const CAPTURE_WINDOW_MS = 60_000;

export interface CaptureOptions {
  /** Receives one `globalCapture dropped <count>` line per window in which reports were dropped. */
  readonly sink?: DiagnosticSink;
  /** Milliseconds clock. Default: `Date.now`. Tests pass their own. */
  readonly now?: () => number;
}

function captureKey(thrown: unknown): string {
  const n = nodeOf(thrown, { frames: 1 }, new Set(), MAX_CAUSE_DEPTH); // name, message and top frame only: no causes, no hashing
  const top = n.frames[0];
  return JSON.stringify([n.name, n.message, top ? [top.function, stripQuery(top.file), top.line, top.column] : null]);
}

/**
 * Reports window `error` events and unhandled promise rejections through `report` (which decides error or crash, A51), until the returned function is called.
 * A failing report is swallowed here: the capture path must never create an error of its own.
 *
 * Throttled so a loop that throws every frame cannot flood native: an identical error within CAPTURE_DUPLICATE_MS of the last time it
 * was sent is dropped (30 s), and at most CAPTURE_MAX_PER_WINDOW reports go out per rolling CAPTURE_WINDOW_MS (10 per 60 s, Flutter's limits). Dropped reports are counted
 * and named in one diagnostic per window (the count only, never error text). Only this path is throttled: the customer's own
 * `logException` / `logUnhandledException` calls are not.
 */
export function installGlobalCapture(target: EventTargetLike, report: (thrown: unknown) => Promise<void>, options: CaptureOptions = {}): () => void {
  const now = options.now ?? (() => Date.now());
  const lastSent = new Map<string, number>();
  let sentAt: number[] = [];
  let dropped = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flushDropped = (): void => {
    timer = undefined;
    if (dropped === 0) return;
    const count = dropped;
    dropped = 0;
    try {
      options.sink?.(`bugsee: globalCapture dropped ${count}`);
    } catch {
      // a broken sink must not break the capture path
    }
  };
  const drop = (): void => {
    dropped += 1;
    if (timer === undefined) timer = setTimeout(flushDropped, CAPTURE_WINDOW_MS);
  };
  const capture = (thrown: unknown): void => {
    const t = now();
    sentAt = sentAt.filter((at) => t - at < CAPTURE_WINDOW_MS);
    for (const [k, at] of lastSent) if (t - at >= CAPTURE_DUPLICATE_MS) lastSent.delete(k);
    const key = captureKey(thrown);
    if (lastSent.has(key) || sentAt.length >= CAPTURE_MAX_PER_WINDOW) return drop();
    lastSent.set(key, t);
    sentAt.push(t);
    void report(thrown).catch(() => undefined);
  };
  const onError = (event: { error?: unknown; message?: unknown }): void => {
    capture(event.error !== undefined && event.error !== null ? event.error : event.message);
  };
  const onRejection = (event: { reason?: unknown }): void => {
    capture(event.reason);
  };
  target.addEventListener('error', onError as never);
  target.addEventListener('unhandledrejection', onRejection as never);
  return () => {
    target.removeEventListener('error', onError as never);
    target.removeEventListener('unhandledrejection', onRejection as never);
    if (timer !== undefined) clearTimeout(timer);
    flushDropped();
  };
}
