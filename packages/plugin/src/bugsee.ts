// The customer-facing facade (phase 2). Today: launch, stop, status. It owns one runtime per launch (a runtime is single-use),
// gates and types the launch options, and lifts the Android startup hold only after the page has settled.
import { Capacitor } from '@capacitor/core';
import { BREADCRUMB_LEVELS, BugseeError, DEFAULT_MAX_IN_FLIGHT_FILTERS, DEFAULT_MAX_QUEUE, LOG_LEVEL, LOG_SOURCE, codeOf, isNetworkEvent, nativeBridge } from './core/index.js';
import type {
  Outcome,
  BreadcrumbEventData,
  BreadcrumbInput,
  BugseeWrapperBridge,
  DiagnosticSink,
  EventFilter,
  FlushWatch,
  LogEventData,
  NetworkEventData,
  SdkStatus,
} from './core/index.js';
import { OptionValueError, expandLaunchOptions, hasLoneSurrogate, toNativeOptions, validateOptionValues, valueVerdicts } from './privacy/index.js';
import { typedOptionNames } from './privacy/generated/launch-options.js';
import type { ViewportWindowLike } from './privacy/index.js';
import type { AndroidLaunchOptions, IosLaunchOptions, SharedLaunchOptions } from './privacy/generated/launch-options.js';
import {
  CONSOLE_TAG,
  DROPPED_DIAG_INTERVAL_MS,
  CONSOLE_MAX_OUTSTANDING,
  RATE_BURST_SEVERE,
  RATE_PER_SECOND_SEVERE,
  createConsoleCapture,
  createFailureBreaker,
  createRateLimiter,
  monotonicNow,
} from './console-capture.js';
import type { FailureBreaker } from './console-capture.js';

import { NAVIGATION_CATEGORY, createNavigationCapture } from './navigation-capture.js';
import type { NavigationCaptureOptions, NavigationEnv } from './navigation-capture.js';
import { MAX_BODY_SIZE, NO_NETWORK_OPTIONS, createNetworkCapture, parseNetworkCaptureOptions } from './network-capture.js';
import type { NetworkCaptureOptions, NetworkHost, NetworkInstall, ResolvedNetworkOptions } from './network-capture.js';
import { splitWebviewOptions, webviewOn } from './webview-options.js';
import type { WebviewKeys } from './webview-options.js';
import { createErrorApi, installGlobalCapture } from './errors.js';
import type { ErrorApi, EventTargetLike } from './errors.js';
import { createDataApi } from './data.js';
import { createBlackoutApi } from './blackout.js';
import { createSecure } from './secure.js';
import type { SecureApi, SecureDom, SecureElement, SecureQueryable } from './secure.js';
import type { BlackoutApi } from './blackout.js';
import type { DataApi } from './data.js';
import { createApmApi } from './apm.js';
import type { ApmApi } from './apm.js';
import { createReportApi } from './reports.js';
import { createReportHandlerApi } from './report-handler.js';
import type { ReportHandlerApi } from './report-handler.js';
import type { ReportApi } from './reports.js';
import { checkBuildToken } from './build-token.js';
import { capacitorContext } from './capacitor-version.js';
import type { CoreModuleLoader } from './capacitor-version.js';
import { createAppearanceApi } from './appearance.js';
import type { AppearanceApi } from './appearance.js';
import { createLaunchOptionsApi } from './launch-options.js';
import type { LaunchOptionsApi } from './launch-options.js';
import { createViewHierarchyApi, createViewHierarchyHandler, globalWindow, rootElementOf } from './view-hierarchy.js';
import type { ViewHierarchyApi } from './view-hierarchy.js';
import { createLifecycleApi } from './lifecycle-api.js';
import type { LifecycleApi } from './lifecycle-api.js';
import { createRuntime } from './runtime.js';
import type { Runtime } from './runtime.js';

/** Navigation breadcrumbs: at most this many in a burst, then this many per second. */
const NAVIGATION_BURST = 50;
const NAVIGATION_PER_SECOND = 10;
/** Navigation submits of one launch that may be waiting for an answer at once (the console capture has its own, larger `CONSOLE_MAX_OUTSTANDING`; the bucket here allows 50, then 10 a second). */
export const NAVIGATION_MAX_OUTSTANDING = 100;
/** Network capture: HTTP requests (one unit for a request and its later events) in a burst, then per second; WebSocket events have a bucket of their own. */
const NETWORK_BURST = 100;
const NETWORK_PER_SECOND = 20;
const SOCKET_BURST = 50;
const SOCKET_PER_SECOND = 10;
/** Network submits of one launch that may be waiting for an answer at once (the number the navigation capture uses). */
const NETWORK_MAX_OUTSTANDING = 100;
/** The share of the shared filter budget (and of the held network queue) network capture may use. */
const NETWORK_BUDGET_SHARE = 0.5;
/** The share a closing event (the end of an admitted request) may use: more than `before` events, still leaving a quarter for the app's own events. */
const NETWORK_CLOSE_SHARE = 0.75;

/**
 * The launch options. Three ways to say the same thing, mixable in one object:
 *  - typed names (`captureLogs`, `captureCrashSignals`, ...) for the options both platforms have, at the top level;
 *  - `ios` and `android` sections (typed names too) for the options one platform has: the section of the other platform is dropped
 *    after its names are checked (its keys are named in the `dropped` diagnostic, which lists at most 20 dropped keys, then the non-forwarded ones), so one object serves both;
 *  - the raw `com.bugsee.option.*` keys, as before.
 * The typed names are generated from the same option tables as the launch gate, so a new SDK option appears here with the next table
 * refresh. Types are a convenience: every value for the running platform is still checked at launch (the other platform's section and keys are only dropped, apart from the typed-versus-raw conflict check). An unknown name, a wrong value or the same option given
 * twice with different values (typed and raw) rejects `bugsee.launch.invalid`.
 * Enum options take the constant names as strings (`'High'`). The shared options accept a name exactly as spelled; inside `ios` / `android` the value goes to the same check as a raw value, which on Android also ignores case. A name only one platform has (`'Raw'` frame rate) is
 * refused on the other, so an object using it must be built per platform. A typed value of `undefined` means not set (a raw key of the running
 * platform set to `undefined` is still refused). A typed value and its raw key are equal only if identical once the name is translated.
 * `captureCrashSignals` is optional: left out, each native SDK applies its own default mask (128 on both platforms at the pinned versions).
 */
export interface LaunchOptions extends SharedLaunchOptions {
  /**
   * Wrapper-only WebView capture keys (contract A53; boolean, default true, also accepted as the raw `capture.webview.<source>` option keys under the usual option prefix). The effective
   * capture of a source is the global option AND its WebView key, so a WebView key can only narrow capture (`captureNetwork: false` wins over
   * `captureWebviewNetwork: true`). They are read and removed by the wrapper and not forwarded to the SDK (until the SDK's option list has them).
   * `captureWebviewNetwork` stops the wrapper's own `fetch` and `XMLHttpRequest` capture; `captureWebviewWebsocket` the WebSocket capture (connection metadata only).
   * A false value stops ONLY the wrapper's capture: while the native SDK's own in-page capture is active (Android today) the page's requests are still recorded by it, so these keys are not a privacy opt-out for the page's
   * requests; the off switch for all network capture is `captureNetwork: false`. The wrapper logs one diagnostic per launch for that case.
   */
  captureWebviewNetwork?: boolean;
  /** See `captureWebviewNetwork`. WebSocket capture is also gated by `captureNetwork` and, on iOS, by `ios.captureWebsocket`. */
  captureWebviewWebsocket?: boolean;
  /** Stops the wrapper's console capture (A39) when false; effective = `captureLogs` AND this key. The native SDK's own copy of the console lines (logcat, the iOS console hook) is not affected. */
  captureWebviewLogs?: boolean;
  /** Forbids the navigation breadcrumbs (A47) for the launch when false, as an explicit `captureBreadcrumbs: false` does; `setNavigationCapture(true)` stays the opt-in and cannot override either. */
  captureWebviewBreadcrumbs?: boolean;
  /** Accepted and ignored: the DOM is captured by the native SDK only, never by the wrapper (nothing in the wrapper reads it). */
  captureWebviewViewHierarchy?: boolean;
  /** Stops the wrapper's page error and unhandled rejection capture (A51) when false; effective = `detectCrash` AND this key. */
  captureWebviewErrors?: boolean;
  /** Options only the iOS SDK has. On Android the section is read and checked for names, counts in the typed-versus-raw conflict check, then is dropped. */
  ios?: IosLaunchOptions;
  /** Options only the Android SDK has. On iOS the section is read and checked for names, counts in the typed-versus-raw conflict check, then is dropped. */
  android?: AndroidLaunchOptions;
  /** A raw option key, for compatibility and for any option without a typed name. */
  [rawKey: `com.bugsee.option.${string}`]: unknown;
}

/** Log levels for `Bugsee.log`. */
export const LogLevel = LOG_LEVEL;
export type LogLevelValue = (typeof LogLevel)[keyof typeof LogLevel];

export type LogFilter = EventFilter<LogEventData>;
export type NetworkFilter = EventFilter<NetworkEventData>;
export type BreadcrumbFilter = EventFilter<BreadcrumbEventData>;

const LOG_LEVEL_VALUES: ReadonlySet<number> = new Set(Object.values(LOG_LEVEL));

/** The lowest severity the launch options let the log capture keep (`capture.logs.level`: a name on Android, a name or number on iOS; default Verbose = all). */
function consoleMaxLevel(value: unknown): number {
  if (typeof value === 'number' && LOG_LEVEL_VALUES.has(value)) return value;
  if (typeof value === 'string') {
    const wanted = value.toLowerCase();
    for (const [name, level] of Object.entries(LOG_LEVEL)) if (name.toLowerCase() === wanted) return level;
  }
  return LOG_LEVEL.Verbose;
}

