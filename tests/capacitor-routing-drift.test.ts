// Drift test for the CapacitorHttp routing rules the network capture mirrors (contract A53): the REAL bridge script of each supported Capacitor
// version runs in a `vm` context with fake WebView primitives, and for a matrix of requests the question "does Capacitor hand this to its
// native HTTP layer?" is answered by what the script does (a CapacitorHttp call, or a request to its interceptor URL). `routedNatively` must agree.
//
// Scripts: Capacitor 8 from the Playground's installed `@capacitor/android` and `@capacitor/ios` (the workspace suite installs it); Capacitor 6.2.4 (the
// floor) from `CAP_BRIDGE_6_ANDROID` and `CAP_BRIDGE_6_IOS` (CI fetches the packages; without them the 6 rows are skipped locally and fail in CI).
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { isRelativeOrProxyUrl, routedNatively } from '../packages/plugin/src/network-capture';
import type { FetchShape } from '../packages/plugin/src/network-capture';

// The matrix tests boot a real bridge script in a `vm` context for every row and take well over vitest's 5 s default when the machine is busy (several test
// workers, native builds), although each passes alone in seconds: give the whole file a generous timeout so load cannot make it flaky.
vi.setConfig({ testTimeout: 120_000 });

const playground = resolve(__dirname, '../examples/playground/node_modules/@capacitor');
interface Script {
  readonly label: string;
  readonly platform: 'android' | 'ios';
  readonly path: string | undefined;
  readonly urlBranch: boolean;
  /** iOS 6 asks native through `prompt` (a synchronous call); 7 and later read `CapacitorNativeConfig`. */
  readonly prompt: boolean;
}
const SCRIPTS: Script[] = [
  { label: 'Capacitor 6.2.4 Android', platform: 'android', path: process.env['CAP_BRIDGE_6_ANDROID'], urlBranch: false, prompt: false },
  { label: 'Capacitor 6.2.4 iOS', platform: 'ios', path: process.env['CAP_BRIDGE_6_IOS'], urlBranch: false, prompt: true },
  { label: 'Capacitor 8 Android', platform: 'android', path: resolve(playground, 'android/capacitor/src/main/assets/native-bridge.js'), urlBranch: true, prompt: false },
  { label: 'Capacitor 8 iOS', platform: 'ios', path: resolve(playground, 'ios/Capacitor/Capacitor/assets/native-bridge.js'), urlBranch: true, prompt: false },
];

const PAGE = 'http://localhost/index.html';

interface Harness {
  readonly sandbox: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  readonly web: Array<{ kind: string; url: string; method?: string }>;
  readonly native: unknown[];
  readonly server: string;
  readonly WebXhr: new () => unknown;
}

