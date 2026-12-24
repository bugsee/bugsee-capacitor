// JS-side forwarders for logs, network events and breadcrumbs (bridge contract
// incl. amendments A2-A4, A6, A7).
//
// At the call (synchronously): validate, take a deep snapshot of the caller's object through the
// injected Safety (so later mutation by the caller cannot change what we send), and start the
// SDK-clock read (logs always; breadcrumbs only when a time is involved; never for network events).
//
// Two paths:
//  * DIRECT: the SDK accepts that kind now, nothing is held and no flush is running. The filter
//    current AT THE CALL runs, then the event is submitted (an event keeps the filter it started with).
//  * HELD: otherwise the event is held RAW (unfiltered, A7) in a bounded queue (drop OLDEST, counted).
//    When the SDK accepts the kind, held events are filtered with the filter current AT FLUSH time
//    (fail closed) and submitted in production order. So a redaction installed after a line was
//    logged but before launch still applies; a filter cleared mid-flush drops the in-flight lines.
//    A direct event whose status closes while its filter runs is also held raw.
//
// Policies:
//  * pre-launch output: KEEP, stamped with the SDK clock at production.
//  * logs/breadcrumbs are submitted in launching|launched; network events only in launched (iOS drops
//    them while Launching). Nothing is submitted during stopping (A6): it is held.
//  * a clock that cannot be read yields -1 for logs, never Date.now().
//  * breadcrumbs: no requiresFiltering parameter exists (native always filters, A3). A timestamp is
//    sent only when it is a valid in-range SDK-clock time (caller-supplied, or the production stamp of
//    a HELD crumb); otherwise NO timestamp is sent and the SDK stamps it.
//  * network events are validated against the A2 schema before anything crosses and after the filter.
//    A `null` in an optional field (recursively, plain objects) means ABSENT and is stripped first, so an
//    interceptor's `redirectedUrl: null` does not drop the event; array header values stay invalid.
//  * a direct event re-held because the status closed mid-filter keeps its PRODUCTION SEQUENCE (it is
//    re-inserted in order, not pushed to the back), keeps its production clock stamp (breadcrumbs always
//    read the clock at production) and is NOT filtered a second time if it already passed under the same
//    filter slot version; if the slot changed it is re-filtered at flush (A7).
//  * flush decisions have their own, shorter deadline (flushFilterDeadlineMs, default 3 s) and ready
//    items are submitted without waiting for a slow one (order is kept among ready items); a hung item
//    is dropped at ITS deadline, never passed through.
//  * the forwarders never throw and never reject; results are coarse Outcome words.
import type { BugseeWrapperBridge } from './bridge.js';
import { cleanText, defaultTimers, type DiagnosticSink, type Safety, type Timers } from './deps.js';
import { codeFor, codeOf, diag, errorClass } from './errors.js';
import { setOwn, type FilterOutcome, type JsFilters } from './filters.js';
import type { SdkStatus, StatusSource } from './lifecycle.js';

/** The SDKs' raw log level values: Error=1 ... Verbose=5. */
export const LOG_LEVEL = { Error: 1, Warning: 2, Info: 3, Debug: 4, Verbose: 5 } as const;

/** The SDKs' raw log source values; a wrapper may claim only these five (never the SDK's own `Bugsee` source). */
export const LOG_SOURCE = { Unknown: 0, StdOut: 1, StdErr: 2, WebView: 5, Custom: 98 } as const;
const ALLOWED_SOURCES: ReadonlySet<number> = new Set([0, 1, 2, 5, 98]);

export const BREADCRUMB_LEVELS = ['debug', 'info', 'warning', 'error', 'fatal'] as const;
export type BreadcrumbLevel = (typeof BREADCRUMB_LEVELS)[number];

export const TIMESTAMP_NOW = -1;

export type Outcome =
  | 'submitted'
  | 'queued'
  | 'dropped-invalid'
  | 'dropped-filter'
  | 'dropped-failed'
  | 'dropped-disposed';

