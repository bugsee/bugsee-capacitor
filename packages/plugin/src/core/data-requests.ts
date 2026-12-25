// Data requests (contract): native emits `dataRequest {id, type, emittedAt, placement fields}` (A41); JS answers through
// `dataReply {id, hasPayload, payload}`. Native owns the 450 ms deadline and discards late replies;
// JS answers "no payload" at its own, earlier 400 ms deadline. Each request is answered exactly once.
// A41: the 400 ms is measured from the moment native read the clock for this request, just before it armed its own (the event's `emittedAt`, the native wall clock at request
// time), not from when the event reaches JS, so a slow hop to the page eats into the budget the handler is given (`remainingMs`).
// A request whose budget is already spent is answered "no payload" without calling the handler.
import type { BugseeWrapperBridge, DataRequestPayload, ListenerHandle } from './bridge.js';
import { cleanText, defaultTimers, type DiagnosticSink, type Safety, type Timers } from './deps.js';
import { BugseeError, codeOf, diag, errorClass } from './errors.js';

export const DEFAULT_DATA_REQUEST_DEADLINE_MS = 400;
export const DEFAULT_MAX_PENDING_REQUESTS = 32;

/** Where the web view sits, as native sampled it (A41). Present only when every field arrived and is usable. */
export interface DataRequestPlacement {
  readonly originX: number;
  readonly originY: number;
  /** SDK units per device pixel (1 on Android, 1 / screen scale on iOS). */
  readonly unit: number;
  /** Device pixels per CSS pixel the display is at (the sampled density on Android, the screen scale on iOS). */
  readonly density: number;
  /** How far `devicePixelRatio / density` may be from 1 before the placement is not trusted. */
  readonly tolerance: number;
  /** Digits boxes are rounded outward to. */
  readonly decimals: number;
}

export interface DataRequest {
  readonly id: string;
  readonly type: string;
  /** What is left of the JS deadline, measured from native emission (never more than the configured deadline). */
  readonly remainingMs: number;
  readonly placement?: DataRequestPlacement;
}

/** A handler returns the payload text, or a promise of it. Anything that is not a string is "no payload". */
export type DataRequestHandler = (request: DataRequest) => string | undefined | Promise<string | undefined>;

export interface DataRequestOptions {
  deadlineMs?: number;
  maxPending?: number;
  timers?: Timers;
  /** Wall clock (epoch ms) the event's `emittedAt` is compared with. Default `Date.now`. */
  wallClock?: () => number;
  /** Monotonic milliseconds for the check made when a handler returns (a step of the system clock must not drop an answer that was on time). Default `performance.now`, else `Date.now`. */
  monotonic?: () => number;
  sink?: DiagnosticSink;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The placement the event carries, or undefined unless every field is present and in range. */
function placementOf(event: DataRequestPayload): DataRequestPlacement | undefined {
  const { originX, originY, unit, density, tolerance, decimals } = event;
  if (!finite(originX) || !finite(originY) || !finite(unit) || !finite(density) || !finite(tolerance) || !finite(decimals)) return undefined;
  if (unit <= 0 || density <= 0 || tolerance < 0 || tolerance >= 1 || !Number.isInteger(decimals) || decimals < 0 || decimals > 4) return undefined;
  return { originX, originY, unit, density, tolerance, decimals };
}

export class DataRequests {
  private readonly handlers = new Map<string, DataRequestHandler>();
  private readonly pending = new Set<string>();
  private handle: ListenerHandle | undefined;
  private starting: Promise<void> | undefined;
  private generation = 0;
  private readonly deadlineMs: number;
  private readonly maxPending: number;
  private readonly timers: Timers;
  private readonly wallClock: () => number;
  private readonly monotonic: () => number;
  private readonly sink: DiagnosticSink | undefined;

  constructor(
    private readonly bridge: Pick<BugseeWrapperBridge, 'addListener' | 'dataReply'>,
    private readonly safety: Safety,
    options: DataRequestOptions = {},
  ) {
    this.deadlineMs = options.deadlineMs ?? DEFAULT_DATA_REQUEST_DEADLINE_MS;
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING_REQUESTS;
    this.timers = options.timers ?? defaultTimers;
    this.wallClock = options.wallClock ?? (() => Date.now());
    this.monotonic = options.monotonic ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
    this.sink = options.sink;
  }

  /** Register the handler for a request type (null removes it). Returns an unregister function. */
  setHandler(type: string, handler: DataRequestHandler | null): () => void {
    if (handler) this.handlers.set(type, handler);
    else this.handlers.delete(type);
    return () => {
      if (this.handlers.get(type) === handler) this.handlers.delete(type);
    };
  }

  get inFlight(): number {
    return this.pending.size;
  }

  /** Subscribe to the native event. Idempotent. Rejects with a code only. */
  start(): Promise<void> {
    if (this.starting) return this.starting;
    const generation = ++this.generation;
    const run = async (): Promise<void> => {
      let handle: ListenerHandle;
      try {
        handle = await this.bridge.addListener('dataRequest', (event) => this.receive(event));
      } catch (caught) {
        if (this.generation === generation) this.starting = undefined;
        const code = codeOf(caught, 'dataRequest');
        diag(this.sink, 'dataRequest.subscribe', code);
        throw new BugseeError(code);
      }
      if (this.generation !== generation) {
        await handle.remove().catch(() => undefined); // a stale run removes its OWN handle
        return;
      }
      this.handle = handle;
    };
    this.starting = run();
    return this.starting;
  }

