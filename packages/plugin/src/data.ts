// Customer data calls: user identity, attributes, events, traces (contract A29). Values are validated here and cross as JSON text of
// scalars; native validates again and answers a code only.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
import { toJsonText } from './privacy/index.js';

export type Scalar = string | number | boolean;
export type EventParams = Readonly<Record<string, Scalar>>;

export interface DataApi {
  setUserIdentifier(identifier: string): Promise<void>;
  getUserIdentifier(): Promise<string | null>;
  clearUserIdentifier(): Promise<void>;
  /** Rejects `bugsee.setAttribute.failed` when the SDK silently dropped the value (over its size limits); the previous value stays (contract A45). Platforms differ in what they drop: Android also drops a number at or above about 3.4e38, which iOS keeps. A number is handed to the SDK at full precision, but on Android the SDK's report (and `getAllAttributes`) hold a fraction, or a whole number beyond the 64-bit range such as `1e20`, at 32-bit float precision (integers up to 2^53-1 were observed exact; larger ones were not checked) (`getAttribute` still returns the exact value in the same session); pass a value that needs every digit as a string (contract A45, #159). */
  setAttribute(name: string, value: Scalar): Promise<void>;
  getAttribute(name: string): Promise<Scalar | null>;
  getAllAttributes(): Promise<Record<string, Scalar>>;
  clearAttribute(name: string): Promise<void>;
  clearAllAttributes(): Promise<void>;
  /** A named event with optional flat parameters (string, finite number or boolean values). */
  event(name: string, params?: EventParams): Promise<void>;
  /** A named value series (string, finite number or boolean). */
  trace(name: string, value: Scalar): Promise<void>;
}

export interface DataDeps {
  readonly bridge: () => BugseeWrapperBridge;
  /** False on a platform without a native SDK: calls validate, then do nothing. */
  readonly supported: boolean;
  readonly sink?: DiagnosticSink;
}

const isName = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isScalar = (v: unknown): v is Scalar => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
const invalid = (op: string): BugseeError => new BugseeError(`bugsee.${op}.invalid`);

/** Parses native's JSON text into one scalar, or undefined for anything else. */
function parseScalar(text: unknown): Scalar | undefined {
  if (typeof text !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isScalar(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function parseScalarMap(text: unknown): Record<string, Scalar> {
  const out: Record<string, Scalar> = {};
  if (typeof text !== 'string') return out;
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return out;
    for (const [k, v] of Object.entries(value)) if (isScalar(v)) out[k] = v;
  } catch {
    // unreadable answer: empty
  }
  return out;
}

export function createDataApi(deps: DataDeps): DataApi {
  const run = async <T>(op: string, call: (bridge: BugseeWrapperBridge) => Promise<T>): Promise<T> => {
    try {
      return await call(deps.bridge());
    } catch (caught) {
      const code = codeOf(caught, op);
      try {
        deps.sink?.(`bugsee: ${op} ${code}`);
      } catch {
        // a broken sink must not break the caller
      }
      throw new BugseeError(code);
    }
  };
  const act = async (op: string, call: (bridge: BugseeWrapperBridge) => Promise<unknown>): Promise<void> => {
    if (deps.supported) await run(op, call);
  };

  return {
    async setUserIdentifier(identifier) {
      if (!isName(identifier)) throw invalid('setUserIdentifier');
      await act('setUserIdentifier', (b) => b.setUserIdentifier({ identifier }));
    },
    async getUserIdentifier() {
      if (!deps.supported) return null;
      const answer = await run('getUserIdentifier', (b) => b.getUserIdentifier({}));
      return typeof answer?.identifier === 'string' ? answer.identifier : null;
    },
    async clearUserIdentifier() {
      await act('clearUserIdentifier', (b) => b.clearUserIdentifier({}));
    },
    async setAttribute(name, value) {
      if (!isName(name) || !isScalar(value)) throw invalid('setAttribute');
      await act('setAttribute', (b) => b.setAttribute({ name, json: toJsonText(value) }));
    },
    async getAttribute(name) {
      if (!isName(name)) throw invalid('getAttribute');
      if (!deps.supported) return null;
      const answer = await run('getAttribute', (b) => b.getAttribute({ name }));
      return parseScalar(answer?.json) ?? null;
    },
    async getAllAttributes() {
      if (!deps.supported) return {};
      const answer = await run('getAllAttributes', (b) => b.getAllAttributes({}));
      return parseScalarMap(answer?.json);
    },
    async clearAttribute(name) {
      if (!isName(name)) throw invalid('clearAttribute');
      await act('clearAttribute', (b) => b.clearAttribute({ name }));
    },
    async clearAllAttributes() {
      await act('clearAllAttributes', (b) => b.clearAllAttributes({}));
    },
    async event(name, params) {
      let paramsJson: string | null = null;
      if (params !== undefined) {
        if (params === null || typeof params !== 'object' || Array.isArray(params)) throw invalid('event');
        // One snapshot read under try: a throwing getter or Proxy trap becomes a code, never the thrown error.
        let snapshot: Record<string, unknown>;
        try {
          snapshot = Object.fromEntries(Object.entries(params));
          if (!Object.values(snapshot).every(isScalar)) throw invalid('event');
          paramsJson = toJsonText(snapshot);
        } catch {
          throw invalid('event');
        }
      }
      if (!isName(name)) throw invalid('event');
      await act('event', (b) => b.event({ name, paramsJson }));
    },
    async trace(name, value) {
      if (!isName(name) || !isScalar(value)) throw invalid('trace');
      await act('trace', (b) => b.trace({ name, json: toJsonText(value) }));
    },
  };
}
