// The public API of `bugsee-capacitor`: ONE explicit list, no `export *`. Anything not named here is internal (runtime, bridge,
// registry, option helpers, constants) and stays reachable only by source path inside this package.
// Rule (docs/design.md, "Public API surface"): export a name only if a customer needs it to call or type the facade. Adding a
// facade method means adding the types its signature uses here, and the names to tests/public-api.test.ts in the same PR.
// Test-only factories live in the `bugsee-capacitor/testing` subpath (src/testing.ts), never here.

// Values.
export { Bugsee, LogLevel } from './bugsee.js';
export { BugseeError } from './core/index.js';

// Facade types (every type that appears in a facade method signature).
export type { BugseeApi, CaptureApi, DeleteOptions, LaunchOptions, LogFilter, LogLevelValue, NetworkFilter, BreadcrumbFilter } from './bugsee.js';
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
export type { ReportApi, ReportDialogOptions, UploadOptions } from './reports.js';
