// The customer-facing facade (phase 2). Today: launch, stop, status. It owns one runtime per launch (a runtime is single-use),
// gates and types the launch options, and lifts the Android startup hold only after the page has settled.
import { Capacitor } from '@capacitor/core';
import { BREADCRUMB_LEVELS, BugseeError, LOG_LEVEL, codeOf, isNetworkEvent, nativeBridge } from './core/index.js';
import type {
  BreadcrumbEventData,
  BreadcrumbInput,
  BugseeWrapperBridge,
  DiagnosticSink,
  EventFilter,
  LogEventData,
  NetworkEventData,
  SdkStatus,
} from './core/index.js';
import { OptionValueError, toNativeOptions, validateOptionValues } from './privacy/index.js';
import type { ViewportWindowLike } from './privacy/index.js';
import { createErrorApi, installGlobalCapture } from './errors.js';
import type { ErrorApi, EventTargetLike } from './errors.js';
import { createDataApi } from './data.js';
import type { DataApi } from './data.js';
import { createReportApi } from './reports.js';
import type { ReportApi } from './reports.js';
import { createLifecycleApi } from './lifecycle-api.js';
import type { LifecycleApi } from './lifecycle-api.js';
import { createRuntime } from './runtime.js';
import type { Runtime } from './runtime.js';

export type LaunchOptions = Record<string, unknown>;

/** Log levels for `Bugsee.log`. */
export const LogLevel = LOG_LEVEL;
export type LogLevelValue = (typeof LogLevel)[keyof typeof LogLevel];

export type LogFilter = EventFilter<LogEventData>;
export type NetworkFilter = EventFilter<NetworkEventData>;
export type BreadcrumbFilter = EventFilter<BreadcrumbEventData>;

const LOG_LEVEL_VALUES: ReadonlySet<number> = new Set(Object.values(LOG_LEVEL));

export interface CaptureApi {
  /** Adds a line to the session log. Before launch and after stop it does nothing. */
  log(message: string, level?: LogLevelValue): Promise<void>;
  addBreadcrumb(breadcrumb: BreadcrumbInput): Promise<void>;
  addNetworkEvent(event: NetworkEventData): Promise<void>;
  /** Runs for every log line (including your own `log` calls) and may drop or rewrite it. Pass null to clear. Survives relaunch. */
  setLogFilter(filter: LogFilter | null): void;
  setNetworkFilter(filter: NetworkFilter | null): void;
  setBreadcrumbFilter(filter: BreadcrumbFilter | null): void;
}

export interface BugseeDeps {
  /** Default: the Capacitor plugin. Tests pass a mock. */
  readonly bridge?: BugseeWrapperBridge;
  /** `android`, `ios`, or anything else (no native SDK: launch resolves without doing anything). Default: `Capacitor.getPlatform()`. */
  readonly platform?: string;
  /** Where the page scale is read from (A8). Default: the global window when the host has one. */
  readonly window?: ViewportWindowLike;
  readonly sink?: DiagnosticSink;
  /** Where window `error` and `unhandledrejection` are listened for after launch. Default: `globalThis` when it can listen. */
  readonly eventTarget?: EventTargetLike;
  /**
   * Resolves when the page's secure elements have had the chance to register. The Android startup hold is lifted only after it.
   * Default: DOM ready, then one animation frame.
   */
  readonly ready?: () => Promise<void>;
}

function domSettled(): Promise<void> {
  const g = globalThis as { document?: { readyState?: string; addEventListener?(n: string, f: () => void, o?: unknown): void }; requestAnimationFrame?(f: () => void): void };
  const frame = (): Promise<void> => new Promise((resolve) => (g.requestAnimationFrame ? g.requestAnimationFrame(() => resolve()) : resolve()));
  const doc = g.document;
  if (!doc || doc.readyState === 'complete' || doc.readyState === 'interactive' || !doc.addEventListener) return frame();
  return new Promise<void>((resolve) => doc.addEventListener!('DOMContentLoaded', () => resolve(), { once: true })).then(frame);
}

function diag(sink: DiagnosticSink | undefined, line: string): void {
  try {
    sink?.(`bugsee: ${line}`);
  } catch {
    // a broken sink must not break the caller
  }
}

