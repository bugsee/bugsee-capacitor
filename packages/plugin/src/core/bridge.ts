// The typed interface of the BugseeWrapperBridge plugin, exactly as in docs/bridge-contract.md.
// Everything in core depends on this interface only; native.ts is the one place that registers it.

export const PLUGIN_NAME = 'BugseeWrapperBridge';

export interface ListenerHandle {
  remove(): Promise<void>;
}

/** Resolved value of a method that returns `{}`. */
export type Empty = Record<string, never>;

export interface LifecycleEventPayload {
  /** SDK event name with the `com.bugsee.lifecycle.` prefix stripped natively; unknown names pass unchanged. */
  name: string;
  /** JSON text or null. */
  data: string | null;
  /** A54: how many `Launching` events native has seen in this process, counting this one if it is one. Absent from an older native. */
  run?: number;
}

/** Contract A1. `unknown` = native has seen no transition yet. */
export type NativeStatus = 'launching' | 'launched' | 'stopping' | 'stopped' | 'unknown';

/**
 * A41: `emittedAt` is the native wall clock (epoch ms) at the moment the SDK asked, before the placement is sampled and native arms its own deadline. A `vh`
 * request also carries where the web view sits (the SDK's unit, screen space) so JS can place boxes: `originX`/`originY` (the viewport's
 * top-left), `unit` (SDK units per device pixel: 1 on Android, 1/screen scale on iOS), `density` (device pixels per CSS pixel the display
 * is at: the sampled density on Android, the screen scale on iOS), `tolerance` (how far `devicePixelRatio / density` may be from 1) and
 * `decimals` (digits boxes are rounded outward to). Native sends no placement when it has none (unbound or never sampled): it then answers
 * the SDK null itself and emits nothing.
 */
export interface DataRequestPayload {
  id: string;
  type: string;
  emittedAt?: number;
  originX?: number;
  originY?: number;
  unit?: number;
  density?: number;
  tolerance?: number;
  decimals?: number;
}

/** A22: native emits this on every page generation bump (page start, renderer loss). */
export interface PageChangedPayload {
  page: number;
}

/**
 * A52: native asks JS to run the app's report handler for one report. `handle` (`rh-<n>`) names the live report for `readReport`, `updateReport`
 * and `addAttachment` and is answered once by `completeReportHandler`; `deadlineMs` is how long JS has, measured from the moment native emitted it.
 */
export interface ReportHandlerPayload {
  handle: string;
  phase: 'before' | 'after';
  reportId: string;
  type: string;
  deadlineMs: number;
}

export interface BugseeWrapperBridge {
  setWrapperInfo(options: { json: string }): Promise<Empty>;

  launch(options: { token: string; optionsJson: string }): Promise<Empty>;
  stop(options: Record<string, never>): Promise<Empty>;
  /**
   * A28: deletes what the SDK collected on disk. The SDK must be stopped; native rejects `bugsee.deleteCollectedData.failed` when the SDK
   * refuses (still running, a bundle in use) and `.invalid` unless both flags are booleans.
   */
  deleteCollectedDataOnDevice(options: { includingIntermediate: boolean; includingBundles: boolean }): Promise<Empty>;

  /** A21: `page` is the native page generation (integer, starts at 1; bumps on page start and renderer loss). */
  getStatus(options: Record<string, never>): Promise<{ status: NativeStatus; page: number; run?: number }>;

  /** A29: user identity and attributes. Values cross as JSON text of ONE scalar (string, finite number, boolean). */
  setUserIdentifier(options: { identifier: string }): Promise<Empty>;
  getUserIdentifier(options: Record<string, never>): Promise<{ identifier: string | null }>;
  clearUserIdentifier(options: Record<string, never>): Promise<Empty>;
  setAttribute(options: { name: string; json: string }): Promise<Empty>;
  getAttribute(options: { name: string }): Promise<{ json: string | null }>;
  /** `json` is a JSON object text of scalar values. */
  getAllAttributes(options: Record<string, never>): Promise<{ json: string }>;
  clearAttribute(options: { name: string }): Promise<Empty>;
  clearAllAttributes(options: Record<string, never>): Promise<Empty>;
  /** `paramsJson` is a JSON object text of scalar values, or null. */
  event(options: { name: string; paramsJson: string | null }): Promise<Empty>;
  trace(options: { name: string; json: string }): Promise<Empty>;

  /**
   * A34: blackout. `startBlackout` and `endBlackout` resolve `{}`; `isBlackout` resolves `{ blackout: boolean }`. Allowed before launch
   * (the SDKs hold the state and apply it at launch). Rejects `bugsee.<method>.failed` when the SDK call throws.
   */
  startBlackout(options: Record<string, never>): Promise<Empty>;
  endBlackout(options: Record<string, never>): Promise<Empty>;
  isBlackout(options: Record<string, never>): Promise<{ blackout: boolean }>;

