// Test and advanced entry (`bugsee-capacitor/testing`): build a facade over your own bridge, platform or timers instead of the
// process-wide `Bugsee`. Not part of the customer API surface; kept separate so the root export stays small.
export { createBugsee } from './bugsee.js';
export type { BugseeDeps } from './bugsee.js';
export type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
