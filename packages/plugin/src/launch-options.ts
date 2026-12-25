// Reading the launch options (contract A42): the options in effect, and only those the app passed. Native answers JSON text; the same rules
// are applied again here so a stale or odd native build cannot show an internal key.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
import { reportedLaunchOptions } from './privacy/index.js';
import type { Platform } from './privacy/index.js';

/** A read-only snapshot of launch options as the SDK reports them (deep-frozen at runtime; nested values are `unknown`). Keys are as the SDK reports them (normally `com.bugsee.option.*`). */
export type LaunchOptionsSnapshot = Readonly<Record<string, unknown>>;

export interface LaunchOptionsApi {
  /**
   * The options the SDK is running with: its defaults with the options of the last `launch()` or `relaunch()` merged over them, as a
   * read-only snapshot (changing it changes nothing). Resolves `null` until a native launch has succeeded and once a native stop has
   * succeeded (one diagnostic per call), and on a platform without a native SDK (one diagnostic per call).
   *
   * Keys are each platform's own option names, so they are not the same on Android and iOS, and the SDK's defaults differ. Values are
   * strings, booleans, numbers, or nested objects and arrays: integer types are numbers, a 32-bit float reads as its shortest decimal, an
   * enum option reads as its constant NAME on both platforms (the name `launch` accepts; a value with no known name stays as the SDK
   * reported it). Internal options (any top-level key containing `$$`, such as the endpoint) and the iOS wrapper identification map are left out,
   * and so is a value with no JSON form. Because of that and the defaults it is not a copy to pass to `relaunch()`: pass the set you launched with.
   *
   * If the SDK stops on its own (no `stop()` call) the call still asks native: iOS answers, Android may reject. On Android a read made right after
   * `launch()` resolves may also reject `failed` if the SDK does not answer until it has started (not checked on a device).
   *
   * Rejects `bugsee.getLaunchOptions.failed` when the SDK cannot be read.
   */
  getLaunchOptions(): Promise<LaunchOptionsSnapshot | null>;
  /**
   * Only the options the app itself passed to the last `launch()` or `relaunch()`, without the SDK defaults that `getLaunchOptions()` merges
   * them over, so "the app asked for this" can be told from "this is the default". Never `null`: an empty object when nothing was passed
   * (also before the first launch, unless the SDK still holds a configuration from an earlier run, which it then returns) and on a platform
   * without a native SDK (one diagnostic per call). Per the iOS SDK it keeps describing the last applied configuration after `stop()` and is replaced,
   * not merged, by the next launch; it holds only values the SDK accepted. Android is not checked before a device run for any of this,
   * including the empty answer before the first launch (the call rejects `bugsee.getHostLaunchOptions.failed` if the SDK throws there).
   * Keys, value forms and left-out keys are as in `getLaunchOptions()`; options the wrapper adds itself are not listed.
   */
  getHostLaunchOptions(): Promise<LaunchOptionsSnapshot>;
}

export interface LaunchOptionsDeps {
  readonly bridge: () => BugseeWrapperBridge;
  readonly platform: string;
  /** False on a platform without a native SDK. */
  readonly supported: boolean;
  /** True from a successful native launch until a native stop succeeds. */
  readonly active: () => boolean;
  readonly sink?: DiagnosticSink;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function createLaunchOptionsApi(deps: LaunchOptionsDeps): LaunchOptionsApi {
  const say = (line: string): void => {
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  const read = async (op: 'getLaunchOptions' | 'getHostLaunchOptions'): Promise<LaunchOptionsSnapshot> => {
    let text: unknown;
    try {
      text = (await deps.bridge()[op]({})).json;
    } catch (caught) {
      const code = codeOf(caught, op);
      say(`${op} ${code}`);
      throw new BugseeError(code);
    }
    let parsed: unknown;
    try {
      parsed = typeof text === 'string' ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      say(`${op} bugsee.${op}.failed`);
      throw new BugseeError(`bugsee.${op}.failed`);
    }
    return deepFreeze(reportedLaunchOptions(deps.platform as Platform, parsed as Record<string, unknown>));
  };
  return {
    async getLaunchOptions() {
      if (!deps.supported) {
        say(`getLaunchOptions unsupported on ${deps.platform}`);
        return null;
      }
      if (!deps.active()) {
        say('getLaunchOptions skipped: not launched');
        return null;
      }
      return read('getLaunchOptions');
    },
    async getHostLaunchOptions() {
      if (!deps.supported) {
        say(`getHostLaunchOptions unsupported on ${deps.platform}`);
        return deepFreeze({});
      }
      return read('getHostLaunchOptions');
    },
  };
}