/**
 * Reports what happens to an event that was HELD (no answer yet when `log` / `breadcrumb` resolved `queued`) once a later flush submits it:
 * `begin` runs when its native call starts, `settled` when that call answered. Neither runs for an event that is dropped by the filter, by a
 * held-queue overflow or by disposal, nor for one submitted directly (its outcome is the promise's value). A throw from either is ignored.
 */
export interface FlushWatch {
  begin(): void;
  settled(outcome: 'submitted' | 'dropped-failed'): void;
}

export interface LogInput {
  message: string;
  level: number;
  tag?: string;
  /** Missing or not one of LOG_SOURCE's values resolves to Custom. */
  source?: number;
}

export interface LogEventData {
  tag: string;
  message: string;
  level: number;
}

/** Network event per contract A2. `stage` is required; unknown fields are rejected locally. */
export type NetworkEventData = Record<string, unknown>;

/** Contract A21: the only accepted `bodyAbsenceReason` values. */
export const BODY_ABSENCE_REASONS: readonly string[] = Object.freeze([
  'no_data',
  'size_too_large',
  'unsupported_content_type',
  'no_content_type',
  'cant_read_data',
]);

/** Contract A23: `responseCode` is 0 (none) or within this inclusive range; `size`/`bodyByteSize` are non-negative integers. */
export const RESPONSE_CODE_MIN = 100;
export const RESPONSE_CODE_MAX = 599;

type FieldType = 'string' | 'number' | 'object' | 'stringMap';
/** A2 field list. Keep in sync with the contract; a test compares it to the documented names. */
export const NETWORK_EVENT_FIELDS: Readonly<Record<string, FieldType>> = Object.freeze({
  stage: 'string',
  id: 'string',
  timestamp: 'number',
  mechanism: 'string',
  method: 'string',
  url: 'string',
  redirectedUrl: 'string',
  headers: 'stringMap',
  body: 'string',
  size: 'number',
  bodyByteSize: 'number',
  bodyAbsenceReason: 'string',
  responseCode: 'number',
  statusText: 'string',
  errorShortMessage: 'string',
  errorDescription: 'string',
  timings: 'object',
  webSocketEventType: 'string',
});

export function isNetworkEvent(v: unknown): v is NetworkEventData {
  if (!isPlainObject(v)) return false;
  if (typeof v['stage'] !== 'string' || v['stage'] === '') return false;
  for (const key of Object.keys(v)) {
    const type = Object.prototype.hasOwnProperty.call(NETWORK_EVENT_FIELDS, key) ? NETWORK_EVENT_FIELDS[key] : undefined;
    if (type === undefined) return false; // unknown field
    const value = v[key];
    if (type === 'string' && typeof value !== 'string') return false;
    if (key === 'size' || key === 'bodyByteSize') {
      if (!Number.isInteger(value) || (value as number) < 0) return false;
    }
    if (key === 'responseCode') {
      const code = value as number;
      if (!Number.isInteger(code) || (code !== 0 && (code < RESPONSE_CODE_MIN || code > RESPONSE_CODE_MAX))) return false;
    }
    if (key === 'bodyAbsenceReason' && !BODY_ABSENCE_REASONS.includes(value as string)) return false;
    if (type === 'number' && !(typeof value === 'number' && Number.isFinite(value))) return false;
    if (type === 'object' && !isPlainObject(value)) return false;
    if (type === 'stringMap') {
      if (!isPlainObject(value)) return false;
      for (const k of Object.keys(value)) if (typeof value[k] !== 'string') return false;
    }
  }
  return true;
}

export interface BreadcrumbInput {
  message: string;
  level: BreadcrumbLevel;
  category?: string;
  type?: string;
  /** Epoch milliseconds, same unit as the SDK clock. Missing means "stamp now". */
  timestamp?: number;
  data?: Record<string, unknown>;
}

export interface BreadcrumbEventData {
  category: string;
  message: string;
  type: string;
  level: BreadcrumbLevel;
  data?: Record<string, unknown>;
}

