// Report dialog colors (contract A49): `setAppearance()` and `getAppearance()`. The names are one camelCase set for both platforms; native
// maps each onto the SDK's own key (Android `ReportAppearance` constants, iOS `BugseeTheme` properties) and skips a name the platform has no
// key for. Colors cross as CSS hex text, `#rrggbbaa` (alpha last), in one JSON object text.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';

export const REPORT_COLOR_NAMES = [
  'actionBarColor',
  'editTextBackgroundColor',
  'versionColor',
  'textColor',
  'hintColor',
  'backgroundColor',
  'actionBarTextColor',
  'actionBarButtonBackgroundClickedColor',
  'severityLabelActiveColor',
] as const;

export type ReportColorName = (typeof REPORT_COLOR_NAMES)[number];

/**
 * Report dialog colors as CSS hex text: `#RGB`, `#RGBA`, `#RRGGBB` or `#RRGGBBAA` (alpha last; the `#` is optional; `#RRGGBB` is opaque).
 * Where each name applies:
 *
 * | name | Android `ReportAppearance` | iOS `BugseeTheme` |
 * |---|---|---|
 * | `actionBarColor` | `ActionBarColor` | `reportNavigationBarColor` |
 * | `editTextBackgroundColor` | `EditTextBackgroundColor` | `reportCellBackgroundColor` |
 * | `versionColor` | `VersionColor` | `reportVersionColor` |
 * | `textColor` | `TextColor` | `reportTextColor` |
 * | `hintColor` | `HintColor` | `reportPlaceholderColor` |
 * | `backgroundColor` | `BackgroundColor` | `reportBackgroundColor` |
 * | `actionBarTextColor` | `ActionBarTextColor` | none (Android only) |
 * | `actionBarButtonBackgroundClickedColor` | `ActionBarButtonBackgroundClickedColor` | none (Android only) |
 * | `severityLabelActiveColor` | `SeverityLabelActiveColor` | none (Android only) |
 */
export type ReportColors = { readonly [K in ReportColorName]?: string };

export interface AppearanceApi {
  /**
   * Sets report dialog colors. Every name and color is checked first, and nothing is set when one is wrong (rejects
   * `bugsee.setAppearance.invalid`; a value of `undefined` is wrong too). A color that is valid but whose name has no equivalent on this platform (the
   * Android-only names on iOS, see `ReportColors`) is skipped, the rest are set, and one diagnostic names what was skipped.
   * The SDK holds the colors, not this package, and the call asks for no launch, so it can come before `launch()` (checked against the iOS theme; not checked on a device for Android). This package stores nothing, so set the colors again at each app start, and after a `stop()` and `launch()` if the dialog has lost them (whether the SDKs keep them across a stop has not been checked on a device). An empty object does nothing. Rejects `bugsee.setAppearance.failed` when the SDK call fails (Android only; if it fails part way, the colors already set stay set; iOS has no failure after the check, and
   * it changes the theme on the main thread, so the call resolves after it ran there). On a platform without a native SDK it validates, then does nothing (one diagnostic).
   */
  setAppearance(colors: ReportColors): Promise<void>;
  /**
   * The report colors the SDK holds right now, as `#rrggbbaa`, for the names this platform has a key for and the SDK has a color for
   * (the SDK's defaults count when it reports them). An Android-only name is never present on iOS. Resolves `{}` on a platform without a native SDK (one diagnostic).
   * Rejects `bugsee.getAppearance.failed` when the SDK cannot be read or native answers something unreadable.
   */
  getAppearance(): Promise<ReportColors>;
}

export interface AppearanceDeps {
  readonly bridge: () => BugseeWrapperBridge;
  /** False on a platform without a native SDK: calls validate, then do nothing and say so once. */
  readonly supported: boolean;
  readonly platform: string;
  readonly sink?: DiagnosticSink;
}

const NAMES: ReadonlySet<string> = new Set(REPORT_COLOR_NAMES);
const HEX = /^#?([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const WIRE = /^#[0-9a-f]{8}$/;

/** `#rrggbbaa`, lowercase, for any accepted hex form; undefined for anything else. */
export function normalizeColor(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const match = HEX.exec(input);
  const body = match?.[1];
  if (body === undefined) return undefined;
  const full = body.length <= 4 ? [...body].map((c) => c + c).join('') : body;
  return `#${(full.length === 6 ? `${full}ff` : full).toLowerCase()}`;
}

export function createAppearanceApi(deps: AppearanceDeps): AppearanceApi {
  let warned = false;
  const say = (line: string): void => {
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  const unsupported = (): void => {
    if (!warned) say(`appearance unsupported on ${deps.platform}`);
    warned = true;
  };
  const fail = (op: string, caught: unknown): BugseeError => {
    const code = codeOf(caught, op);
    say(`${op} ${code}`);
    return new BugseeError(code);
  };
  const broken = (op: string): BugseeError => fail(op, undefined);

  return {
    async setAppearance(colors) {
      const op = 'setAppearance';
      const wire: Record<string, string> = {};
      try {
        // One snapshot read under try: a throwing getter or Proxy trap becomes a code, never the thrown error.
        if (colors === null || typeof colors !== 'object' || Array.isArray(colors)) throw new Error('not an object');
        for (const [name, color] of Object.entries(colors)) {
          const normal = NAMES.has(name) ? normalizeColor(color) : undefined;
          if (normal === undefined) throw new Error('not a report color');
          wire[name] = normal;
        }
      } catch {
        throw new BugseeError('bugsee.setAppearance.invalid');
      }
      if (!deps.supported) return unsupported();
      if (Object.keys(wire).length === 0) return;
      let answer: { json?: unknown } | undefined;
      try {
        answer = await deps.bridge().setAppearance({ json: JSON.stringify(wire) });
      } catch (caught) {
        throw fail(op, caught);
      }
      // The names native skipped (no key on this platform): only names this package knows are repeated.
      let skipped: string[] = [];
      try {
        const parsed: unknown = typeof answer?.json === 'string' ? JSON.parse(answer.json) : [];
        if (Array.isArray(parsed)) skipped = parsed.filter((n): n is string => typeof n === 'string' && NAMES.has(n));
      } catch {
        // an unreadable list: nothing to report
      }
      if (skipped.length > 0) say(`setAppearance skipped on ${deps.platform}: ${skipped.join(', ')}`);
    },
    async getAppearance() {
      const op = 'getAppearance';
      if (!deps.supported) {
        unsupported();
        return {};
      }
      let text: unknown;
      try {
        text = (await deps.bridge().getAppearance({})).json;
      } catch (caught) {
        throw fail(op, caught);
      }
      let parsed: unknown;
      try {
        parsed = typeof text === 'string' ? JSON.parse(text) : undefined;
      } catch {
        parsed = undefined;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw broken(op);
      const out: Record<string, string> = {};
      for (const [name, color] of Object.entries(parsed)) {
        if (NAMES.has(name) && typeof color === 'string' && WIRE.test(color)) out[name] = color;
      }
      return out;
    },
  };
}
