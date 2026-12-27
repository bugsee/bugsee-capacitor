// Wrapper identity. Native registers type + version at the earliest moment
// with a `context` that holds only the native-known `capacitor-native` fact; JS refines the full identity later through setWrapperInfo.
import type { BugseeWrapperBridge } from './bridge.js';
import type { DiagnosticSink, Safety } from './deps.js';
import { BugseeError, codeOf, diag } from './errors.js';

/**
 * The ONE TS copy of the wrapper type. Final (owner decision): it is what the backend processes. A root
 * test asserts native and TS agree, so keep this a single exported const with this exact name.
 */
export const WRAPPER_TYPE = 'capacitor';

/** Must equal packages/plugin/package.json `version` (core test guards it). */
export const WRAPPER_VERSION = '0.0.0';

/** The wrapper build; no build identifier exists yet, so it reads as an unknown fact. */
export const WRAPPER_BUILD = 'unknown';

export const UNKNOWN = 'unknown';

export interface IdentityFacts {
  /** Overrides WRAPPER_VERSION when a non-empty string. */
  version?: unknown;
  build?: unknown;
  /** Host facts (`capacitor-core`, the Capacitor version; see capacitor-version.ts). Non-string values are dropped, never stringified. */
  context?: unknown;
}

export interface WrapperIdentity {
  type: string;
  version: string;
  build: string;
  context: Record<string, string>;
}

function fact(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

/** Own enumerable string-valued entries of a plain object; anything else yields {}. */
export function cleanContext(context: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  if (context === null || typeof context !== 'object' || Array.isArray(context)) return out;
  let keys: string[];
  try {
    keys = Object.keys(context);
  } catch {
    return out;
  }
  for (const key of keys) {
    try {
      const value = (context as Record<string, unknown>)[key];
      if (typeof value === 'string') out[key] = value;
    } catch {
      // a throwing getter drops that entry
    }
  }
  return out;
}

export function buildIdentity(facts: IdentityFacts = {}): WrapperIdentity {
  return {
    type: WRAPPER_TYPE,
    version: fact(facts.version, fact(WRAPPER_VERSION, UNKNOWN)),
    build: fact(facts.build, fact(WRAPPER_BUILD, UNKNOWN)),
    context: cleanContext(facts.context),
  };
}

/** The `json` argument of setWrapperInfo. Lone surrogates are handled by the injected Safety. */
export function buildIdentityJson(facts: IdentityFacts, safety: Safety): string {
  return safety.toJsonText(buildIdentity(facts));
}

/**
 * Replace the native wrapper identity with the full one. Native builds a NEW wrapper object and
 * swaps its stored channel, so forwarders keep working. Calls are chained so two refinements
 * reach native in call order. Rejects with a BugseeError carrying a code only.
 */
export class IdentityRefiner {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly bridge: Pick<BugseeWrapperBridge, 'setWrapperInfo'>,
    private readonly safety: Safety,
    private readonly sink?: DiagnosticSink,
  ) {}

  refine(facts: IdentityFacts = {}): Promise<void> {
    const run = async (): Promise<void> => {
      let json: string;
      try {
        json = buildIdentityJson(facts, this.safety);
      } catch {
        diag(this.sink, 'setWrapperInfo', 'invalid');
        throw new BugseeError('bugsee.setWrapperInfo.invalid');
      }
      try {
        await this.bridge.setWrapperInfo({ json });
      } catch (caught) {
        const code = codeOf(caught, 'setWrapperInfo');
        diag(this.sink, 'setWrapperInfo', code);
        throw new BugseeError(code);
      }
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

const refiners = new WeakMap<object, IdentityRefiner>();

/**
 * Replace the native identity. Calls for the same bridge share ONE refiner (so they really are
 * chained in call order), regardless of how many times this function is called. The FIRST `safety`
 * and `sink` given for a bridge win; later ones are ignored (use IdentityRefiner for a different pair).
 */
export function refineIdentity(
  bridge: Pick<BugseeWrapperBridge, 'setWrapperInfo'>,
  safety: Safety,
  facts: IdentityFacts = {},
  sink?: DiagnosticSink,
): Promise<void> {
  let refiner = refiners.get(bridge);
  if (!refiner) {
    refiner = new IdentityRefiner(bridge, safety, sink);
    refiners.set(bridge, refiner);
  }
  return refiner.refine(facts);
}