export interface ChannelOptions {
  /** Cap for each pre-launch/held queue; the OLDEST entry is dropped (and counted) on overflow. */
  maxQueue?: number;
  /** A clock read that has not answered by then yields -1. */
  clockTimeoutMs?: number;
  /** Deadline for each filter decision made while flushing held output (default 3000). */
  flushFilterDeadlineMs?: number;
  timers?: Timers;
  sink?: DiagnosticSink;
}

export const DEFAULT_MAX_QUEUE = 256;
export const DEFAULT_CLOCK_TIMEOUT_MS = 2000;
/** Held events are filtered concurrently in chunks of this size at flush time. */
export const FLUSH_CHUNK = 64;
export const DEFAULT_FLUSH_FILTER_DEADLINE_MS = 3000;

type Kind = 'log' | 'network' | 'breadcrumb';

/** An event captured at production time, waiting to be filtered and sent. */
interface ItemInit {
  /** Deep snapshot of what the caller gave us (raw: not yet filtered). */
  readonly raw: unknown;
  readonly validate: (candidate: unknown) => boolean;
  /** Pure: payload from a (possibly filtered) event, the SDK clock reading (-1 = unreadable/not read) and
   *  whether the event was held (a held breadcrumb takes its production stamp). */
  readonly build: (event: unknown, now: number, held: boolean) => Send;
  /** SDK clock reading started at production; resolves -1 when unreadable or not read. Never rejects. */
  readonly stamp: Promise<number>;
  /** Told about the flush submit of this event, if it was held. */
  readonly watch?: FlushWatch;
}

interface Item extends ItemInit {
  /** Production order within a kind; held queues are kept sorted by it. */
  readonly seq: number;
  /** True once the event was (or had to be) held. */
  held: boolean;
  /** Set when a direct event passed its filter but was re-held: reusable while the slot version is unchanged. */
  passed?: { readonly version: number; readonly event: unknown };
}

interface Send {
  readonly operation: string;
  readonly run: () => Promise<unknown>;
}

export interface ChannelStats {
  queued: Record<Kind, number>;
  /** Dropped because a held queue overflowed (oldest first). */
  dropped: Record<Kind, number>;
  /** Rejected locally as invalid (bad shape, unknown level, schema violation). */
  invalid: Record<Kind, number>;
}

function watched(fn: () => void): void {
  try {
    fn();
  } catch {
    // an observer never changes what the channel does
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const isLogLevel = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;
const isBreadcrumbLevel = (v: unknown): v is BreadcrumbLevel =>
  typeof v === 'string' && (BREADCRUMB_LEVELS as readonly string[]).includes(v);

function isLogEvent(v: unknown): v is LogEventData {
  return isPlainObject(v) && typeof v.message === 'string' && typeof v.tag === 'string' && isLogLevel(v.level);
}

function isBreadcrumbEvent(v: unknown): v is BreadcrumbEventData {
  return (
    isPlainObject(v) &&
    typeof v.message === 'string' &&
    typeof v.category === 'string' &&
    typeof v.type === 'string' &&
    isBreadcrumbLevel(v.level) &&
    (v.data === undefined || isPlainObject(v.data))
  );
}

/**
 * The time to send for a breadcrumb, or undefined for "send none, the SDK stamps it" (A3).
 * Valid = finite, > 0 and not later than `now` (when the clock is readable). Pure.
 */
export function breadcrumbTimestamp(candidate: unknown, now: number): number | undefined {
  if (typeof candidate !== 'number' || !Number.isFinite(candidate) || candidate <= 0) return undefined;
  if (Number.isFinite(now) && now > 0 && candidate > now) return undefined;
  return candidate;
}

/** `null` means absent: drop null members of plain objects, recursively (arrays are left as they are). */
export function stripNulls(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || depth > 64) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== null) setOwn(out, key, stripNulls(v, depth + 1));
  }
  return out;
}

const KINDS = ['log', 'network', 'breadcrumb'] as const;

