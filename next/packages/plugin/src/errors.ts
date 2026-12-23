// Customer error reporting (contract A30): JS errors become a name, a message and parsed frames that native reports through the SDK's
// exception API. Nothing here reads a native message; a hostile error object (throwing getters) never breaks the caller.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
import { toJsonText } from './privacy/index.js';

export interface Frame {
  readonly function: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface ExceptionPayload {
  readonly name: string;
  readonly message: string;
  readonly frames: readonly Frame[];
  readonly domain?: string;
  readonly skipFrames?: number;
}

export interface ExceptionOptions {
  /** Recorded with the report. Ignored when empty. */
  readonly domain?: string;
  /** Top frames left out of the issue signature. Ignored when negative or not an integer. */
  readonly skipFrames?: number;
}

export const MAX_FRAMES = 64;
export const MAX_MESSAGE = 4096;
const MAX_NAME = 256;
const MAX_DOMAIN = 256;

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

function frameFrom(m: RegExpExecArray): Frame {
  return { function: m[1] ?? '', file: m[2] ?? '', line: position(m[3]), column: position(m[4]) };
}

/** Frames of a V8 (`at f (file:1:2)`) or JavaScriptCore / SpiderMonkey (`f@file:1:2`) stack, at most MAX_FRAMES. Never throws. */
export function parseStack(stack: unknown): Frame[] {
  if (typeof stack !== 'string' || stack === '') return [];
  const lines = (stack.length > MAX_STACK_TEXT ? stack.slice(0, MAX_STACK_TEXT) : stack).split('\n').filter((l) => l.length <= MAX_FRAME_LINE);
  const v8 = lines.some((l) => /^\s*at /.test(l));
  const out: Frame[] = [];
  for (const line of lines) {
    if (out.length >= MAX_FRAMES) break;
    const pattern = v8 ? (/^\s*at /.test(line) ? V8_FRAME : undefined) : LOCATION_FRAME;
    const m = pattern?.exec(line);
    if (m) out.push(frameFrom(m));
  }
  return out;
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
    const s = typeof value === 'string' ? value : String(value);
    return s.length > max ? s.slice(0, max) : s;
  } catch {
    return '';
  }
}

/** The payload for any thrown value. A hostile value yields a plain `Error` with no frames. */
export function buildPayload(subject: unknown, options?: ExceptionOptions): ExceptionPayload {
  const isObject = subject !== null && typeof subject === 'object';
  const rawName = isObject ? read(() => (subject as { name?: unknown }).name) : undefined;
  const name = typeof rawName === 'string' && rawName !== '' ? rawName.slice(0, MAX_NAME) : 'Error';
  const message = text(subject instanceof Error ? read(() => subject.message) : subject, MAX_MESSAGE);
  const frames = isObject ? parseStack(read(() => (subject as { stack?: unknown }).stack)) : [];
  const domain = options?.domain;
  const skip = options?.skipFrames;
  return {
    name,
    message,
    frames,
    ...(typeof domain === 'string' && domain !== '' ? { domain: domain.slice(0, MAX_DOMAIN) } : {}),
    ...(typeof skip === 'number' && Number.isInteger(skip) && skip >= 0 ? { skipFrames: skip } : {}),
  };
}

export interface ErrorApi {
  /** Files a handled exception. Rejects with a code only. */
  logException(error: unknown, options?: ExceptionOptions): Promise<void>;
  /** Files an unhandled exception (what the global handlers use). */
  logUnhandledException(error: unknown): Promise<void>;
  /** Crashes the app through the SDK, to check crash reporting. */
  testNativeCrash(): Promise<void>;
  /**
   * Throws an uncaught `Error` from a fresh task (a zero-delay timer), to check the JavaScript crash path end to end. It returns at once;
   * the error is thrown after the caller has returned, so it cannot be caught by the caller's own `try` / `catch`.
   * After `launch()` the global capture reports it once, as an unhandled exception, unless the `com.bugsee.option.detect.crash` launch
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

export function createErrorApi(deps: ErrorDeps): ErrorApi {
  const send = async (op: 'logException' | 'logUnhandledException', thrown: unknown, options?: ExceptionOptions): Promise<void> => {
    if (!deps.supported) return;
    try {
      const json = toJsonText(buildPayload(thrown, options));
      await deps.bridge()[op]({ json });
    } catch (caught) {
      const code = codeOf(caught, op);
      try {
        deps.sink?.(`bugsee: ${op} ${code}`);
      } catch {
        // a broken sink must not break the caller
      }
      throw new BugseeError(code);
    }
  };
  return {
    logException: (error, options) => send('logException', error, options),
    logUnhandledException: (error) => send('logUnhandledException', error),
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
}

export interface EventTargetLike {
  addEventListener(type: string, listener: (event: never) => void): void;
  removeEventListener(type: string, listener: (event: never) => void): void;
}

/** Global capture: an identical report (same name, message and top frame) is dropped for this long after it was sent. */
export const CAPTURE_DUPLICATE_MS = 2000;
/** Global capture: at most this many reports are sent in any rolling window of CAPTURE_WINDOW_MS. */
export const CAPTURE_MAX_PER_WINDOW = 10;
export const CAPTURE_WINDOW_MS = 1000;

export interface CaptureOptions {
  /** Receives one `globalCapture dropped <count>` line per window in which reports were dropped. */
  readonly sink?: DiagnosticSink;
  /** Milliseconds clock. Default: `Date.now`. Tests pass their own. */
  readonly now?: () => number;
}

function captureKey(thrown: unknown): string {
  const p = buildPayload(thrown);
  const top = p.frames[0];
  return JSON.stringify([p.name, p.message, top ? [top.function, top.file, top.line, top.column] : null]);
}

/**
 * Reports window `error` events and unhandled promise rejections through `report`, until the returned function is called.
 * A failing report is swallowed here: the capture path must never create an error of its own.
 *
 * Throttled so a loop that throws every frame cannot flood native: an identical error within CAPTURE_DUPLICATE_MS of the last time it
 * was sent is dropped, and at most CAPTURE_MAX_PER_WINDOW reports go out per rolling CAPTURE_WINDOW_MS. Dropped reports are counted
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
