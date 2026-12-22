// Safety helpers shared by everything that crosses the bridge .
//
// Rules this file exists to enforce:
//  - JSON text sent to native never contains a lone UTF-16 surrogate, in KEYS or VALUES. iOS NSJSONSerialization rejects
//    `\ud800` outright and Android accepts it, so a string cut mid-emoji would drop a whole payload on iOS only.
//    Lone surrogates become U+FFFD, which is what direct string bridging did anyway.
//  - A failure here is a stable CODE, never text derived from the input. `JSON.stringify` puts key names and, on some engines,
//    fragments of the value into its own error message; every such error is caught and replaced by a code-only error.
//  - Rejects are `bugsee.<operation>.<invalid|unavailable|failed>` and nothing else from this module (bridge-contract.md); `stale`
//    (A21, A37) is a native answer to a held handle, never made here.
//  - A caught error is named by CLASS only. Its message is never read.

export type RejectReason = 'invalid' | 'unavailable' | 'failed';

const OPERATION_RE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const REASONS: readonly string[] = ['invalid', 'unavailable', 'failed'];

/** An error whose message IS its code. Nothing derived from an input value is ever stored on it. */
export class CodeOnlyError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'CodeOnlyError';
    this.code = code;
  }
}

/** `bugsee.<op>.<reason>`. `op` is a developer-chosen operation name (letters and digits only). */
export function rejectCode(op: string, reason: RejectReason): string {
  if (typeof op !== 'string' || !OPERATION_RE.test(op) || !REASONS.includes(reason)) {
    // The arguments are programmer-supplied constants; a bad one is a bug, reported without echoing it.
    throw new CodeOnlyError('bugsee.rejectCode.invalid');
  }
  return `bugsee.${op}.${reason}`;
}

/** The object a bridge reject carries: `{ code }` and nothing else. */
export function rejectPayload(op: string, reason: RejectReason): { readonly code: string } {
  return { code: rejectCode(op, reason) };
}

const CLASS_NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;

/**
 * The class name of a thrown value, for a log line the package writes itself. NEVER the message, the stack or any property of the
 * value. Anything that is not a plain identifier-shaped constructor name (hostile getters, proxies that throw, names carrying text)
 * is reported as `Unknown`; a non-object is reported by its `typeof`.
 */
export function errorClassName(thrown: unknown): string {
  try {
    if (thrown === null) return 'null';
    const t = typeof thrown;
    if (t !== 'object' && t !== 'function') return t;
    const ctor = (thrown as { constructor?: unknown }).constructor;
    const name = typeof ctor === 'function' ? ctor.name : undefined;
    return typeof name === 'string' && CLASS_NAME_RE.test(name) ? name : 'Unknown';
  } catch {
    return 'Unknown';
  }
}

/** True if `s` contains a UTF-16 surrogate that is not part of a valid pair. */
export function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
      else return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

/** Replace every lone surrogate with U+FFFD; valid pairs are untouched. Returns the same string when nothing changes. */
export function replaceLoneSurrogates(s: string): string {
  if (!hasLoneSurrogate(s)) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        out += s[i]! + s[i + 1]!;
        i++;
      } else out += '�';
    } else if (c >= 0xdc00 && c <= 0xdfff) out += '�';
    else out += s[i]!;
  }
  return out;
}

/** Maximum container nesting `toJsonText` accepts; deeper input is refused rather than risking a stack overflow. */
export const MAX_JSON_DEPTH = 256;

const INVALID_JSON = 'bugsee.toJsonText.invalid';