export class WrapperChannel {
  private readonly queues: Record<Kind, Item[]> = { log: [], network: [], breadcrumb: [] };
  private readonly droppedCount: Record<Kind, number> = { log: 0, network: 0, breadcrumb: 0 };
  private readonly invalidCount: Record<Kind, number> = { log: 0, network: 0, breadcrumb: 0 };
  /** Direct-path events whose filter/clock is still pending, per kind. A flush waits for them (order). */
  private readonly inflight: Record<Kind, Set<Promise<unknown>>> = { log: new Set(), network: new Set(), breadcrumb: new Set() };
  private readonly flushing: Record<Kind, boolean> = { log: false, network: false, breadcrumb: false };
  private readonly clockTail: Record<Kind, Promise<unknown>> = {
    log: Promise.resolve(),
    network: Promise.resolve(),
    breadcrumb: Promise.resolve(),
  };
  private readonly maxQueue: number;
  private readonly clockTimeoutMs: number;
  private readonly flushDeadlineMs: number;
  private seq = 0;
  private readonly timers: Timers;
  private readonly sink: DiagnosticSink | undefined;
  private readonly unsubscribe: () => void;
  private disposed = false;

  constructor(
    private readonly bridge: Pick<
      BugseeWrapperBridge,
      'channelLog' | 'channelNetworkEvent' | 'channelBreadcrumb' | 'channelNow'
    >,
    private readonly status: StatusSource,
    private readonly filters: JsFilters,
    private readonly safety: Safety,
    options: ChannelOptions = {},
  ) {
    this.maxQueue = Math.max(1, Math.floor(options.maxQueue ?? DEFAULT_MAX_QUEUE));
    this.clockTimeoutMs = options.clockTimeoutMs ?? DEFAULT_CLOCK_TIMEOUT_MS;
    this.flushDeadlineMs = options.flushFilterDeadlineMs ?? DEFAULT_FLUSH_FILTER_DEADLINE_MS;
    this.timers = options.timers ?? defaultTimers;
    this.sink = options.sink;
    // `status.status` already holds the new value when this runs (LifecycleHub guarantees it).
    this.unsubscribe = status.onStatus(() => this.flushAll());
  }

  stats(): ChannelStats {
    return {
      queued: { log: this.queues.log.length, network: this.queues.network.length, breadcrumb: this.queues.breadcrumb.length },
      dropped: { ...this.droppedCount },
      invalid: { ...this.invalidCount },
    };
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    for (const kind of KINDS) this.queues[kind].length = 0;
  }

  // ---- public forwarders -------------------------------------------------------------------

  log(input: LogInput, watch?: FlushWatch): Promise<Outcome> {
    return this.guard('channelLog', 'log', () => {
      if (!isPlainObject(input) || typeof input.message !== 'string' || !isLogLevel(input.level)) return undefined;
      const source =
        typeof input.source === 'number' && ALLOWED_SOURCES.has(input.source) ? input.source : LOG_SOURCE.Custom;
      const snap = this.snapshot({
        tag: typeof input.tag === 'string' ? input.tag : '',
        message: input.message,
        level: input.level,
      });
      if (!isLogEvent(snap)) return undefined;
      return {
        raw: snap,
        validate: isLogEvent,
        stamp: this.readClock(),
        build: (event, now) => {
          const ev = event as LogEventData;
          return {
            operation: 'channelLog',
            run: () =>
              this.bridge.channelLog({
                tag: cleanText(this.safety, ev.tag),
                message: cleanText(this.safety, ev.message),
                level: ev.level,
                source, // the filter cannot change the source
                timestamp: now,
              }),
          };
        },
      };
    }, watch);
  }

