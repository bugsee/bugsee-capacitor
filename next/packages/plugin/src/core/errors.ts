// Error handling rules: a reject or a diagnostic line names an operation or an error
// class, never a native message and never a user value. This file holds the only helpers that turn a
// caught value into something printable; nothing else in core reads a caught value's text.
import type { DiagnosticSink } from './deps.js';

const CODE_RE = /^bugsee\.[a-z][A-Za-z0-9-]*\.(invalid|unavailable|failed|stale)$/;
const CLASS_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;

/** The only error type core rejects with. Its message IS the code. */
export class BugseeError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'BugseeError';
    this.code = code;
  }
}

/**
 * The closed reason set of the bridge contract (docs/bridge-contract.md, "Rules for every method"). `stale` exists for
 * `publishSecureRectangles` (A21, re-read the page token) the created-report calls (A37), the span calls (A40) and, on Android, the two error calls (A30: the report was still queued when the wrapper stopped the SDK and was not filed);
 * for the created-report and span calls the handle is gone; it is a SIGNAL, never to be collapsed into `failed`.
 */
export type Reason = 'invalid' | 'unavailable' | 'failed' | 'stale';

export function codeFor(operation: string, reason: Reason): string {
  return `bugsee.${operation}.${reason}`;
}

/** A stable code from a caught value: the bridge's own code when it is well formed, else `failed`. */
export function codeOf(caught: unknown, operation: string): string {
  try {
    const code = (caught as { code?: unknown } | null | undefined)?.code;
    if (typeof code === 'string' && CODE_RE.test(code)) return code;
  } catch {
    // a hostile getter: fall through
  }
  return codeFor(operation, 'failed');
}

/** The class name of a caught value, restricted to identifier characters. */
export function errorClass(caught: unknown): string {
  try {
    if (caught === null || caught === undefined) return 'Unknown';
    const name = (caught as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof name === 'string' && CLASS_RE.test(name)) return name;
  } catch {
    // fall through
  }
  return 'Unknown';
}

/** Emit `bugsee: <operation>` plus an optional class or code. Never throws. */
export function diag(sink: DiagnosticSink | undefined, operation: string, detail?: string): void {
  if (!sink) return;
  try {
    sink(detail ? `bugsee: ${operation} ${detail}` : `bugsee: ${operation}`);
  } catch {
    // a broken sink must not break the caller
  }
}