  /** A43: `json` is `{ document, domain?, skipFrames? }`; `document` is the JSON text of the exception document, built by the JS layer. */
  logException(options: { json: string }): Promise<Empty>;
  logUnhandledException(options: { json: string }): Promise<Empty>;
  /** Crashes the app on purpose (the SDK's test crash). Resolves only if the SDK refuses. */
  testNativeCrash(options: Record<string, never>): Promise<Empty>;

  /**
   * A31: files a report with no UI. `severity` is null (the SDK default) or an integer 1..5; `labelsJson` is null or the JSON text of an
   * array of strings. Native validates again (`bugsee.upload.invalid`) and rejects `bugsee.upload.failed` when the SDK throws.
   */
  upload(options: { summary: string; description: string; severity: number | null; labelsJson: string | null; videoIncluded: boolean }): Promise<Empty>;
  /** A31: opens the report dialog on the UI thread; a null field is left to the SDK (iOS sends an empty string for a missing summary or description next to a given field, A31). */
  showReportDialog(options: { summary: string | null; description: string | null; severity: number | null; labelsJson: string | null }): Promise<Empty>;

  /**
   * A38: relays a notification to the app's messaging integrations (no report). `title` is a non-empty string, `body` a string or null,
   * `severity` null (the SDK default) or an integer 1..5, `fieldsJson` null or the JSON text of an object whose values are all strings,
   * `urgent` a real boolean. Native validates again (`bugsee.notify.invalid`) and rejects `bugsee.notify.failed` when the SDK throws.
   */
  notify(options: { title: string; body: string | null; severity: number | null; fieldsJson: string | null; urgent: boolean }): Promise<Empty>;

  /**
   * A37: created reports. At most one is outstanding at a time. `createReport` rejects `bugsee.createReport.unavailable` while one is
   * outstanding (or too many were started in a minute) and `.failed` when the SDK does not answer within 45 s or gives no report, or when a stop or page reload ends the request while it is still waiting. Every other call takes the handle
   * `createReport` returned and rejects `bugsee.<op>.stale` once it is gone: uploaded, discarded, expired, or invalidated by a stop of the
   * SDK, a page reload or the destruction of the plugin instance that created it. `json` of `updateReport` is a patch object (summary, description, severity, labels, videoIncluded,
   * attributeName with attributeJson, removeAttribute, clearAttributes); `readReport` answers the JSON text of the report's fields.
   * `addAttachment` carries exactly one of `data` (base64) and `path` (absolute path), the other null.
   */
  createReport(options: { timeToLiveMs: number }): Promise<{ handle: string }>;
  readReport(options: { handle: string }): Promise<{ json: string }>;
  updateReport(options: { handle: string; json: string }): Promise<Empty>;
  addAttachment(options: { handle: string; name: string; data: string | null; path: string | null }): Promise<Empty>;
  uploadReport(options: { handle: string }): Promise<Empty>;
  discardReport(options: { handle: string }): Promise<Empty>;

  /**
   * A40: performance spans. `startTransaction` opens a transaction natively and answers its handle (`sp-<n>`), the SDK's span and trace ids
   * and whether it is sampled; `startChildSpan` does the same for a child of a held span. `updateSpan` takes a patch (`json`: name,
   * description, attributeName with attributeJson, status 0 to 5) and `finishSpan` ends the span (`status` null ends it `ok`) and releases
   * the handle. `startTransaction` and `startChildSpan` reject `bugsee.<op>.unavailable` when the SDK gives no span (performance monitoring
   * off); on iOS `updateSpan` also rejects `bugsee.updateSpan.unavailable` when the SDK lacks the description or status setter (the other fields are still
   * applied and the handle stays held); every call that takes a handle rejects `bugsee.<op>.stale` once it is gone: finished, cancelled with its parent, evicted at the
   * limit of 128 open spans, or released by a stop of the SDK, a page reload or the destruction of the plugin instance that started it (a child: its parent's).
   */
  startTransaction(options: { name: string; operation: string; attributesJson: string | null }): Promise<{ handle: string; spanId: string; traceId: string; sampled: boolean }>;
  startChildSpan(options: { handle: string; operation: string; description: string | null }): Promise<{ handle: string; spanId: string; traceId: string }>;
  updateSpan(options: { handle: string; json: string }): Promise<Empty>;
  finishSpan(options: { handle: string; status: number | null }): Promise<Empty>;

