// Customer lifecycle observation: onLifecycleEvent, onStatusChange. The listener sets live here, on the facade, so they survive
// stop() and relaunch (like the filters); each launch's runtime forwards its hub's events into them.
import { BugseeError, errorClass } from './core/index.js';
import { diag } from './core/errors.js';
import type { DiagnosticSink, LifecycleHub, SdkStatus } from './core/index.js';

/** The lifecycle event names this wrapper knows. */
export type LifecycleEventName =
  | 'Launching'
  | 'Launched'
  | 'Stopping'
  | 'Stopped'
  | 'BlackoutStarted'
  | 'BlackoutEnded'
  | 'RelaunchedAfterCrash'
  | 'BeforeReportShown'
  | 'AfterReportShown'
  | 'BeforeReportAssembled'
  | 'AfterReportAssembled'
  | 'ReportAssemblyFailed'
  | 'BeforeReportUploaded'
  | 'AfterReportUploaded'
  | 'ReportUploadFailed'
  | 'ReportUploadFailedWithFutureRetry';

// A Record over the union: the compiler rejects a union member missing here and a key that is not in the union.
const KNOWN: Record<LifecycleEventName, true> = {
  Launching: true,
  Launched: true,
  Stopping: true,
  Stopped: true,
  BlackoutStarted: true,
  BlackoutEnded: true,
  RelaunchedAfterCrash: true,
  BeforeReportShown: true,
  AfterReportShown: true,
  BeforeReportAssembled: true,
  AfterReportAssembled: true,
  ReportAssemblyFailed: true,
  BeforeReportUploaded: true,
  AfterReportUploaded: true,
  ReportUploadFailed: true,
  ReportUploadFailedWithFutureRetry: true,
};

/**
 * The lifecycle event names this wrapper knows (not every name is emitted on both platforms, and an SDK may emit others). Names
 * are passed through from native unchanged, so a newer SDK may deliver a name that is not in this list:
 * `SdkLifecycleEvent.name` is typed to allow it. The feedback-shown pair (`BeforeFeedbackShown`, `AfterFeedbackShown`) is not listed: the published
 * iOS 7.2.0 header documents it as not dispatched yet; it is added with the feedback package.
 */
export const LIFECYCLE_EVENT_NAMES: readonly LifecycleEventName[] = Object.freeze(Object.keys(KNOWN) as LifecycleEventName[]);

/** A lifecycle event as the SDK reported it. */
export interface SdkLifecycleEvent {
  /** One of `LIFECYCLE_EVENT_NAMES`, or a name this wrapper does not know yet. */
  readonly name: LifecycleEventName | (string & {});
  /** The event's payload as JSON text, or null when it carries none. */
  readonly data: string | null;
}

export type SdkLifecycleListener = (event: SdkLifecycleEvent) => void;
export type StatusChangeListener = (status: SdkStatus) => void;

/** Returned by the subscribe calls. `remove()` is idempotent. */
export interface Subscription {
  remove(): void;
}

export interface LifecycleApi {
  /**
   * Calls `listener` for every SDK lifecycle event, in arrival order, from the moment the wrapper starts listening (inside `launch()`).
   * Delivery starts at launch: events from before a listener was added are NOT replayed to it (on the first launch, events native
   * held before the wrapper attached are delivered to the listeners registered when the wrapper attaches (inside `launch()`); a relaunch on the same native plugin gets none, but an Android plugin recreation can buffer again and an event queued natively before a stop that arrives after events of a later run is dropped, because events carry the native run counter (A54)).
   * A listener
   * removed by an earlier listener during a dispatch still receives that event. Listeners survive `stop()` and a later `launch()`.
   * A throwing or rejecting listener is isolated: other listeners and the SDK are unaffected. On a platform without a native
   * SDK it validates, then does nothing. Throws `bugsee.onLifecycleEvent.invalid` for a non-function.
   */
  onLifecycleEvent(listener: SdkLifecycleListener): Subscription;
  /**
   * Calls `listener` with the new status on every status change (`launching`, `launched`, `stopping`, `stopped`), derived from the
   * lifecycle events. Survives `stop()` and relaunch. Throws `bugsee.onStatusChange.invalid` for a non-function.
   *
   * Replay: none. A listener added late hears only later changes, so read `getStatus()` or `isLaunched()` for the current state.
   * A listener registered before the wrapper's status read answers (before or during `launch()`) also hears the status native already holds when the wrapper attaches (one call, if that
   * status is known and differs from the last status the facade delivered, even if no listener was registered then).
   *
   * Delivery: a throwing or rejecting listener is isolated, a listener removed by an earlier one during a dispatch still gets that
   * status, and on a platform without a native SDK the call validates, then does nothing. A repeat of the status last delivered is dropped. For one native event, status listeners run before lifecycle-event
   * listeners. When `stop()` (or a failed launch's cleanup) completes natively, `stopped` is delivered if the final event was lost
   * to teardown (provided the facade delivered some status before, even when no listener was registered then); it is also delivered when native refuses the
   * `launch` call while the last status heard was `launching` (a seeded `launched` is left alone, while `isLaunched()` reads false
   * because the runtime is gone).
   *
   * Stop: once a stop has completed `getStatus()` is undefined, but during `stop()` the Stopping/Stopped events native
   * emits meanwhile are still delivered. If a native stop fails the SDK keeps running and the wrapper stays attached: listeners
   * keep hearing it, `getStatus()` and `isLaunched()` keep reading its status, and a retried `stop()` that succeeds delivers `stopped`.
   * A launch that fails after the SDK started cleans up the same way (listeners stay attached until that stop completes).
   * A `launch()` called from a listener while a failed launch is cleaning up waits for it and starts a new attempt.
   */
  onStatusChange(listener: StatusChangeListener): Subscription;
  /** True when `getStatus()` is `launched`. After a failed native `stop()` the SDK still runs and this keeps reading its status. */
  isLaunched(): boolean;
}

