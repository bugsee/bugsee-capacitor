// The launch options the sample's owner picks in Setup. The plugin has no default crash-signal mask (that is an open owner decision),
// so the sample never invents one: launch stays blocked until a mask is chosen here, and the choice is stored with the other options.

export const CRASH_SIGNALS = 'com.bugsee.option.capture.crash-signals';
export const DETECT_CRASH = 'com.bugsee.option.detect.crash';
export const BREADCRUMBS = 'com.bugsee.option.capture.breadcrumbs';

export type LaunchOptions = Record<string, unknown>;

/** Masks offered in Setup, built from the SDK's public crash-signal constants (the same values on Android and iOS). */
export const SIGNAL_CHOICES: ReadonlyArray<{ readonly label: string; readonly value: number }> = [
  { label: 'All six signals (ABRT, SEGV, BUS, ILL, FPE, TRAP) = 63', value: 63 },
  { label: 'No signals = 0', value: 0 },
  { label: 'SDK default marker = 128', value: 128 },
];

/** The chosen mask, or undefined when none was chosen (or the stored value is not a non-negative integer). */
export function chosenSignals(options: LaunchOptions): number | undefined {
  const v = options[CRASH_SIGNALS];
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
}

/** A copy of `options` with one key set. */
export function withOption(options: LaunchOptions, key: string, value: unknown): LaunchOptions {
  return { ...options, [key]: value };
}

export type LaunchPlan = { readonly ok: true; readonly options: LaunchOptions } | { readonly ok: false; readonly message: string };

/** Whether to call `Bugsee.launch` with these options, or the message to show instead. */
export function planLaunch(options: LaunchOptions, nativePlatform: boolean): LaunchPlan {
  if (!nativePlatform) return { ok: false, message: 'Bugsee needs Android or iOS; nothing was launched in the browser.' };
  if (chosenSignals(options) === undefined) return { ok: false, message: 'Choose the crash signals in Setup before launching (the SDK has no default yet).' };
  return { ok: true, options };
}
