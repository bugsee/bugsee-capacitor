// Composition root of the wrapper layer (layer 2 of design.md): wires the JS core to the privacy package.
// Everything the wrapper itself exchanges with the SDK goes through the bridge-contract methods held here.
// The customer-facing API (launch, user, attributes, user filters, ...) is a later phase and sits on top of this.
import {
  BugseeError,
  DataRequests,
  JsFilters,
  LifecycleHub,
  WrapperChannel,
  nativeBridge,
  refineIdentity,
} from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink, IdentityFacts, Safety } from './core/index.js';
import { SecureRegionRegistry, browserViewport, toJsonText } from './privacy/index.js';
import type { RegistryOptions, ViewportWindowLike } from './privacy/index.js';

export interface RuntimeOptions {
  /** The native bridge. Default: the Capacitor plugin (`nativeBridge()`); tests pass a mock. */
  readonly bridge?: BugseeWrapperBridge;
  /** Diagnostic lines: an operation name or an error CLASS only. Default: silent. */
  readonly sink?: DiagnosticSink;
  /**
   * The window the page scale is read from (A8: `devicePixelRatio`, `visualViewport.scale`). Default: the global window when the
   * host has one (a browser or web view). `null`, or a host with no window, means no scale is sent and native serves the whole
   * display masked (fail closed): the scale is never guessed as 1.
   */
  readonly window?: ViewportWindowLike | null;
  readonly registry?: Omit<RegistryOptions, 'log' | 'viewport'>;
}

export interface Runtime {
  readonly bridge: BugseeWrapperBridge;
  readonly hub: LifecycleHub;
  readonly filters: JsFilters;
  readonly channel: WrapperChannel;
  readonly dataRequests: DataRequests;
  readonly registry: SecureRegionRegistry;
  /**
   * Refines the native identity, subscribes to native events and seeds status and page token (A1, A21), and wires the page-change
   * path (A22). A runtime is SINGLE-USE: `start()` is idempotent while it runs, and a `start()` after `stop()` rejects
   * `bugsee.runtime.invalid` (create a new runtime instead): `stop()` disposes the secure-region registry for good.
   * A `start()` that REJECTED (for example the plugin was not registered yet at early boot) leaves nothing behind and may be
   * called again: a retry re-runs the layers, which are idempotent.
   * The `facts` of the FIRST call win: while a start is in flight or after it succeeded, a later call returns that start and its
   * `facts` are ignored (they are not refined into the native identity). Only a retry after a rejected start uses new `facts`.
   */
  start(facts?: IdentityFacts): Promise<void>;
  /**
   * Android startup hold (A-contract "wrapperReady"): resolves after the main surface's current secure set was ACCEPTED by native,
   * then tells native the initial set is published. Until this is called Android records nothing readable (fail closed), so the
   * customer-facing layer must call it once the page's secure components have registered. Idempotent; iOS has no hold.
   * Rejects `bugsee.runtime.invalid` and NEVER calls `wrapperReady` if the runtime is stopped before or while it waits.
   */
  releaseStartupHold(): Promise<void>;
  /**
   * Unsubscribes, disposes the registry (timer, pending publishes, waiters) and the channel, stops the listeners.
   * Idempotent: every call returns the same teardown and resolves once it completed. The native listener removals run
   * together and best effort: one failing never keeps the other from running.
   */
  stop(): Promise<void>;
}

const safety: Safety = { toJsonText };

/**
 * The registry's OWN retry timer. Without one the re-assert queued after a stale rejection (A21) and the retry of a failed publish never
 * run, because only a tracker's timer would drive them. The runtime therefore always provides one (read from globalThis at call time so
 * fake timers work in tests).
 */
const defaultScheduler = {
  setInterval(fn: () => void, ms: number): () => void {
    const handle = globalThis.setInterval(fn, ms);
    return () => globalThis.clearInterval(handle);
  },
};

/** The host's global window, when it has one (a browser or web view reports a numeric devicePixelRatio). */
function globalWindow(): ViewportWindowLike | undefined {
  const g = globalThis as { devicePixelRatio?: unknown };
  return typeof g.devicePixelRatio === 'number' ? (globalThis as ViewportWindowLike) : undefined;
}