  networkEvent(input: NetworkEventData): Promise<Outcome> {
    return this.guard('channelNetworkEvent', 'network', () => {
      if (!isPlainObject(input)) return undefined;
      const snap = stripNulls(this.snapshot(input)); // null = absent
      if (!isNetworkEvent(snap)) return undefined; // A2 schema, checked before anything crosses
      return {
        raw: snap,
        validate: (c): c is NetworkEventData => isNetworkEvent(stripNulls(c)),
        stamp: Promise.resolve(TIMESTAMP_NOW), // the SDK clock is not read: the value would be discarded
        build: (event) => {
          // requiresFiltering is always true natively and is not a parameter (A2).
          const json = this.safety.toJsonText(stripNulls(event));
          return { operation: 'channelNetworkEvent', run: () => this.bridge.channelNetworkEvent({ json }) };
        },
      };
    });
  }

  breadcrumb(input: BreadcrumbInput, watch?: FlushWatch): Promise<Outcome> {
    return this.guard('channelBreadcrumb', 'breadcrumb', () => {
      // An unknown level name is rejected here, before the filter and before anything crosses.
      if (!isPlainObject(input) || typeof input.message !== 'string' || !isBreadcrumbLevel(input.level)) return undefined;
      if (input.data !== undefined && !isPlainObject(input.data)) return undefined;
      const snap = this.snapshot({
        category: typeof input.category === 'string' ? input.category : '',
        message: input.message,
        type: typeof input.type === 'string' ? input.type : '',
        level: input.level,
        ...(input.data !== undefined ? { data: input.data } : {}),
      });
      if (!isBreadcrumbEvent(snap)) return undefined;
      const provided = typeof input.timestamp === 'number' ? input.timestamp : undefined;
      return {
        raw: snap,
        validate: isBreadcrumbEvent,
        // Always read at production: the status can change before the crumb is submitted, and a
        // re-held crumb must keep its production time. A direct crumb without a supplied time sends none.
        stamp: this.readClock(),
        build: (event, now, held) => {
          const timestamp = breadcrumbTimestamp(provided ?? (held ? now : undefined), now);
          // Explicit fields only: the filter's output is validated for shape, not for extra keys (a stray timestamp or key must not cross).
          const { category, message, type, level, data } = event as BreadcrumbEventData;
          const json = this.safety.toJsonText({
            category,
            message,
            type,
            level,
            ...(data !== undefined ? { data } : {}),
            ...(timestamp !== undefined ? { timestamp } : {}),
          });
          // No requiresFiltering parameter (A3): native always filters.
          return { operation: 'channelBreadcrumb', run: () => this.bridge.channelBreadcrumb({ json }) };
        },
      };
    }, watch);
  }

  // ---- internals ---------------------------------------------------------------------------

  /** Whether the SDK accepts a kind in the current status. Unknown status and `stopping` hold everything. */
  private open(kind: Kind): boolean {
    const s: SdkStatus | undefined = this.status.status;
    if (s === undefined) return false;
    if (kind === 'network') return s === 'launched';
    return s === 'launching' || s === 'launched';
  }

  /** Direct path: open, nothing held, no flush running (so order cannot be violated). */
  private direct(kind: Kind): boolean {
    return this.open(kind) && this.queues[kind].length === 0 && !this.flushing[kind];
  }

  /** Deep copy through the injected Safety (also fixes lone surrogates). Throws on anything not JSON-able. */
  private snapshot(value: unknown): unknown {
    return JSON.parse(this.safety.toJsonText(value));
  }

  private guard(operation: string, kind: Kind, make: () => ItemInit | undefined, watch?: FlushWatch): Promise<Outcome> {
    if (this.disposed) return Promise.resolve('dropped-disposed');
    try {
      let item: Item | undefined;
      try {
        const init = make();
        if (init) item = { ...init, ...(watch ? { watch } : {}), seq: ++this.seq, held: !this.direct(kind) };
      } catch (caught) {
        diag(this.sink, operation, errorClass(caught));
      }
      if (!item) {
        this.invalidCount[kind] += 1;
        diag(this.sink, operation, codeFor(operation, 'invalid'));
        return Promise.resolve('dropped-invalid');
      }
      return this.process(kind, item).catch((caught: unknown) => {
        diag(this.sink, operation, errorClass(caught));
        return 'dropped-failed' as const;
      });
    } catch (caught) {
      diag(this.sink, operation, errorClass(caught));
      return Promise.resolve('dropped-failed');
    }
  }

