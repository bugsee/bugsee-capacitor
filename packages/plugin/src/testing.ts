// Test entry (`@bugsee/capacitor/testing`): build a facade over a mock bridge or platform instead of the
// process-wide `Bugsee`. Not part of the customer API surface; kept separate so the root export stays small.
export { createBugsee } from './bugsee.js';
export type { BugseeDeps } from './bugsee.js';
export type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
export type { SecureDom } from './secure.js';
