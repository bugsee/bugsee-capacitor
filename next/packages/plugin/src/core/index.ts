// Public surface of the core package (the orchestrator wires it into src/index.ts).
export type {
  BugseeWrapperBridge,
  DataRequestPayload,
  Empty,
  LifecycleEventPayload,
  PageChangedPayload,
  ReportHandlerPayload,
  ListenerHandle,
} from './bridge.js';
export { PLUGIN_NAME } from './bridge.js';
export { createUnavailableBridge, nativeBridge } from './native.js';
export type { DiagnosticSink, PageTokenSource, Safety, Timers } from './deps.js';
export { BugseeError, codeOf, errorClass } from './errors.js';
export type { Reason } from './errors.js';
export {
  IdentityRefiner,
  UNKNOWN,
  WRAPPER_BUILD,
  WRAPPER_TYPE,
  WRAPPER_VERSION,
  buildIdentity,
  buildIdentityJson,
  cleanContext,
  refineIdentity,
} from './identity.js';
export type { IdentityFacts, WrapperIdentity } from './identity.js';
export { BODY_ABSENCE_REASONS } from './channel.js';
export { LifecycleHub, statusForEvent } from './lifecycle.js';
export type {
  LifecycleEvent,
  LifecycleListener,
  LifecycleNotice,
  SdkStatus,
  StatusListener,
  StatusSource,
} from './lifecycle.js';
export {
  BREADCRUMB_LEVELS,
  DEFAULT_CLOCK_TIMEOUT_MS,
  DEFAULT_MAX_QUEUE,
  LOG_LEVEL,
  LOG_SOURCE,
  TIMESTAMP_NOW,
  WrapperChannel,
  FLUSH_CHUNK,
  NETWORK_EVENT_FIELDS,
  RESPONSE_CODE_MAX,
  RESPONSE_CODE_MIN,
  breadcrumbTimestamp,
  isNetworkEvent,
} from './channel.js';
export type {
  BreadcrumbEventData,
  BreadcrumbInput,
  BreadcrumbLevel,
  ChannelOptions,
  ChannelStats,
  LogEventData,
  LogInput,
  NetworkEventData,
  Outcome,
  FlushWatch,
} from './channel.js';
export { DEFAULT_FILTER_DEADLINE_MS, DEFAULT_MAX_IN_FLIGHT_FILTERS, JsFilters } from './filters.js';
export type {
  EventFilter,
  FilterDecision,
  FilterDropReason,
  FilterKind,
  FilterOptions,
  FilterOutcome,
} from './filters.js';
export { DEFAULT_DATA_REQUEST_DEADLINE_MS, DEFAULT_MAX_PENDING_REQUESTS, DataRequests } from './data-requests.js';
export type { DataRequest, DataRequestHandler, DataRequestOptions, DataRequestPlacement } from './data-requests.js';