function boot(script: Script, enabled: boolean): Harness {
  const source = readFileSync(script.path!, 'utf8');
  const server = script.platform === 'android' ? 'http://localhost' : 'capacitor://localhost';
  const web: Harness['web'] = [];
  const native: unknown[] = [];
  const urlOf = (r: unknown): string => (typeof r === 'string' ? r : r instanceof URL ? r.href : String((r as { url?: unknown }).url));
  class WebXhr {
    status = 0;
    private opened = false;
    open(method: string, url: string): void {
      web.push({ kind: 'xhr-open', url: String(url), method });
      this.opened = true;
    }
    send(): void {
      // A real XMLHttpRequest throws when `send` runs on a request that was never opened: nothing is performed.
      if (!this.opened) throw new Error('InvalidStateError');
      web.push({ kind: 'xhr-send', url: '' });
    }
    setRequestHeader(): void {}
    abort(): void {}
    getAllResponseHeaders(): string {
      return '';
    }
    getResponseHeader(): null {
      return null;
    }
    dispatchEvent(): boolean {
      return true;
    }
    addEventListener(): void {}
  }
  class SandboxRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, PAGE).href : input, init);
    }
  }
  const quiet = (): void => undefined;
  const sandbox: Record<string, any> = { // eslint-disable-line @typescript-eslint/no-explicit-any
    console: { time: quiet, timeEnd: quiet, log: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet, trace: quiet },
    setTimeout,
    clearTimeout,
    Promise,
    Object,
    JSON,
    Math,
    Date,
    Map,
    Set,
    Error,
    Symbol,
    URL,
    URLSearchParams,
    Headers,
    Response,
    FormData,
    Blob,
    File,
    ReadableStream,
    ArrayBuffer,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    Event,
    Document: class {},
    HTMLDocument: class {},
    ProgressEvent: undefined,
    Request: SandboxRequest,
    WEBVIEW_SERVER_URL: server,
    document: { cookie: '' },
    fetch: async (resource: unknown, init?: unknown) => {
      web.push({ kind: 'fetch', url: urlOf(resource), method: String((init as { method?: unknown } | undefined)?.method ?? (resource as { method?: unknown })?.method ?? 'GET') });
      return new Response('');
    },
    XMLHttpRequest: WebXhr,
  };
  if (script.platform === 'android') {
    sandbox['androidBridge'] = { postMessage() {} };
    sandbox['CapacitorHttpAndroidInterface'] = { isEnabled: () => enabled };
  } else {
    sandbox['webkit'] = { messageHandlers: { bridge: { postMessage() {} } } };
    if (script.prompt) sandbox['prompt'] = (payload: string) => (JSON.parse(payload).type === 'CapacitorHttp' ? String(enabled) : 'false');
    else sandbox['CapacitorNativeConfig'] = { httpEnabled: enabled, cookiesEnabled: false };
  }
  sandbox['window'] = sandbox;
  sandbox['self'] = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  // What the HTTP layer does natively: record the call and answer.
  sandbox['Capacitor'].nativePromise = async (plugin: string, method: string, options: { url: string }) => {
    native.push({ plugin, method, url: options.url });
    return { status: 200, headers: {}, data: '', url: options.url };
  };
  return { sandbox, web, native, server, WebXhr };
}

const METHODS = ['GET', 'get', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE', 'PATCH'];
const URLS = [
  'https://api.example.com/x',
  'http://api.example.com/x?y=1',
  '/relative',
  'relative/path',
  '//cdn.example.com/x',
  'HTTPS://api.example.com/x',
  'http://localhost/page',
  'capacitor://localhost/asset',
  'http://localhost/_capacitor_http_interceptor_?u=https%3A%2F%2Fa.example%2Fx',
  'capacitor://localhost/_capacitor_http_interceptor_?u=https%3A%2F%2Fa.example%2Fx',
  '/_capacitor_http_interceptor_?u=https%3A%2F%2Fa.example%2Fx',
  'https://x.example/?q=/_capacitor_http_interceptor_',
  'data:text/plain,hi',
  'file:///etc/hosts',
  'ftp://files.example/x',
];

const tick = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
};