export interface DeleteOptions {
  /** Also delete report snapshots not yet bundled. Default false. */
  readonly includingIntermediate?: boolean;
  /** Also delete finished report bundles waiting for upload. Default false. */
  readonly includingBundles?: boolean;
}

export interface BugseeApi extends DataApi, ErrorApi, CaptureApi, ReportApi, LifecycleApi {
  /**
   * Starts the SDK. Rejects with a `BugseeError` carrying a code only. On a platform without a native SDK it resolves and does nothing.
   *
   * Option keys: an internal key, a key outside `com.bugsee.option.*` or a key no platform registers rejects `bugsee.launch.invalid`
   * (native is not called); a key registered for the other platform only is dropped and named in a diagnostic.
   *
   * `options` must contain `com.bugsee.option.capture.crash-signals` (the crash-signal mask, a number). There is no default yet:
   * without it native rejects `bugsee.launch.invalid`.
   *
   * While a launch is in progress or has succeeded, calling launch() again returns that same result and ignores the new token and
   * options. This also holds after the SDK stopped on its own (watch `getStatus()`): to launch again, or with other options,
   * `await stop()` and then call launch(). A launch called while stop() is still running waits for it.
   *
   * If an earlier native stop failed, the SDK is still running: launch() first tries that stop again (shared with any concurrent
   * stop()). If the stop fails again, or a stop the launch waited for fails, launch() rejects with the stop's code (normally
   * `bugsee.stop.failed`) and native launch is not called, so the SDK is never started over a running one. The stop's code is used
   * rather than `bugsee.launch.failed` because stopping is what has to succeed before a retry.
   */
  launch(token: string, options?: LaunchOptions): Promise<void>;
  /** Stops the SDK. Concurrent calls share one native stop. If native stop fails, a later stop() (or launch()) tries again. */
  stop(): Promise<void>;
  /**
   * Deletes the data the SDK collected on the device. The SDK must be stopped first (`await Bugsee.stop()`); otherwise, or when a bundle is
   * in use, it rejects `bugsee.deleteCollectedData.failed` and nothing is deleted. Crashes not yet reported are kept.
   */
  deleteCollectedDataOnDevice(options?: DeleteOptions): Promise<void>;
  /** Last status derived from native events; undefined before a launch, after a failed launch, and once a stop has cleared the runtime. */
  getStatus(): SdkStatus | undefined;
}

