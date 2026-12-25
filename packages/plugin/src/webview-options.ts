// The per-source WebView launch keys (contract A53): `capture.webview.{network,websocket,logs,breadcrumbs,view-hierarchy,errors}`, boolean, default
// true. Effective capture of a source is the global option AND its WebView key, so a WebView key can only narrow capture.
//
// The keys are wrapper-only until the vendored option manifests carry them: the facade reads them from the options the app passes (typed name or raw
// key), checks them, and removes them BEFORE the typed-option expansion and the option gate, so the gate (which refuses an unregistered key) never
// sees them and nothing is forwarded to the SDK. The wrapper honours `network`, `websocket`, `logs`, `breadcrumbs` and `errors`; `view-hierarchy`
// is accepted and has no effect (the wrapper captures no DOM; a launch is never refused for it).
import { OptionValueError } from './privacy/index.js';

export type WebviewSource = 'network' | 'websocket' | 'logs' | 'breadcrumbs' | 'viewHierarchy' | 'errors';
export type WebviewKeys = Readonly<Partial<Record<WebviewSource, boolean>>>;

/** `[source, typed name, raw key]`. */
const TABLE: ReadonlyArray<readonly [WebviewSource, string, string]> = [
  ['network', 'captureWebviewNetwork', 'com.bugsee.option.capture.webview.network'],
  ['websocket', 'captureWebviewWebsocket', 'com.bugsee.option.capture.webview.websocket'],
  ['logs', 'captureWebviewLogs', 'com.bugsee.option.capture.webview.logs'],
  ['breadcrumbs', 'captureWebviewBreadcrumbs', 'com.bugsee.option.capture.webview.breadcrumbs'],
  ['viewHierarchy', 'captureWebviewViewHierarchy', 'com.bugsee.option.capture.webview.view-hierarchy'],
  ['errors', 'captureWebviewErrors', 'com.bugsee.option.capture.webview.errors'],
];

const NAMES: ReadonlySet<string> = new Set(TABLE.flatMap(([, typed, raw]) => [typed, raw]));

/**
 * Separates the WebView keys from `options`. Returns `options` itself when it holds none. A value that is not a boolean, a raw key set to
 * `undefined`, a typed name and its raw key with different values, or a getter that throws is an `OptionValueError` naming the key (never the value).
 */
export function splitWebviewOptions(options: unknown): { readonly rest: unknown; readonly webview: WebviewKeys } {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) return { rest: options, webview: {} };
  let keys: string[];
  try {
    keys = Object.keys(options);
  } catch {
    return { rest: options, webview: {} }; // a Proxy trap threw: the option expansion reports it
  }
  if (!keys.some((k) => NAMES.has(k))) return { rest: options, webview: {} };
  const source = options as Record<string, unknown>;
  const webview: Partial<Record<WebviewSource, boolean>> = {};
  const rest: Record<string, unknown> = {};
  for (const key of keys) {
    let value: unknown;
    try {
      value = source[key];
    } catch {
      throw new OptionValueError(key);
    }
    const entry = TABLE.find(([, typed, raw]) => typed === key || raw === key);
    if (!entry) {
      Object.defineProperty(rest, key, { value, enumerable: true, writable: true, configurable: true }); // `__proto__` stays an own key, as the validation expects
      continue;
    }
    const [name, typed, raw] = entry;
    if (value === undefined && key === typed) continue; // a typed value of undefined means not set
    if (typeof value !== 'boolean') throw new OptionValueError(raw);
    if (name in webview && webview[name] !== value) throw new OptionValueError(raw); // typed and raw with different values
    webview[name] = value;
  }
  return { rest, webview };
}

/** The effective value of a WebView key: true unless it is false. */
export const webviewOn = (keys: WebviewKeys, source: WebviewSource): boolean => keys[source] !== false;
