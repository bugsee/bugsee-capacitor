// Customer-set JS filters (design rule 2). They run IN JS before submit and FAIL CLOSED: a filter
// that throws, returns a non-decision, hangs past the deadline, or is cleared while an event is in
// flight drops that event. The original event is never passed through on any failure path. The
// wrapper installs nothing in the native public filter slots.
//
// Semantics:
//  * An event keeps the filter it STARTED with; a change applies to events that start afterwards.
//    (For events HELD before the SDK accepts data, "start" is the flush: see channel.ts, contract A7.)
//  * Clearing a filter while an event is in flight drops that event (fail closed). Replacing it does not.
//  * At most `maxInFlight` filter decisions are pending; beyond that new events are dropped.
//  * Nothing here holds a lock; the filter is invoked with no internal state mid-update.
import { defaultTimers, type DiagnosticSink, type Timers } from './deps.js';
import { diag, errorClass } from './errors.js';

/** The SDKs give up on an unanswered filter decision at 10 s; we answer strictly earlier. */
export const DEFAULT_FILTER_DEADLINE_MS = 9000;
export const DEFAULT_MAX_IN_FLIGHT_FILTERS = 256;

export type FilterKind = 'log' | 'network' | 'breadcrumb';

/** The only two accepted answers. Anything else is a non-decision and drops the event. */
export type FilterDecision<T> = { readonly drop: true } | { readonly drop: false; readonly event: T };
export type EventFilter<T> = (event: T) => FilterDecision<T> | Promise<FilterDecision<T>>;

export type FilterOutcome<T> =
  | { readonly kind: 'pass'; readonly event: T }
  | { readonly kind: 'drop'; readonly reason: FilterDropReason };

export type FilterDropReason =
  | 'filter-dropped'
  | 'filter-threw'
  | 'filter-invalid'
  | 'filter-timeout'
  | 'filter-cleared'
  | 'filter-overload';

export interface FilterOptions {
  /** Per-decision deadline; documented policy 9 s, configurable for tests. */
  deadlineMs?: number;
  maxInFlight?: number;
  timers?: Timers;
  sink?: DiagnosticSink;
}

interface Slot {
  fn: EventFilter<never> | undefined;
  /** Bumped on every clear, so an in-flight event can tell its filter was cleared. */
  clears: number;
  /** Bumped on EVERY set (install, replace, clear): the slot identity. */
  version: number;
}

export class JsFilters {
  private readonly slots: Record<FilterKind, Slot> = {
    log: { fn: undefined, clears: 0, version: 0 },
    network: { fn: undefined, clears: 0, version: 0 },
    breadcrumb: { fn: undefined, clears: 0, version: 0 },
  };
  private inFlight = 0;
  private overloadDrops = 0;
  private readonly deadlineMs: number;
  private readonly maxInFlight: number;
  private readonly timers: Timers;
  private readonly sink: DiagnosticSink | undefined;

  constructor(options: FilterOptions = {}) {
    this.deadlineMs = options.deadlineMs ?? DEFAULT_FILTER_DEADLINE_MS;
    this.maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT_FILTERS;
    this.timers = options.timers ?? defaultTimers;
    this.sink = options.sink;
  }

  /** Install a filter for a kind, or clear it with null/undefined. */
  set<T>(kind: FilterKind, filter: EventFilter<T> | null | undefined): void {
    const slot = this.slots[kind];
    slot.version += 1;
    if (typeof filter === 'function') {
      slot.fn = filter as unknown as EventFilter<never>;
    } else {
      slot.fn = undefined;
      slot.clears += 1;
    }
  }

  /** Slot identity: changes on every install, replace or clear. Equal versions mean "the same filter state". */
  version(kind: FilterKind): number {
    return this.slots[kind].version;
  }

  has(kind: FilterKind): boolean {
    return this.slots[kind].fn !== undefined;
  }

  get pending(): number {
    return this.inFlight;
  }

  get overloaded(): number {
    return this.overloadDrops;
  }

  /**
   * Start a decision for `event`. The filter is selected and invoked synchronously (this is the
   * moment the event "starts"); the returned promise never rejects. `validate` checks the shape of
   * a kept event so a malformed answer is a non-decision. With no filter the event passes unchanged.
   */
  run<T>(
    kind: FilterKind,
    event: T,
    validate: (candidate: unknown) => candidate is T,
    /** Overrides the default deadline for this one decision (used by held-output flushes). */
    deadlineMs?: number,
  ): Promise<FilterOutcome<T>> {
    const slot = this.slots[kind];
    const fn = slot.fn as EventFilter<T> | undefined;
    if (!fn) return Promise.resolve({ kind: 'pass', event });
    const clearsAtStart = slot.clears;

    if (this.inFlight >= this.maxInFlight) {
      this.overloadDrops += 1;
      diag(this.sink, `filter.${kind}`, 'overload');
      return Promise.resolve({ kind: 'drop', reason: 'filter-overload' });
    }
    this.inFlight += 1;

    return new Promise<FilterOutcome<T>>((resolve) => {
      let settled = false;
      let timer: unknown;
      const settle = (outcome: FilterOutcome<T>): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) this.timers.clearTimeout(timer);
        this.inFlight -= 1;
        resolve(outcome);
      };
      const drop = (reason: FilterDropReason, detail?: string): void => {
        diag(this.sink, `filter.${kind}`, detail ?? reason);
        settle({ kind: 'drop', reason });
      };

      timer = this.timers.setTimeout(() => drop('filter-timeout'), deadlineMs ?? this.deadlineMs);

      // The executor runs synchronously, so the filter starts now; a synchronous throw becomes a
      // rejection. The filter gets its own deep copy so mutating it cannot alter the original.
      const answer = new Promise<FilterDecision<T>>((res) => res(fn(copyOf(event))));
      answer.then(
        (decision) => {
          if (settled) return;
          if (slot.clears !== clearsAtStart) return drop('filter-cleared');
          if (!isDecision(decision)) return drop('filter-invalid');
          if (decision.drop) return drop('filter-dropped');
          if (!validate(decision.event)) return drop('filter-invalid');
          settle({ kind: 'pass', event: decision.event });
        },
        (caught: unknown) => {
          if (!settled) drop('filter-threw', errorClass(caught));
        },
      );
    });
  }
}

/** Assign as an OWN data property, even for the key `__proto__` (plain assignment would set the prototype). */
export function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Deep copy of JSON-like data (plain objects, arrays, primitives), so a filter cannot mutate what we hold. */
function copyOf<T>(event: T, depth = 0): T {
  if (event === null || typeof event !== 'object' || depth > 64) return event;
  if (Array.isArray(event)) return event.map((x) => copyOf(x, depth + 1)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(event)) setOwn(out, key, copyOf((event as Record<string, unknown>)[key], depth + 1));
  return out as T;
}

function isDecision(value: unknown): value is FilterDecision<unknown> {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { drop?: unknown; event?: unknown };
  if (v.drop === true) return true;
  return v.drop === false && 'event' in v;
}
