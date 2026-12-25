// Performance spans (contract A40): `Bugsee.startTransaction()` and the child spans below it. Native owns the span objects; JS holds
// opaque handles. Every value is validated here before anything crosses the bridge; a reject carries a code only. A span that native no
// longer holds (finished, evicted at the handle limit, a stop of the SDK, a page reload, the destruction of the plugin instance) answers
// `bugsee.<op>.stale`. There is deliberately no "active span": the SDKs keep it per native thread, and calls from JS do not run on a
// thread the app controls, so a span is always reached through the object `startTransaction` or `startChild` returned.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
import {
  replaceLoneSurrogates,
  toJsonText,
  validateAttributeName,
  validateAttributeValue,
  validateAttributes,
} from './privacy/index.js';
import type { Scalar } from './data.js';

/** The longest name, operation, description or attribute text a span takes, in UTF-16 units (wrapper policy, checked again natively). */
export const SPAN_TEXT_MAX_UNITS = 1024;

/** How a span ended. `finish()` without a status is `ok`. */
export type SpanStatus = 'ok' | 'error' | 'timeout' | 'cancelled' | 'deadlineExceeded' | 'unknown';

/** The integers the bridge carries: the order of the SDKs' status enums (`OK` is 0). */
export const SPAN_STATUS_CODES: Readonly<Record<SpanStatus, number>> = {
  ok: 0,
  error: 1,
  timeout: 2,
  cancelled: 3,
  deadlineExceeded: 4,
  unknown: 5,
};

/**
 * A unit of work in a transaction. Calls on one span run in the order they were made, and a parent's finish goes after what was asked of its children and theirs before finish() was called.
 *
 * Rejects name the bridge operation: `startChild` is `startChildSpan`, every setter is `updateSpan`, `finish` is `finishSpan`. A bad
 * argument rejects `bugsee.<op>.invalid` and changes nothing. Once the span is finished, or native dropped it, every call except
 * `finish()` rejects `bugsee.<op>.stale`; `finish()` of a span that is already gone resolves. Finishing a parent finishes (cancels) the
 * children still open under it, so a later call on such a child is stale.
 *
 * On iOS, `setDescription` and `setStatus` reject `bugsee.updateSpan.unavailable` when the SDK build lacks that setter: nothing was set for that
 * field and the span stays open and usable.
 *
 * Where there is no native SDK (the browser, before a native launch succeeded, after a native stop succeeded) or the SDK gives no span
 * (performance monitoring is off), the span is inert: it validates, does nothing (one diagnostic when it was made) and its ids are `''`.
 */
export interface Span {
  /** The SDK's id of the span; `''` for an inert span. */
  readonly spanId: string;
  /** The id of the trace the span belongs to; `''` for an inert span. */
  readonly traceId: string;
  /** Renames the span's operation (both SDKs name this call `setName`). 1 to 1024 UTF-16 units. */
  setName(name: string): Promise<void>;
  /** `null` clears it. At most 1024 UTF-16 units. */
  setDescription(description: string | null): Promise<void>;
  /** Sets an attribute on this span (a string of at most 1024 units, a finite number or a boolean). */
  setAttribute(name: string, value: Scalar): Promise<void>;
  setStatus(status: SpanStatus): Promise<void>;
  /** Starts a child span of this one. */
  startChild(operation: string, description?: string | null): Promise<Span>;
  /** Ends the span with `status`; without one the SDK's own no-argument finish is used. Resolves when the span is already gone. */
  finish(status?: SpanStatus): Promise<void>;
}

/** The root span of a trace. */
export interface Transaction extends Span {
  /** Whether the SDK samples this transaction; `false` for an inert one. */
  readonly sampled: boolean;
}

export interface ApmApi {
  /**
   * Starts a transaction (the root of a trace). `name` and `operation` are 1 to 1024 UTF-16 units; `attributes` are strings, finite
   * numbers or booleans. A bad argument rejects `bugsee.startTransaction.invalid`; native failing rejects `bugsee.startTransaction.failed`.
   * Native keeps at most 128 open spans: starting one more cancels the oldest, so a span that is never finished cannot pile up. A stop
   * of the SDK and a page reload cancel every open span; the destruction of a plugin instance cancels its own spans
   * (a child belongs to its parent's instance; both platforms).
   */
  startTransaction(name: string, operation: string, attributes?: Readonly<Record<string, Scalar>>): Promise<Transaction>;
}