  private process(kind: Kind, item: Item): Promise<Outcome> {
    if (item.held) {
      this.hold(kind, item);
      this.flushKind(kind);
      return Promise.resolve('queued');
    }
    // Synchronous part: the filter that is current NOW starts, and the order of clock reads is fixed.
    const version = this.filters.version(kind);
    const decision = this.filters.run(kind, item.raw, item.validate as (c: unknown) => c is unknown);
    const previousClock = this.clockTail[kind];
    this.clockTail[kind] = item.stamp;
    const run = (async (): Promise<Outcome> => {
      // Waiting for the previous event's clock keeps submission in production order even if the
      // bridge answers clock reads out of order; a slow FILTER does not hold later events back.
      const [, now, outcome] = await Promise.all([previousClock, item.stamp, decision]);
      if (outcome.kind === 'drop') return 'dropped-filter';
      if (this.disposed) return 'dropped-disposed';
      if (!this.open(kind)) {
        // Status closed while the filter ran: re-hold by production sequence. The decision is reusable
        // at flush only while the filter slot is unchanged; otherwise the RAW event is re-filtered (A7).
        item.held = true;
        item.passed = { version, event: outcome.event };
        this.hold(kind, item);
        return 'queued';
      }
      let send: Send;
      try {
        send = item.build(outcome.event, now, item.held);
      } catch (caught) {
        diag(this.sink, `${kind}.build`, errorClass(caught));
        this.invalidCount[kind] += 1;
        return 'dropped-invalid';
      }
      return this.submit(send);
    })();
    // Tracked so a flush cannot overtake it: if the status closed and reopened while this event's filter
    // was slow, the flush waits (bounded by the filter and clock deadlines) before submitting later events.
    const tracked: Promise<unknown> = run.then(() => undefined, () => undefined);
    this.inflight[kind].add(tracked);
    void tracked.then(() => this.inflight[kind].delete(tracked));
    return run;
  }

  /** Insert by production sequence (the queue stays sorted), then trim the OLDEST beyond the cap. */
  private hold(kind: Kind, item: Item): void {
    const queue = this.queues[kind];
    let i = queue.length;
    while (i > 0 && queue[i - 1]!.seq > item.seq) i--;
    queue.splice(i, 0, item);
    while (queue.length > this.maxQueue) {
      queue.shift();
      this.droppedCount[kind] += 1;
    }
  }

  private flushAll(): void {
    for (const kind of ['log', 'breadcrumb', 'network'] as const) this.flushKind(kind);
  }

  /** The decision for a held item: reuse a still-valid earlier pass, else filter the RAW event NOW. */
  private decide(kind: Kind, item: Item): { decision: Promise<FilterOutcome<unknown>>; version: number } {
    const version = this.filters.version(kind);
    if (item.passed && item.passed.version === version) {
      return { decision: Promise.resolve({ kind: 'pass', event: item.passed.event }), version };
    }
    return {
      decision: this.filters.run(kind, item.raw, item.validate as (c: unknown) => c is unknown, this.flushDeadlineMs),
      version,
    };
  }

