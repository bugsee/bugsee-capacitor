// The launch options the sample's owner picks in Setup, typed with the plugin's `LaunchOptions` (readable names, no raw
// `com.bugsee.option.*` strings). The crash-signals mask is optional: left unchosen, nothing is sent and each native SDK applies its own
// default. A choice made here is stored with the other options.
import type { LaunchOptions, SharedLaunchOptions } from 'bugsee-capacitor';

export type { LaunchOptions };

/** The log levels offered in Setup: the enum constants both platforms have. */
export const LOG_LEVELS = ['Verbose', 'Debug', 'Info', 'Warning', 'Error'] as const satisfies ReadonlyArray<NonNullable<SharedLaunchOptions['captureLogsLevel']>>;

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

// Earlier versions of the sample stored the raw keys; they are read as the typed names.
const LEGACY: Readonly<Record<string, keyof SharedLaunchOptions>> = {
  'com.bugsee.option.capture.crash-signals': 'captureCrashSignals',
  'com.bugsee.option.detect.crash': 'detectCrash',
  'com.bugsee.option.capture.breadcrumbs': 'captureBreadcrumbs',
};

/** The stored options as typed launch options: a raw key of an earlier version becomes its typed name (a typed name already stored wins). */
export function restoreOptions(stored: Record<string, unknown>): LaunchOptions {
  const out: Record<string, unknown> = {};
  const put = (k: string, v: unknown): void => void Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  for (const [k, v] of Object.entries(stored)) if (!own(LEGACY, k)) put(k, v);
  for (const [k, v] of Object.entries(stored)) {
    const typed = own(LEGACY, k) ? LEGACY[k] : undefined;
    if (typed !== undefined && !own(out, typed)) put(typed, v);
  }
  // A stored log level this version does not offer would be sent and refused at launch with nothing in Setup to show why: leave it unset.
  if (!(LOG_LEVELS as readonly unknown[]).includes(out.captureLogsLevel)) delete out.captureLogsLevel;
  // Likewise a stored mask Setup does not offer (the picker would show "SDK default (none sent)" while launch sent it, or was refused for it).
  if (own(out, 'captureCrashSignals') && !SIGNAL_CHOICES.some((c) => c.value === out.captureCrashSignals)) delete out.captureCrashSignals;
  return out as LaunchOptions;
}

/** Masks offered in Setup, built from the SDK's public crash-signal constants (the same values on Android and iOS). */
export const SIGNAL_CHOICES: ReadonlyArray<{ readonly label: string; readonly value: number }> = [
  { label: 'All six signals (ABRT, SEGV, BUS, ILL, FPE, TRAP) = 63', value: 63 },
  { label: 'No signals = 0', value: 0 },
  { label: 'SDK default marker = 128', value: 128 },
];

/** The chosen mask, or undefined when none was chosen (or the stored value is not a non-negative integer). */
export function chosenSignals(options: LaunchOptions): number | undefined {
  const v: unknown = options.captureCrashSignals;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
}

/** A copy of `options` with one typed option set; `undefined` removes it (the SDK default applies). */
export function withOption<K extends keyof SharedLaunchOptions>(options: LaunchOptions, key: K, value: SharedLaunchOptions[K] | undefined): LaunchOptions {
  const next: Record<string, unknown> = { ...options };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next as LaunchOptions;
}

export type LaunchPlan = { readonly ok: true; readonly options: LaunchOptions } | { readonly ok: false; readonly message: string };

/** Whether to call `Bugsee.launch` with these options, or the message to show instead. */
export function planLaunch(options: LaunchOptions, nativePlatform: boolean): LaunchPlan {
  if (!nativePlatform) return { ok: false, message: 'Bugsee needs Android or iOS; nothing was launched in the browser.' };
  return { ok: true, options };
}