export interface CaptureApi {
  /** Adds a line to the session log. Before launch and after stop it does nothing. */
  log(message: string, level?: LogLevelValue): Promise<void>;
  addBreadcrumb(breadcrumb: BreadcrumbInput): Promise<void>;
  addNetworkEvent(event: NetworkEventData): Promise<void>;
  /**
   * Runs for every line sent through the wrapper (your own `log` calls and the captured console lines) and may drop or rewrite it. Pass null to clear. Survives relaunch.
   * It does NOT see lines the native SDK records itself. In particular while Capacitor's logging is on (its `loggingBehavior`: by default debuggable builds only) Capacitor copies every console line to the device log (Android logcat tag `Capacitor/Console`;
   * on iOS its stdout, expected), and the SDK's log capture records that copy unfiltered. To remove that copy set Capacitor's
   * `loggingBehavior` to `none` in `capacitor.config` (an `android.loggingBehavior` or `ios.loggingBehavior` entry wins over the top-level key; it also silences Capacitor's output in the developer's logcat or Xcode console; read from Capacitor's sources, not device-checked; the wrapper's own filtered `console` line stays), or register your own native log filter (not device-checked) that drops the Android tag `Capacitor/Console` (on iOS the copy is a stdout line starting with the lightning-bolt marker and `[level] - `, with no tag), or launch with `captureLogs: false` (not verified on a device; it also turns the console capture off). On iOS the SDK may also record the web view's console itself, which neither `loggingBehavior` nor a stdout filter removes (unverified) (contract A39, issue #158).
   */
  setLogFilter(filter: LogFilter | null): void;
  setNetworkFilter(filter: NetworkFilter | null): void;
  setBreadcrumbFilter(filter: BreadcrumbFilter | null): void;
  /**
   * Turns the automatic console capture off or on (contract A39). After a successful launch `console.error`, `warn`, `log`, `info` and
   * `debug` are patched: each call still prints as before (in browser devtools the call site shown is the SDK's wrapper), and one line
   * (arguments formatted safely and cut at 4096 characters, plus a short marker) is added to the session log through the same channel
   * as `log`. Your log filter sees it (tag `console`); the levels are Error, Warning, Info, Info and Debug, and lines below the launch
   * option `captureLogsLevel` are not added. Lines printed before launch, or through a reference to `console.log` taken before launch,
   * are not recorded. Object arguments are printed with their property VALUES (up to 3 levels, 20 entries each), so what an application
   * logs is sent: redact with `setLogFilter`, or turn this off (a copy the native SDK records itself is not seen by `setLogFilter`, and `setConsoleCapture(false)` does not remove it: set Capacitor's `loggingBehavior` to `none` (also `android.loggingBehavior` or `ios.loggingBehavior`, which win over the top-level key; read from its sources, not device-checked), or use `captureLogs: false`, which is not verified on a device). Stop restores the console (a failed launch never patches it).
   * The launch option `captureLogs: false` or `captureWebviewLogs: false` turns it off for that launch (effective = both on, contract A53); this switch is remembered across relaunch (default true) and
   * cannot turn the capture on for a launch made with either of them false. It takes effect at once. The WebView's console lines can ALSO be recorded by the native
   * SDK itself, so a line may appear twice: see A39 in the repository's bridge-contract.md for how to avoid that.
   * Do not print to the console from an asynchronous log filter or diagnostic sink: the lines it prints after an `await` are captured
   * again (they are only rate limited). Throws `bugsee.setConsoleCapture.invalid` (synchronously) for a non-boolean.
   */
  setConsoleCapture(enabled: boolean): void;
  /**
   * Turns the automatic navigation breadcrumbs off or on (contract A47). Off by default. While on, after a successful launch, calls to
   * `history.pushState` and `history.replaceState` (the original runs first and its result and errors are untouched) and the `popstate` and
   * `hashchange` events add one breadcrumb each (category and type `navigation`, level `info`, message the new address, data `from`, `to` and
   * `method`) through the same channel as `addBreadcrumb`, so your breadcrumb filter sees it and may drop or rewrite it.
   * Only the PATH is recorded (`location.pathname`): the query and the fragment are left out unless `options.includeQuery` or
   * `options.includeFragment` is true, and the origin never appears. A path can still carry an identifier an app puts in it (`/reset/<token>`): redact it with
   * `setBreadcrumbFilter` (the address is in `message`, `data.to` and `data.from`). A navigation whose recorded address equals the previous one is not recorded (so a `replaceState` that only changes
   * the state object, or a query change while the query is left out, adds nothing). A hash-routed app needs `includeFragment`.
   * A router's own `pushState` that calls `replaceState` (or dispatches `popstate`) inside it counts as one navigation, reported under the outer method.
   * Addresses are cut at 512 characters. Navigations made before launch are not recorded. The choice is remembered across stop and relaunch;
   * a launch made with `captureBreadcrumbs: false` or `captureWebviewBreadcrumbs: false` records none whatever this says (contract A53; an absent `captureBreadcrumbs` does not block it, although its native default is false);
   * calling it again replaces the options (and gives the rate limiter a fresh bucket). Stop restores `history`. The Navigation API (`window.navigation`) is not used. Throws `bugsee.setNavigationCapture.invalid`
   * (synchronously) for a non-boolean `enabled`, or `options` that is not an object with only boolean `includeQuery` and `includeFragment`.
   */
  setNavigationCapture(enabled: boolean, options?: NavigationCaptureOptions): void;
  /**
   * Records the requests the page makes through `fetch`, `XMLHttpRequest` and `WebSocket` (contract A53). ON by default: after a successful launch the three
   * globals are wrapped (the original runs first and its result or error is untouched) and each request is sent through the same channel as
   * `addNetworkEvent`, so your network filter (`setNetworkFilter`) sees every event and may drop or rewrite it. This method is a runtime narrowing:
   * effective capture = the launch option `captureNetwork` AND `captureWebviewNetwork` (or `captureWebviewWebsocket` for WebSockets) AND this switch, so it
   * can turn capture off and on again while the app runs but never on against a launch option that is false. Pass `undefined` as `enabled` to set the
   * options and keep the switch. Calling it again replaces the options (`setNetworkCapture(true)` clears earlier ones) and takes effect at once;
   * the choice is remembered across stop and relaunch, not across app restarts. Turning it off stops recording NEW requests; requests already recorded still send their end event.
   *
   * What is recorded, and what is not:
   *  - Bodies are OFF: a request or response body is recorded only for a URL that matches `bodyUrls`, only text types, at most `captureNetworkBodySizeLimit` bytes (never above 20480).
   *    An allowed body can reach the session and, in a debug build, the device log (Capacitor logs plugin payloads): redact it with the filter.
   *  - Headers: only `content-type`, `content-length`, `accept` and the names in `headers`; a name that looks like a credential (authorization, cookie, anything with token,
   *    secret, session, password, apikey, credential, signature, csrf or xsrf in it) is never recorded, even when named.
   *  - URLs lose credentials and the fragment, and the VALUE of a query key that looks sensitive (token, secret, password, session, key, code, sig, auth, state, ...) becomes `<redacted>`.
   *    A secret in the URL PATH (`/reset/<token>`) or in another query key is not found: cover it with the filter or `denyUrls`. `denyUrls` is tested against the redacted absolute URL.
   *  - WebSocket: connection metadata only (URL, open, close with its code, error); never a frame.
   *  - Requests to `bugsee.com` and its subdomains are never recorded.
   *  - Not seen: requests the native layer performs (CapacitorHttp calls, other plugins' native HTTP; the native SDK records those itself and its filter, not yours, applies), `navigator.sendBeacon`, `EventSource`, iframes and workers,
   *    and references to `fetch` or `XMLHttpRequest` taken before launch. The wrapper never reports Capacitor's `/_capacitor_http_interceptor_` proxy URL.
   *  - While the native SDK's own WebView capture is active (Android today) the page's requests are ALSO recorded by it, so a request can appear twice (with the SDK's copy not passing through your filter). That is a known limitation, tracked with the native SDK teams.
   *  - Event times are the times the events reached the SDK (not the moments the page made them); a request's duration is sent separately (`timings.duration`, milliseconds; best effort on Android, absent on iOS).
   * Do not call `fetch` from an asynchronous network filter or diagnostic sink: after an `await` it is captured again (it is only rate limited).
   * Throws `bugsee.setNetworkCapture.invalid` (synchronously) for an `enabled` that is not a boolean or `undefined`, or `options` that are not an object with only `denyUrls`, `bodyUrls` (arrays of strings or RegExps) and `headers` (an array of strings).
   * On a platform without a native SDK nothing is patched.
   */
  setNetworkCapture(enabled: boolean | undefined, options?: NetworkCaptureOptions): void;
  /**
   * Chooses how the global error capture files what it catches (contract A51): window `error` events and unhandled promise rejections,
   * after a successful launch and unless the launch option `com.bugsee.option.detect.crash` is `false`. Default `false`: they are filed as
   * ERROR reports (`logException`), so crash-free statistics stay meaningful and (the owner's reason) the iOS SDK's single stored crash report is not used up
   * by a page error. `true` files them as CRASH reports (the SDK's crash path; your own `logUnhandledException` no longer does, A55), as `reportAsCrash: true` does in the Flutter wrapper.
   * It takes effect at once, also for a launch already running, and is remembered across stop and relaunch, but not across app restarts (call it at each start, ideally before `launch()`). Your own `logException` and
   * `logUnhandledException` calls are not affected. The capture drops the same error (name, message, top frame) for 30 s after it was
   * sent and sends at most 10 reports per 60 s (contract A30; both per launch: stop and relaunch start from zero); the count of dropped ones goes to the diagnostic sink. A report that is sent and fails still counts against both limits.
   * With `true`, on iOS only the LAST crash report filed in a run by this capture becomes a report: the SDK keeps one stored crash report per run (observed on a device, iOS SDK 7.2.0; the wrapper passes every call through). That opt-in is unchanged by A55 and can still displace a later genuine native crash of the same run (issue 193); `logUnhandledException` no longer takes that slot, it files an error report. With the default every distinct error is sent as its own error report (within the limits above); the customer's own `logException` calls each became a report on the same device.
   * The capture itself is off for a launch made with `detectCrash: false` or `captureWebviewErrors: false` (contract A53); this switch only decides crash versus error report.
   * Throws `bugsee.setGlobalErrorsAsCrash.invalid` (synchronously) for a non-boolean.
   */
  setGlobalErrorsAsCrash(enabled: boolean): void;
}

