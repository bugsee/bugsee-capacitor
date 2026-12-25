// Lifecycle events: subscribe to the `lifecycle` event, pass names through
// unchanged, derive status ONLY for Launching/Launched/Stopping/Stopped. An event is never
// proof that a report exists; nothing here exposes anything that suggests otherwise.
import type { BugseeWrapperBridge, ListenerHandle, LifecycleEventPayload, PageChangedPayload } from './bridge.js';
import type { DiagnosticSink, PageTokenSource } from './deps.js';
import { BugseeError, codeOf, diag, errorClass } from './errors.js';

export type SdkStatus = 'launching' | 'launched' | 'stopping' | 'stopped';

const STATUS_BY_NAME: Readonly<Record<string, SdkStatus>> = Object.freeze({
  Launching: 'launching',
  Launched: 'launched',
  Stopping: 'stopping',
  Stopped: 'stopped',
});

/** Status transition for an event name, or undefined: every other name is NO status change. */
export function statusForEvent(name: string): SdkStatus | undefined {
  return Object.prototype.hasOwnProperty.call(STATUS_BY_NAME, name) ? STATUS_BY_NAME[name] : undefined;
}

export interface LifecycleEvent {
  /** Unchanged from native, including names this wrapper has never heard of. */
  readonly name: string;
  readonly data: string | null;
}

export interface LifecycleNotice {
  readonly event: LifecycleEvent;
  /** The new status when this event is a status transition; null = no status change. */
  readonly status: SdkStatus | null;
}

export type LifecycleListener = (notice: LifecycleNotice) => void;
export type StatusListener = (status: SdkStatus) => void;
export type PageChangedListener = (page: number) => void;

/** What the channel needs from the lifecycle layer. */
export interface StatusSource {
  readonly status: SdkStatus | undefined;
  onStatus(listener: StatusListener): () => void;
}

function pageOf(answer: unknown): number | undefined {
  const page = (answer as { page?: unknown } | null | undefined)?.page;
  return typeof page === 'number' && Number.isInteger(page) ? page : undefined;
}