export interface ApmDeps {
  readonly bridge: () => BugseeWrapperBridge;
  /** False on a platform without a native SDK. */
  readonly supported: boolean;
  /** True from a successful native launch until a native stop succeeds. */
  readonly active: () => boolean;
  readonly sink?: DiagnosticSink;
}

interface SpanAnswer {
  readonly handle: string;
  readonly spanId: string;
  readonly traceId: string;
  readonly sampled: boolean;
}

const noop = (): void => undefined;

/** The children a span is still tracking (for the order of its finish); only tests read it, it is not part of the public API. */
const childCounts = new WeakMap<object, () => number>();
export function trackedChildren(span: object): number {
  return childCounts.get(span)?.() ?? 0;
}

export function createApmApi(deps: ApmDeps): ApmApi {
  const say = (line: string): void => {
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  const invalid = (op: string, field: string): BugseeError => {
    say(`${op} invalid ${field}`);
    return new BugseeError(`bugsee.${op}.invalid`);
  };
  const text = (op: string, field: string, value: unknown, allowEmpty = false): string => {
    if (typeof value !== 'string') throw invalid(op, field);
    const clean = replaceLoneSurrogates(value);
    if ((clean === '' && !allowEmpty) || clean.length > SPAN_TEXT_MAX_UNITS) throw invalid(op, field);
    return clean;
  };
  const nullableText = (op: string, field: string, value: unknown): string | null => (value === null ? null : text(op, field, value, true));
  const checked = <T>(op: string, field: string, check: () => T): T => {
    try {
      return check();
    } catch {
      throw invalid(op, field); // a ReportValueError or a hostile value: only the field is named
    }
  };
  const statusCode = (op: string, status: unknown): number => {
    const code = typeof status === 'string' && Object.prototype.hasOwnProperty.call(SPAN_STATUS_CODES, status) ? SPAN_STATUS_CODES[status as SpanStatus] : undefined;
    if (code === undefined) throw invalid(op, 'status');
    return code;
  };
  /** True (with one diagnostic) when no native call may be made: the span is then inert. */
  const skipped = (op: string): boolean => {
    if (!deps.supported) {
      say(`${op} unsupported on this platform`);
      return true;
    }
    if (!deps.active()) {
      say(`${op} skipped: not launched`);
      return true;
    }
    return false;
  };
  const answerOf = (op: string, raw: unknown): SpanAnswer => {
    const o = raw as { handle?: unknown; spanId?: unknown; traceId?: unknown; sampled?: unknown } | null | undefined;
    if (o === null || o === undefined || typeof o.handle !== 'string' || o.handle === '') {
      throw new BugseeError(`bugsee.${op}.failed`);
    }
    return {
      handle: o.handle,
      spanId: typeof o.spanId === 'string' ? o.spanId : '',
      traceId: typeof o.traceId === 'string' ? o.traceId : '',
      sampled: o.sampled === true,
    };
  };

  /** What each span still has on its way to native (its queue), by span: a parent's finish waits for its children's. */
  const idles = new WeakMap<object, () => Promise<void>>();
  /** A live span (`answer.handle` is native's id) or an inert one (`answer` null: nothing native to talk to). */
  const makeSpan = (answer: SpanAnswer | null, transaction: boolean, siblings?: Set<() => Promise<void>>): Span & { sampled?: boolean } => {
    const handle = answer === null ? null : answer.handle;
    let closed = false;
    // Every native call of this span waits for the one before it, so the order the caller used is the order native sees.
    let tail: Promise<void> = Promise.resolve();
    // What each open child still has on its way; a child leaves it when it is spent (finished or dropped by native), so a long-lived
    // parent does not keep every child it ever had.
    const children = new Set<() => Promise<void>>();
    const idle = (): Promise<void> => Promise.all([tail, ...[...children].map((child) => child())]).then(noop);
    const spent = (): void => {
      siblings?.delete(idle);
    };
    const open = (op: string): void => {
      if (closed) {
        say(`${op} stale`);
        throw new BugseeError(`bugsee.${op}.stale`);
      }
    };
    const enqueue = <T>(op: string, run: (bridge: BugseeWrapperBridge, id: string) => Promise<T>, inert: () => T): Promise<T> => {
      const attempt = tail.then(async (): Promise<T> => {
        if (handle === null) return inert();
        try {
          return await run(deps.bridge(), handle);
        } catch (caught) {
          const code = codeOf(caught, op);
          if (code === `bugsee.${op}.stale`) {
            closed = true; // native has dropped it: the span is spent, and later calls are refused here
            spent();
          }
          say(`${op} ${code}`);
          throw new BugseeError(code);
        }
      });
      tail = attempt.then(noop, noop);
      return attempt;
    };
    const patch = (fields: Record<string, unknown>): Promise<void> => {
      const op = 'updateSpan';
      open(op);
      return enqueue(op, async (b, id): Promise<void> => void (await b.updateSpan({ handle: id, json: toJsonText(fields) })), noop);
    };
    const span: Span & { sampled?: boolean } = {
      spanId: answer === null ? '' : answer.spanId,
      traceId: answer === null ? '' : answer.traceId,
      async setName(name) {
        const clean = text('updateSpan', 'name', name);
        return patch({ name: clean });
      },
      async setDescription(description) {
        const clean = nullableText('updateSpan', 'description', description);
        return patch({ description: clean });
      },
      async setAttribute(name, value) {
        const op = 'updateSpan';
        const clean = checked(op, 'name', () => validateAttributeName(name));
        const scalar = checked(op, 'value', () => validateAttributeValue(clean, value));
        return patch({ attributeName: clean, attributeJson: toJsonText(scalar) });
      },
      async setStatus(status) {
        const code = statusCode('updateSpan', status);
        return patch({ status: code });
      },
      async startChild(operation, description) {
        const op = 'startChildSpan';
        const cleanOperation = text(op, 'operation', operation);
        const cleanDescription = description === undefined ? null : nullableText(op, 'description', description);
        open(op);
        const child = await enqueue<Span | null>(
          op,
          async (b, id) => {
            try {
              return makeSpan(answerOf(op, await b.startChildSpan({ handle: id, operation: cleanOperation, description: cleanDescription })), false, children);
            } catch (caught) {
              if ((caught as { code?: unknown } | null)?.code === `bugsee.${op}.unavailable`) {
                say(`${op} unavailable: the SDK gave no span`);
                return null; // the SDK gives no span (performance monitoring is off): an inert child
              }
              throw caught;
            }
          },
          () => null,
        );
        const made = child ?? makeSpan(null, false, children);
        const madeIdle = idles.get(made);
        if (madeIdle !== undefined) children.add(madeIdle);
        return made;
      },
      async finish(status) {
        const op = 'finishSpan';
        const code = status === undefined ? null : statusCode(op, status);
        if (closed) return;
        closed = true; // before the call crosses: a second finish() resolves here, and a later call is refused here
        // What was asked of the children (and theirs) up to now: the SDK cancels the ones still open when this span ends, so it goes first.
        const before = [...children].map((child) => child());
        children.clear();
        try {
          await enqueue(
            op,
            async (b, id): Promise<void> => {
              await Promise.all(before);
              await b.finishSpan({ handle: id, status: code });
            },
            noop,
          );
        } catch (caught) {
          // Already gone natively is the state finish asks for.
          if ((caught as BugseeError).code !== `bugsee.${op}.stale`) throw caught;
        } finally {
          spent();
        }
      },
    };
    idles.set(span, idle);
    childCounts.set(span, () => children.size);
    if (transaction) span.sampled = answer !== null && answer.sampled;
    return span;
  };

  return {
    async startTransaction(name, operation, attributes) {
      const op = 'startTransaction';
      const cleanName = text(op, 'name', name);
      const cleanOperation = text(op, 'operation', operation);
      let attributesJson: string | null = null;
      if (attributes !== undefined) {
        const clean = checked(op, 'attributes', () => validateAttributes(attributes));
        attributesJson = toJsonText(clean);
      }
      if (skipped(op)) return makeSpan(null, true) as Transaction;
      let answer: SpanAnswer;
      try {
        answer = answerOf(op, await deps.bridge().startTransaction({ name: cleanName, operation: cleanOperation, attributesJson }));
      } catch (caught) {
        const code = codeOf(caught, op);
        if (code === `bugsee.${op}.unavailable`) {
          say(`${op} unavailable: the SDK gave no span`);
          return makeSpan(null, true) as Transaction; // the SDK gives no span (performance monitoring is off)
        }
        say(`${op} ${code}`);
        throw new BugseeError(code);
      }
      return makeSpan(answer, true) as Transaction;
    },
  };
}
