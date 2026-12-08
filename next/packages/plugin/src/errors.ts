// Customer error reporting (contract A27): JS errors become a name, a message and parsed frames that native reports through the SDK's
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

const V8_FRAME = /^\s*at (?:(.*?) \()?(.+?):(\d+):(\d+)\)?\s*$/;
const LOCATION_FRAME = /^(?:(.*?)@)?(.+?):(\d+):(\d+)\s*$/;

function frameFrom(m: RegExpExecArray): Frame {
  return { function: m[1] ?? '', file: m[2] ?? '', line: Number(m[3]), column: Number(m[4]) };
}

/** Frames of a V8 (`at f (file:1:2)`) or JavaScriptCore / SpiderMonkey (`f@file:1:2`) stack, at most MAX_FRAMES. Never throws. */
export function parseStack(stack: unknown): Frame[] {
  if (typeof stack !== 'string' || stack === '') return [];
  const lines = stack.split('\n');
  const v8 = lines.some((l) => /^\s*at /.test(l));
  const out: Frame[] = [];
  for (const line of lines) {
    if (out.length >= MAX_FRAMES) break;
    const m = (v8 ? (/^\s*at /.test(line) ? V8_FRAME : /$^/) : LOCATION_FRAME).exec(line);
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
}

export interface ErrorDeps {
  readonly bridge: () => BugseeWrapperBridge;
  readonly supported: boolean;
  readonly sink?: DiagnosticSink;
}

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
  };
}

export interface EventTargetLike {
  addEventListener(type: string, listener: (event: never) => void): void;
  removeEventListener(type: string, listener: (event: never) => void): void;
}

/**
 * Reports window `error` events and unhandled promise rejections through `report`, until the returned function is called.
 * A failing report is swallowed here: the capture path must never create an error of its own.
 */
export function installGlobalCapture(target: EventTargetLike, report: (thrown: unknown) => Promise<void>): () => void {
  const onError = (event: { error?: unknown; message?: unknown }): void => {
    const thrown = event.error !== undefined && event.error !== null ? event.error : event.message;
    void report(thrown).catch(() => undefined);
  };
  const onRejection = (event: { reason?: unknown }): void => {
    void report(event.reason).catch(() => undefined);
  };
  target.addEventListener('error', onError as never);
  target.addEventListener('unhandledrejection', onRejection as never);
  return () => {
    target.removeEventListener('error', onError as never);
    target.removeEventListener('unhandledrejection', onRejection as never);
  };
}
