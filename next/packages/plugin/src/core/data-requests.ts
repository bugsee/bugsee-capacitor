// Data requests (contract): native emits `dataRequest {id, type}`; JS answers through
// `dataReply {id, hasPayload, payload}`. Native owns the 450 ms deadline and discards late replies;
// JS answers "no payload" at its own, earlier 400 ms deadline. Each request is answered exactly once.
// Phase 1 registers no handlers, so every request is answered "no payload".
// TODO(vh phase): the JS budget is measured from when JS receives the event; it must be
// measured from native emission (carry the emission time in the event) once a real `vh` handler exists.
import type { BugseeWrapperBridge, DataRequestPayload, ListenerHandle } from './bridge.js';
import { cleanText, defaultTimers, type DiagnosticSink, type Safety, type Timers } from './deps.js';
import { BugseeError, codeOf, diag, errorClass } from './errors.js';

export const DEFAULT_DATA_REQUEST_DEADLINE_MS = 400;
export const DEFAULT_MAX_PENDING_REQUESTS = 32;

/** A handler returns the payload text, or a promise of it. Anything that is not a string is "no payload". */
export type DataRequestHandler = (request: { readonly id: string; readonly type: string }) => string | Promise<string>;

export interface DataRequestOptions {
  deadlineMs?: number;
  maxPending?: number;
  timers?: Timers;
  sink?: DiagnosticSink;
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
  private readonly sink: DiagnosticSink | undefined;

  constructor(
    private readonly bridge: Pick<BugseeWrapperBridge, 'addListener' | 'dataReply'>,
    private readonly safety: Safety,
    options: DataRequestOptions = {},
  ) {
    this.deadlineMs = options.deadlineMs ?? DEFAULT_DATA_REQUEST_DEADLINE_MS;
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING_REQUESTS;
    this.timers = options.timers ?? defaultTimers;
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
      this.dispatch(id, typeof type === 'string' ? type : undefined);
    } catch (caught) {
      diag(this.sink, 'dataRequest.receive', errorClass(caught));
    }
  }

  private dispatch(id: string, type: string | undefined): void {
    let answered = false;
    let timer: unknown;
    const answer = (payload: unknown): void => {
      if (answered) return;
      answered = true;
      if (timer !== undefined) this.timers.clearTimeout(timer);
      this.pending.delete(id);
      this.reply(id, typeof payload === 'string' ? payload : undefined);
    };
    timer = this.timers.setTimeout(() => answer(undefined), this.deadlineMs);

    const handler = type === undefined ? undefined : this.handlers.get(type);
    if (!handler || type === undefined) {
      answer(undefined);
      return;
    }
    try {
      new Promise<unknown>((res) => res(handler({ id, type }))).then(answer, (caught: unknown) => {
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