// A54: a native run counter is a non-negative integer; anything else is treated as absent (an older native sends none).
function runOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export class LifecycleHub implements StatusSource, PageTokenSource {
  private pageToken: number | undefined;
  private current: SdkStatus | undefined;
  private handle: ListenerHandle | undefined;
  private pageHandle: ListenerHandle | undefined;
  private pageEvents = 0;
  private readonly pageListeners = new Set<PageChangedListener>();
  private starting: Promise<void> | undefined;
  private generation = 0;
  private statusEvents = 0;
  // A54: the highest native run counter this hub has seen (a status answer or an event). An event of an earlier run is dropped.
  private runSeen = 0;
  private readonly listeners = new Set<LifecycleListener>();
  private readonly statusListeners = new Set<StatusListener>();

  constructor(
    private readonly bridge: Pick<BugseeWrapperBridge, 'addListener' | 'getStatus'>,
    private readonly sink?: DiagnosticSink,
  ) {}

  /** Last page generation read from getStatus (A21); undefined until read. */
  page(): number | undefined {
    return this.pageToken;
  }

  /** Re-read the page generation. A rejection or malformed answer yields undefined (last known value kept). Never throws. */
  async refreshPage(): Promise<number | undefined> {
    try {
      // Same guard as start(): a pageChanged event (or a stop) that happens while the read is in flight
      // is newer than the answer, so the answer must not overwrite it. (Chosen over a monotonic token:
      // a reset or restarted native process may legitimately restart its generation.)
      const pageEventsBefore = this.pageEvents;
      const generation = this.generation;
      const page = pageOf(await this.bridge.getStatus({}));
      if (page === undefined) return undefined;
      if (this.pageEvents !== pageEventsBefore || this.generation !== generation) return this.pageToken;
      this.pageToken = page;
      return page;
    } catch (caught) {
      diag(this.sink, 'lifecycle.getStatus', codeOf(caught, 'getStatus'));
      return undefined;
    }
  }

  /** Last derived status; undefined until a status event has been seen. */
  get status(): SdkStatus | undefined {
    return this.current;
  }

  /** Subscribe to every lifecycle event, in arrival order. Returns an unsubscribe function. */
  on(listener: LifecycleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Subscribe to status transitions only. Called after `status` already holds the new value. */
  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /**
   * Subscribe to the native event once, THEN ask native for its current status (A1) and seed from it,
   * so a late subscriber (WebView reload) does not hold output forever. A rejected or `unknown`
   * answer leaves the status unknown. Any status event that arrived before the answer is applied
   * wins over the seed (it is the newer information). Idempotent. Rejects with a code only
   * (only if the subscription itself fails).
   */
  start(): Promise<void> {
    if (this.starting) return this.starting;
    const generation = ++this.generation;
    const run = async (): Promise<void> => {
      let handle: ListenerHandle;
      try {
        handle = await this.bridge.addListener('lifecycle', (payload) => this.receive(payload));
      } catch (caught) {
        if (this.generation === generation) this.starting = undefined;
        const code = codeOf(caught, 'lifecycle');
        diag(this.sink, 'lifecycle.subscribe', code);
        throw new BugseeError(code);
      }
      if (this.generation !== generation) {
        // a stop() (or a newer start) happened meanwhile: this run removes ITS OWN handle only
        await handle.remove().catch(() => undefined);
        return;
      }
      let pageHandle: ListenerHandle;
      try {
        pageHandle = await this.bridge.addListener('pageChanged', (payload) => this.receivePage(payload));
      } catch (caught) {
        await handle.remove().catch(() => undefined);
        if (this.generation === generation) this.starting = undefined;
        const code = codeOf(caught, 'pageChanged');
        diag(this.sink, 'pageChanged.subscribe', code);
        throw new BugseeError(code);
      }
      if (this.generation !== generation) {
        // stale run: remove ITS OWN handles only
        await handle.remove().catch(() => undefined);
        await pageHandle.remove().catch(() => undefined);
        return;
      }
      this.handle = handle;
      this.pageHandle = pageHandle;
      const seenBefore = this.statusEvents;
      const pageEventsBefore = this.pageEvents;
      let seeded: SdkStatus | undefined;
      try {
        const answer = await this.bridge.getStatus({});
        const page = pageOf(answer);
        // A54: the run native is in now is the baseline; an event of an earlier run that arrives after this is a late one from before.
        const run = runOf((answer as { run?: unknown } | null | undefined)?.run);
        if (run !== undefined && this.generation === generation && run > this.runSeen) this.runSeen = run;
        // a pageChanged event that arrived meanwhile is newer than this answer
        if (page !== undefined && this.generation === generation && this.pageEvents === pageEventsBefore) this.pageToken = page;
        const name = (answer as { status?: unknown } | null | undefined)?.status;
        seeded = name === 'launching' || name === 'launched' || name === 'stopping' || name === 'stopped' ? name : undefined;
      } catch (caught) {
        diag(this.sink, 'lifecycle.getStatus', codeOf(caught, 'getStatus'));
      }
      if (seeded !== undefined && this.generation === generation && this.statusEvents === seenBefore) {
        this.apply(seeded);
      }
    };
    this.starting = run();
    return this.starting;
  }

  async stop(): Promise<void> {
    this.generation += 1;
    // Once stopped we no longer hear lifecycle or pageChanged events, so both values are stale: status
    // goes back to unknown (which HOLDS output until the next start re-seeds it) and the page token is
    // cleared (the publisher must refresh it; a stale token would only be rejected natively anyway).
    this.current = undefined;
    this.pageToken = undefined;
    const handle = this.handle;
    const pageHandle = this.pageHandle;
    this.handle = undefined;
    this.pageHandle = undefined;
    this.starting = undefined;
    if (handle) await handle.remove().catch(() => undefined);
    if (pageHandle) await pageHandle.remove().catch(() => undefined);
  }

  /** Subscribe to page generation changes (A22). cb gets the new integer page. Returns an unsubscribe function. */
  onPageChanged(listener: PageChangedListener): () => void {
    this.pageListeners.add(listener);
    return () => {
      this.pageListeners.delete(listener);
    };
  }

  /** Entry point for a native `pageChanged` event. Malformed payloads are ignored. Never throws. */
  receivePage(payload: PageChangedPayload): void {
    try {
      const page = pageOf(payload);
      if (page === undefined) {
        diag(this.sink, 'pageChanged.receive', 'invalid');
        return;
      }
      this.pageEvents += 1;
      this.pageToken = page;
      for (const l of Array.from(this.pageListeners)) this.safely(() => l(page));
    } catch (caught) {
      diag(this.sink, 'pageChanged.receive', errorClass(caught));
    }
  }

  private apply(status: SdkStatus): void {
    this.current = status;
    for (const l of Array.from(this.statusListeners)) this.safely(() => l(status));
  }

  /** Entry point for a native event; exposed so tests and the orchestrator can feed events directly. Never throws. */
  receive(payload: LifecycleEventPayload): void {
    try {
      const name = (payload as { name?: unknown } | null | undefined)?.name;
      if (typeof name !== 'string') {
        diag(this.sink, 'lifecycle.receive', 'invalid');
        return;
      }
      // A54: an event queued natively before a stop can arrive after the next run started; its counter is older than one already seen.
      const run = runOf((payload as { run?: unknown }).run);
      if (run !== undefined) {
        if (run < this.runSeen) {
          diag(this.sink, 'lifecycle.receive', 'stale');
          return;
        }
        this.runSeen = run;
      }
      const raw = (payload as { data?: unknown }).data;
      const event: LifecycleEvent = Object.freeze({ name, data: typeof raw === 'string' ? raw : null });
      const status = statusForEvent(name) ?? null;
      if (status !== null) this.statusEvents += 1;
      const notice: LifecycleNotice = Object.freeze({ event, status });
      // Status first (and status listeners, so a channel flush happens) before generic subscribers react.
      if (status !== null) this.apply(status);
      for (const l of Array.from(this.listeners)) this.safely(() => l(notice));
    } catch (caught) {
      diag(this.sink, 'lifecycle.receive', errorClass(caught));
    }
  }

  private safely(fn: () => unknown): void {
    try {
      const result = fn() as { then?: unknown } | null | undefined;
      if (result && typeof result.then === 'function') {
        // An async listener's rejection must not become an unhandled rejection.
        (result as PromiseLike<unknown>).then(undefined, (caught: unknown) =>
          diag(this.sink, 'lifecycle.listener', errorClass(caught)),
        );
      }
    } catch (caught) {
      // A listener's failure never propagates, and never reaches a log with its text.
      diag(this.sink, 'lifecycle.listener', errorClass(caught));
    }
  }
}