export function createBugsee(deps: BugseeDeps = {}): BugseeApi {
  const platform = deps.platform ?? Capacitor.getPlatform();
  const sink = deps.sink;
  const ready = deps.ready ?? domSettled;
  let runtime: Runtime | undefined;
  let launching: Promise<void> | undefined;
  // True from a successful native launch until a native stop succeeds. The runtime can be gone while native still runs (a failure
  // after native launch, a failed native stop), so stop() must not judge by the runtime alone.
  let nativeActive = false;
  // The stop in progress, if any: a launch waits for it, and a second stop runs after it.
  let stopping: Promise<void> | undefined;
  // The stop() that `launching` was queued behind (undefined: none). A launch() is shared only with an attempt queued behind the
  // same stop, so a launch() called during a later stop() starts again after it instead of returning the result that stop ends.
  let launchingAfter: Promise<void> | undefined;
  let warnedUnsupported = false;
  let removeCapture: (() => void) | undefined;
  // Detaches the current runtime's hub from the customer's lifecycle listeners (after that runtime is stopped).
  let detachLifecycle: (() => void) | undefined;
  const filterChoice: { log: LogFilter | null; network: NetworkFilter | null; breadcrumb: BreadcrumbFilter | null } = { log: null, network: null, breadcrumb: null };

  const run = async (token: string, options: LaunchOptions | undefined): Promise<void> => {
    const native = platform as 'android' | 'ios';
    // Decided now, from the same options native gets, so a caller changing its object during launch changes nothing.
    let jsCrash: boolean;
    let gated: ReturnType<typeof validateOptionValues>;
    let nativeOptions: Record<string, unknown>;
    try {
      jsCrash = options?.['com.bugsee.option.detect.crash'] !== false;
      gated = validateOptionValues(native, options);
      nativeOptions = toNativeOptions(native, options);
    } catch (caught) {
      // A rejected option (unregistered or internal key, wrong type): a BugseeError with the code only; the key (never the value) goes to the diagnostic.
      // Anything thrown while reading the options (a throwing getter or Proxy) is the same code-only launch rejection.
      const code = 'bugsee.launch.invalid';
      const key = caught instanceof OptionValueError ? caught.key : undefined;
      if (key !== undefined) diag(sink, `launch.options rejected ${key}`);
      throw new BugseeError(code);
    }
    const notForwarded = [...gated.droppedKeys, ...gated.unsupportedKeys];
    if (notForwarded.length > 0) diag(sink, `launch.options dropped ${notForwarded.join(',')}`);
    const optionsJson = JSON.stringify(nativeOptions);
    const bridge = deps.bridge ?? nativeBridge();
    const rt = createRuntime({ bridge, ...(sink ? { sink } : {}), ...(deps.window ? { window: deps.window } : {}) });
    runtime = rt;
    let launchCalled = false;
    rt.filters.set('log', filterChoice.log);
    rt.filters.set('network', filterChoice.network);
    rt.filters.set('breadcrumb', filterChoice.breadcrumb);
    const detach = lifecycle.attach(rt.hub);
    detachLifecycle = detach;
    try {
      await rt.start();
      launchCalled = true;
      await bridge.launch({ token, optionsJson });
      nativeActive = true;
      await ready();
      await rt.releaseStartupHold();
      if (jsCrash) {
        const target = deps.eventTarget ?? (typeof (globalThis as { addEventListener?: unknown }).addEventListener === 'function' ? (globalThis as unknown as EventTargetLike) : undefined);
        removeCapture?.();
        removeCapture = target ? installGlobalCapture(target, (thrown) => errors.logUnhandledException(thrown), sink ? { sink } : {}) : undefined;
      }
    } catch (caught) {
      runtime = undefined;
      removeCapture?.();
      removeCapture = undefined;
      await rt.stop().catch(() => undefined);
      detach();
      if (detachLifecycle === detach) detachLifecycle = undefined;
      // Native accepted the launch but a later step failed: stop native too, so the SDK is not left running unseen.
      // If that stop fails, nativeActive stays true and a later stop() tries again.
      if (nativeActive) {
        await bridge.stop({}).then(
          () => {
            nativeActive = false;
            lifecycle.ended();
          },
          () => undefined,
        );
      } else if (launchCalled) {
        // native refused the launch we asked for: status listeners must not stay on `launching`. A `launched` seeded from an SDK that
        // was already running, or a failure before native launch was called, does not say the SDK stopped, so those are left alone.
        lifecycle.ended('launching');
      }
      const code = codeOf(caught, 'launch');
      diag(sink, `launch ${code}`);
      throw new BugseeError(code);
    }
  };

  const errors = createErrorApi({ bridge: () => deps.bridge ?? nativeBridge(), supported: platform === 'android' || platform === 'ios', ...(sink ? { sink } : {}) });
  const data = createDataApi({ bridge: () => deps.bridge ?? nativeBridge(), supported: platform === 'android' || platform === 'ios', ...(sink ? { sink } : {}) });
  const reports = createReportApi({
    bridge: () => deps.bridge ?? nativeBridge(),
    supported: platform === 'android' || platform === 'ios',
    // Native is running from a successful native launch until a native stop succeeds (also when the runtime is gone after a failed stop).
    active: () => nativeActive,
    ...(sink ? { sink } : {}),
  });

  const lifecycle = createLifecycleApi({ platform, supported: platform === 'android' || platform === 'ios', ...(sink ? { sink } : {}), status: () => runtime?.hub.status });

  const stop = (): Promise<void> => {
    const prior = stopping;
    // The launch this stop ends is the one current NOW; a launch() called later is queued behind this stop and must survive it.
    const pending = launching;
    const body = (async (): Promise<void> => {
      if (prior) await prior.catch(() => undefined);
      if (pending) await pending.catch(() => undefined);
      removeCapture?.();
      removeCapture = undefined;
      const rt = runtime;
      const detach = detachLifecycle;
      detachLifecycle = undefined;
      if (launching === pending) launching = undefined;
      runtime = undefined;
      if (!rt && !nativeActive) return;
      let nativeStopped = false;
      try {
        await (deps.bridge ?? nativeBridge()).stop({});
        nativeActive = false;
        nativeStopped = true;
      } finally {
        await rt?.stop().catch(() => undefined);
        detach?.();
        if (nativeStopped) lifecycle.ended();
      }
    })();
    stopping = body;
    const clear = (): void => {
      if (stopping === body) stopping = undefined;
      if (launchingAfter === body) launchingAfter = undefined; // that launch no longer waits on a stop: later launches share it
    };
    body.then(clear, clear);
    return body;
  };

  const invalid = (op: string): BugseeError => new BugseeError(`bugsee.${op}.invalid`);

  return {
    ...data,
    ...errors,
    ...reports,
    onLifecycleEvent: lifecycle.onLifecycleEvent,
    onStatusChange: lifecycle.onStatusChange,
    isLaunched: lifecycle.isLaunched,
    async log(message, level = LOG_LEVEL.Info) {
      if (typeof message !== 'string' || !LOG_LEVEL_VALUES.has(level)) throw invalid('log');
      await runtime?.channel.log({ message, level });
    },
    async addBreadcrumb(breadcrumb) {
      const ok = breadcrumb !== null && typeof breadcrumb === 'object' && typeof breadcrumb.message === 'string' && (BREADCRUMB_LEVELS as readonly string[]).includes(breadcrumb.level);
      if (!ok) throw invalid('addBreadcrumb');
      await runtime?.channel.breadcrumb(breadcrumb);
    },
    async addNetworkEvent(event) {
      if (!isNetworkEvent(event)) throw invalid('addNetworkEvent');
      await runtime?.channel.networkEvent(event);
    },
    setLogFilter(filter) {
      filterChoice.log = filter;
      runtime?.filters.set('log', filter);
    },
    setNetworkFilter(filter) {
      filterChoice.network = filter;
      runtime?.filters.set('network', filter);
    },
    setBreadcrumbFilter(filter) {
      filterChoice.breadcrumb = filter;
      runtime?.filters.set('breadcrumb', filter);
    },
    launch(token, options) {
      if (typeof token !== 'string' || token.trim() === '') return Promise.reject(new BugseeError('bugsee.launch.invalid'));
      if (platform !== 'android' && platform !== 'ios') {
        if (!warnedUnsupported) diag(sink, `launch unsupported on ${platform}`);
        warnedUnsupported = true;
        return Promise.resolve();
      }
      let prior = stopping;
      if (launching && launchingAfter === prior) return launching;
      // No launch is current and no stop is running, yet native still runs (an earlier native stop failed): stop it again first,
      // through stop() itself so concurrent calls keep sharing one native stop.
      if (!prior && nativeActive) prior = stop();
      const attempt = prior
        ? prior.then(
            () => run(token, options),
            (caught: unknown) => {
              // The stop failed and native still runs: launching now would start the SDK over the running one.
              if (!nativeActive) return run(token, options);
              const code = codeOf(caught, 'stop');
              diag(sink, `launch ${code}`);
              throw new BugseeError(code);
            },
          )
        : run(token, options);
      launching = attempt;
      launchingAfter = prior;
      attempt.catch(() => {
        if (launching === attempt) launching = undefined;
      });
      return attempt;
    },
    stop,
    async deleteCollectedDataOnDevice(options) {
      const intermediate = options?.includingIntermediate ?? false;
      const bundles = options?.includingBundles ?? false;
      if (options === null || typeof intermediate !== 'boolean' || typeof bundles !== 'boolean') throw new BugseeError('bugsee.deleteCollectedData.invalid');
      if (platform !== 'android' && platform !== 'ios') return;
      try {
        await (deps.bridge ?? nativeBridge()).deleteCollectedDataOnDevice({ includingIntermediate: intermediate, includingBundles: bundles });
      } catch (caught) {
        const code = codeOf(caught, 'deleteCollectedData');
        diag(sink, `deleteCollectedData ${code}`);
        throw new BugseeError(code);
      }
    },
    getStatus() {
      return runtime?.hub.status;
    },
  };
}

/** The process-wide instance customers import. */
export const Bugsee: BugseeApi = createBugsee();