export function createRuntime(options: RuntimeOptions = {}): Runtime {
  const viewportWindow = options.window === undefined ? globalWindow() : options.window ?? undefined;
  const bridge = options.bridge ?? nativeBridge();
  const sink = options.sink;
  const hub = new LifecycleHub(bridge, sink);
  const filters = new JsFilters();
  const channel = new WrapperChannel(bridge, hub, filters, safety);
  const dataRequests = new DataRequests(bridge, safety, sink ? { sink } : {});
  const registry = new SecureRegionRegistry(bridge, hub, {
    ...options.registry,
    // An explicit `scheduler: undefined` must not remove the retry timer (the registry's re-sends depend on it): the default stays.
    scheduler: options.registry?.scheduler ?? defaultScheduler,
    ...(sink ? { log: sink } : {}),
    ...(viewportWindow ? { viewport: browserViewport(viewportWindow) } : {}),
  });
  type State = 'new' | 'running' | 'stopped';
  let state: State = 'new';
  let starting: Promise<void> | undefined;
  let started = false;
  let failedAttempts = 0;
  let releasing: Promise<void> | undefined;
  let offPageChanged: (() => void) | undefined;
  let stopping: Promise<void> | undefined;
  // Counts page changes, so a hold release can tell that the page moved on while it waited for main to be confirmed.
  let pageChanges = 0;
  // The registry's handling of the latest page change (token refresh, then invalidation); it never rejects.
  let pageChangeHandled: Promise<void> = Promise.resolve();
  const stopped = (): boolean => state === 'stopped';
  const invalid = (): BugseeError => new BugseeError('bugsee.runtime.invalid');

  return {
    bridge,
    hub,
    filters,
    channel,
    dataRequests,
    registry,
    start(facts) {
      if (stopped()) return Promise.reject(invalid());
      if (starting) return starting;
      state = 'running';
      starting = (async () => {
        try {
          // A22: a page change invalidates what native holds for the surface; refresh the token FIRST, then republish.
          offPageChanged = hub.onPageChanged(() => {
            pageChanges += 1;
            pageChangeHandled = Promise.resolve(registry.handlePageChanged()).then(
              () => undefined,
              () => undefined,
            );
          });
          await refineIdentity(bridge, safety, facts, sink);
          if (stopped()) throw invalid();
          await hub.start();
          if (stopped()) throw invalid();
          await dataRequests.start();
          if (stopped()) throw invalid();
          // A retry after a failed attempt: native may have changed page while no page-change path was wired, and the hub's reseed
          // announces nothing. Treat it as a page change so lanes confirmed before the failure are re-asserted on the current page.
          // Awaited (it never rejects): the startup hold must not lift on a confirmation from before the page changed.
          if (failedAttempts > 0) await registry.handlePageChanged();
          if (stopped()) throw invalid();
          started = true;
        } catch (failure) {
          // A failed start must be retryable (the hub and the data requests clear their own state on failure, so must we):
          // forget the rejected promise and the page-change subscription of this attempt. A stop() keeps its own terminal state.
          offPageChanged?.();
          offPageChanged = undefined;
          failedAttempts += 1;
          if (!stopped()) {
            // Whatever the failed attempt managed to subscribe (the hub's listeners, the data-request listener) must not stay behind
            // without the page-change path wired: tear it down before the runtime is retryable. Best effort: teardown errors never mask the failure.
            await Promise.allSettled([hub.stop(), dataRequests.stop()]);
            if (!stopped()) {
              state = 'new';
              starting = undefined;
            }
          }
          throw failure;
        }
      })();
      return starting;
    },
    releaseStartupHold() {
      // Only a runtime whose start() succeeded may lift the hold: an empty main set is accepted by native, so without this a call made
      // too early would unblock capture before the page's secure components registered. Concurrent calls share one release.
      if (stopped() || !started) return Promise.reject(invalid());
      if (releasing) return releasing;
      const attempt = (async () => {
        // Re-confirm until main was confirmed with no page change during the wait: a confirmation from the previous page must not
        // lift the hold while the new page's set is not yet accepted.
        for (;;) {
          const seen = pageChanges;
          // A page change still being handled has not invalidated main yet: confirming now would reuse the old page's confirmation.
          await pageChangeHandled;
          if (stopped()) throw invalid();
          registry.declare('main');
          try {
            await registry.confirmed('main');
          } catch {
            // the registry was disposed while we waited (stop()): the hold is not released from a stopped runtime
            throw invalid();
          }
          if (stopped()) throw invalid();
          if (pageChanges === seen) break;
        }
        await bridge.wrapperReady({});
      })();
      releasing = attempt;
      attempt.catch(() => {
        if (releasing === attempt) releasing = undefined; // a failed release can be retried
      });
      return attempt;
    },
    stop() {
      if (stopping) return stopping;
      // Terminal state is set synchronously, before any await, so a start() racing this call sees it at once.
      state = 'stopped';
      stopping = (async () => {
        offPageChanged?.();
        offPageChanged = undefined;
        registry.dispose();
        channel.dispose();
        await Promise.allSettled([dataRequests.stop(), hub.stop()]);
      })();
      return stopping;
    },
  };
}
