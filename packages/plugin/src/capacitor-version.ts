// The version of Capacitor itself (not the app's), sent to the native SDK in the wrapper context beside the wrapper's own version.
//
// Capacitor has no runtime constant for it: neither @capacitor/core's JS nor the Android or iOS runtime exports one (under SwiftPM the iOS
// framework's bundle version is a fixed "1.0"; under CocoaPods with dynamic frameworks it is the pod version, which native reads). The only source of the JS package's version is its package.json, which the app's bundler resolves
// from the dynamic import below (a bundler without JSON support, such as Rollup with node-resolve but without its JSON plugin, fails the app's BUILD on it:
// nothing is read at run time then). Anything that goes wrong at run time (a host that runs the plugin in plain Node ESM, a slow or failed chunk
// load) reads as the unknown fact: it never fails a launch, and delays it by one second at most.
//
// The native runtime's version (`capacitor-native`) is a different fact: @capacitor/android and @capacitor/ios are installed separately and
// can differ from @capacitor/core. Native supplies it (Android: recorded at build time; iOS: Capacitor's framework bundle) and adds it to the context itself; JS never sends that key.
import { UNKNOWN } from './core/index.js';

/** Context key: the version of @capacitor/core the app's JS was built with. */
export const CONTEXT_CAPACITOR_CORE = 'capacitor-core';
/** Context key: the version of the native Capacitor runtime (@capacitor/android or @capacitor/ios). Added by native, never by JS. */
export const CONTEXT_CAPACITOR_NATIVE = 'capacitor-native';

/** How long a launch waits for the package.json to load. */
export const CORE_VERSION_TIMEOUT_MS = 1000;

const MAX_LENGTH = 64;
const SHAPE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

/** `text` when it looks like a version (semver, with an optional pre-release or build part), else the unknown fact. */
export function versionFact(text: unknown): string {
  if (typeof text !== 'string') return UNKNOWN;
  const trimmed = text.trim();
  return trimmed.length <= MAX_LENGTH && SHAPE.test(trimmed) ? trimmed : UNKNOWN;
}

/** The version of a loaded package.json module, whether the bundler gives it as a namespace or as its default export. */
export function versionOfModule(module: unknown): string {
  try {
    if (module === null || typeof module !== 'object') return UNKNOWN;
    const direct = versionFact((module as { version?: unknown }).version);
    if (direct !== UNKNOWN) return direct;
    const fallback = (module as { default?: unknown }).default;
    return fallback !== null && typeof fallback === 'object' ? versionFact((fallback as { version?: unknown }).version) : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

/** Loads @capacitor/core's package.json. The specifier is a literal so a bundler includes it. */
export type CoreModuleLoader = () => Promise<unknown>;

const defaultLoader: CoreModuleLoader = () => import('@capacitor/core/package.json');

/** The version a loader gives. Never rejects: a throw, a rejection or a bad module is the unknown fact. */
function load(loader: CoreModuleLoader): Promise<string> {
  return Promise.resolve()
    .then(loader)
    .then(versionOfModule, () => UNKNOWN);
}

/** Waits for `pending` at most `timeoutMs`; the answer is the unknown fact after that, and `pending` itself is not cancelled. */
function within(pending: Promise<string>, timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve(UNKNOWN), timeoutMs);
    void pending.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

/**
 * A reader that calls `loader` once and keeps the load while it is pending or succeeded: a caller that gave up on a slow load does not poison later
 * callers. A load that failed is forgotten, so the next launch tries again.
 */
export function createCoreVersionReader(loader: CoreModuleLoader): (timeoutMs?: number) => Promise<string> {
  let once: Promise<string> | undefined;
  const start = (): Promise<string> =>
    load(loader).then((version) => {
      if (version === UNKNOWN) once = undefined;
      return version;
    });
  return (timeoutMs = CORE_VERSION_TIMEOUT_MS) => within((once ??= start()), timeoutMs);
}

const defaultReader = createCoreVersionReader(defaultLoader);

/**
 * The version of the @capacitor/core the app runs, or "unknown". Never rejects, and waits at most `timeoutMs`. `loader` and `timeoutMs`
 * are injected by tests (a given loader is called on every call). The default import is made once per page and kept (after a failed one the import is called again at the next launch; a WebView may answer from its record of the failure).
 */
export function capacitorCoreVersion(loader?: CoreModuleLoader, timeoutMs: number = CORE_VERSION_TIMEOUT_MS): Promise<string> {
  return loader === undefined ? defaultReader(timeoutMs) : within(load(loader), timeoutMs);
}

/** The context JS sends to native. */
export async function capacitorContext(loader?: CoreModuleLoader, timeoutMs?: number): Promise<Record<string, string>> {
  return { [CONTEXT_CAPACITOR_CORE]: await capacitorCoreVersion(loader, timeoutMs) };
}