  /**
   * A42: the options in effect (the SDK's defaults with the host's merged over them) and only the options the app passed, each as the JSON text
   * of one object. Native leaves out internal (`$$`) keys and the iOS wrapper identification map, widens narrower numbers (a float32 reads
   * as its shortest decimal), reports an Android enum as its constant name and drops a value with no JSON form. On Android it rejects
   * `bugsee.<op>.failed` when the SDK throws or (`getLaunchOptions`) answers null; iOS has no failure path; the facade fails an unreadable reply on either platform.
   */
  getLaunchOptions(options: Record<string, never>): Promise<{ json: string }>;
  getHostLaunchOptions(options: Record<string, never>): Promise<{ json: string }>;
  /**
   * A48: the fingerprint the build integrations recorded in the app for the token they upload symbols and build records for: 16 lower-case hex
   * characters, or `''` when the build recorded none (or something else that is not a fingerprint). Never rejects for a missing record; `failed`
   * only if native cannot read its own app. The token is never on the bridge.
   */
  getBuildTokenFingerprint(options: Record<string, never>): Promise<{ fingerprint: string }>;

  /**
   * A49: report dialog colors. `setAppearance` takes `json`, an object text of camelCase color names to `#rrggbbaa`; native validates it all
   * first (`bugsee.setAppearance.invalid`, nothing set), sets the names this platform has a key for and answers `json`, an array text of the
   * names it skipped. `getAppearance` answers `json`, an object text of the names the SDK holds a color for, as `#rrggbbaa`. Both reject `.failed` when the SDK call throws (Android only; iOS has no failure path after the check).
   */
  setAppearance(options: { json: string }): Promise<{ json: string }>;
  getAppearance(options: Record<string, never>): Promise<{ json: string }>;

  /**
   * A41: asks the SDK for a view-hierarchy pass now (the public `captureViewHierarchy`); the SDK then asks for the page's tree through
   * the `vh` data request. Resolves once the SDK took the call. By the SDK's documentation it does nothing while the SDK is not launched or the
   * option `capture.view-hierarchy` is off (not verified on a device). Rejects `bugsee.captureViewHierarchy.failed` when the SDK call throws (Android only; iOS always resolves).
   */
  captureViewHierarchy(options: Record<string, never>): Promise<Empty>;

  /**
   * A52: tells native which phases the app's JS report handler has (`before`, `after`), so native asks JS only for those; both false removes
   * it. Allowed before launch. Native keeps the answer past a page reload (and across runs, to decide a report made before JS is up) and
   * rejects `bugsee.setReportHandler.invalid` unless both are booleans. `completeReportHandler` ends one delivery: `failed` is true when the
   * handler threw or rejected, and native then uploads the report with its video and attachments removed. It resolves `{}` for a handle
   * that is gone (a late answer after the deadline), and rejects `invalid` for a malformed argument.
   */
  setReportHandler(options: { before: boolean; after: boolean }): Promise<Empty>;
  completeReportHandler(options: { handle: string; failed: boolean }): Promise<Empty>;

  channelLog(options: {
    tag: string;
    message: string;
    level: number;
    source: number;
    /** -1 means "now"; any other value is on the SDK clock. */
    timestamp: number;
  }): Promise<Empty>;
  channelNetworkEvent(options: { json: string }): Promise<Empty>;
  /** `requiresFiltering` is not sent any more (A3): native always filters and ignores the field. */
  channelBreadcrumb(options: { json: string }): Promise<Empty>;
  channelNow(options: Record<string, never>): Promise<{ ms: number }>;

  publishSecureRectangles(options: { json: string }): Promise<Empty>;
  releaseSecureSurface(options: { surface: string; page?: number }): Promise<Empty>;
  /** `{}`: the secure set is published, lift the Android hold. `{ failed: true }` (A15): the JS launch failed and the SDK could not be stopped, so give the hold up (main stays masked). iOS has no hold: resolves, does nothing. */
  wrapperReady(options: { failed?: true }): Promise<Empty>;

  dataReply(options: { id: string; hasPayload: boolean; payload: string }): Promise<Empty>;

  addListener(eventName: 'lifecycle', listener: (event: LifecycleEventPayload) => void): Promise<ListenerHandle>;
  addListener(eventName: 'pageChanged', listener: (event: PageChangedPayload) => void): Promise<ListenerHandle>;
  addListener(eventName: 'dataRequest', listener: (event: DataRequestPayload) => void): Promise<ListenerHandle>;
  addListener(eventName: 'reportHandler', listener: (event: ReportHandlerPayload) => void): Promise<ListenerHandle>;
}