function unwrap(holder: unknown, key: string): unknown {
  let v = holder;
  if (v !== null && (typeof v === 'object' || typeof v === 'bigint')) {
    const toJSON = (v as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') v = (toJSON as (k: string) => unknown).call(v, key);
  }
  // Boxed primitives unwrap like JSON.stringify; a boxed BigInt unwraps to a bigint, which is then refused below.
  if (v instanceof Number || v instanceof String || v instanceof Boolean || (typeof BigInt === 'function' && v instanceof BigInt)) v = v.valueOf();
  return v;
}

/**
 * JSON text for `value`, with lone surrogates replaced by U+FFFD in keys and values. For every input `JSON.stringify` accepts and
 * that holds no lone surrogate the output is identical to `JSON.stringify` (same key order, same `undefined`/function/symbol
 * handling, `toJSON` honoured on objects AND on BigInt values, so a BigInt becomes representable exactly when `BigInt.prototype.toJSON`
 * or an own toJSON makes it so, as in JSON.stringify).
 *
 * Throws only `CodeOnlyError('bugsee.toJsonText.invalid')`, for: a cycle, nesting deeper than MAX_JSON_DEPTH, a BigInt that no toJSON converts, a throwing
 * getter or `toJSON`, and two keys of one object that become equal once their lone surrogates are replaced (silently merging them
 * would lose data). The error carries no key, value or engine message.
 */
export function toJsonText(value: unknown): string {
  const ancestors = new Set<object>();
  const emit = (holder: unknown, key: string, depth: number): string | undefined => {
    const v = unwrap(holder, key);
    switch (typeof v) {
      case 'string':
        return JSON.stringify(replaceLoneSurrogates(v));
      case 'number':
      case 'boolean':
        return JSON.stringify(v);
      case 'bigint':
        throw new CodeOnlyError(INVALID_JSON);
      case 'undefined':
      case 'function':
      case 'symbol':
        return undefined;
      default:
        break;
    }
    if (v === null) return 'null';
    const obj = v as object;
    if (depth >= MAX_JSON_DEPTH || ancestors.has(obj)) throw new CodeOnlyError(INVALID_JSON);
    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        const parts: string[] = [];
        for (let i = 0; i < obj.length; i++) parts.push(emit(obj[i], String(i), depth + 1) ?? 'null');
        return `[${parts.join(',')}]`;
      }
      const parts: string[] = [];
      const seen = new Set<string>();
      for (const k of Object.keys(obj)) {
        const part = emit((obj as Record<string, unknown>)[k], k, depth + 1);
        if (part === undefined) continue;
        const safeKey = replaceLoneSurrogates(k);
        if (seen.has(safeKey)) throw new CodeOnlyError(INVALID_JSON);
        seen.add(safeKey);
        parts.push(`${JSON.stringify(safeKey)}:${part}`);
      }
      return `{${parts.join(',')}}`;
    } finally {
      ancestors.delete(obj);
    }
  };
  try {
    // JSON.stringify(undefined) is undefined; native needs text, so the top level must be representable.
    const text = emit(value, '', 0);
    if (text === undefined) throw new CodeOnlyError(INVALID_JSON);
    return text;
  } catch (thrown) {
    // Whatever was thrown (a hostile getter's own error, a RangeError) is dropped: only the code survives.
    throw thrown instanceof CodeOnlyError ? thrown : new CodeOnlyError(INVALID_JSON);
  }
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const p = Object.getPrototypeOf(v) as unknown;
  return p === Object.prototype || p === null;
}

/** A callable that runs `fn` at most once per key and swallows everything it throws. For "log once, never throw". */
export function createOnce(sink: ((line: string) => void) | undefined): (key: string, line: string) => void {
  const done = new Set<string>();
  return (key, line) => {
    if (done.has(key)) return;
    done.add(key);
    try {
      sink?.(line);
    } catch {
      // A logger that throws must not take the caller down.
    }
  };
}

/**
 * Make an identifier (an attribute name, an option key) safe to print: lone surrogates replaced, control characters replaced by
 * U+FFFD, length capped. Identifiers may be named in errors; values may not.
 */
export function printableIdentifier(id: string, max = 128): string {
  const clean = replaceLoneSurrogates(id).replace(/[\u0000-\u001f\u007f]/g, '�');
  if (clean.length <= max) return clean;
  // Do not cut a surrogate pair in half.
  let cut = max;
  const c = clean.charCodeAt(cut - 1);
  if (c >= 0xd800 && c <= 0xdbff) cut--;
  return `${clean.slice(0, cut)}...`;
}
