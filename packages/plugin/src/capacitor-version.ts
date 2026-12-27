// The version of Capacitor itself (not the app's), sent to the native SDK in the wrapper context beside the wrapper's own version.
//
// Capacitor has no runtime constant for it: neither @capacitor/core's JS nor the Android or iOS runtime exports one (the iOS framework's
// bundle version is a fixed "1.0"). The only source of the JS package's version is its package.json, which the app's bundler resolves
// from the dynamic import below. Anything that goes wrong (a bundler without JSON support, a host that runs the plugin in plain Node ESM, a
// slow or failed chunk load) reads as the unknown fact: it never fails or delays a launch for long.
//
// The native runtime's version (`capacitor-native`) is a different fact: @capacitor/android and @capacitor/ios are installed separately and
// can differ from @capacitor/core. Native records it at build time and adds it to the context itself; JS never sends that key.
import { UNKNOWN } from './core/index.js';

/** Context key: the version of @capacitor/core the app's JS was built with. */
export const CONTEXT_CAPACITOR_CORE = 'capacitor-core';
/** Context key: the version of the native Capacitor runtime (@capacitor/android or @capacitor/ios). Added by native, never by JS. */
export const CONTEXT_CAPACITOR_NATIVE = 'capacitor-native';

/** How long a launch waits for the package.json to load. */
export const CORE_VERSION_TIMEOUT_MS = 1000;

const MAX_LENGTH = 64;
const SHAPE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/;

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

let cachedDefault: Promise<string> | undefined;

/**
 * The version of the @capacitor/core the app runs, or "unknown". Never rejects. `loader` and `timeoutMs` are injected by tests; the default
 * load is made once per page and kept.
 */
export function capacitorCoreVersion(loader?: CoreModuleLoader, timeoutMs: number = CORE_VERSION_TIMEOUT_MS): Promise<string> {
  if (loader === undefined) {
    cachedDefault ??= read(defaultLoader, timeoutMs);
    return cachedDefault;
  }
  return read(loader, timeoutMs);
}

function read(loader: CoreModuleLoader, timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (value: string): void => {
      if (timer !== undefined) clearTimeout(timer);
      resolve(value);
    };
    try {
      timer = setTimeout(() => done(UNKNOWN), timeoutMs);
      Promise.resolve(loader()).then(
        (module) => done(versionOfModule(module)),
        () => done(UNKNOWN),
      );
    } catch {
      done(UNKNOWN);
    }
  });
}

/** The context JS sends to native. */
export async function capacitorContext(loader?: CoreModuleLoader, timeoutMs?: number): Promise<Record<string, string>> {
  return { [CONTEXT_CAPACITOR_CORE]: await capacitorCoreVersion(loader, timeoutMs) };
}