export interface BugseeDeps {
  /** Default: the Capacitor plugin. Tests pass a mock. */
  readonly bridge?: BugseeWrapperBridge;
  /** `android`, `ios`, or anything else (no native SDK: launch checks the options, then resolves without doing anything). Default: `Capacitor.getPlatform()`. */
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
  /** What the secure-region API reads from the page (document, MutationObserver, timers). Default: `globalThis`. Tests inject fakes. */
  readonly dom?: SecureDom;
  /** What the navigation breadcrumbs wrap and listen to (history, location, window). Default: `globalThis`, read when the capture is installed. Tests inject fakes. */
  readonly navigation?: () => NavigationEnv;
  /** What the network capture wraps (`fetch`, `XMLHttpRequest`, `WebSocket`, `Capacitor`). Default: `globalThis`, read when the capture is installed. Tests inject fakes. */
  readonly network?: () => NetworkHost;
  /** Loads @capacitor/core's package.json, where the Capacitor version sent to native is read. Default: a dynamic import of it. Tests inject a fake. */
  readonly coreModule?: CoreModuleLoader;
  /** Runs a callback in a fresh task, for `testJsCrash`. Default: `setTimeout(fn, 0)`. Tests inject it to observe the throw. */
  readonly schedule?: (task: () => void) => void;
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

export interface BugseeApi extends DataApi, ErrorApi, CaptureApi, ReportApi, ReportHandlerApi, ApmApi, LifecycleApi, BlackoutApi, SecureApi, LaunchOptionsApi, ViewHierarchyApi, AppearanceApi {
  /**
   * Starts the SDK. Rejects with a `BugseeError` carrying a code only. On a platform without a native SDK it checks the options (below), then resolves and does nothing.
   *
   * Options: typed names, `ios` / `android` sections and raw keys, see `LaunchOptions`.
   *
   * Option keys, once typed names are turned into raw keys: an internal key, a key outside `com.bugsee.option.*` (a name that is neither
   * typed nor raw) or a key no platform registers rejects `bugsee.launch.invalid` (native is not called); a key registered for the other platform only is dropped and named in a diagnostic.
   *
   * `options` is an object or left out: `null`, an array, a primitive, a function, a Map, a Set or a Date rejects `bugsee.launch.invalid`. This is checked first, before the token
   * is matched against a launch in progress, so a call with such options never shares a running launch's result.
   *
   * The crash-signal mask, `captureCrashSignals` (a number; the raw key is `com.bugsee.option.capture.crash-signals`), is optional: when it is
   * left out nothing is sent for it and each native SDK applies its own default.
   *
   * On a platform without a native SDK (web) the options are still checked, key by key, against the tables of the platforms that register the key: a typo, an internal key, or a
   * value that no platform which has the key accepts (this includes a wrong value for a key only one platform has), or a set that no single platform takes in full, rejects `bugsee.launch.invalid`, so most mistakes show up in a browser build too.
   *
   * A debug build of the host app that is configured for a development endpoint never falls back to the default backend: an unusable value rejects `bugsee.launch.invalid`, a configuration native cannot read rejects `bugsee.launch.unavailable` (A44).
   *
   * While a launch is in progress or has succeeded, calling launch() again returns that same result and ignores the new token and
   * options (a launch that has failed and is cleaning up is not joined: a launch() made then, typically from a `stopped` listener, waits for it and starts a new attempt). This also holds after the SDK stopped on its own (watch `getStatus()`): to launch again, or with other options,
   * `await stop()` and then call launch() (or call `relaunch()`). A launch called while stop() is still running waits for it.
   *
   * If an earlier native stop failed, the SDK is still running: launch() first tries that stop again (shared with any concurrent
   * stop()). If the stop fails again, or a stop the launch waited for fails, launch() rejects with the stop's code (normally
   * `bugsee.stop.failed`; `bugsee.launch.failed` for a launch made during a failed launch's clean-up while a later stop() was called, which then retries the stop) and native launch is not called, so the SDK is never started over a running one. The stop's code is used
   * rather than `bugsee.launch.failed` because stopping is what has to succeed before a retry.
   *
   * A blackout the app asked for that the SDK lost to a stop the facade made itself is asked for again just before the native launch; if that
   * fails, launch() rejects `bugsee.startBlackout.failed` and native launch is not called (see `startBlackout`).
   */
  launch(token: string, options?: LaunchOptions): Promise<void>;
  /**
   * Stops the SDK and starts it again with the token of the last `launch()` or `relaunch()` of this page session whose launch step started and passed option validation (even if native then refused it; a `launch()` that only shared a running launch's result, and a relaunch whose stop failed, do not count).
   * The facade composes an internal stop (the one `launch()` uses to retry a failed stop: a blackout the app asked for is kept) and `launch()`; there is no native relaunch.
   *
   * Options: `relaunch(options)` REPLACES the whole option set, exactly like a new `launch(token, options)`: an option not passed goes back
   * to the SDK default (the crash-signals mask included: it is optional, as in `launch()`). `relaunch()` with no argument starts again
   * with the options the last `launch()` or `relaunch()` passed (not the SDK defaults, which is what a bare native relaunch does); what the SDK
   * accepted of them can be inspected with `getHostLaunchOptions()` (a snapshot for reading, not a copy to pass back). `relaunch({})` is an explicit empty set: it launches with all SDK defaults. The options are validated before anything stops (typed names and sections are turned into raw keys first, as in `launch()`): any set `launch()` would refuse (for example a bad value, an internal key, a key outside
   * `com.bugsee.option.*` or one no platform registers, a typed-name conflict or malformed section, a throwing getter), a set that is not an object, and on iOS a string value with a lone surrogate (native refuses that text), all reject `bugsee.relaunch.invalid` and leave the running SDK alone; a key of the
   * other platform only is dropped, as in `launch()`.
   * On a platform with no native SDK (web) `relaunch` checks its options exactly as `launch()` does there (see `launch()`; the code is `bugsee.relaunch.invalid`).
   *
   * A bare `relaunch()` replays the options of the last `launch()` or `relaunch()` as they were, including a set that had no crash-signals mask (none is sent then). While a launch is still in progress the relaunch queues behind it and replays the options that launch set.
   *
   * A `launch()` called while a relaunch is running shares the relaunch's result like any launch in progress (its own token and options are ignored); a `stop()` called meanwhile runs after it and wins.
   *
   * Sequencing: the stop waits for a launch in progress and for a stop in progress, so calls run in order and the last one wins; two
   * relaunches in a row end with the second one's options. If the facade has already stopped the SDK it just launches; after the SDK stopped on its own the native stop is still called first, and its failure rejects as below. If a stop fails (normally
   * `bugsee.stop.failed`) the SDK is still running and nothing is launched, and the wrapper is in the state a failed `stop()` leaves it in (the lifecycle listeners keep hearing the SDK and `isLaunched()` keeps reading its status, and the secure requests are still followed; JS errors and console lines are no longer captured, until a later `launch()` or `relaunch()` retries the stop); a launch failure rejects with the launch's own code
   * (`bugsee.launch.invalid|unavailable|failed`). After the options check above, a relaunch with no previous launch in this page session rejects `bugsee.relaunch.unavailable`
   * and does nothing. Resolves once the SDK has launched, like `launch()`.
   *
   * What is kept and what is not (open spans and created reports are not kept: the stop releases them, and later calls on their handles reject `stale`, except `finish()` on a span and `discard()` on a report, which resolve; on Android an error report still queued, sent with `logException` or `logUnhandledException`, rejects `stale` and is not filed): status and lifecycle listeners (when the SDK was running they hear `stopped`, usually after `stopping`, then `launching` and `launched`), the log,
   * network and breadcrumb filters, user identifier (the SDK keeps it, inferred from the published iOS header, which says it is persisted across app restarts; Android not checked, nothing verified on a device). The runtime of the old launch is replaced, so
   * the secure regions the app asked for are applied to the new runtime before its native launch, and an SDK blackout the app asked for is asked for again before the new native launch (the stop ends it in the SDK, and the facade asks again, as a native relaunch would; if that fails the relaunch rejects `bugsee.startBlackout.failed`; an app `stop()` of the launched SDK before the relaunch ended the blackout, so that relaunch starts without one). The native relaunch calls are not used: they would bypass
   * the wrapper's own start and stop (the wrapper channel, the Android startup hold, the page's secure regions).
   * The console capture is restored by the stop and patched again after the new launch succeeded (decided by the new set's `captureLogs`, `captureWebviewLogs` and level; the app's `setConsoleCapture` choice is kept).
   * On a platform without a native SDK it checks the options as `launch()` does, then resolves and does nothing (the facade's one `unsupported` diagnostic, shared with `launch()`).
   */
  relaunch(options?: LaunchOptions): Promise<void>;
  /** Stops the SDK. Concurrent calls share one native stop. If native stop fails, the SDK keeps running and the lifecycle listeners keep hearing it and the secure requests are still followed (the captures are not); a later stop() (or launch() / relaunch()) tries again. On Android an error report (`logException`, `logUnhandledException`) still queued when the stop runs rejects `stale` and is not filed. */
  stop(): Promise<void>;
  /**
   * Deletes the data the SDK collected on the device. The SDK must be stopped first (`await Bugsee.stop()`); otherwise, or when a bundle is
   * in use, it rejects `bugsee.deleteCollectedData.failed` and nothing is deleted. Crashes not yet reported are kept.
   */
  deleteCollectedDataOnDevice(options?: DeleteOptions): Promise<void>;
  /** Last status derived from native events; undefined before a launch, after a failed launch (unless its clean-up stop failed), and once a stop has completed (a failed native stop keeps the status of the SDK that still runs). */
  getStatus(): SdkStatus | undefined;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- Symbol and BigInt are callable, not constructible, but boxed values are `instanceof` them
const EXOTIC: ReadonlyArray<Function> = [Map, Set, WeakMap, WeakSet, Date, RegExp, Promise, String, Number, Boolean, Symbol, BigInt];

const SLOT_KEY = {};

/**
 * Probes for a built-in's internal slot, which a value from another realm (an iframe, a `vm` context) has too, unlike an `instanceof`. Each calls a prototype method
 * on the value: that method reads only the slot, never a property, so a Proxy's `get` trap is not run (a Proxy has no slot and the call throws).
 * Promise has no such probe, so it is left to the `instanceof` check.
 */
const SLOT_PROBES: ReadonlyArray<(v: object) => unknown> = [
  (v) => Map.prototype.has.call(v, 0),
  (v) => Set.prototype.has.call(v, 0),
  (v) => WeakMap.prototype.has.call(v, SLOT_KEY),
  (v) => WeakSet.prototype.has.call(v, SLOT_KEY),
  (v) => Date.prototype.getTime.call(v),
  (v) => Object.getOwnPropertyDescriptor(RegExp.prototype, 'global')!.get!.call(v), // returns undefined for RegExp.prototype itself, throws for a non-RegExp
  (v) => String.prototype.valueOf.call(v),
  (v) => Number.prototype.valueOf.call(v),
  (v) => Boolean.prototype.valueOf.call(v),
  (v) => Symbol.prototype.valueOf.call(v),
  (v) => BigInt.prototype.valueOf.call(v),
];

function hasBuiltInSlot(options: object): boolean {
  for (const probe of SLOT_PROBES) {
    try {
      probe(options);
      return true;
    } catch {
      // not this kind
    }
  }
  return false;
}

/**
 * True for a defined `options` that is not an object a customer writes as options: `null`, a primitive, a function, an array and the
 * built-in exotic objects (Map, Set, Date, RegExp, Promise, boxed primitives, including Symbol and BigInt), which the option gate would read as "no options" and start the SDK
 * on defaults. A class instance, a null-prototype object and a Proxy of an object pass (their own enumerable keys are read). Never throws.
 */
function isNotAnOptionsObject(options: unknown): boolean {
  if (options === undefined) return false;
  try {
    // No property of `options` is read here (an `instanceof` consults only the prototype, a slot probe no property), so a throwing getter or Proxy get trap is left to the gate, which names its key.
    return (
      options === null ||
      typeof options !== 'object' ||
      Array.isArray(options) ||
      hasBuiltInSlot(options) || // also a Map, Date, ... of another realm
      EXOTIC.some((c) => options instanceof c) // each throws for a revoked Proxy
    );
  } catch {
    return true;
  }
}

/**
 * Counts refused captures and names them (count only) in one `<what> dropped N` diagnostic: sent by a timer at most once a second after the
 * first refusal, and at once on `flush()` (when the capture is removed), so a burst followed by silence is still reported.
 */
function createDroppedDiag(send: (count: number) => void): { note(): void; flush(): void } {
  let skipped = 0;
  let sentAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (skipped <= 0) return;
    const count = skipped;
    skipped = 0;
    sentAt = monotonicNow();
    send(count);
  };
  return {
    note() {
      skipped += 1;
      if (timer !== undefined) return;
      timer = setTimeout(flush, Math.max(0, DROPPED_DIAG_INTERVAL_MS - (monotonicNow() - sentAt)));
      (timer as { unref?: () => void }).unref?.();
    },
    flush,
  };
}

/** What a held line or breadcrumb does to the failure breaker and the outstanding-submit count once a later flush submits it. */
function flushWatch(breaker: FailureBreaker, outstanding: { count: number }): FlushWatch {
  return {
    begin: () => {
      outstanding.count += 1;
    },
    settled: (outcome) => {
      outstanding.count -= 1;
      breaker.record(outcome === 'dropped-failed');
    },
  };
}

export function createBugsee(deps: BugseeDeps = {}): BugseeApi {
  const platform = deps.platform ?? Capacitor.getPlatform();
  // Console capture (A39). `suppress` keeps the customer's own sink and log filter, which run on our async paths, from feeding the capture.
  const consoleCapture = createConsoleCapture();
  // Network capture (A53): the customer's own sink and network filter run on our async paths, and a request they make (the synchronous part) must not be captured.
  const networkCapture = createNetworkCapture(deps.network);
  const customerSink = deps.sink;
  const sink: DiagnosticSink | undefined = customerSink ? (line) => consoleCapture.suppress(() => networkCapture.suppress(() => customerSink(line))) : undefined;
  const guardLogFilter = (filter: LogFilter | null): LogFilter | null => (typeof filter === 'function' ? (event) => consoleCapture.suppress(() => filter(event)) : null);
  const guardNetworkFilter = (filter: NetworkFilter | null): NetworkFilter | null => (typeof filter === 'function' ? (event) => networkCapture.suppress(() => filter(event)) : null);
  const ready = deps.ready ?? domSettled;
  let runtime: Runtime | undefined;
  let launching: Promise<void> | undefined;
  // True from a successful native launch until a native stop succeeds. The runtime can be gone while native still runs (while a
  // native stop is in flight), so stop() must not judge by the runtime alone.
  let nativeActive = false;
  // The stop in progress, if any: a launch waits for it, and a second stop runs after it.
  let stopping: Promise<void> | undefined;
  // The stop() that `launching` was queued behind (undefined: none). A launch() is shared only with an attempt queued behind the
  // same stop, so a launch() called during a later stop() starts again after it instead of returning the result that stop ends.
  let launchingAfter: Promise<void> | undefined;
  // True once the current launch has failed and is cleaning up: a launch() made then waits for it instead of sharing it.
  let launchingFailing = false;
  let warnedUnsupported = false;
  // Web has no native SDK and so no platform to check against. Every key is checked against the platforms that register it, and refused when
  // none of them accepts its value, or when no one platform accepts all of its keys (a typo, an internal key, a wrong value for a key both platforms have, a wrong value for a key only one platform has).
  // So an object that is right for one platform passes, and a key one platform lacks is judged by the other. Names the key (never the value) in a diagnostic.
  const optionsAcceptedOnWeb = (op: 'launch' | 'relaunch', options: unknown): boolean => {
    const platforms = ['android', 'ios'] as const;
    const keyOf = (caught: unknown): string | undefined => (caught instanceof OptionValueError ? caught.key : undefined);
    const expanded: Partial<Record<(typeof platforms)[number], unknown>> = {};
    let expandKey: string | undefined;
    for (const p of platforms) {
      try {
        expanded[p] = expandLaunchOptions(p, options);
      } catch (caught) {
        expandKey ??= keyOf(caught);
      }
    }
    const fallback = expanded.android ?? expanded.ios;
    if (!expanded.android && !expanded.ios && options !== undefined) return rejectWeb(op, expandKey);
    // A typed shared enum name one platform lacks (`Raw` on iOS) fails that platform's expansion only. That platform then judges the other's raw keys, so its own keys are still checked.
    const verdicts = new Map<string, boolean>();
    let refused = false;
    let refusedKey: string | undefined;
    let firstOwnBad: string | undefined;
    let wholeSetFits = false; // some platform accepts every key it registers: the whole set is a launch that platform would take (a key of the other platform it drops)
    for (const p of platforms) {
      try {
        const own = valueVerdicts(p, p in expanded ? expanded[p] : fallback);
        for (const [key, ok] of own) verdicts.set(key, ok || verdicts.get(key) === true);
        const ownBad = [...own].find(([, ok]) => !ok)?.[0];
        if (ownBad === undefined) wholeSetFits = true;
        else firstOwnBad ??= ownBad;
      } catch (caught) {
        refusedKey = keyOf(caught); // an internal or unregistered key, a throwing getter: the same on both platforms
        refused = true;
        break;
      }
    }
    if (refused) return rejectWeb(op, refusedKey);
    // Every key needs a platform that registers it and accepts its value (so a wrong value for a key only one platform has is caught), and one platform has to take all its keys
    // together (a key only Android refuses beside a key only iOS refuses is no launch on either).
    const bad = [...verdicts].find(([, ok]) => !ok)?.[0];
    if (bad !== undefined) return rejectWeb(op, bad);
    if (wholeSetFits) return true;
    return rejectWeb(op, firstOwnBad);
  };
  const rejectWeb = (op: 'launch' | 'relaunch', key: string | undefined): false => {
    if (key !== undefined) diag(sink, `${op}.options rejected ${key}`);
    return false;
  };
  // The wrapper-only WebView keys (A53) are checked and taken out before the platform tables see the options, on the web path too.
  const webOptionsAccepted = (op: 'launch' | 'relaunch', options: unknown): boolean => {
    try {
      return optionsAcceptedOnWeb(op, splitWebviewOptions(options).rest);
    } catch (caught) {
      const key = caught instanceof OptionValueError ? caught.key : undefined;
      return rejectWeb(op, key);
    }
  };
  // Blackout bookkeeping (contract A34). `blackoutWanted` is what the app asked for (set when a start or end call is MADE, so a call still
  // in flight counts); `blackoutNative` is what native last confirmed. The SDK ends a blackout when it stops, so launch() re-asserts a
  // wanted blackout that native does not hold, whether a facade stop ended it (retry, clean-up or the stop inside `relaunch()`, which the app never asked for) or the
  // app's own call is still unconfirmed.
  // `blackoutCalls` numbers the calls: an app stop() uses it to tell whether a blackout call was made after it, a confirmation of a start or end call no
  // longer says what native holds when a stop completed after its call was made (it still records what the app chose, see `blackoutAsked`; a read is
  // judged by `blackoutStopEpoch` instead),
  // and an older call answering after a newer one is ignored.
  let blackoutWanted = false;
  let blackoutNative = false;
  // What native last confirmed for the app, kept across the facade's own stops (only the app's stop clears it): the fallback when a call fails.
  let blackoutAsked = false;
  let blackoutCalls = 0;
  // Calls numbered up to this were made before a stop that completed: that stop ended them, so their confirmations no longer say what native holds (start and end calls only: a read is judged by `blackoutStopEpoch`).
  let blackoutEndedUpTo = 0;
  // How many native stops of a running SDK succeeded (the facade's own or the app's; a stop that failed, or one of an SDK that was not running, does not count). A read sent to native in an earlier epoch is stale; one sent after the last stop is not,
  // even when no call was numbered in between (the call numbers cannot tell the two apart).
  let blackoutStopEpoch = 0;
  // The same for the app's own stops only: a call confirmed after a facade stop still records what the app chose, but not after the app's stop.
  let blackoutAppEndedUpTo = 0;
  // The newest call (or read) number confirmed so far: an older answer arriving late (out of order) does not overwrite what native holds.
  let blackoutConfirmedUpTo = 0;
  // The same for the app's choice, fed by start and end calls only (a read says what native holds, never what the app chose).
  let blackoutAskedUpTo = 0;
  // The number of the last call that failed. While it is still the newest call (`=== blackoutCalls`), the wanted state follows `blackoutAsked`,
  // also after an older answer lands later and changes it; a newer call makes it stale.
  let blackoutFailedLast = 0;
  // The clean-up stop of a failed launch, while it runs (it is not a stop() call, so it is not in `stopping`).
  let cleaning: Promise<void> | undefined;
  let removeCapture: (() => void) | undefined;
  // The app's choice (A51), read when a captured error is reported, so a change applies to a launch already running.
  let globalErrorsAsCrash = false;
  // Console capture: the runtime of the running launch (undefined: none), whether that launch allows it (`captureLogs` and `captureWebviewLogs` not false), the
  // app's switch, and the restore function while patched.
  let consoleRuntime: Runtime | undefined;
  let consoleAllowed = true;
  let consoleChoice = true;
  // Per launch (a switch off and on does not reset them): the lowest severity kept, the circuit breaker, the rate limiters (Info and Debug;
  // Error and Warning have their own), how many lines those refused since the last diagnostic, and when it was sent.
  let consoleMaxLevelValue: number = LOG_LEVEL.Verbose;
  let consoleBreaker = createFailureBreaker();
  let consoleLimiter = createRateLimiter();
  let consoleSevereLimiter = createRateLimiter(undefined, RATE_BURST_SEVERE, RATE_PER_SECOND_SEVERE);
  const consoleDropped = createDroppedDiag((count) => diag(sink, `consoleCapture dropped ${count}`));
  let consoleOutstanding = { count: 0 }; // submits not yet answered (a new object per launch, so a late answer of an old launch is not counted); a native call that never answers must not pile lines up without bound
  let removeConsole: (() => void) | undefined;
  const syncConsole = (): void => {
    const rt = consoleRuntime;
    if (rt && consoleAllowed && consoleChoice) {
      if (removeConsole) return;
      const [breaker, limiter, severeLimiter, maxLevel, outstanding] = [consoleBreaker, consoleLimiter, consoleSevereLimiter, consoleMaxLevelValue, consoleOutstanding];
      removeConsole = consoleCapture.install(
        (message, level) => {
          // The channel never rejects; its outcome tells a failed submit from a held or filtered line. A held line reports its later flush
          // through `flushWatch` (it then counts for the breaker and for the cap like a direct one).
          outstanding.count += 1;
          void rt.channel.log({ message, level, tag: CONSOLE_TAG, source: LOG_SOURCE.WebView }, flushWatch(breaker, outstanding)).then(
            (outcome) => {
              outstanding.count -= 1;
              if (outcome === 'dropped-failed') breaker.record(true);
              else if (outcome === 'submitted') breaker.record(false);
            },
            () => {
              outstanding.count -= 1;
            },
          );
        },
        (level) => {
          if (level > maxLevel) return false; // below the severity the launch options keep: not an error to count
          // The filter decisions in flight are ONE budget shared by the log, network and breadcrumb filters: console lines stop at half of it
          // (errors and warnings at three quarters), so a burst of them cannot make the app's own `log`, breadcrumbs and network events drop.
          // The held log queue (while the SDK is not accepting lines) is shared with the app's own `log` the same way.
          const severe = level <= LOG_LEVEL.Warning;
          const share = severe ? 0.75 : 0.5;
          const room = rt.filters.pending < DEFAULT_MAX_IN_FLIGHT_FILTERS * share && rt.channel.stats().queued.log < DEFAULT_MAX_QUEUE * share;
          if (room && outstanding.count < CONSOLE_MAX_OUTSTANDING && breaker.allow() && (severe ? severeLimiter : limiter).take()) return true;
          consoleDropped.note(); // refused by the breaker, a limiter or the budgets: named by the timer or at removal
          return false;
        },
      );
    } else if (removeConsole) {
      removeConsole();
      removeConsole = undefined;
      consoleDropped.flush(); // after the capture is removed: the app's sink may call back into the switch
    }
  };
  const endConsole = (): void => {
    consoleRuntime = undefined;
    syncConsole();
  };
  // Navigation breadcrumbs (A47): the same shape as the console capture. Off until the app asks; the runtime of the running launch; the
  // app's choice (kept across relaunch); the restore function while patched. A rate limiter and the shared filter budget keep a burst of
  // route changes from crowding out the app's own breadcrumbs.
  const navigationCapture = createNavigationCapture(deps.navigation);
  let navigationRuntime: Runtime | undefined;
  let navigationAllowed = true; // what the launch options allow (A53); the app's own choice is `navigationChoice`
  let navigationChoice: { readonly on: boolean; readonly options: NavigationCaptureOptions } = { on: false, options: {} };
  // Per launch: the circuit breaker and the count of submits not yet answered (as for the console capture, so a native call that fails or never answers
  // cannot pile breadcrumbs up). The token bucket is also renewed by every `setNavigationCapture` call.
  let navigationBreaker = createFailureBreaker();
  let navigationOutstanding = { count: 0 };
  let navigationLimiter = createRateLimiter(undefined, NAVIGATION_BURST, NAVIGATION_PER_SECOND);
  const navigationDropped = createDroppedDiag((count) => diag(sink, `navigationCapture dropped ${count}`));
  let removeNavigation: (() => void) | undefined;
  const syncNavigation = (): void => {
    // The dropped-count diagnostic goes to the app's sink, which may call back into the switch: it is sent only after this sync has finished
    // (installed or not), so a nested call sees the final state and cannot leave an installation this one then overwrites.
    const removed = removeNavigation !== undefined;
    if (removeNavigation) {
      removeNavigation();
      removeNavigation = undefined;
    }
    try {
      installNavigation();
    } finally {
      if (removed) navigationDropped.flush();
    }
  };
  const installNavigation = (): void => {
    const rt = navigationRuntime;
    if (!rt || !navigationAllowed || !navigationChoice.on) return;
    const [limiter, breaker, outstanding] = [navigationLimiter, navigationBreaker, navigationOutstanding];
    removeNavigation = navigationCapture.install(
      navigationChoice.options,
      ({ from, to, method }) => {
        // The channel never rejects; its outcome tells a failed submit from a held or filtered breadcrumb (a held one reports its later flush through the watch).
        outstanding.count += 1;
        void rt.channel.breadcrumb({ message: to, level: 'info', category: NAVIGATION_CATEGORY, type: NAVIGATION_CATEGORY, data: { from, to, method } }, flushWatch(breaker, outstanding)).then(
          (outcome) => {
            outstanding.count -= 1;
            if (outcome === 'dropped-failed') breaker.record(true);
            else if (outcome === 'submitted') breaker.record(false);
          },
          () => {
            outstanding.count -= 1;
          },
        );
      },
      () => {
        const room = rt.filters.pending < DEFAULT_MAX_IN_FLIGHT_FILTERS * 0.5 && rt.channel.stats().queued.breadcrumb < DEFAULT_MAX_QUEUE * 0.5;
        if (room && outstanding.count < NAVIGATION_MAX_OUTSTANDING && breaker.allow() && limiter.take()) return true;
        navigationDropped.note();
        return false;
      },
    );
  };
  const endNavigation = (): void => {
    navigationRuntime = undefined;
    syncNavigation();
  };
  // Network capture (A53): `fetch`, `XMLHttpRequest` and `WebSocket` of the page. On by default. The runtime of the running launch (events are sent only while it is
  // the current one and its status is `launched`), what the launch options allow (the AND rule: global option AND WebView key), the app's switch and options (kept across
  // relaunch), and the restore function while wrapped. Per launch: the circuit breaker and the count of submits not yet answered; the buckets are also renewed by every `setNetworkCapture` call.
  let networkRuntime: Runtime | undefined;
  let networkAllow = { http: false, websocket: false, bodySizeLimit: MAX_BODY_SIZE, bodyWithoutType: false };
  let networkChoice: { readonly on: boolean; readonly options: ResolvedNetworkOptions } = { on: true, options: NO_NETWORK_OPTIONS };
  let networkBreaker = createFailureBreaker();
  let networkOutstanding = { count: 0 };
  let networkLimiter = createRateLimiter(undefined, NETWORK_BURST, NETWORK_PER_SECOND);
  let networkSocketLimiter = createRateLimiter(undefined, SOCKET_BURST, SOCKET_PER_SECOND);
  const networkDropped = createDroppedDiag((count) => diag(sink, `networkCapture dropped ${count}`));
  let removeNetwork: NetworkInstall | undefined;
  const syncNetwork = (): void => {
    // As for the navigation capture: the dropped-count diagnostic goes to the app's sink after this sync has finished.
    const removed = removeNetwork !== undefined;
    if (removeNetwork) {
      removeNetwork();
      removeNetwork = undefined;
    }
    try {
      installNetwork();
    } finally {
      if (removed) networkDropped.flush();
    }
  };
  const installNetwork = (): void => {
    const rt = networkRuntime;
    const allow = networkAllow;
    if (!rt || !networkChoice.on || !(allow.http || allow.websocket)) return;
    const [breaker, outstanding] = [networkBreaker, networkOutstanding];
    const closeRoom = (): boolean => rt.filters.pending < DEFAULT_MAX_IN_FLIGHT_FILTERS * NETWORK_CLOSE_SHARE && rt.channel.stats().queued.network < DEFAULT_MAX_QUEUE * NETWORK_CLOSE_SHARE;
    const room = (): boolean => rt.filters.pending < DEFAULT_MAX_IN_FLIGHT_FILTERS * NETWORK_BUDGET_SHARE && rt.channel.stats().queued.network < DEFAULT_MAX_QUEUE * NETWORK_BUDGET_SHARE;
    removeNetwork = networkCapture.install(
      { platform, http: allow.http, websocket: allow.websocket, options: networkChoice.options, bodySizeLimit: allow.bodySizeLimit, bodyWithoutType: allow.bodyWithoutType },
      {
        admitRequest: () => {
          if (room() && breaker.allow() && networkLimiter.take()) return true;
          networkDropped.note();
          return false;
        },
        admitSocket: () => {
          if (room() && breaker.allow() && networkSocketLimiter.take()) return true;
          networkDropped.note();
          return false;
        },
        send: (event) => {
          // Only while this launch is the current one and the SDK says `launched`: the channel holds events raised in other states and would flush them into the next launch.
          if (networkRuntime !== rt || rt.hub.status !== 'launched') return undefined;
          // An event that closes a request whose `before` was admitted gets a larger share (and twice the cap): refusing it would leave the request without an end.
          const closes = event['stage'] === 'complete' || event['stage'] === 'abort' || event['stage'] === 'error';
          if (closes ? outstanding.count >= NETWORK_MAX_OUTSTANDING * 2 || !closeRoom() : outstanding.count >= NETWORK_MAX_OUTSTANDING || !room()) {
            networkDropped.note();
            return undefined;
          }
          outstanding.count += 1;
          // The channel never rejects; its outcome tells a failed submit from a filtered or held event.
          return rt.channel.networkEvent(event).then(
            (outcome) => {
              outstanding.count -= 1;
              if (outcome === 'dropped-failed') breaker.record(true);
              else if (outcome === 'submitted') breaker.record(false);
              return outcome;
            },
            (): Outcome => {
              outstanding.count -= 1;
              return 'dropped-failed';
            },
          );
        },
      },
    );
  };
  const endNetwork = (): void => {
    networkRuntime = undefined;
    syncNetwork();
  };
  // Detaches the current runtime's hub from the customer's lifecycle listeners (after that runtime is stopped).
  let detachLifecycle: (() => void) | undefined;
  // Detaches the current runtime from the secure-region requests (after that runtime is stopped); the requests themselves stay on the facade.
  let detachSecure: (() => void) | undefined;
  const filterChoice: { log: LogFilter | null; network: NetworkFilter | null; breadcrumb: BreadcrumbFilter | null } = { log: null, network: null, breadcrumb: null };
  // The app's current filter choices go to a runtime: at its launch, and again when a failed stop or clean-up stop gives it back (a setter called while it was set aside reached no runtime).
  const applyFilters = (rt: Runtime): void => {
    rt.filters.set('log', guardLogFilter(filterChoice.log));
    rt.filters.set('network', guardNetworkFilter(filterChoice.network));
    rt.filters.set('breadcrumb', filterChoice.breadcrumb);
  };

  // The token and (a private copy of) the options of the most recent launch that passed option validation: what a bare relaunch() replays.
  let lastLaunch: { readonly token: string; readonly options: LaunchOptions | undefined; readonly webview: WebviewKeys } | undefined;

  // `source` is read when the launch starts (after any stop it was queued behind), so a bare relaunch() replays what the launches before it set.
  // `dropped`: keys of the other platform a relaunch already removed from its copy; named in the same diagnostic line as the rest.
  // `webview`: the WebView keys a relaunch already took out of its copy (undefined: `options` is what the app passed and still holds them).
  type LaunchSource = () => { token: string; options: LaunchOptions | undefined; dropped?: readonly string[]; webview?: WebviewKeys };
  // `failing` is called when this attempt has failed and starts its clean-up: from then on the attempt is no longer shared (see `begin`).
  const run = async (op: 'launch' | 'relaunch', source: LaunchSource, failing: () => void): Promise<void> => {
    const native = platform as 'android' | 'ios';
    const { token, options: given, dropped, webview: kept } = source();
    // Decided now, from the same options native gets, so a caller changing its object during launch changes nothing.
    let jsCrash: boolean;
    let raw: unknown;
    let gated: ReturnType<typeof validateOptionValues>;
    let nativeOptions: Record<string, unknown>;
    let webview: WebviewKeys;
    let options: LaunchOptions | undefined;
    try {
      // The wrapper-only WebView keys (A53) are taken out first: the typed-option expansion and the gate refuse keys the SDK does not list.
      if (kept !== undefined) {
        webview = kept;
        options = given;
      } else {
        const split = splitWebviewOptions(given);
        webview = split.webview;
        options = split.rest as LaunchOptions | undefined;
      }
      raw = expandLaunchOptions(native, options);
      // A51 page errors: effective = `detect.crash` AND the WebView key `captureWebviewErrors` (A53), so either one false turns the capture off for the launch.
      jsCrash = (raw as Record<string, unknown> | undefined | null)?.['com.bugsee.option.detect.crash'] !== false && webviewOn(webview, 'errors');
      gated = validateOptionValues(native, raw);
      nativeOptions = toNativeOptions(native, raw);
      // Only the accepted keys are copied (as raw keys): a key of the other platform is dropped by the gate and must not be able to fail the launch here.
      // The copy is what a bare relaunch replays later, so it is checked too: a JSON round trip can change a value's type (a Date in a map option).
      const replay = options === undefined ? undefined : (JSON.parse(JSON.stringify(gated.accepted)) as LaunchOptions);
      if (replay !== undefined) validateOptionValues(native, replay);
      lastLaunch = { token, options: replay, webview };
    } catch (caught) {
      // A rejected option (unregistered or internal key, wrong type, an enum name the platform lacks, a malformed section, a typed-versus-raw conflict): a BugseeError with the code only; the key (never the value) goes to the diagnostic.
      // Anything thrown while reading the options (a throwing getter or Proxy) is the same code-only launch rejection.
      // (A relaunch cannot get here: its copy was checked against the same tables before anything stopped.)
      const code = 'bugsee.launch.invalid';
      const key = caught instanceof OptionValueError ? caught.key : undefined;
      if (key !== undefined) diag(sink, `${op}.options rejected ${key}`);
      throw new BugseeError(code);
    }
    const notForwarded = [...(dropped ?? []), ...gated.droppedKeys, ...gated.unsupportedKeys];
    if (notForwarded.length > 0) diag(sink, `${op}.options dropped ${notForwarded.join(',')}`);
    // Network capture (A53): decided now, from the options native gets. Effective = the global option AND the WebView key (a WebView key only narrows). WebSocket is also gated by
    // the iOS `capture.websocket` where the platform has it (on Android an absent global counts as true). Defaults: both true.
    const rawMap = (raw ?? {}) as Record<string, unknown>;
    const globalNetwork = rawMap[typedOptionNames.shared.captureNetwork] !== false;
    const globalSocket = native !== 'ios' || rawMap[typedOptionNames.ios.captureWebsocket] !== false;
    const allowHttp = globalNetwork && webviewOn(webview, 'network');
    const allowSocket = globalNetwork && globalSocket && webviewOn(webview, 'websocket');
    const sizeLimit = rawMap[typedOptionNames.shared.captureNetworkBodySizeLimit];
    const allow = {
      http: allowHttp,
      websocket: allowSocket,
      bodySizeLimit: typeof sizeLimit === 'number' && Number.isFinite(sizeLimit) && sizeLimit >= 0 ? Math.min(MAX_BODY_SIZE, Math.floor(sizeLimit)) : MAX_BODY_SIZE,
      bodyWithoutType: rawMap[typedOptionNames.shared.captureNetworkBodyWithoutType] === true,
    };
    // A false WebView key stops only the wrapper's capture: where the SDK's own in-page capture is active (Android today) the page's requests are still recorded by it.
    if (native === 'android' && globalNetwork && rawMap[typedOptionNames.shared.captureWebviewAdvanced] !== false) {
      const off = [...(webview.network === false ? ['captureWebviewNetwork'] : []), ...(webview.websocket === false ? ['captureWebviewWebsocket'] : [])];
      if (off.length > 0) diag(sink, `${op}.options ${off.join(',')} false wrapperOnly`);
    }
    const optionsJson = JSON.stringify(nativeOptions);
    // The version of Capacitor itself goes to native in the wrapper context (unknown when it cannot be read; never fails the launch).
    // Started here and awaited only when the runtime starts, so that nothing the app calls right after launch() meets a missing runtime. It never rejects, and waits at most one second (an import that never answers costs each launch that second).
    const contextRead = capacitorContext(deps.coreModule);
    const bridge = deps.bridge ?? nativeBridge();
    const rt = createRuntime({ bridge, ...(sink ? { sink } : {}), ...(deps.window ? { window: deps.window } : {}) });
    runtime = rt;
    // The SDK's `vh` request is answered from this page's DOM for as long as this runtime lives (A41).
    rt.dataRequests.setHandler('vh', viewHierarchyHandler);
    let launchCalled = false;
    applyFilters(rt);
    const detach = lifecycle.attach(rt.hub);
    detachLifecycle = detach;
    let detachS: (() => void) | undefined;
    try {
      await rt.start({ context: await contextRead });
      // Everything the app asked to secure so far goes to this runtime's registry now, before the SDK launches and before the Android
      // hold is lifted (which waits for the main surface to be confirmed); later requests and the DOM attribute are followed live.
      detachS = secure.attach(rt.registry);
      detachSecure = detachS;
      // The tracker holds the publish of the elements it just measured to the end of the current task (the mount batch closes in a microtask):
      // let it close, so the publish reaches the bridge before the native launch call does.
      await Promise.resolve();
      // The SDK honours a blackout asked for before launch; one it lost to a stop the facade made itself is asked for again here, so the
      // session never starts unredacted. A failure rejects the launch (code only) and the wanted state stays for the next attempt.
      if (blackoutWanted && !blackoutNative) {
        try {
          await bridge.startBlackout({});
        } catch (caught) {
          const code = codeOf(caught, 'startBlackout');
          diag(sink, `startBlackout ${code}`);
          throw new BugseeError(code);
        }
        // An app call made meanwhile reaches native after this one, answers after it, and sets the state itself.
        blackoutNative = true;
      }
      launchCalled = true;
      await bridge.launch({ token, optionsJson });
      nativeActive = true;
      await ready();
      // The page may have laid out again since the elements were first measured (styles, fonts): measure once more before the hold lifts.
      secure.remeasure();
      await rt.releaseStartupHold();
      if (jsCrash) {
        const target = deps.eventTarget ?? (typeof (globalThis as { addEventListener?: unknown }).addEventListener === 'function' ? (globalThis as unknown as EventTargetLike) : undefined);
        removeCapture?.();
        removeCapture = target ? installGlobalCapture(target, (thrown) => (globalErrorsAsCrash ? reportErrorAsCrash(thrown) : errors.logException(thrown)), sink ? { sink } : {}) : undefined;
      }
      // After launch, like the other captures: lines printed before it are not recorded. A line printed before the SDK reports its first status is held.
      // A39: effective = `capture.logs` AND `captureWebviewLogs` (A53).
      consoleAllowed = (raw as Record<string, unknown> | undefined | null)?.['com.bugsee.option.capture.logs'] !== false && webviewOn(webview, 'logs');
      consoleMaxLevelValue = consoleMaxLevel(nativeOptions['com.bugsee.option.capture.logs.level']);
      consoleBreaker = createFailureBreaker();
      consoleLimiter = createRateLimiter();
      consoleSevereLimiter = createRateLimiter(undefined, RATE_BURST_SEVERE, RATE_PER_SECOND_SEVERE);
      consoleOutstanding = { count: 0 };
      consoleRuntime = rt;
      syncConsole();
      navigationLimiter = createRateLimiter(undefined, NAVIGATION_BURST, NAVIGATION_PER_SECOND);
      navigationBreaker = createFailureBreaker();
      navigationOutstanding = { count: 0 };
      // A47: still an explicit opt-in (`setNavigationCapture(true)`); an explicit `captureBreadcrumbs: false` or `captureWebviewBreadcrumbs: false` forbids it for the launch (A53).
      navigationAllowed = rawMap[typedOptionNames.shared.captureBreadcrumbs] !== false && webviewOn(webview, 'breadcrumbs');
      navigationRuntime = rt;
      syncNavigation();
      networkAllow = allow;
      networkBreaker = createFailureBreaker();
      networkOutstanding = { count: 0 };
      networkLimiter = createRateLimiter(undefined, NETWORK_BURST, NETWORK_PER_SECOND);
      networkSocketLimiter = createRateLimiter(undefined, SOCKET_BURST, SOCKET_PER_SECOND);
      networkRuntime = rt;
      syncNetwork();
      // A48: one read of what the build recorded, after everything else, so it can neither delay nor fail the launch.
      void checkBuildToken({ bridge: () => bridge, ...(sink ? { sink } : {}) }, token);
    } catch (caught) {
      runtime = undefined;
      removeCapture?.();
      removeCapture = undefined;
      endConsole(); // defensive: the console, navigation and network captures are armed by the last statements of the try block that can fail (the fingerprint check after them is not awaited and cannot throw), so nothing can fail after them
      endNavigation();
      endNetwork();
      failing();
      const teardown = async (): Promise<void> => {
        await rt.stop().catch(() => undefined);
        detach();
        if (detachLifecycle === detach) detachLifecycle = undefined;
        detachS?.();
        if (detachSecure === detachS) detachSecure = undefined;
      };
      // Native accepted the launch but a later step failed: stop native too, so the SDK is not left running unseen. The runtime stays
      // attached until that stop completes, so the events the stop emits reach the listeners; if the stop fails the SDK keeps running
      // and the runtime stays (as after a failed stop()), and a later stop() tries again (nativeActive stays true).
      if (nativeActive) {
        const callsAtCleanup = blackoutCalls;
        // Tracked in `cleaning` so a blackout call made meanwhile waits for it (see `barrier`) instead of being ended by it.
        cleaning = bridge.stop({}).then(
          async () => {
            nativeActive = false;
            await teardown();
            lifecycle.ended();
            blackoutNative = false; // the SDK ended it; a wanted blackout is asked for again at the next launch
            blackoutStopEpoch += 1;
            blackoutEndedUpTo = Math.max(blackoutEndedUpTo, callsAtCleanup); // calls sent before this stop that confirm later do not undo that
          },
          // The stop failed: the SDK keeps running held and this launch will never say ready. Give the hold up (A15): native masks main
          // until a page publishes, so nothing is exposed, and the recording is no longer blacked out for good. A failure here changes nothing.
          () => {
            if (runtime === undefined) {
              runtime = rt;
              applyFilters(rt);
            }
            return bridge.wrapperReady({ failed: true }).then(() => undefined, () => undefined);
          },
        );
        try {
          await cleaning;
        } finally {
          cleaning = undefined;
        }
      } else {
        await teardown();
        if (launchCalled) {
          // native refused the launch we asked for: status listeners must not stay on `launching`. A `launched` seeded from an SDK that
          // was already running, or a failure before native launch was called, does not say the SDK stopped, so those are left alone.
          lifecycle.ended('launching');
        }
      }
      const code = codeOf(caught, 'launch');
      diag(sink, `${op} ${code}`);
      throw new BugseeError(code);
    }
  };

  const { api: errors, crash: reportErrorAsCrash } = createErrorApi({ bridge: () => deps.bridge ?? nativeBridge(), supported: platform === 'android' || platform === 'ios', ...(sink ? { sink } : {}), ...(deps.schedule ? { schedule: deps.schedule } : {}) });
  const blackoutBookkeeping = {
    begin: (on: boolean): number => {
      blackoutWanted = on;
      blackoutCalls += 1;
      return blackoutCalls;
    },
    failed: (id: number): void => {
      if (blackoutCalls !== id) return;
      blackoutWanted = blackoutAsked;
      blackoutFailedLast = id;
    },
    stamp: (): number => blackoutCalls,
    epoch: (): number => blackoutStopEpoch,
    confirmed: (on: boolean, id: number, read?: boolean, epoch?: number): void => {
      // What the app chose: only start and end calls, newest first.
      if (!read && id >= blackoutAskedUpTo) {
        blackoutAskedUpTo = id;
        if (id > blackoutAppEndedUpTo) blackoutAsked = on;
      }
      // What native holds: any answer, newest first, and not for calls a completed stop already ended.
      if (id >= blackoutConfirmedUpTo) {
        blackoutConfirmedUpTo = id;
        // A call is ended by a stop that completed after it was made (its number is at or below the stop's); a read, by a stop that completed after it was sent to native.
        if (read && epoch !== undefined ? epoch === blackoutStopEpoch : id > blackoutEndedUpTo) blackoutNative = on;
      }
      if (blackoutFailedLast === blackoutCalls) blackoutWanted = blackoutAsked;
    },
  };
  const blackout = createBlackoutApi({
    bridge: () => deps.bridge ?? nativeBridge(),
    supported: platform === 'android' || platform === 'ios',
    platform,
    barrier: () => stopping ?? cleaning,
    wanted: blackoutBookkeeping,
    ...(sink ? { sink } : {}),
  });
  const secure = createSecure({ supported: platform === 'android' || platform === 'ios', platform, ...(sink ? { sink } : {}), ...(deps.dom ? { dom: deps.dom } : {}) });
  const data = createDataApi({ bridge: () => deps.bridge ?? nativeBridge(), supported: platform === 'android' || platform === 'ios', ...(sink ? { sink } : {}) });
  const reports = createReportApi({
    bridge: () => deps.bridge ?? nativeBridge(),
    supported: platform === 'android' || platform === 'ios',
    platform,
    // Native is running from a successful native launch until a native stop succeeds (also when a failed launch's runtime is gone).
    active: () => nativeActive,
    ...(sink ? { sink } : {}),
  });

  const reportHandler = createReportHandlerApi({
    bridge: () => deps.bridge ?? nativeBridge(),
    supported: platform === 'android' || platform === 'ios',
    platform,
    ...(sink ? { sink } : {}),
  });

  const apm = createApmApi({
    bridge: () => deps.bridge ?? nativeBridge(),
    supported: platform === 'android' || platform === 'ios',
    active: () => nativeActive,
    ...(sink ? { sink } : {}),
  });
  const viewHierarchy = createViewHierarchyApi({
    bridge: () => deps.bridge ?? nativeBridge(),
    supported: platform === 'android' || platform === 'ios',
    active: () => nativeActive,
    ...(sink ? { sink } : {}),
  });
  const viewHierarchyHandler = createViewHierarchyHandler({
    root: () => rootElementOf(deps.dom ? deps.dom.document : (globalThis as { document?: unknown }).document),
    window: () => deps.window ?? globalWindow(),
    isSecure: (el) => secure.isSecure(el as SecureElement & SecureQueryable),
    secureBoxes: (el) => secure.secureBoxes(el as SecureElement),
    isBlackout: () => blackoutWanted || blackoutNative,
    ...(sink ? { sink } : {}),
  });

  const appearance = createAppearanceApi({
    bridge: () => deps.bridge ?? nativeBridge(),
    supported: platform === 'android' || platform === 'ios',
    platform,
    ...(sink ? { sink } : {}),
  });

  const launchOptions = createLaunchOptionsApi({
    bridge: () => deps.bridge ?? nativeBridge(),
    platform,
    supported: platform === 'android' || platform === 'ios',
    active: () => nativeActive,
    ...(sink ? { sink } : {}),
  });

  const lifecycle = createLifecycleApi({ platform, supported: platform === 'android' || platform === 'ios', ...(sink ? { sink } : {}), status: () => runtime?.hub.status });

  const stop = (internal = false): Promise<void> => {
    const prior = stopping;
    // The launch this stop ends is the one current NOW; a launch() called later is queued behind this stop and must survive it.
    const pending = launching;
    const callsAtStop = blackoutCalls;
    const body = (async (): Promise<void> => {
      if (prior) await prior.catch(() => undefined);
      if (pending) await pending.catch(() => undefined);
      removeCapture?.();
      removeCapture = undefined;
      endConsole();
      endNavigation();
      endNetwork();
      const rt = runtime;
      const detach = detachLifecycle;
      detachLifecycle = undefined;
      const detachS = detachSecure;
      detachSecure = undefined;
      if (launching === pending) launching = undefined;
      runtime = undefined;
      if (!rt && !nativeActive) return;
      let nativeStopped = false;
      // A failed native stop leaves the SDK running: the runtime then stays (lifecycle hub attached, status readable) until a stop succeeds.
      let kept = false;
      try {
        await (deps.bridge ?? nativeBridge()).stop({});
        nativeActive = false;
        nativeStopped = true;
        // The SDK ended the blackout with the stop (contract A34).
        blackoutNative = false;
        blackoutStopEpoch += 1;
        blackoutEndedUpTo = Math.max(blackoutEndedUpTo, callsAtStop);
        // The facade's own retry stop (internal) is not the app ending its session: the wanted blackout stays and launch asks for it again.
        // The app's own stop ends what the app had; a blackout call made after stop() was called is not undone by it.
        if (!internal) {
          blackoutAsked = false;
          blackoutAppEndedUpTo = Math.max(blackoutAppEndedUpTo, callsAtStop);
        }
        if (!internal && blackoutCalls === callsAtStop) blackoutWanted = false;
      } catch (caught) {
        if (rt && runtime === undefined) {
          runtime = rt;
          applyFilters(rt);
          detachLifecycle = detach;
          // The secure requests stay attached too: the SDK still records, so a released or new element must keep reaching the registry (detaching would publish an empty set).
          detachSecure = detachS;
          kept = true;
        }
        throw caught;
      } finally {
        if (!kept) {
          await rt?.stop().catch(() => undefined);
          detach?.();
          detachS?.();
        }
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

  // Starts a launch for `source`, shared with a launch already in progress for the same stop, queued behind a stop in progress.
  // `after`: the stop this attempt queues behind, when the caller already decided it (a deferred launch keeps the stop that was running when it
  // was called, so a stop() called later waits for it instead of the other way round).
  const begin = (op: 'launch' | 'relaunch', source: LaunchSource, after?: { stop: Promise<void> | undefined }): Promise<void> => {
    // The current launch failed and is cleaning up (its listeners may already be running, a `stopped` callback may call launch() from
    // there): joining it would hand back that failure, so wait for it to settle and start a new attempt then, from the state it left.
    if (!after && launching && launchingFailing) {
      const failed = launching;
      const atCall = { stop: stopping };
      const deferred: Promise<void> = failed.then(undefined, () => undefined).then(() => {
        if (launching === deferred) launching = undefined;
        // A stop() called meanwhile waits for this launch; if native still runs (the cleanup stop failed) that stop is the one to retry it, and
        // this launch cannot also queue a retry behind it.
        if (nativeActive && stopping !== atCall.stop) {
          diag(sink, `${op} bugsee.launch.failed`);
          throw new BugseeError('bugsee.launch.failed');
        }
        return begin(op, source, atCall);
      });
      launching = deferred;
      launchingFailing = false;
      launchingAfter = atCall.stop;
      deferred.catch(() => {
        if (launching === deferred) launching = undefined;
      });
      return deferred;
    }
    let prior = after ? after.stop : stopping;
    if (!after && launching && launchingAfter === prior) return launching;
    // No launch is current and no stop is running, yet native still runs (an earlier native stop failed): stop it again first,
    // through stop() itself so concurrent calls keep sharing one native stop.
    const ownRetry = !prior && nativeActive;
    if (ownRetry) prior = stop(true);
    let attempt: Promise<void> | undefined;
    const failing = (): void => {
      if (launching === attempt) launchingFailing = true;
    };
    const started: Promise<void> = prior
      ? prior.then(
          () => run(op, source, failing),
          (caught: unknown) => {
            // The stop failed and native still runs: launching now would start the SDK over the running one.
            if (!nativeActive) return run(op, source, failing);
            const code = codeOf(caught, 'stop');
            diag(sink, `${op} ${code}`);
            throw new BugseeError(code);
          },
        )
      : run(op, source, failing);
    attempt = started;
    // A deferred launch runs when its failed predecessor settles; a launch queued meanwhile (behind a stop called after it) stays the current one.
    // (Microtask order matters here: a stop() called before the callback launch() ends in the same turn as this attempt starts; the test 'a stop() called before a callback launch() ends first' pins it.)
    // A stop() called after the deferred launch waits for it (it holds the deferred promise as its launch): the inner attempt must not stay current after that stop.
    if (!after || (launching === undefined && (stopping === after.stop || ownRetry))) {
      launching = started;
      launchingFailing = false;
      launchingAfter = prior;
    }
    started.catch(() => {
      if (launching === started) {
        launching = undefined;
        launchingFailing = false;
      }
    });
    return started;
  };

  const invalid = (op: string): BugseeError => new BugseeError(`bugsee.${op}.invalid`);

  return {
    ...data,
    ...errors,
    ...reports,
    ...reportHandler,
    ...apm,
    ...launchOptions,
    onLifecycleEvent: lifecycle.onLifecycleEvent,
    onStatusChange: lifecycle.onStatusChange,
    isLaunched: lifecycle.isLaunched,
    ...blackout,
    ...secure.api,
    ...viewHierarchy,
    ...appearance,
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
      runtime?.filters.set('log', guardLogFilter(filter));
    },
    setConsoleCapture(enabled) {
      if (typeof enabled !== 'boolean') throw invalid('setConsoleCapture');
      consoleChoice = enabled;
      syncConsole();
    },
    setGlobalErrorsAsCrash(enabled) {
      if (typeof enabled !== 'boolean') throw invalid('setGlobalErrorsAsCrash');
      globalErrorsAsCrash = enabled;
    },
    setNavigationCapture(enabled, options) {
      const given = options === undefined ? {} : options;
      let ok = typeof enabled === 'boolean';
      let includeQuery = false;
      let includeFragment = false;
      if (ok) {
        try {
          // Inside the try: Array.isArray throws for a revoked Proxy.
          if (given === null || typeof given !== 'object' || Array.isArray(given)) throw new Error('not an options object');
          const read = given as Record<string, unknown>;
          for (const key of Object.keys(read)) if (key !== 'includeQuery' && key !== 'includeFragment') ok = false;
          const q = read['includeQuery'];
          const f = read['includeFragment'];
          if ((q !== undefined && typeof q !== 'boolean') || (f !== undefined && typeof f !== 'boolean')) ok = false;
          includeQuery = q === true;
          includeFragment = f === true;
        } catch {
          ok = false; // a throwing getter or Proxy
        }
      }
      if (!ok) throw invalid('setNavigationCapture');
      navigationChoice = { on: enabled, options: { includeQuery, includeFragment } };
      navigationLimiter = createRateLimiter(undefined, NAVIGATION_BURST, NAVIGATION_PER_SECOND); // a fresh bucket for every call
      syncNavigation();
    },
    setNetworkFilter(filter) {
      filterChoice.network = filter;
      runtime?.filters.set('network', guardNetworkFilter(filter));
    },
    setNetworkCapture(enabled, options) {
      const parsed = enabled === undefined || typeof enabled === 'boolean' ? parseNetworkCaptureOptions(options) : undefined;
      if (!parsed) throw invalid('setNetworkCapture');
      const on = enabled ?? networkChoice.on;
      const unchanged = on === networkChoice.on;
      networkChoice = { on, options: parsed };
      networkLimiter = createRateLimiter(undefined, NETWORK_BURST, NETWORK_PER_SECOND); // fresh buckets for every call
      networkSocketLimiter = createRateLimiter(undefined, SOCKET_BURST, SOCKET_PER_SECOND);
      // A call that only changes the options leaves the wrappers where they are (re-installing would stack a layer on a page that wrapped `fetch` since).
      if (unchanged && removeNetwork !== undefined) removeNetwork.update(parsed);
      else syncNetwork();
    },
    setBreadcrumbFilter(filter) {
      filterChoice.breadcrumb = filter;
      runtime?.filters.set('breadcrumb', filter);
    },
    launch(token, options) {
      if (typeof token !== 'string' || token.trim() === '') return Promise.reject(new BugseeError('bugsee.launch.invalid'));
      // `options` is an object or not passed (as for relaunch): the gate alone would read null, an array or a primitive as "no options" and start the SDK on defaults.
      const notAnObject = isNotAnOptionsObject(options);
      if (notAnObject) {
        diag(sink, 'launch.options rejected: not an object');
        return Promise.reject(new BugseeError('bugsee.launch.invalid'));
      }
      if (platform !== 'android' && platform !== 'ios') {
        if (!warnedUnsupported) diag(sink, `launch unsupported on ${platform}`);
        warnedUnsupported = true;
        return webOptionsAccepted('launch', options) ? Promise.resolve() : Promise.reject(new BugseeError('bugsee.launch.invalid'));
      }
      return begin('launch', () => ({ token, options }));
    },
    relaunch(options) {
      const notAnObject = isNotAnOptionsObject(options);
      if (notAnObject) {
        diag(sink, 'relaunch.options rejected: not an object');
        return Promise.reject(new BugseeError('bugsee.relaunch.invalid'));
      }
      if (platform !== 'android' && platform !== 'ios') {
        if (!warnedUnsupported) diag(sink, `relaunch unsupported on ${platform}`);
        warnedUnsupported = true;
        return webOptionsAccepted('relaunch', options) ? Promise.resolve() : Promise.reject(new BugseeError('bugsee.relaunch.invalid'));
      }
      // Checked and copied NOW, before anything is stopped: an invalid set must leave the running SDK alone, and a caller changing its
      // object while the stop runs changes nothing. (`launch` validates again when it starts, which cannot differ for the same copy.)
      let copy: LaunchOptions | undefined;
      let copyWebview: WebviewKeys = {};
      let dropped: readonly string[] = [];
      try {
        if (options !== undefined) {
          // The wrapper-only WebView keys come out first (they are not forwarded), then typed names and sections are turned into raw keys, exactly as launch does.
          const split = splitWebviewOptions(options);
          copyWebview = split.webview;
          const gated = validateOptionValues(platform, expandLaunchOptions(platform, split.rest));
          const accepted = gated.accepted;
          // Named by the launch that follows, in one line with the keys the native list lacks (nothing is logged for a relaunch that is then refused).
          dropped = gated.droppedKeys;
          copy = JSON.parse(JSON.stringify(accepted)) as LaunchOptions;
          // What launches is the copy, and a JSON round trip can change a value's type (a Date in a map option): check the copy too (no current option is a map or list, so this guards the option tables growing one).
          validateOptionValues(platform, copy);
          // iOS native refuses an options text that holds a lone UTF-16 surrogate in a string value (launch gets that refusal): do not stop the SDK for it.
          if (platform === 'ios') {
            const bad = Object.entries(copy).find(([, v]) => typeof v === 'string' && hasLoneSurrogate(v));
            if (bad) throw new OptionValueError(bad[0]);
          }
        }
      } catch (caught) {
        const key = caught instanceof OptionValueError ? caught.key : undefined;
        if (key !== undefined) diag(sink, `relaunch.options rejected ${key}`);
        return Promise.reject(new BugseeError('bugsee.relaunch.invalid'));
      }
      if (!lastLaunch && !launching) {
        diag(sink, 'relaunch skipped: no earlier launch');
        return Promise.reject(new BugseeError('bugsee.relaunch.unavailable'));
      }
      // Stop first, then queue the launch in the same tick: `launch` waits for this stop (and a failed stop stops it), so the whole thing
      // is the existing launch/stop state machine, and a second relaunch queues behind this one.
      // An internal stop, like the facade's own retry stop: the wanted blackout stays, and the launch asks for it again before native launch
      // (a relaunch is not the app ending its session, and a blackout is a privacy control that must not drop silently).
      stop(true).catch(() => undefined);
      return begin('relaunch', () => {
        const last = lastLaunch;
        if (!last) {
          diag(sink, 'relaunch skipped: no earlier launch');
          throw new BugseeError('bugsee.relaunch.unavailable');
        }
        return options === undefined ? last : { token: last.token, options: copy, dropped, webview: copyWebview };
      });
    },
    stop: () => stop(),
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