  /**
   * Filters held events with the filter current NOW and submits them in order while the status allows.
   * Decisions of a chunk run concurrently, each with its own deadline; items whose decision is ready are
   * submitted without waiting for a slow one (order is kept among ready items), a hung item is dropped
   * at its own deadline.
   */
  private flushKind(kind: Kind): void {
    if (this.disposed || this.flushing[kind] || !this.open(kind) || this.queues[kind].length === 0) return;
    this.flushing[kind] = true;
    void (async () => {
      try {
        // Production order across stop/relaunch: wait for direct events that started earlier.
        while (this.inflight[kind].size > 0 && !this.disposed) await Promise.all(Array.from(this.inflight[kind]));
        while (!this.disposed && this.open(kind) && this.queues[kind].length > 0) {
          const chunk = this.queues[kind].splice(0, FLUSH_CHUNK);
          const results: Array<{ outcome: FilterOutcome<unknown>; now: number; version: number } | undefined> = chunk.map(() => undefined);
          const done: boolean[] = chunk.map(() => false);
          let wake: (() => void) | undefined;
          chunk.forEach((item, i) => {
            const { decision, version } = this.decide(kind, item);
            void Promise.all([decision, item.stamp]).then(([outcome, now]) => {
              results[i] = { outcome, now, version };
              wake?.();
            });
          });
          let remaining = chunk.length;
          while (remaining > 0) {
            let progressed = false;
            for (let i = 0; i < chunk.length; i++) {
              const r = results[i];
              if (done[i] || !r) continue;
              done[i] = true;
              remaining--;
              progressed = true;
              if (this.disposed) return;
              if (r.outcome.kind === 'drop') continue;
              const item = chunk[i]!;
              if (!this.open(kind)) {
                // Status closed mid-flush: the current item and EVERY chunk item not yet handled go back,
                // by production sequence (none may be lost). An item whose decision already landed keeps
                // that pass (reusable while the slot is unchanged); a still-pending one is re-filtered raw
                // at the next flush (A7) and its late decision is discarded (this loop is left, nobody reads
                // `results` again), so nothing is submitted twice.
                item.passed = { version: r.version, event: r.outcome.event };
                for (let j = 0; j < chunk.length; j++) {
                  if (j !== i && done[j]) continue; // already submitted or dropped
                  const other = results[j];
                  if (j !== i && other && other.outcome.kind === 'pass') {
                    chunk[j]!.passed = { version: other.version, event: other.outcome.event };
                  }
                  this.hold(kind, chunk[j]!);
                }
                return;
              }
              try {
                const send = item.build(r.outcome.event, r.now, true);
                const watch = item.watch;
                if (watch) {
                  watched(() => watch.begin());
                  void this.submit(send).then((outcome) => watched(() => watch.settled(outcome === 'submitted' ? 'submitted' : 'dropped-failed')));
                } else {
                  void this.submit(send);
                }
              } catch (caught) {
                this.invalidCount[kind] += 1;
                diag(this.sink, `${kind}.build`, errorClass(caught));
              }
            }
            if (!progressed && remaining > 0) await new Promise<void>((resolve) => (wake = resolve));
          }
        }
      } catch (caught) {
        diag(this.sink, `${kind}.flush`, errorClass(caught));
      } finally {
        this.flushing[kind] = false;
      }
    })();
  }

  /** Starts the bridge call synchronously (preserving call order) and never rejects. */
  private submit(send: Send): Promise<Outcome> {
    let pending: Promise<unknown>;
    try {
      pending = send.run();
    } catch (caught) {
      diag(this.sink, send.operation, codeOf(caught, send.operation));
      return Promise.resolve('dropped-failed');
    }
    return Promise.resolve(pending).then(
      () => 'submitted' as const,
      (caught: unknown) => {
        diag(this.sink, send.operation, codeOf(caught, send.operation));
        return 'dropped-failed' as const;
      },
    );
  }

  /** SDK clock in ms, or -1 when it cannot be read. Never rejects, never hangs past the timeout. */
  private readClock(): Promise<number> {
    return new Promise<number>((resolve) => {
      let done = false;
      let timer: unknown;
      const finish = (ms: number): void => {
        if (done) return;
        done = true;
        if (timer !== undefined) this.timers.clearTimeout(timer);
        resolve(ms);
      };
      timer = this.timers.setTimeout(() => finish(TIMESTAMP_NOW), this.clockTimeoutMs);
      try {
        Promise.resolve(this.bridge.channelNow({})).then(
          (result) => {
            try {
              const ms = (result as { ms?: unknown } | null | undefined)?.ms;
              finish(typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : TIMESTAMP_NOW);
            } catch {
              finish(TIMESTAMP_NOW);
            }
          },
          () => finish(TIMESTAMP_NOW),
        );
      } catch {
        finish(TIMESTAMP_NOW);
      }
    });
  }
}
