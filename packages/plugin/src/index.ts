// The public API of `@bugsee/capacitor`: ONE explicit list, no `export *`. Anything not named here is internal (runtime, bridge,
// registry, option helpers, constants other than `LIFECYCLE_EVENT_NAMES`) and stays reachable only by source path inside this package.
// Rule (docs/design.md, "Public API surface"): export a name only if a customer needs it to call or type the facade, or to match on what the facade reports (the one constant, LIFECYCLE_EVENT_NAMES). Adding a
// facade method means adding the types its signature uses here, and the names to tests/public-api.test.ts in the same PR.
// Test-only factories live in the `@bugsee/capacitor/testing` subpath (src/testing.ts), never here.

// Values.
export { Bugsee, LogLevel } from './bugsee.js';
export { LIFECYCLE_EVENT_NAMES } from './lifecycle-api.js';
export { BugseeError } from './core/index.js';

// Facade types (every type that appears in a facade method signature).
export type { BugseeApi, CaptureApi, DeleteOptions, LaunchOptions, LogFilter, LogLevelValue, NetworkFilter, BreadcrumbFilter } from './bugsee.js';
export type { AndroidLaunchOptions, IosLaunchOptions, SharedLaunchOptions } from './privacy/generated/launch-options.js';
export type { BlackoutApi } from './blackout.js';
export type { SecureApi, SecureElement, SecureHandle, SecureRectangle } from './secure.js';
export type { DataApi, EventParams, Scalar } from './data.js';
export type { ErrorApi, ExceptionOptions } from './errors.js';
export type {
  BreadcrumbEventData,
  BreadcrumbInput,
  BreadcrumbLevel,
  EventFilter,
  FilterDecision,
  LogEventData,
  NetworkEventData,
  SdkStatus,
} from './core/index.js';
export type { AppearanceApi, ReportColorName, ReportColors } from './appearance.js';
export type { LaunchOptionsApi, LaunchOptionsSnapshot } from './launch-options.js';
export type { NavigationCaptureOptions } from './navigation-capture.js';
export type { NetworkCaptureOptions } from './network-capture.js';
export type { ViewHierarchyApi } from './view-hierarchy.js';
export type { HandlerReport, ReportHandler, ReportHandlerApi, ReportKind } from './report-handler.js';
export type { NotifyOptions, ReportApi, ReportDialogOptions, UploadOptions } from './reports.js';
export type { LifecycleApi, LifecycleEventName, SdkLifecycleEvent, SdkLifecycleListener, StatusChangeListener, Subscription } from './lifecycle-api.js';
export type {
  CreateReportOptions,
  CreatedReport,
  DataAttachmentOptions,
  FileAttachmentOptions,
  ReportSnapshot,
} from './created-report.js';
export type { ApmApi, Span, SpanStatus, Transaction } from './apm.js';