describe.each(SCRIPTS)('routing rules against the bridge script of $label', (script) => {
  const present = script.path !== undefined && existsSync(script.path);
  const need = (): boolean => {
    if (present) return true;
    if (process.env['CI']) throw new Error(`the bridge script of ${script.label} is missing (${String(script.path)})`);
    return false;
  };
  const verdict = (h: Harness): 'native' | 'web' | 'none' => {
    const interceptor = `${h.server}/_capacitor_http_interceptor_`;
    if (h.native.length > 0) return 'native';
    // A relative URL the WebView was given resolves against the page.
    if (h.web.some((c) => c.kind !== 'xhr-send' && new URL(c.url, PAGE).href.startsWith(interceptor))) return 'native';
    return h.web.length > 0 ? 'web' : 'none';
  };

  it('the script exists, and its fetch has (or lacks) the URL branch the predicate follows', () => {
    if (!need()) return;
    const h = boot(script, true);
    expect(/instanceof\s+URL/.test(String(h.sandbox['fetch']))).toBe(script.urlBranch);
  });

  it('CapacitorHttp is enabled exactly when the mirrored check says so (both globals are replaced only then)', () => {
    if (!need()) return;
    for (const enabled of [true, false]) {
      const h = boot(script, enabled);
      const original = h.sandbox['CapacitorWebFetch'];
      expect(typeof original, 'Capacitor keeps the WebView fetch').toBe('function');
      expect(h.sandbox['fetch'] !== original, `fetch replaced when enabled=${enabled}`).toBe(enabled);
      expect(h.sandbox['XMLHttpRequest'] !== h.sandbox['CapacitorWebXMLHttpRequest'].fullObject, `XMLHttpRequest replaced when enabled=${enabled}`).toBe(enabled);
      expect(h.sandbox['CapacitorWebXMLHttpRequest'].fullObject).toBe(h.WebXhr);
    }
  });

  it('isRelativeOrProxyUrl agrees with the script on every URL', () => {
    if (!need()) return;
    // The script's own helper is private; its effect is visible through an XHR GET: unchanged (a web `open` with the raw URL) or proxied.
    const h = boot(script, true);
    for (const url of URLS) {
      h.web.length = 0;
      h.native.length = 0;
      const x = new (h.sandbox['XMLHttpRequest'] as new () => { open(m: string, u: string): void })();
      x.open('GET', url);
      const proxied = h.web.some((c) => c.kind === 'xhr-open' && c.url !== url);
      expect(proxied, url).toBe(!isRelativeOrProxyUrl(url));
    }
  });

  it('fetch: routedNatively agrees with where the script sends every method, URL and argument shape', async () => {
    if (!need()) return;
    const mismatches: string[] = [];
    const seen = { native: 0, web: 0 };
    for (const shape of ['string', 'url', 'request'] as FetchShape[]) {
      for (const method of METHODS) {
        for (const raw of URLS) {
          const h = boot(script, true);
          const resolved = (() => {
            try {
              return new URL(raw, PAGE).href;
            } catch {
              return undefined;
            }
          })();
          if (resolved === undefined) continue;
          let resource: unknown;
          try {
            resource = shape === 'string' ? raw : shape === 'url' ? new URL(resolved) : new (h.sandbox['Request'] as new (u: string, i?: unknown) => unknown)(raw);
          } catch {
            continue;
          }
          try {
            await h.sandbox['fetch'](resource, { method });
          } catch {
            // a rejection is part of what the script does (an unsupported scheme): the verdict is still taken from its calls
          }
          await tick();
          const truth = verdict(h);
          if (truth === 'none') continue;
          seen[truth] += 1;
          const rawForPredicate = shape === 'request' ? resolved : shape === 'url' ? (resource as URL).href : raw;
          const predicted = routedNatively('fetch', method, rawForPredicate, resolved, { serverUrl: h.server, shape, urlBranch: script.urlBranch }) ? 'native' : 'web';
          if (predicted !== truth) mismatches.push(`${shape} ${method} ${raw}: script ${truth}, predicate ${predicted}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
    // the matrix really exercised both outcomes (a script that did nothing would pass vacuously)
    expect(seen.native).toBeGreaterThan(40);
    expect(seen.web).toBeGreaterThan(40);
  });

  it('XMLHttpRequest: routedNatively agrees with where the script sends every method and URL', async () => {
    if (!need()) return;
    const mismatches: string[] = [];
    const seen = { native: 0, web: 0 };
    for (const method of [...METHODS, 'TRACE', '']) {
      for (const raw of URLS) {
        const h = boot(script, true);
        const x = new (h.sandbox['XMLHttpRequest'] as new () => { open(m: string, u: string): void; send(): void })();
        try {
          x.open(method, raw);
          x.send();
        } catch {
          // Capacitor's open or send can throw (a method it cannot upper-case does not exist here; a send on a request it never opened does)
        }
        await tick();
        const truth = verdict(h);
        if (truth === 'none') continue;
        seen[truth] += 1;
        const resolved = (() => {
          try {
            return new URL(raw, PAGE).href;
          } catch {
            return raw;
          }
        })();
        const predicted = routedNatively('xhr', method, raw, resolved, { serverUrl: h.server }) ? 'native' : 'web';
        if (predicted !== truth) mismatches.push(`${method || '(empty)'} ${raw}: script ${truth}, predicate ${predicted}`);
      }
    }
    expect(mismatches).toEqual([]);
    expect(seen.native).toBeGreaterThan(20);
    expect(seen.web).toBeGreaterThan(20);
  });
});
