// Interfaces the core needs from other packages or from the host. The orchestrator wires the real
// implementations; core never imports src/privacy.

/** A21 page token, as the privacy registry's publisher needs it. Implemented by LifecycleHub. */
export interface PageTokenSource {
  /** Last page generation read from native; undefined until a read succeeded. */
  page(): number | undefined;
  /** Re-reads it (getStatus). A rejection or malformed answer yields undefined. Never throws. */
  refreshPage(): Promise<number | undefined>;
  /** A22: called with the new page on every native pageChanged event. Returns an unsubscribe function. */
  onPageChanged(listener: (page: number) => void): () => void;
}

/** Safe JSON encoding (contract rules): lone UTF-16 surrogates in keys and values become U+FFFD. */
export interface Safety {
  toJsonText(value: unknown): string;
}

/**
 * Diagnostic sink. A line names an operation and, at most, an error CLASS (contract rules). The core
 * never writes to `console`; with no sink installed it is silent.
 */
export type DiagnosticSink = (line: string) => void;

/** Timer functions, injectable; the defaults read globalThis at call time so fake timers work. */
export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const defaultTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * A string that is safe to cross the bridge: lone surrogates replaced. Capacitor encodes
 * every call as JSON on its way native, so plain string arguments need the same treatment as JSON
 * text fields. Throws (fails closed) if the injected Safety does not yield a JSON string.
 */
export function cleanText(safety: Safety, text: string): string {
  const parsed: unknown = JSON.parse(safety.toJsonText(text));
  if (typeof parsed !== 'string') throw new TypeError('unsafe'); // fail closed: never fall back to the raw text
  return parsed;
}