export interface LifecycleApiInternals extends LifecycleApi {
  /** Forward one runtime's hub into the listener sets. Call before the hub starts. Returns the detach function: call it once the runtime is stopped, so a hub whose native listener could not be removed cannot keep feeding listeners next to the next runtime's hub. */
  attach(hub: LifecycleHub): () => void;
  /** A runtime ended after native stopped (or refused the launch, see `onlyFrom`): tell status listeners `stopped` if the last status they heard was not (the final event can be lost to the teardown). `onlyFrom` limits it to that last status. */
  ended(onlyFrom?: SdkStatus): void;
}

export function createLifecycleApi(opts: {
  supported: boolean;
  platform: string;
  sink?: DiagnosticSink | undefined;
  status(): SdkStatus | undefined;
}): LifecycleApiInternals {
  const lifecycle = new Set<{ fn: SdkLifecycleListener }>();
  const statuses = new Set<{ fn: StatusChangeListener }>();
  let warned = false;
  // The last status handed to status listeners: repeats (a relaunch re-seeding `stopped`) are not transitions and are dropped.
  let delivered: SdkStatus | undefined;
  const deliverStatus = (status: SdkStatus): void => {
    if (status === delivered) return;
    delivered = status;
    for (const l of Array.from(statuses)) call(l.fn, status);
  };

  const call = <A>(listener: (a: A) => unknown, arg: A): void => {
    try {
      const result = listener(arg) as { then?: unknown } | null | undefined;
      if (result && typeof result.then === 'function') {
        (result as PromiseLike<unknown>).then(undefined, (caught: unknown) => diag(opts.sink, 'lifecycle.listener', errorClass(caught)));
      }
    } catch (caught) {
      diag(opts.sink, 'lifecycle.listener', errorClass(caught));
    }
  };

  const subscribe = <L>(set: Set<{ fn: L }>, op: string, listener: L): Subscription => {
    if (typeof listener !== 'function') throw new BugseeError(`bugsee.${op}.invalid`);
    if (!opts.supported) {
      if (!warned) diag(opts.sink, `lifecycle unsupported on ${opts.platform}`);
      warned = true;
      return { remove() {} };
    }
    // One entry per subscription: registering the same function twice gives two independent subscriptions.
    const entry = { fn: listener };
    set.add(entry);
    return {
      remove() {
        set.delete(entry);
      },
    };
  };

  return {
    onLifecycleEvent: (listener) => subscribe(lifecycle, 'onLifecycleEvent', listener),
    onStatusChange: (listener) => subscribe(statuses, 'onStatusChange', listener),
    isLaunched: () => opts.status() === 'launched',
    ended(onlyFrom) {
      if (delivered !== undefined && delivered !== 'stopped' && (onlyFrom === undefined || delivered === onlyFrom)) deliverStatus('stopped');
    },
    attach(hub) {
      const offStatus = hub.onStatus(deliverStatus);
      const offEvents = hub.on((notice) => {
        for (const l of Array.from(lifecycle)) call(l.fn, notice.event);
      });
      return () => {
        offStatus();
        offEvents();
      };
    },
  };
}