  async stop(): Promise<void> {
    this.generation += 1;
    const handle = this.handle;
    this.handle = undefined;
    this.starting = undefined;
    if (handle) await handle.remove().catch(() => undefined);
  }

  /** Entry point for a native event. Never throws; answers every well-formed request exactly once. */
  receive(event: DataRequestPayload): void {
    try {
      const id = (event as { id?: unknown } | null | undefined)?.id;
      if (typeof id !== 'string') {
        diag(this.sink, 'dataRequest.receive', 'invalid'); // cannot answer without an id
        return;
      }
      if (this.pending.has(id)) return; // a duplicate of an in-flight request: it is answered once
      const type = (event as { type?: unknown }).type;
      if (this.pending.size >= this.maxPending) {
        this.reply(id, undefined);
        return;
      }
      this.pending.add(id);
      this.dispatch(id, typeof type === 'string' ? type : undefined, event);
    } catch (caught) {
      diag(this.sink, 'dataRequest.receive', errorClass(caught));
    }
  }

  /** The deadline minus the time since native emitted the request. A missing or unusable `emittedAt` counts from now; a clock that moved backwards costs nothing. */
  private remaining(event: DataRequestPayload): number {
    let at: unknown;
    try {
      at = (event as { emittedAt?: unknown }).emittedAt;
    } catch {
      return this.deadlineMs; // a getter that throws: counted from now, and still answered
    }
    if (!finite(at)) return this.deadlineMs;
    let now: number;
    try {
      now = this.wallClock();
    } catch {
      return this.deadlineMs;
    }
    if (!finite(now)) return this.deadlineMs;
    return this.deadlineMs - Math.min(Math.max(now - at, 0), this.deadlineMs);
  }

  private monotonicNow(): number | undefined {
    try {
      const now = this.monotonic();
      return finite(now) ? now : undefined;
    } catch {
      return undefined;
    }
  }

  /** Has the deadline passed? A clock that cannot be read, or one that moved back, never says yes. */
  private spent(deadlineAt: number | undefined): boolean {
    const now = this.monotonicNow();
    return deadlineAt !== undefined && now !== undefined && now >= deadlineAt;
  }

  private dispatch(id: string, type: string | undefined, event: DataRequestPayload): void {
    let answered = false;
    let timer: unknown;
    const answer = (payload: unknown): void => {
      if (answered) return;
      answered = true;
      if (timer !== undefined) this.timers.clearTimeout(timer);
      this.pending.delete(id);
      this.reply(id, typeof payload === 'string' ? payload : undefined);
    };
    const remainingMs = this.remaining(event);
    // The moment this side's own deadline falls, on the monotonic clock (unknown when the clock cannot be read: then only the timer decides).
    const startedAt = this.monotonicNow();
    const deadlineAt = startedAt === undefined ? undefined : startedAt + remainingMs;
    if (remainingMs <= 0) {
      answer(undefined); // this side's own 400 ms is spent: no payload (native's 450 ms is the hard stop)
      return;
    }
    timer = this.timers.setTimeout(() => answer(undefined), remainingMs);

    const handler = type === undefined ? undefined : this.handlers.get(type);
    if (!handler || type === undefined) {
      answer(undefined);
      return;
    }
    try {
      const placement = placementOf(event);
      // A handler that returns after this side's own deadline (a slow synchronous walk) is answered like a missing one: no payload.
      new Promise<unknown>((res) => res(handler({ id, type, remainingMs, ...(placement ? { placement } : {}) }))).then((payload) => {
        if (this.spent(deadlineAt)) {
          if (!answered) diag(this.sink, 'dataRequest.late'); // the handler overran this side's deadline: no payload
          answer(undefined);
          return;
        }
        answer(payload);
      }, (caught: unknown) => {
        diag(this.sink, 'dataRequest.handler', errorClass(caught));
        answer(undefined);
      });
    } catch (caught) {
      diag(this.sink, 'dataRequest.handler', errorClass(caught));
      answer(undefined);
    }
  }

  /** Sends the one reply. `undefined` payload means hasPayload=false. Never throws or rejects. */
  private reply(id: string, payload: string | undefined): void {
    try {
      let text = '';
      if (payload !== undefined) {
        try {
          text = cleanText(this.safety, payload);
        } catch {
          payload = undefined; // cannot make it safe: answer no payload rather than send it raw
        }
      }
      const result = this.bridge.dataReply({ id, hasPayload: payload !== undefined, payload: text });
      Promise.resolve(result).then(undefined, (caught: unknown) =>
        diag(this.sink, 'dataReply', codeOf(caught, 'dataReply')),
      );
    } catch (caught) {
      diag(this.sink, 'dataReply', errorClass(caught));
    }
  }
}
