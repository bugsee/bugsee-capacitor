// WebView network capture (contract A53): the recorder on its own (fake fetch, XHR, WebSocket), then the facade (the AND rule, switches).
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BODY_READ_LIMIT_MS,
  NO_NETWORK_OPTIONS,
  createNetworkCapture,
  cutUtf8,
  interceptorTarget,
  isDeniedHeader,
  isInterceptorRequest,
  isOwnHost,
  isRelativeOrProxyUrl,
  isSensitiveQueryKey,
  parseNetworkCaptureOptions,
  redactParsedUrl,
  routedNatively,
  utf8Length,
} from '../packages/plugin/src/network-capture';
import type { NetworkCaptureConfig, NetworkHost, NetworkSink } from '../packages/plugin/src/network-capture';
import type { NetworkEventData, Outcome } from '../packages/plugin/src/core/index';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushMicrotasks(10);
  }
};

// ---- fakes --------------------------------------------------------------------------------------------------------------------

type AnyFn = (...args: unknown[]) => unknown;

function response(body: string | null, init: ResponseInit & { url?: string } = {}): Response {
  const { url, ...rest } = init;
  const res = new Response(body, rest);
  if (url !== undefined) Object.defineProperty(res, 'url', { value: url });
  return res;
}

type XhrPlan = { status?: number; headers?: string; text?: string; outcome?: 'load' | 'error' | 'timeout' | 'abort'; url?: string; sync?: boolean };
class FakeXhr {
  static plan: XhrPlan = {};
  /** Plans taken by successive `send` calls (any instance) before `plan` applies. */
  static queue: XhrPlan[] = [];
  static log: string[] = [];
  listeners = new Map<string, Array<() => void>>();
  status = 0;
  statusText = '';
  responseText = '';
  responseType = '';
  responseURL = '';
  response: unknown = '';
  private plan = FakeXhr.plan;
  private current: XhrPlan = this.plan;
  private opened = false;
  private inFlight = false;
  private sendId = 0;
  readyState = 0;
  private generation = 0;
  open(method: string, url: string): void {
    if (method === 'CONNECT') throw new Error('SecurityError'); // a real `open` checks its arguments before it ends the request in flight
    FakeXhr.log.push(`open ${method} ${url}`);
    this.opened = true;
    this.generation += 1;
    this.readyState = 1;
  }
  setRequestHeader(name: string, value: string): void {
    FakeXhr.log.push(`header ${name}: ${value}`);
  }
  send(body?: unknown): void {
    if (!this.opened) throw new Error('InvalidStateError');
    FakeXhr.log.push(`send ${String(body)}`);
    this.current = FakeXhr.queue.shift() ?? this.plan;
    this.inFlight = true;
    const id = (this.sendId += 1);
    if (this.current.sync) this.finish(id);
    else queueMicrotask(() => this.finish(id));
  }
  abort(): void {
    const was = this.inFlight;
    this.inFlight = false;
    this.status = 0;
    this.readyState = 0;
    if (was) {
      this.dispatch('abort');
      this.dispatch('loadend');
    }
  }
  getAllResponseHeaders(): string {
    return this.current.headers ?? '';
  }
  getResponseHeader(): string | null {
    return null;
  }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  dispatch(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  private finish(id: number): void {
    if (id !== this.sendId || !this.inFlight) return; // aborted, or superseded by a later send
    this.inFlight = false;
    const generation = this.generation;
    const plan = this.current;
    const outcome = plan.outcome ?? 'load';
    if (outcome === 'load') {
      this.status = plan.status ?? 200;
      this.statusText = 'OK';
      this.responseText = plan.text ?? '';
      this.responseURL = plan.url ?? '';
    }
    this.readyState = 4;
    this.dispatch('readystatechange');
    // reopened from `onreadystatechange`: a success fires no `load` and no `loadend`; a failure still fires its own event
    if (generation !== this.generation && outcome === 'load') return;
    this.dispatch(outcome);
    this.dispatch('loadend');
  }
}

/** Capacitor's replacement: a plain function that reassigns the shared prototype's methods on EVERY construction and returns the instance. */
function capacitorXhr(Base: typeof FakeXhr): AnyFn & { fullObject: unknown } {
  const original = { open: Base.prototype.open, send: Base.prototype.send, setRequestHeader: Base.prototype.setRequestHeader };
  const replacement = function (): FakeXhr {
    const xhr = new Base();
    Base.prototype.open = function (this: FakeXhr, ...a: [string, string]) {
      return original.open.apply(this, a);
    };
    Base.prototype.send = function (this: FakeXhr, ...a: [unknown]) {
      return original.send.apply(this, a);
    };
    Base.prototype.setRequestHeader = function (this: FakeXhr, ...a: [string, string]) {
      return original.setRequestHeader.apply(this, a);
    };
    return xhr;
  } as unknown as AnyFn & { fullObject: unknown };
  replacement.fullObject = Base;
  return replacement;
}

class FakeSocket {
  static throwOn = 'bad://url';
  listeners = new Map<string, Array<(e: unknown) => void>>();
  sent: unknown[] = [];
  constructor(public url: string) {
    if (url === FakeSocket.throwOn) throw new SyntaxError('bad url');
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  fire(type: string, event: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}

interface Host extends NetworkHost {
  pagehide: Array<(e: unknown) => void>;
}

function makeHost(over: Partial<NetworkHost> = {}): Host {
  const pagehide: Array<(e: unknown) => void> = [];
  return {
    fetch: vi.fn(async () => response('{}', { status: 200, headers: { 'content-type': 'application/json' } })),
    XMLHttpRequest: FakeXhr,
    WebSocket: FakeSocket,
    location: { href: 'http://localhost/index.html', origin: 'http://localhost' },
    pagehide,
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (type === 'pagehide') pagehide.push(fn);
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      if (type === 'pagehide') pagehide.splice(pagehide.indexOf(fn), 1);
    },
    ...over,
  };
}

function config(over: Partial<NetworkCaptureConfig> = {}): NetworkCaptureConfig {
  return { platform: 'android', http: true, websocket: true, options: NO_NETWORK_OPTIONS, bodySizeLimit: 20480, bodyWithoutType: false, ...over };
}

interface Rig {
  events: NetworkEventData[];
  sink: NetworkSink;
  outcome: (e: NetworkEventData) => Promise<Outcome> | Outcome | undefined;
}
function makeSink(): Rig {
  const rig: Rig = {
    events: [],
    outcome: () => 'submitted',
    sink: {
      admitRequest: () => true,
      admitSocket: () => true,
      send: (event) => {
        const result = rig.outcome(event);
        if (result === undefined) return undefined;
        return Promise.resolve(result).then((o) => {
          if (o === 'submitted' || o === 'queued') rig.events.push(event);
          return o;
        });
      },
    },
  };
  return rig;
}

function install(host: NetworkHost, over: Partial<NetworkCaptureConfig> = {}, rig: Rig = makeSink()) {
  const capture = createNetworkCapture(() => host);
  const restore = capture.install(config(over), rig.sink);
  return { capture, restore, rig, events: rig.events };
}

afterEach(() => {
  vi.useRealTimers();
  FakeXhr.plan = {};
  FakeXhr.queue = [];
  FakeXhr.log = [];
});

// ---- pure helpers ---------------------------------------------------------------------------------------------------------------

describe('URL redaction', () => {
  const r = (u: string): string => redactParsedUrl(new URL(u));
  it('removes credentials and the fragment and keeps the path as it is', () => {
    expect(r('https://user:pw@api.example.com:8443/reset/abc123?x=1#frag')).toBe('https://api.example.com:8443/reset/abc123?x=1');
  });
  it('replaces the value of sensitive query keys only', () => {
    expect(r('https://a.example/p?token=1&name=bob&API_KEY=2&session_id=3&sig=4&state=5&q=%3Cx%3E')).toBe(
      'https://a.example/p?token=<redacted>&name=bob&API_KEY=<redacted>&session_id=<redacted>&sig=<redacted>&state=<redacted>&q=%3Cx%3E',
    );
  });
  it('the key rules: exact names, containing and ending', () => {
    for (const k of ['pass', 'pin', 'sid', 'sig', 'auth', 'authorization', 'key', 'code', 'jwt', 'otp', 'bearer', 'state', 'access_token', 'clientSecret', 'Password', 'passwd', 'apikey', 'api-key', 'x_api_key', 'signature', 'credentials', 'user_key', 'user-key', 'sms_code', 'login_otp', 'sessionid', 'passcode', 'credit_card', 'cardNumber', 'CVV', 'ssn', 'private_key', 'PHPSESSID']) {
      expect(isSensitiveQueryKey(k), k).toBe(true);
    }
    for (const k of ['name', 'q', 'page', 'keyword', 'codec', 'passage', 'pinned', 'monkey']) expect(isSensitiveQueryKey(k), k).toBe(false);
    expect(isSensitiveQueryKey('%74oken')).toBe(true); // percent-encoded key
  });
  it('keeps a query key that has no value, and drops an empty query mark', () => {
    expect(r('https://a.example/p?flag&token')).toBe('https://a.example/p?flag&token');
    expect(r('https://a.example/p?')).toBe('https://a.example/p');
  });
  it('own hosts: bugsee.com and its subdomains', () => {
    expect(isOwnHost('bugsee.com')).toBe(true);
    expect(isOwnHost('API.Bugsee.com.')).toBe(true);
    expect(isOwnHost('notbugsee.com')).toBe(false);
    expect(isOwnHost('bugsee.com.evil.example')).toBe(false);
  });
});

describe('headers', () => {
  it('the deny pattern', () => {
    for (const n of ['Authorization', 'proxy-authorization', 'Cookie', 'set-cookie', 'forwarded', 'x-forwarded-for', 'x-real-ip', 'x-auth-token', 'x-secret', 'x-session-id', 'x-password', 'x-api-key', 'x-signature', 'x-csrf-token', 'x-xsrf-token', 'x-credential']) {
      expect(isDeniedHeader(n), n).toBe(true);
    }
    expect(isDeniedHeader('content-type')).toBe(false);
    expect(isDeniedHeader('x-request-id')).toBe(false);
  });
});

describe('byte helpers', () => {
  it('utf8Length and cutUtf8 count bytes and never split a character', () => {
    expect(utf8Length('aé€😀')).toBe(1 + 2 + 3 + 4);
    expect(utf8Length('\ud800')).toBe(3);
    expect(cutUtf8('aé€😀', 3)).toBe('aé');
    expect(cutUtf8('aé€😀', 5)).toBe('aé');
    expect(cutUtf8('aé€😀', 9)).toBe('aé€');
    expect(cutUtf8('aé€😀', 10)).toBe('aé€😀');
    expect(cutUtf8('abc', 10)).toBe('abc');
  });
});

describe('parseNetworkCaptureOptions', () => {
  it('accepts the three names and copies them; g and y flags are dropped', () => {
    const o = parseNetworkCaptureOptions({ denyUrls: ['https://a/', /x/gy], bodyUrls: ['https://b/'], headers: ['X-Request-Id'] })!;
    expect(o.denyUrls).toHaveLength(2);
    const re = o.denyUrls[1] as RegExp;
    expect(re.flags).toBe('');
    expect(re.test('x')).toBe(true);
    expect(re.test('x')).toBe(true); // no lastIndex state
    expect([...o.headers]).toEqual(['x-request-id']);
    expect(parseNetworkCaptureOptions(undefined)).toBe(NO_NETWORK_OPTIONS);
    expect(parseNetworkCaptureOptions({})).toEqual({ denyUrls: [], bodyUrls: [], headers: new Set() });
  });
  it('refuses unknown keys, wrong types, null, arrays and throwing getters', () => {
    const bads: unknown[] = [null, [], 'x', 1, { webSockets: true }, { denyUrls: 'x' }, { denyUrls: [1] }, { bodyUrls: [{}] }, { headers: 'x' }, { headers: [1] }, { get denyUrls(): never { throw new Error('x'); } }];
    bads.forEach((bad, i) => expect(parseNetworkCaptureOptions(bad), `case ${i}`).toBeUndefined());
  });
});

describe('Capacitor routing predicates', () => {
  const server = 'http://localhost';
  const ctx = { serverUrl: server };
  const fetchNative = (method: string, raw: string, resolved = raw, extra: object = {}): boolean => routedNatively('fetch', method, raw, resolved, { ...ctx, ...extra });
  it('isRelativeOrProxyUrl mirrors Capacitor', () => {
    expect(isRelativeOrProxyUrl('')).toBe(true);
    expect(isRelativeOrProxyUrl('/x')).toBe(true);
    expect(isRelativeOrProxyUrl('//cdn/x')).toBe(true);
    expect(isRelativeOrProxyUrl('HTTPS://x')).toBe(true); // case-sensitive prefix test
    expect(isRelativeOrProxyUrl('https://x/y')).toBe(false);
    expect(isRelativeOrProxyUrl('https://x/?q=/_capacitor_http_interceptor_')).toBe(true);
  });
  it('fetch: the WebView performs a request to its own server; only a true interceptor request is native', () => {
    expect(fetchNative('GET', '/api', 'http://localhost/api')).toBe(false);
    expect(fetchNative('POST', '/api', 'http://localhost/api')).toBe(false);
    expect(fetchNative('GET', 'http://localhost/_capacitor_http_interceptor_?u=x')).toBe(true);
  });
  it('fetch: other hosts go native for every method but a GET-like string that Capacitor leaves unchanged', () => {
    expect(fetchNative('GET', 'https://api.example.com/x')).toBe(true);
    expect(fetchNative('head', 'https://api.example.com/x')).toBe(true);
    expect(fetchNative('POST', 'https://api.example.com/x')).toBe(true);
    expect(fetchNative('GET', 'data:text/plain,x')).toBe(false); // not http(s): unchanged, the WebView performs it
    expect(fetchNative('POST', 'data:text/plain,x')).toBe(true); // every other method goes native, whatever the scheme
    expect(fetchNative('GET', 'https://x/?u=/_capacitor_http_interceptor_')).toBe(false); // merely contains the path
  });
  it('fetch: a URL object is native on 6.2.4 (no URL branch) and follows the string rule on 8.x', () => {
    expect(fetchNative('GET', 'https://api.example.com/x', 'https://api.example.com/x', { shape: 'url', urlBranch: false })).toBe(true);
    expect(fetchNative('GET', 'data:text/plain,x', 'data:text/plain,x', { shape: 'url', urlBranch: false })).toBe(true);
    expect(fetchNative('GET', 'data:text/plain,x', 'data:text/plain,x', { shape: 'url', urlBranch: true })).toBe(false);
    expect(fetchNative('GET', 'https://api.example.com/x', 'https://api.example.com/x', { shape: 'other' })).toBe(true);
  });
  it('xhr: the raw string decides, only a true interceptor request is skipped among the relative ones', () => {
    const x = (method: string, raw: string, resolved: string): boolean => routedNatively('xhr', method, raw, resolved, ctx);
    expect(x('GET', '/api', 'http://localhost/api')).toBe(false);
    expect(x('POST', '/api', 'http://localhost/api')).toBe(false); // relative: Capacitor hands it to the WebView (its send then fails; recorded only after a send that returned)
    expect(x('GET', 'https://a.example/x', 'https://a.example/x')).toBe(true);
    expect(x('', 'https://a.example/x', 'https://a.example/x')).toBe(true);
    expect(x('PUT', 'https://a.example/x', 'https://a.example/x')).toBe(true);
    expect(x('GET', '/_capacitor_http_interceptor_?u=x', 'http://localhost/_capacitor_http_interceptor_?u=x')).toBe(true);
    expect(x('GET', 'HTTPS://a.example/x', 'https://a.example/x')).toBe(false);
  });
  it('iOS and Android agree: the GET interceptor path is native on both (an iPhone and an Android device recorded it natively)', () => {
    for (const platform of ['ios', 'android']) {
      expect(fetchNative('GET', 'https://api.example.com/x', 'https://api.example.com/x', { platform }), platform).toBe(true);
      expect(fetchNative('POST', 'https://api.example.com/x', 'https://api.example.com/x', { platform }), platform).toBe(true);
      expect(fetchNative('GET', '/relative', 'http://localhost/relative', { platform }), platform).toBe(false);
    }
  });
  it('interceptor helpers', () => {
    expect(isInterceptorRequest('http://localhost/_capacitor_http_interceptor_?u=x', 'http://localhost')).toBe(true);
    expect(isInterceptorRequest('http://other/_capacitor_http_interceptor_', 'http://localhost')).toBe(false);
    expect(isInterceptorRequest('http://localhost/x?_capacitor_http_interceptor_', 'http://localhost')).toBe(false);
    expect(interceptorTarget('http://localhost/_capacitor_http_interceptor_?u=https%3A%2F%2Fa.example%2Fx')).toBe('https://a.example/x');
    expect(interceptorTarget('http://localhost/_capacitor_http_interceptor_?u=file%3A%2F%2F%2Fx')).toBeUndefined();
  });
});

// ---- fetch ----------------------------------------------------------------------------------------------------------------------

describe('fetch wrapper', () => {
  it('records before and complete, returns the original response untouched, sends no timestamp', async () => {
    const host = makeHost();
    const originalFetch = host.fetch;
    const { events } = install(host);
    expect(host.fetch).not.toBe(originalFetch);
    const res = await (host.fetch as AnyFn)('https://api.example.com/items?token=abc&page=2#frag', { method: 'post', headers: { Accept: 'application/json', 'X-Other': '1', Authorization: 'Bearer secret' } });
    expect(res).toBeInstanceOf(Response);
    expect(await (res as Response).json()).toEqual({});
    await settle();
    expect(events).toHaveLength(2);
    const [before, complete] = events as [Record<string, unknown>, Record<string, unknown>];
    expect(before).toMatchObject({ stage: 'before', mechanism: 'webview-fetch', method: 'POST', url: 'https://api.example.com/items?token=<redacted>&page=2', headers: { accept: 'application/json' } });
    expect(before['timestamp']).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(complete).toMatchObject({ stage: 'complete', id: before['id'], responseCode: 200, headers: { 'content-type': 'application/json' } });
    expect(typeof (complete['timings'] as { duration: number }).duration).toBe('number');
    expect(complete['timestamp']).toBeUndefined();
    expect(complete['body']).toBeUndefined();
  });
  it('every event passes the channel schema (A2)', async () => {
    const { isNetworkEvent } = await import('../packages/plugin/src/core/index');
    const host = makeHost();
    const { events } = install(host);
    await (host.fetch as AnyFn)('https://api.example.com/x');
    await settle();
    for (const e of events) expect(isNetworkEvent(e), JSON.stringify(e)).toBe(true);
  });
  it('the application gets the original `this`, arguments and promise; a rejection is the same rejection and raises no unhandledrejection', async () => {
    const boom = new TypeError('Failed to fetch: secret page text');
    const seen: unknown[] = [];
    const orig = vi.fn(function (this: unknown, ...a: unknown[]) {
      seen.push(this, a);
      return Promise.reject(boom);
    });
    const host = makeHost({ fetch: orig });
    const { events } = install(host);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const ctx = { a: 1 };
      const p = (host.fetch as AnyFn).call(ctx, 'https://api.example.com/x', { cache: 'no-store' });
      await expect(p).rejects.toBe(boom); // the app handles it
      await settle();
      expect(seen[0]).toBe(ctx);
      expect(seen[1]).toEqual(['https://api.example.com/x', { cache: 'no-store' }]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(events.map((e) => e['stage'])).toEqual(['before', 'error']);
    expect(events[1]).toMatchObject({ errorShortMessage: 'TypeError', errorDescription: 'TypeError' });
    expect(JSON.stringify(events)).not.toContain('secret page text');
  });
  it('a rejection nobody handles is still an unhandledrejection (the page keeps its own error tracking)', async () => {
    const boom = new TypeError('x');
    const host = makeHost({ fetch: vi.fn(() => Promise.reject(boom)) });
    install(host);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      void (host.fetch as AnyFn)('https://api.example.com/x');
      await settle();
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([boom]);
  });
  it('an abort with a custom reason is an abort; the wrapper keeps the name, length and source text of the fetch', async () => {
    const controller = new AbortController();
    const host = makeHost({ fetch: vi.fn((_r: unknown, init?: { signal?: AbortSignal }) => new Promise((_ok, no) => init!.signal!.addEventListener('abort', () => no(init!.signal!.reason)))) });
    const original = host.fetch as AnyFn;
    const { events } = install(host);
    const p = (host.fetch as AnyFn)('https://api.example.com/x', { signal: controller.signal });
    controller.abort('user cancelled');
    await expect(p).rejects.toBe('user cancelled');
    await settle();
    expect(events.map((e) => e['stage'])).toEqual(['before', 'abort']);
    expect((host.fetch as AnyFn).name).toBe(original.name);
    expect((host.fetch as AnyFn).length).toBe(original.length);
    expect(String(host.fetch)).toBe(String(original));
  });
  it('an AbortError is an abort, not an error', async () => {
    const host = makeHost({ fetch: vi.fn(() => Promise.reject(new DOMException('aborted', 'AbortError'))) });
    const { events } = install(host);
    await expect((host.fetch as AnyFn)('https://api.example.com/x')).rejects.toBeInstanceOf(DOMException);
    await settle();
    expect(events.map((e) => e['stage'])).toEqual(['before', 'abort']);
    expect(events[1]!['errorShortMessage']).toBeUndefined();
  });
  it('a throw from the original is rethrown as is, and recorded', async () => {
    const boom = new Error('sync');
    const host = makeHost({ fetch: vi.fn(() => { throw boom; }) });
    const { events } = install(host);
    expect(() => (host.fetch as AnyFn)('https://api.example.com/x')).toThrow(boom);
    await settle();
    expect(events.map((e) => e['stage'])).toEqual(['before', 'error']);
  });
  it('never throws into the app when recording breaks', async () => {
    const host = makeHost();
    const rig = makeSink();
    rig.sink.send = () => { throw new Error('sink'); };
    install(host, {}, rig);
    await expect((host.fetch as AnyFn)('https://api.example.com/x')).resolves.toBeInstanceOf(Response);
    const rig2 = makeSink();
    rig2.sink.admitRequest = () => { throw new Error('admit'); };
    const host2 = makeHost();
    install(host2, {}, rig2);
    await expect((host2.fetch as AnyFn)('https://api.example.com/x')).resolves.toBeInstanceOf(Response);
    // a hostile resource argument
    const host3 = makeHost({ fetch: vi.fn(async () => response('x')) });
    install(host3);
    const hostile = { get url(): string { throw new Error('x'); }, method: 'GET' };
    await expect((host3.fetch as AnyFn)(hostile)).resolves.toBeInstanceOf(Response);
  });
  it('own endpoints, the deny list and data URLs are not recorded; the deny list sees the redacted absolute URL', async () => {
    const host = makeHost();
    const { events } = install(host, { options: parseNetworkCaptureOptions({ denyUrls: ['https://private.example/', /health/, 'https://t.example/?token=abc'] })! });
    for (const u of ['https://api.bugsee.com/x', 'https://x.bugsee.com/y', 'https://private.example/a', 'https://ok.example/health', 'data:text/plain,hi', 'blob:http://localhost/1']) {
      await (host.fetch as AnyFn)(u);
    }
    await settle();
    expect(events).toEqual([]);
    await (host.fetch as AnyFn)('https://ok.example/fine');
    // a string prefix that holds a sensitive query value never matches the redacted URL: write a RegExp on the key instead
    await (host.fetch as AnyFn)('https://t.example/?token=abc');
    await settle();
    expect(events).toHaveLength(4);
  });
  it('data:, blob:, about: and javascript: URLs are never recorded, by fetch or XMLHttpRequest (A53)', async () => {
    const host = makeHost();
    const { events } = install(host);
    const urls = ['data:text/plain,hi', 'blob:http://localhost/1', 'about:blank', 'javascript:void(0)', 'DATA:text/plain,x'];
    FakeXhr.plan = { status: 200 };
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    for (const u of urls) {
      await (host.fetch as AnyFn)(u);
      await (host.fetch as AnyFn)(u, { method: 'POST' });
      const xhr = new XHR();
      xhr.open('GET', u);
      xhr.send();
    }
    for (const u of ['data:text/plain,hi', 'blob:http://localhost/1', 'about:blank']) await (host.fetch as AnyFn)(new URL(u)); // URL objects too
    await settle();
    expect(events).toEqual([]);
    await (host.fetch as AnyFn)('https://ok.example/after'); // the same wrapper still records what it should
    await settle();
    expect(events.map((e) => e['stage'])).toEqual(['before', 'complete']);
  });
  it('a Request, a URL and relative strings resolve against the page', async () => {
    const host = makeHost();
    const { events } = install(host);
    await (host.fetch as AnyFn)(new Request('https://a.example/req', { method: 'PUT', headers: { 'content-type': 'text/plain' } }));
    await (host.fetch as AnyFn)(new URL('https://a.example/url'));
    await (host.fetch as AnyFn)('/rel/path?x=1');
    await settle();
    const befores = events.filter((e) => e['stage'] === 'before');
    expect(befores.map((e) => [e['method'], e['url']])).toEqual([
      ['PUT', 'https://a.example/req'],
      ['GET', 'https://a.example/url'],
      ['GET', 'http://localhost/rel/path?x=1'],
    ]);
    expect(befores[0]!['headers']).toEqual({ 'content-type': 'text/plain' });
  });
  it('init headers replace a Request\'s headers; arrays and Headers objects work; denied and unnamed headers never appear; caps apply', async () => {
    const host = makeHost();
    const { events } = install(host, { options: parseNetworkCaptureOptions({ headers: ['x-request-id', 'cookie', 'X-Long'] })! });
    const many: Array<[string, string]> = Array.from({ length: 40 }, (_, i) => [`x-extra-${i}`, 'v']);
    await (host.fetch as AnyFn)(new Request('https://a.example/a', { headers: { accept: 'one' } }), { headers: [['Content-Type', 'text/plain'], ['X-Request-Id', 'r1'], ['Cookie', 'sid=1'], ['x-long', 'é'.repeat(300)], ...many] });
    await settle();
    const h = events[0]!['headers'] as Record<string, string>;
    expect(Object.keys(h).sort()).toEqual(['content-type', 'x-long', 'x-request-id']);
    expect(h['x-long']).toHaveLength(256);
    expect(h['accept']).toBeUndefined();
  });
  it('a named header that matches the deny pattern is never recorded, and at most 32 are kept', async () => {
    const names = Array.from({ length: 40 }, (_, i) => `x-n${i}`);
    const host = makeHost();
    const { events } = install(host, { options: parseNetworkCaptureOptions({ headers: [...names, 'authorization'] })! });
    const headers: Record<string, string> = { Authorization: 'x' };
    for (const n of names) headers[n] = 'v';
    await (host.fetch as AnyFn)('https://a.example/a', { headers });
    await settle();
    const h = events[0]!['headers'] as Record<string, string>;
    expect(Object.keys(h)).toHaveLength(32);
    expect(h['authorization']).toBeUndefined();
  });
  it('redirectedUrl is set when the response URL differs (fragment ignored), redacted, and never an interceptor URL', async () => {
    const host = makeHost({
      fetch: vi.fn(async (u: unknown) => response('x', { url: String(u).includes('redir') ? 'https://b.example/final?token=zzz&a=1#h' : String(u) + '#frag' })),
    });
    const { events } = install(host);
    await (host.fetch as AnyFn)('https://a.example/redir');
    await (host.fetch as AnyFn)('https://a.example/same');
    await settle();
    const completes = events.filter((e) => e['stage'] === 'complete');
    expect(completes[0]!['redirectedUrl']).toBe('https://b.example/final?token=<redacted>&a=1');
    expect(completes[1]!['redirectedUrl']).toBeUndefined();
    const host2 = makeHost({ fetch: vi.fn(async () => response('x', { url: 'http://localhost/_capacitor_http_interceptor_?u=https%3A%2F%2Fa.example%2Fx' })) });
    const again = install(host2);
    await (host2.fetch as AnyFn)('https://a.example/x');
    await settle();
    expect(again.events[1]!['redirectedUrl']).toBeUndefined();
    expect(JSON.stringify(again.events)).not.toContain('_capacitor_http_interceptor_');
  });
  it('size comes from Content-Length; responseCode outside 100..599 is 0', async () => {
    const host = makeHost({ fetch: vi.fn(async () => response('x', { headers: { 'content-length': '123' } })) });
    const { events } = install(host);
    await (host.fetch as AnyFn)('https://a.example/x');
    await settle();
    expect(events[1]!['size']).toBe(123);
    const opaque = makeHost({ fetch: vi.fn(async () => ({ status: 0, headers: new Headers(), type: 'opaque' })) });
    const o = install(opaque);
    await (opaque.fetch as AnyFn)('https://a.example/x', { mode: 'no-cors' });
    await settle();
    expect(o.events[1]!['responseCode']).toBe(0);
  });
  it('is not wrapped twice, wraps a foreign wrapper over ours, restores, and a relaunch wraps again', async () => {
    const host = makeHost();
    const original = host.fetch;
    const first = install(host);
    const ours = host.fetch;
    const second = install(host); // a live wrapper of ours is not wrapped again
    expect(host.fetch).toBe(ours);
    second.restore();
    first.restore();
    expect(host.fetch).toBe(original);
    // another script wrapped on top of ours: ours stays as a pass-through that records nothing
    const rig = makeSink();
    const third = install(host, {}, rig);
    const mine = host.fetch as AnyFn;
    const foreign = vi.fn((...a: unknown[]) => mine(...a));
    host.fetch = foreign;
    third.restore();
    expect(host.fetch).toBe(foreign);
    await (host.fetch as AnyFn)('https://a.example/x');
    await settle();
    expect(rig.events).toEqual([]);
    // the next install wraps the current function (the foreign wrapper over our pass-through)
    const fourth = install(host, {}, rig);
    expect(host.fetch).not.toBe(foreign);
    await (host.fetch as AnyFn)('https://a.example/y');
    await settle();
    expect(rig.events).toHaveLength(2);
    fourth.restore();
    expect(host.fetch).toBe(foreign);
  });
  it('is paused while inside suppress (the customer\'s filter and sink)', async () => {
    const host = makeHost();
    const { capture, events } = install(host);
    await capture.suppress(() => (host.fetch as AnyFn)('https://a.example/inside'));
    await settle();
    expect(events).toEqual([]);
    await (host.fetch as AnyFn)('https://a.example/outside');
    await settle();
    expect(events).toHaveLength(2);
  });
  it('a request recorded before restore still sends its end event; new requests are not recorded', async () => {
    let release!: (r: Response) => void;
    const host = makeHost({ fetch: vi.fn(() => new Promise<Response>((r) => (release = r))) });
    const { restore, events } = install(host);
    const p = (host.fetch as AnyFn)('https://a.example/slow') as Promise<Response>;
    await settle();
    restore();
    release(response('x'));
    await p;
    await settle();
    expect(events.map((e) => e['stage'])).toEqual(['before', 'complete']);
  });
  it('page hide: a request in flight sends nothing more, a new one after the page came back is recorded', async () => {
    let release!: (r: Response) => void;
    const host = makeHost({ fetch: vi.fn(() => new Promise<Response>((r) => (release = r))) });
    const { events } = install(host);
    const p = (host.fetch as AnyFn)('https://a.example/slow') as Promise<Response>;
    await settle();
    for (const fn of [...host.pagehide]) fn({});
    release(response('x'));
    await p;
    await settle();
    expect(events.map((e) => e['stage'])).toEqual(['before']);
    (host.fetch as AnyFn)('https://a.example/new');
    await settle();
    expect(events.map((e) => e['stage'])).toEqual(['before', 'before']);
  });
  it('the sink refusing a request (limits) records nothing and does not wait', async () => {
    const host = makeHost();
    const rig = makeSink();
    rig.sink.admitRequest = () => false;
    install(host, {}, rig);
    await (host.fetch as AnyFn)('https://a.example/x');
    await settle();
    expect(rig.events).toEqual([]);
  });
});

describe('fetch sequencing with the filter', () => {
  it('the outcome event goes only after `before` settled, even when `before` is slower', async () => {
    const host = makeHost();
    const rig = makeSink();
    const order: string[] = [];
    rig.outcome = (e) => {
      order.push(`start ${String(e['stage'])}`);
      return new Promise<Outcome>((resolve) => setTimeout(() => resolve('submitted'), e['stage'] === 'before' ? 30 : 0)).then((o) => {
        order.push(`end ${String(e['stage'])}`);
        return o;
      });
    };
    install(host, {}, rig);
    await (host.fetch as AnyFn)('https://a.example/x');
    await new Promise((r) => setTimeout(r, 100));
    await settle();
    expect(order).toEqual(['start before', 'end before', 'start complete', 'end complete']);
  });
  it('when the filter dropped `before` the whole request is dropped', async () => {
    const host = makeHost();
    const rig = makeSink();
    rig.outcome = (e) => (e['stage'] === 'before' ? 'dropped-filter' : 'submitted');
    install(host, {}, rig);
    await (host.fetch as AnyFn)('https://a.example/x');
    await settle();
    expect(rig.events).toEqual([]);
  });
  it('a failed `before` submit drops the rest, and so does a held one (the filter has not run on it yet)', async () => {
    const host = makeHost();
    const rig = makeSink();
    rig.outcome = (e) => (e['stage'] === 'before' ? 'dropped-failed' : 'submitted');
    install(host, {}, rig);
    await (host.fetch as AnyFn)('https://a.example/x');
    await settle();
    expect(rig.events).toEqual([]);
    const rig2 = makeSink();
    rig2.outcome = () => 'queued';
    const host2 = makeHost();
    install(host2, {}, rig2);
    await (host2.fetch as AnyFn)('https://a.example/x');
    await settle();
    expect(rig2.events.map((e) => e['stage'])).toEqual(['before']);
  });
});

describe('fetch bodies', () => {
  const allow = (over: Partial<NetworkCaptureConfig> = {}): Partial<NetworkCaptureConfig> => ({ options: parseNetworkCaptureOptions({ bodyUrls: ['https://body.example/'] })!, ...over });
  const jsonRes = (text: string, headers: Record<string, string> = { 'content-type': 'application/json' }): Response => response(text, { headers });

  it('bodies are off unless the URL is allow-listed', async () => {
    const host = makeHost({ fetch: vi.fn(async () => jsonRes('{"a":1}')) });
    const { events } = install(host);
    await (host.fetch as AnyFn)('https://other.example/x', { method: 'POST', body: '{"b":2}', headers: { 'content-type': 'application/json' } });
    await settle();
    expect(JSON.stringify(events)).not.toContain('"a":1');
    expect(JSON.stringify(events)).not.toContain('"b":2');
    expect(events.every((e) => e['body'] === undefined && e['bodyAbsenceReason'] === undefined)).toBe(true);
  });
  it('an allow-listed URL records a string request body and the response body from a clone', async () => {
    const host = makeHost({ fetch: vi.fn(async () => jsonRes('{"a":1}')) });
    const { events } = install(host, allow());
    const res = (await (host.fetch as AnyFn)('https://body.example/x', { method: 'POST', body: '{"b":2}', headers: { 'content-type': 'application/json' } })) as Response;
    expect(await res.text()).toBe('{"a":1}'); // the app can still read its own response
    await settle();
    expect(events[0]).toMatchObject({ body: '{"b":2}', bodyByteSize: 7 });
    expect(events[1]).toMatchObject({ body: '{"a":1}', bodyByteSize: 7 });
  });
  it('URLSearchParams has its implied type; FormData, Blob and streams are unsupported; a missing type is `no_content_type`', async () => {
    const host = makeHost({ fetch: vi.fn(async () => jsonRes('{}')) });
    const { events } = install(host, allow());
    await (host.fetch as AnyFn)('https://body.example/a', { method: 'POST', body: new URLSearchParams({ a: '1' }) });
    await (host.fetch as AnyFn)('https://body.example/b', { method: 'POST', body: new FormData() });
    await (host.fetch as AnyFn)('https://body.example/c', { method: 'POST', body: new Blob(['x']) });
    await (host.fetch as AnyFn)('https://body.example/d', { method: 'POST', body: '{}', headers: { 'content-type': '' } });
    await settle();
    const befores = events.filter((e) => e['stage'] === 'before');
    expect(befores[0]).toMatchObject({ body: 'a=1' });
    expect(befores[1]).toMatchObject({ bodyAbsenceReason: 'unsupported_content_type' });
    expect(befores[2]).toMatchObject({ bodyAbsenceReason: 'unsupported_content_type' });
    expect(befores[3]).toMatchObject({ bodyAbsenceReason: 'no_content_type' });
  });
  it('a request body over the cap is size_too_large and never cut', async () => {
    const host = makeHost({ fetch: vi.fn(async () => jsonRes('{}')) });
    const { events } = install(host, allow({ bodySizeLimit: 10 }));
    await (host.fetch as AnyFn)('https://body.example/a', { method: 'POST', body: 'x'.repeat(11), headers: { 'content-type': 'text/plain' } });
    await settle();
    expect(events[0]).toMatchObject({ bodyAbsenceReason: 'size_too_large' });
    expect(events[0]!['body']).toBeUndefined();
  });
  it('a known Content-Length over the cap is size_too_large without reading; a binary type is unsupported; streaming types are never cloned', async () => {
    const clone = vi.fn();
    const make = (text: string, headers: Record<string, string>): AnyFn => async () => {
      const r = Object.keys(headers).length === 0 ? response(new TextEncoder().encode(text) as unknown as string) : jsonRes(text, headers);
      r.clone = (() => { clone(); return Response.prototype.clone.call(r); }) as typeof r.clone;
      return r;
    };
    for (const [headers, reason] of [
      [{ 'content-type': 'application/json', 'content-length': '50' }, 'size_too_large'],
      [{ 'content-type': 'image/png' }, 'unsupported_content_type'],
      [{ 'content-type': 'text/event-stream' }, 'unsupported_content_type'],
      [{ 'content-type': 'application/x-ndjson' }, 'unsupported_content_type'],
      [{}, 'no_content_type'],
    ] as Array<[Record<string, string>, string]>) {
      const host = makeHost({ fetch: vi.fn(make('x'.repeat(50), headers)) });
      const { events } = install(host, allow({ bodySizeLimit: 10 }));
      await (host.fetch as AnyFn)('https://body.example/a');
      await settle();
      expect(events[1], JSON.stringify(headers)).toMatchObject({ bodyAbsenceReason: reason });
    }
    expect(clone).not.toHaveBeenCalled();
  });
  it('without a Content-Length the read stops at the cap (cut, no bodyByteSize); an exact fit is whole', async () => {
    const host = makeHost({ fetch: vi.fn(async () => jsonRes('é'.repeat(20))) });
    const { events } = install(host, allow({ bodySizeLimit: 11 }));
    await (host.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(events[1]!['body']).toBe('é'.repeat(5)); // 10 bytes: the incomplete character is left out
    expect(events[1]!['bodyByteSize']).toBeUndefined();
    const host2 = makeHost({ fetch: vi.fn(async () => jsonRes('x'.repeat(10))) });
    const again = install(host2, allow({ bodySizeLimit: 10 }));
    await (host2.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(again.events[1]).toMatchObject({ body: 'x'.repeat(10), bodyByteSize: 10 });
  });
  it('a body type missing is read when captureNetworkBodyWithoutType is set; an empty body is no_data; opaque is cant_read_data', async () => {
    const host = makeHost({ fetch: vi.fn(async () => response('raw')) });
    const { events } = install(host, allow({ bodyWithoutType: true }));
    await (host.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(events[1]).toMatchObject({ body: 'raw' });
    const host2 = makeHost({ fetch: vi.fn(async () => response(null, { status: 204, headers: { 'content-type': 'application/json' } })) });
    const empty = install(host2, allow());
    await (host2.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(empty.events[1]).toMatchObject({ bodyAbsenceReason: 'no_data' });
    const opaque = { status: 0, headers: new Headers({ 'content-type': 'application/json' }), type: 'opaque', clone: () => { throw new Error('no'); } };
    const host3 = makeHost({ fetch: vi.fn(async () => opaque) });
    const o = install(host3, allow({ bodyWithoutType: true }));
    await (host3.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(o.events[1]).toMatchObject({ bodyAbsenceReason: 'cant_read_data' });
  });
  it('a response that cannot be cloned or was used is cant_read_data', async () => {
    const used = jsonRes('x');
    await used.text();
    const host = makeHost({ fetch: vi.fn(async () => used) });
    const { events } = install(host, allow());
    await (host.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(events[1]).toMatchObject({ bodyAbsenceReason: 'cant_read_data' });
    const noClone = { status: 200, headers: new Headers({ 'content-type': 'text/plain' }) };
    const host2 = makeHost({ fetch: vi.fn(async () => noClone) });
    const again = install(host2, allow());
    await (host2.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(again.events[1]).toMatchObject({ bodyAbsenceReason: 'cant_read_data' });
  });
  it('a body that never finishes: complete goes out after 5 s with what was read, the reader cancelled, no bodyByteSize', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn(async () => undefined);
    let reads = 0;
    const stream = {
      getReader: () => ({
        read: () => (reads++ === 0 ? Promise.resolve({ done: false, value: new TextEncoder().encode('part') }) : new Promise(() => undefined)),
        cancel,
      }),
    };
    const slow = { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), clone: () => ({ body: stream }) };
    const host = makeHost({ fetch: vi.fn(async () => slow) });
    const { events } = install(host, allow());
    void (host.fetch as AnyFn)('https://body.example/a');
    await vi.advanceTimersByTimeAsync(10);
    expect(events.map((e) => e['stage'])).toEqual(['before']);
    await vi.advanceTimersByTimeAsync(BODY_READ_LIMIT_MS + 10);
    expect(events.map((e) => e['stage'])).toEqual(['before', 'complete']);
    expect(events[1]).toMatchObject({ body: 'part' });
    expect(events[1]!['bodyByteSize']).toBeUndefined();
    expect(cancel).toHaveBeenCalled();
    // nothing read at all: cant_read_data
    const nothing = { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), clone: () => ({ body: { getReader: () => ({ read: () => new Promise(() => undefined), cancel }) } }) };
    const host2 = makeHost({ fetch: vi.fn(async () => nothing) });
    const again = install(host2, allow());
    void (host2.fetch as AnyFn)('https://body.example/b');
    await vi.advanceTimersByTimeAsync(BODY_READ_LIMIT_MS + 10);
    expect(again.events[1]).toMatchObject({ bodyAbsenceReason: 'cant_read_data' });
  });
  it('a read that fails is cant_read_data', async () => {
    const broken = { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), clone: () => ({ body: { getReader: () => ({ read: () => Promise.reject(new Error('x')), cancel: async () => undefined }) } }) };
    const host = makeHost({ fetch: vi.fn(async () => broken) });
    const { events } = install(host, allow());
    await (host.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(events[1]).toMatchObject({ bodyAbsenceReason: 'cant_read_data' });
  });
});

// ---- XMLHttpRequest -----------------------------------------------------------------------------------------------------------

describe('XMLHttpRequest reuse and one-shot headers', () => {
  it('an instance reused from its own load handler keeps each request with its own outcome', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.plan = { status: 200 };
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    let again = true;
    xhr.addEventListener('load', () => {
      if (!again) return;
      again = false;
      xhr.open('GET', 'https://r.example/second');
      xhr.send();
    });
    xhr.open('GET', 'https://r.example/first');
    xhr.send();
    await settle();
    const per = (url: string): unknown[] => {
      const id = events.find((e) => e['url'] === url)!['id'];
      return events.filter((e) => e['id'] === id).map((e) => [e['stage'], e['responseCode'] ?? '-']);
    };
    expect(events).toHaveLength(4);
    expect(per('https://r.example/first')).toEqual([['before', '-'], ['complete', 200]]);
    expect(per('https://r.example/second')).toEqual([['before', '-'], ['complete', 200]]);
  });
  it('an instance reused from onreadystatechange at readyState 4 ends the first request with its response', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.plan = { status: 200 };
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    let again = true;
    xhr.addEventListener('readystatechange', () => {
      if (!again) return;
      again = false;
      xhr.open('GET', 'https://r.example/second');
      xhr.send();
    });
    xhr.open('GET', 'https://r.example/first');
    xhr.send();
    await settle();
    const first = events.find((e) => e['url'] === 'https://r.example/first')!['id'];
    expect(events.filter((e) => e['id'] === first).map((e) => [e['stage'], e['responseCode'] ?? '-'])).toEqual([['before', '-'], ['complete', 200]]);
  });
  it('a failed request reopened from onreadystatechange is an error, not a response with code 0', async () => {
    for (const outcome of ['error', 'timeout'] as const) {
      const host = makeHost();
      const { events } = install(host);
      FakeXhr.plan = { outcome };
      const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
      const xhr = new XHR();
      let retried = false;
      xhr.addEventListener('readystatechange', () => {
        if (retried || xhr.readyState !== 4) return;
        retried = true;
        xhr.open('GET', 'https://r.example/retry');
        xhr.send();
      });
      xhr.open('GET', 'https://r.example/first');
      xhr.send();
      await settle();
      // each request keeps its own failure: the first one's own event is not applied to the retry
      const byId = new Map<unknown, string[]>();
      for (const e of events) byId.set(e['id'], [...(byId.get(e['id']) ?? []), `${String(e['stage'])}:${String(e['errorShortMessage'] ?? '')}`]);
      const name = outcome === 'timeout' ? 'TimeoutError' : 'NetworkError';
      expect([...byId.values()], outcome).toEqual([[`before:`, `error:${name}`], [`before:`, `error:${name}`]]);
    }
  });
  it('known limit: an instance made under an earlier install is not recorded by the next one, and keeps working', async () => {
    const host = makeHost();
    const first = install(host);
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const old = new XHR();
    first.restore();
    const second = install(host);
    old.open('GET', 'https://r.example/old');
    old.send();
    const fresh = new (host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>)();
    fresh.open('GET', 'https://r.example/fresh');
    fresh.send();
    await settle();
    expect(old.status).toBe(200);
    expect(second.events.map((e) => [e['stage'], e['url'] ?? '-'])).toEqual([['before', 'https://r.example/fresh'], ['complete', '-']]);
  });
  it('abort() then a new request from onreadystatechange: the old failure stays with the old request', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.queue = [{ outcome: 'error' }, { status: 200 }];
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    let again = true;
    xhr.addEventListener('readystatechange', () => {
      if (!again || xhr.readyState !== 4) return;
      again = false;
      xhr.abort();
      xhr.open('GET', 'https://r.example/second');
      xhr.send();
    });
    xhr.open('GET', 'https://r.example/first');
    xhr.send();
    await settle();
    await new Promise((r) => setTimeout(r, 5));
    const per = (url: string): unknown[] => {
      const id = events.find((e) => e['url'] === url)!['id'];
      return events.filter((e) => e['id'] === id).map((e) => [e['stage'], e['errorShortMessage'] ?? e['responseCode'] ?? '-']);
    };
    expect(per('https://r.example/first')).toEqual([['before', '-'], ['error', 'NetworkError']]);
    expect(per('https://r.example/second')).toEqual([['before', '-'], ['complete', 200]]);
  });
  it('open, send, abort inside the handler: the abort is the new request\'s, the old failure is the old one\'s', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.queue = [{ outcome: 'error' }, { status: 200 }];
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    let again = true;
    xhr.addEventListener('readystatechange', () => {
      if (!again || xhr.readyState !== 4) return;
      again = false;
      xhr.open('GET', 'https://r.example/second');
      xhr.send();
      xhr.abort();
    });
    xhr.open('GET', 'https://r.example/first');
    xhr.send();
    await settle();
    await new Promise((r) => setTimeout(r, 5));
    const per = (url: string): unknown[] => {
      const id = events.find((e) => e['url'] === url)!['id'];
      return events.filter((e) => e['id'] === id).map((e) => [e['stage'], e['errorShortMessage'] ?? '-']);
    };
    expect(per('https://r.example/first')).toEqual([['before', '-'], ['error', 'NetworkError']]);
    expect(per('https://r.example/second')).toEqual([['before', '-'], ['abort', '-']]);
  });
  it('a request abandoned at DONE whose own event never comes still ends (as an error)', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.queue = [{ status: 0, outcome: 'load' }];
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    xhr.addEventListener('readystatechange', () => {
      if (xhr.readyState === 4) xhr.open('GET', 'https://r.example/second');
    });
    xhr.open('GET', 'https://r.example/first');
    xhr.send();
    await settle();
    await new Promise((r) => setTimeout(r, 10));
    expect(events.map((e) => e['stage'])).toEqual(['before', 'error']);
  });
  it('a page that aborts the instance at readyState 4 does not take the response from the record', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.plan = { status: 200, headers: 'Content-Type: text/plain\r\n' };
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    xhr.addEventListener('readystatechange', () => {
      xhr.status = 0; // `abort()` resets the instance
    });
    xhr.open('GET', 'https://r.example/first');
    xhr.send();
    await settle();
    expect(events[1]).toMatchObject({ stage: 'complete', responseCode: 200, headers: { 'content-type': 'text/plain' } });
  });
  it('an `open` that throws leaves the request in flight alone', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.plan = { status: 200 };
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    xhr.open('GET', 'https://r.example/first');
    xhr.send();
    expect(() => xhr.open('CONNECT', 'https://r.example/x')).toThrow();
    await settle();
    expect(events.map((e) => [e['stage'], e['responseCode'] ?? '-'])).toEqual([['before', '-'], ['complete', 200]]);
  });
  it('an `open` that abandons a request in flight ends it as an abort', async () => {
    const host = makeHost();
    const { events } = install(host);
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    FakeXhr.plan = { outcome: 'abort' };
    const xhr = new XHR();
    xhr.open('GET', 'https://r.example/one');
    xhr.send();
    xhr.open('GET', 'https://r.example/two');
    await settle();
    expect(events.map((e) => e['stage'])).toEqual(['before', 'abort']);
  });
  it('a one-shot header iterable reaches the original fetch untouched', async () => {
    const seen: unknown[] = [];
    const host = makeHost({ fetch: vi.fn(async (_r: unknown, init?: { headers?: Iterable<[string, string]> }) => (seen.push([...(init!.headers as Iterable<[string, string]>)]), response('x'))) });
    const { events } = install(host);
    const entries = new Map([['x-a', '1']]).entries();
    await (host.fetch as AnyFn)('https://h.example/x', { headers: entries });
    await settle();
    expect(seen).toEqual([[['x-a', '1']]]);
    expect(events[0]!['headers']).toBeUndefined();
  });
});

describe('XMLHttpRequest proxy', () => {
  const sendXhr = async (host: NetworkHost, method: string, url: string, body?: unknown, headers: Array<[string, string]> = []): Promise<InstanceType<typeof FakeXhr>> => {
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    xhr.open(method, url);
    for (const [k, v] of headers) xhr.setRequestHeader(k, v);
    xhr.send(body);
    await settle();
    return xhr;
  };
  it('records before and complete with the instance\'s own values, and passes everything through', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.plan = { status: 201, headers: 'Content-Type: application/json\r\nContent-Length: 7\r\nSet-Cookie: a=b\r\n', text: '{"a":1}', url: 'https://api.example.com/items?token=1' };
    const xhr = await sendXhr(host, 'post', 'https://api.example.com/items?token=1', 'x', [['Accept', 'text/html'], ['Authorization', 'Bearer s']]);
    expect(xhr.status).toBe(201);
    expect(FakeXhr.log).toEqual(['open post https://api.example.com/items?token=1', 'header Accept: text/html', 'header Authorization: Bearer s', 'send x']);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ stage: 'before', mechanism: 'webview-xhr', method: 'POST', url: 'https://api.example.com/items?token=<redacted>', headers: { accept: 'text/html' } });
    expect(events[1]).toMatchObject({ stage: 'complete', id: events[0]!['id'], responseCode: 201, statusText: 'OK', size: 7, headers: { 'content-type': 'application/json', 'content-length': '7' } });
    expect(events[1]!['redirectedUrl']).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain('Bearer');
    expect(JSON.stringify(events)).not.toContain('a=b');
  });
  it('error, timeout and abort end the request with their own stage; each carries a fixed name, never text', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.plan = { outcome: 'error' };
    await sendXhr(host, 'GET', 'https://a.example/e');
    FakeXhr.plan = { outcome: 'timeout' };
    await sendXhr(host, 'GET', 'https://a.example/t');
    FakeXhr.plan = {};
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    xhr.open('GET', 'https://a.example/a');
    xhr.send();
    xhr.abort(); // before the response task runs
    await settle();
    const ends = events.filter((e) => e['stage'] !== 'before');
    expect(ends.map((e) => [e['stage'], e['errorShortMessage']])).toEqual([['error', 'NetworkError'], ['error', 'TimeoutError'], ['abort', undefined]]);
  });
  it('a synchronous request (loadend inside send) still gets before first, then its end', async () => {
    const host = makeHost();
    const { events } = install(host);
    FakeXhr.plan = { sync: true, text: 'x' };
    await sendXhr(host, 'GET', 'https://a.example/sync');
    expect(events.map((e) => e['stage'])).toEqual(['before', 'complete']);
  });
  it('survives Capacitor reassigning the prototype methods on every construction, and keeps concurrent requests apart', async () => {
    const replacement = capacitorXhr(FakeXhr);
    const host = makeHost({ XMLHttpRequest: replacement });
    const { events } = install(host);
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const a = new XHR();
    const b = new XHR(); // the prototype's methods were reassigned again: a's shadows still work
    a.open('GET', 'https://a.example/one');
    b.open('GET', 'https://a.example/two');
    a.send();
    b.send();
    await settle();
    const befores = events.filter((e) => e['stage'] === 'before');
    expect(befores.map((e) => e['url'])).toEqual(['https://a.example/one', 'https://a.example/two']);
    const completes = events.filter((e) => e['stage'] === 'complete');
    expect(completes.map((e) => e['id']).sort()).toEqual(befores.map((e) => e['id']).sort());
  });
  it('static members, subclasses and `new.target` come through the proxy', async () => {
    const host = makeHost();
    (FakeXhr as unknown as { DONE: number }).DONE = 4;
    install(host);
    const XHR = host.XMLHttpRequest as typeof FakeXhr & { DONE: number };
    expect(XHR.DONE).toBe(4);
    class Sub extends XHR {
      extra = 1;
    }
    const s = new Sub();
    expect(s).toBeInstanceOf(Sub);
    expect(s.extra).toBe(1);
    s.open('GET', 'https://a.example/sub');
    s.send();
    await settle();
  });
  it('a send that throws records nothing; a relative non-GET XHR under CapacitorHttp throws in send and records nothing', async () => {
    const host = makeHost({ CapacitorHttpAndroidInterface: { isEnabled: () => true }, Capacitor: { getServerUrl: () => 'http://localhost' } });
    const { events } = install(host);
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const xhr = new XHR();
    expect(() => xhr.send()).toThrow(); // never opened
    const y = new XHR();
    y.open('POST', '/api/x');
    // Capacitor's open does not open the underlying request for a non-GET; the stand-in throws in send
    const real = FakeXhr.prototype.send;
    FakeXhr.prototype.send = function () {
      throw new Error('relative non-GET');
    };
    try {
      expect(() => y.send()).toThrow();
    } finally {
      FakeXhr.prototype.send = real;
    }
    await settle();
    expect(events).toEqual([]);
  });
  it('request bodies and response bodies follow the body rules; a JSON response type is read, others are unsupported', async () => {
    const host = makeHost();
    const { events } = install(host, { options: parseNetworkCaptureOptions({ bodyUrls: ['https://body.example/'] })! });
    FakeXhr.plan = { headers: 'Content-Type: application/json\r\n', text: '{"r":1}' };
    await sendXhr(host, 'POST', 'https://body.example/x', '{"q":1}', [['Content-Type', 'application/json']]);
    expect(events[0]).toMatchObject({ body: '{"q":1}' });
    expect(events[1]).toMatchObject({ body: '{"r":1}', bodyByteSize: 7 });
    FakeXhr.plan = { headers: 'Content-Type: image/png\r\n', text: 'x' };
    await sendXhr(host, 'GET', 'https://body.example/img');
    expect(events[3]).toMatchObject({ bodyAbsenceReason: 'unsupported_content_type' });
    FakeXhr.plan = { headers: 'Content-Type: text/plain\r\nContent-Length: 99999\r\n', text: 'x' };
    await sendXhr(host, 'GET', 'https://body.example/big');
    expect(events[5]).toMatchObject({ bodyAbsenceReason: 'size_too_large' });
    // a text body over the cap (no Content-Length) is cut at the cap, on a character boundary, with its true size
    const cutHost = makeHost();
    const cut = install(cutHost, { bodySizeLimit: 11, options: parseNetworkCaptureOptions({ bodyUrls: ['https://body.example/'] })! });
    FakeXhr.plan = { headers: 'Content-Type: text/plain\r\n', text: 'é'.repeat(30) };
    await sendXhr(cutHost, 'GET', 'https://body.example/cut');
    expect(cut.events[1]).toMatchObject({ body: 'é'.repeat(5), bodyByteSize: 60 });
  });
  it('under CapacitorHttp a native route (absolute GET or any absolute non-GET) is skipped, a relative GET is recorded', async () => {
    const replacement = capacitorXhr(FakeXhr);
    const host = makeHost({ XMLHttpRequest: replacement, CapacitorHttpAndroidInterface: { isEnabled: () => true }, Capacitor: { getServerUrl: () => 'http://localhost' } });
    const { events } = install(host);
    await sendXhr(host, 'GET', 'https://native.example/get');
    await sendXhr(host, 'POST', 'https://native.example/post');
    await sendXhr(host, 'GET', '/local');
    await sendXhr(host, 'GET', '/_capacitor_http_interceptor_?u=https%3A%2F%2Fa.example');
    expect(events.filter((e) => e['stage'] === 'before').map((e) => e['url'])).toEqual(['http://localhost/local']);
  });
  it('restore puts the original constructor back; a restored proxy is a pass-through', async () => {
    const host = makeHost();
    const original = host.XMLHttpRequest;
    const { restore, events } = install(host);
    const proxy = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    expect(proxy).not.toBe(original);
    restore();
    expect(host.XMLHttpRequest).toBe(original);
    const x = new proxy();
    x.open('GET', 'https://a.example/x');
    x.send();
    await settle();
    expect(events).toEqual([]);
  });
});

// ---- WebSocket ----------------------------------------------------------------------------------------------------------------

describe('WebSocket proxy', () => {
  const open = (host: NetworkHost, url: string): FakeSocket => new (host.WebSocket as new (u: string) => FakeSocket)(url);
  it('records open, error and close with the code, metadata only, in order, with a duration', async () => {
    const host = makeHost();
    const { events } = install(host);
    const s = open(host, 'wss://chat.example.com/room?token=abc&x=1');
    s.fire('open');
    s.send('secret frame');
    s.fire('error');
    s.fire('close', { code: 1006 });
    await settle();
    expect(events.map((e) => e['webSocketEventType'])).toEqual(['open', 'error', 'close']);
    for (const e of events) expect(e).toMatchObject({ stage: 'websocket', mechanism: 'webview-websocket', url: 'wss://chat.example.com/room?token=<redacted>&x=1', id: events[0]!['id'] });
    expect(events[2]).toMatchObject({ statusText: 'code 1006' });
    expect(typeof (events[2]!['timings'] as { duration: number }).duration).toBe('number');
    expect(JSON.stringify(events)).not.toContain('secret frame');
    expect(s.sent).toEqual(['secret frame']); // the app's own call went through
  });
  it('a socket that fails before it opens has error then close; a relative URL resolves to ws', async () => {
    const host = makeHost();
    const { events } = install(host);
    const s = open(host, '/live');
    s.fire('error');
    s.fire('close', { code: 1006 });
    await settle();
    expect(events.map((e) => e['webSocketEventType'])).toEqual(['error', 'close']);
    expect(events[0]!['url']).toBe('ws://localhost/live');
  });
  it('a bad URL throws exactly what the original throws', () => {
    const host = makeHost();
    install(host);
    expect(() => open(host, 'bad://url')).toThrow(SyntaxError);
  });
  it('own hosts and the deny list are not recorded; a socket is recorded from construction on', async () => {
    const host = makeHost();
    const { events, restore } = install(host, { options: parseNetworkCaptureOptions({ denyUrls: ['wss://denied.example/'] })! });
    open(host, 'wss://x.bugsee.com/a').fire('open');
    open(host, 'wss://denied.example/a').fire('open');
    const recorded = open(host, 'wss://ok.example/a');
    restore(); // setNetworkCapture(false): a recorded socket still sends all of its events
    recorded.fire('open');
    recorded.fire('close', { code: 1000 });
    open(host, 'wss://ok.example/new').fire('open'); // created after restore: nothing
    await settle();
    expect(events.map((e) => e['webSocketEventType'])).toEqual(['open', 'close']);
  });
  it('open sockets get a close "page hidden" at pagehide, once; the listener is released with the last socket', async () => {
    const host = makeHost();
    const { events, restore } = install(host);
    const s = open(host, 'wss://a.example/1');
    s.fire('open');
    restore();
    expect(host.pagehide).toHaveLength(1); // kept while a recorded socket is open
    for (const fn of [...host.pagehide]) fn({});
    s.fire('close', { code: 1001 }); // after the page hidden close: not sent again
    await settle();
    expect(events.map((e) => [e['webSocketEventType'], e['statusText']])).toEqual([['open', undefined], ['close', 'page hidden']]);
    expect(host.pagehide).toHaveLength(0);
  });
  it('a closed socket releases the pagehide listener after restore', () => {
    const host = makeHost();
    const { restore } = install(host);
    const s = open(host, 'wss://a.example/1');
    restore();
    expect(host.pagehide).toHaveLength(1);
    s.fire('close', { code: 1000 });
    expect(host.pagehide).toHaveLength(0);
  });
  it('events are rate limited by their own admit', async () => {
    const host = makeHost();
    const rig = makeSink();
    let allowed = 1;
    rig.sink.admitSocket = () => allowed-- > 0;
    install(host, {}, rig);
    const s = open(host, 'wss://a.example/1');
    s.fire('open');
    s.fire('close', { code: 1000 });
    await settle();
    expect(rig.events.map((e) => e['webSocketEventType'])).toEqual(['open']);
  });
  it('websocket false leaves the global alone; http false leaves WebSocket on', () => {
    const host = makeHost();
    const original = host.WebSocket;
    const originalFetch = host.fetch;
    install(host, { websocket: false });
    expect(host.WebSocket).toBe(original);
    expect(host.fetch).not.toBe(originalFetch);
    const host2 = makeHost();
    install(host2, { http: false });
    expect(host2.WebSocket).not.toBe(FakeSocket);
    expect(host2.XMLHttpRequest).toBe(FakeXhr);
  });
});

// ---- CapacitorHttp "enabled" -----------------------------------------------------------------------------------------------------

describe('CapacitorHttp detection', () => {
  it('iOS 7 and 8 read the native config', async () => {
    const host = makeHost({ CapacitorNativeConfig: { httpEnabled: true }, Capacitor: { getServerUrl: () => 'capacitor://localhost' }, location: { href: 'capacitor://localhost/', origin: 'null' } });
    const { events } = install(host, { platform: 'ios' });
    await (host.fetch as AnyFn)('https://native.example/x', { method: 'POST' });
    await (host.fetch as AnyFn)('capacitor://localhost/asset.json');
    await settle();
    expect(events.filter((e) => e['stage'] === 'before').map((e) => e['url'])).toEqual(['capacitor://localhost/asset.json']);
  });
  it('iOS 6 is judged by both globals having been replaced, once per runtime, seeing through our own wrappers', async () => {
    const webFetch = vi.fn(async () => response('x'));
    const webXhr = FakeXhr;
    // what Capacitor installs for CapacitorHttp names it in its source
    const capacitorFetch = async (_resource: unknown, _options?: unknown): Promise<unknown> => (globalThis as { CapacitorHttp?: { request(): unknown } }).CapacitorHttp?.request() ?? response('x');
    const enabledHost = makeHost({ fetch: capacitorFetch as never, CapacitorWebFetch: webFetch, XMLHttpRequest: capacitorXhr(FakeXhr), CapacitorWebXMLHttpRequest: { fullObject: webXhr }, Capacitor: { getServerUrl: () => 'capacitor://localhost' } });
    const first = install(enabledHost, { platform: 'ios' });
    await (enabledHost.fetch as AnyFn)('https://native.example/x', { method: 'POST' });
    await settle();
    expect(first.events).toEqual([]); // enabled: the POST is native
    first.restore();
    // a relaunch in the same runtime reads the cached verdict (our own wrappers do not change it)
    const second = install(enabledHost, { platform: 'ios' });
    await (enabledHost.fetch as AnyFn)('https://native.example/y', { method: 'POST' });
    await settle();
    expect(second.events).toEqual([]);
    // both globals replaced by a page library (no CapacitorHttp in the source): treated as disabled, never a lost request
    const library = makeHost({ fetch: vi.fn(async () => response('x')), CapacitorWebFetch: webFetch, XMLHttpRequest: capacitorXhr(FakeXhr), CapacitorWebXMLHttpRequest: { fullObject: webXhr } });
    const lib = install(library, { platform: 'ios' });
    await (library.fetch as AnyFn)('https://native.example/x', { method: 'POST' });
    await settle();
    expect(lib.events).toHaveLength(2);
    // only fetch replaced: treated as disabled (a duplicate, never a lost request)
    const partial = makeHost({ fetch: vi.fn(async () => response('x')), CapacitorWebFetch: webFetch, XMLHttpRequest: webXhr, CapacitorWebXMLHttpRequest: { fullObject: webXhr } });
    const p = install(partial, { platform: 'ios' });
    await (partial.fetch as AnyFn)('https://native.example/x', { method: 'POST' });
    await settle();
    expect(p.events).toHaveLength(2);
  });
  it('Android asks the native interface; an unreadable answer means disabled', async () => {
    const throwing = makeHost({ CapacitorHttpAndroidInterface: { isEnabled: () => { throw new Error('x'); } } });
    const t = install(throwing);
    await (throwing.fetch as AnyFn)('https://native.example/x', { method: 'POST' });
    await settle();
    expect(t.events).toHaveLength(2);
    const enabled = makeHost({ CapacitorHttpAndroidInterface: { isEnabled: () => true }, Capacitor: { getServerUrl: () => 'http://localhost' } });
    const e = install(enabled);
    await (enabled.fetch as AnyFn)('https://native.example/x', { method: 'POST' });
    await (enabled.fetch as AnyFn)('https://native.example/y'); // a GET: through the interceptor, native
    await (enabled.fetch as AnyFn)('/local');
    await (enabled.fetch as AnyFn)('http://localhost/_capacitor_http_interceptor_?u=https%3A%2F%2Fnative.example%2Fz');
    await settle();
    expect(e.events.filter((x) => x['stage'] === 'before').map((x) => x['url'])).toEqual(['http://localhost/local']);
    expect(JSON.stringify(e.events)).not.toContain('_capacitor_http_interceptor_');
  });
  it('the URL-object branch is read from the installed fetch source (6.2.4 has none)', async () => {
    const without = async function capacitorFetch(resource: unknown): Promise<Response> { void resource; void 'CapacitorHttp'; return response('x'); };
    const withBranch = async function capacitorFetch(resource: unknown): Promise<Response> { if (resource instanceof URL) return response('x'); return response('y'); };
    // another wrapper on top hides the version: the request is recorded (a duplicate at worst, never a lost request)
    const foreign = ((...a: unknown[]) => (without as AnyFn)(...a)) as AnyFn;
    for (const [fn, expectedBefores] of [[without, 0], [withBranch, 1], [foreign, 1]] as Array<[AnyFn, number]>) {
      const host = makeHost({ fetch: fn, CapacitorHttpAndroidInterface: { isEnabled: () => true }, Capacitor: { getServerUrl: () => 'http://localhost' } });
      const { events } = install(host);
      // `data:` is not http(s): with the URL branch the WebView performs it, without one it goes native. (`data:` is also never recorded, so use a blob-free scheme: ws is not fetchable, use `ftp:`)
      await (host.fetch as AnyFn)(new URL('ftp://files.example/x'));
      await settle();
      expect(events.filter((e) => e['stage'] === 'before'), String(fn)).toHaveLength(expectedBefores);
    }
  });
});

// ---- the facade -----------------------------------------------------------------------------------------------------------------

describe('Bugsee facade: network capture', () => {
  const facades: Array<{ stop(): Promise<void> }> = [];
  afterEach(async () => {
    for (const f of facades.splice(0)) await f.stop().catch(() => undefined);
  });
  function make(host: Host, over: { platform?: string; sink?: (l: string) => void } = {}) {
    const mock = new MockBridge();
    const bugsee = createBugsee({
      bridge: mock.bridge,
      platform: over.platform ?? 'android',
      window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
      ready: () => Promise.resolve(),
      eventTarget: { addEventListener() {}, removeEventListener() {} },
      navigation: () => ({}),
      network: () => host,
      ...(over.sink ? { sink: over.sink } : {}),
    });
    facades.push(bugsee);
    return { mock, bugsee };
  }
  async function up(bugsee: ReturnType<typeof make>['bugsee'], mock: MockBridge, options: Record<string, unknown> = {}) {
    await bugsee.launch(TOKEN, { captureCrashSignals: 128, ...options });
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
  }
  const sent = (mock: MockBridge) => mock.named('channelNetworkEvent').map((c) => JSON.parse((c.args as { json: string }).json) as Record<string, unknown>);
  const launchOptions = (mock: MockBridge): Record<string, unknown> => JSON.parse((mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson) as Record<string, unknown>;

  it('is on by default: nothing is wrapped before launch; after launch fetch and WebSocket are recorded through channelNetworkEvent', async () => {
    const host = makeHost();
    const originalFetch = host.fetch;
    const { mock, bugsee } = make(host);
    expect(host.fetch).toBe(originalFetch);
    await up(bugsee, mock);
    expect(host.fetch).not.toBe(originalFetch);
    await (host.fetch as AnyFn)('https://api.example.com/a?token=1');
    open(host, 'wss://s.example/x').fire('open');
    await settle();
    expect(sent(mock).map((e) => [e['stage'], e['mechanism']]).sort()).toEqual([
      ['before', 'webview-fetch'],
      ['complete', 'webview-fetch'],
      ['websocket', 'webview-websocket'],
    ]);
    expect(sent(mock)[0]!['url']).toBe('https://api.example.com/a?token=<redacted>');
    expect(sent(mock)[0]!['timestamp']).toBeUndefined();
  });
  async function closeRig() {
    let release: (r: unknown) => void = () => undefined;
    let calls = 0;
    const host = makeHost({
      fetch: vi.fn(() => {
        calls += 1;
        return calls === 1 ? new Promise((resolve) => (release = resolve)) : new Promise(() => undefined);
      }) as never,
    });
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    void (host.fetch as AnyFn)('https://api.example.com/first');
    await settle();
    expect(sent(mock).map((e) => e['stage'])).toEqual(['before']);
    return { host, mock, bugsee, finish: async () => {
      release(response('{}', { status: 200 }));
      await settle();
      return sent(mock).filter((e) => e['stage'] === 'complete').length;
    } };
  }
  it('an event that closes an admitted request is sent past the half share of the filter budget (log filters hold the rest) and a quarter stays free', async () => {
    const { bugsee, finish } = await closeRig();
    bugsee.setLogFilter(() => new Promise(() => undefined)); // lines wait in the filter: they use the shared budget
    for (let i = 0; i < 130; i += 1) void bugsee.log(`held ${i}`);
    await settle();
    expect(await finish()).toBe(1); // 130 waiting is past half (128), below three quarters (192)
  });
  it('an event that closes an admitted request is refused past three quarters of the filter budget', async () => {
    const { bugsee, finish } = await closeRig();
    bugsee.setLogFilter(() => new Promise(() => undefined));
    for (let i = 0; i < 200; i += 1) void bugsee.log(`held ${i}`);
    await settle();
    expect(await finish()).toBe(0);
  });
  it('an event that closes an admitted request is sent even when the outstanding cap is reached', async () => {
    const { host, bugsee, finish } = await closeRig();
    // from here every event of another request waits in the filter for an answer that never comes
    bugsee.setNetworkFilter((e) => (e['stage'] === 'complete' ? { drop: false, event: e } : new Promise(() => undefined)));
    for (let i = 0; i < 99; i += 1) void (host.fetch as AnyFn)(`https://api.example.com/other/${i}`);
    open(host, 'wss://s.example/x').fire('open'); // the hundredth outstanding submit
    await settle();
    expect(await finish()).toBe(1);
  });
  it('a response from a denied or own-host redirect target records no body, for fetch and XMLHttpRequest', async () => {
    const options = parseNetworkCaptureOptions({ bodyUrls: [/./], denyUrls: ['https://private.example/'] })!;
    for (const target of ['https://private.example/x', 'https://bugsee.com/x']) {
      const host = makeHost({ fetch: vi.fn(async () => response('{"secret":1}', { status: 200, headers: { 'content-type': 'application/json' }, url: target })) as never });
      const { events } = install(host, { options });
      await (host.fetch as AnyFn)('https://api.example.com/public');
      await settle();
      const complete = events.find((e) => e['stage'] === 'complete')!;
      expect(complete['body'], target).toBeUndefined();
      expect(JSON.stringify(complete)).not.toContain('secret');
      FakeXhr.plan = { headers: 'Content-Type: application/json\r\n', text: '{"secret":1}', url: target };
      const xhrHost = makeHost();
      const x = install(xhrHost, { options });
      const xhr = new (xhrHost.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>)();
      xhr.open('GET', 'https://api.example.com/public');
      xhr.send();
      await settle();
      expect(x.events.some((e) => e['stage'] === 'complete'), target).toBe(true);
      expect(JSON.stringify(x.events), target).not.toContain('secret');
    }
  });
  it('an option change during a request stops its body: the rules in effect when the response arrives apply', async () => {
    let release: (r: unknown) => void = () => undefined;
    const host = makeHost({ fetch: vi.fn(() => new Promise((resolve) => (release = resolve))) as never });
    const { events, restore } = install(host, { options: parseNetworkCaptureOptions({ bodyUrls: ['https://api.example.com/'] })! });
    const pending = (host.fetch as AnyFn)('https://api.example.com/x');
    await settle();
    restore.update(parseNetworkCaptureOptions({})!); // bodyUrls dropped while the request is in flight
    release(response('{"secret":1}', { status: 200, headers: { 'content-type': 'application/json' }, url: 'https://api.example.com/x' }));
    await pending;
    await settle();
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(events.some((e) => e['stage'] === 'complete')).toBe(true);
  });
  it('a throwing performance clock never fails an XMLHttpRequest send', async () => {
    const host = makeHost();
    install(host);
    const xhr = new (host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>)();
    xhr.open('GET', 'https://a.example/x');
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => {
      throw new Error('clock');
    });
    try {
      expect(() => xhr.send()).not.toThrow();
    } finally {
      spy.mockRestore();
    }
    await settle();
  });
  it('a synchronous request whose own DONE handler reopens the instance records nothing rather than the other request\'s response', async () => {
    const host = makeHost();
    const { events } = install(host, { options: parseNetworkCaptureOptions({ denyUrls: ['https://private.example/'] })! });
    FakeXhr.plan = { status: 200, text: 'one', sync: true };
    const xhr = new (host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>)();
    xhr.open('GET', 'https://a.example/one');
    let reopened = false;
    xhr.addEventListener('readystatechange', () => {
      if (reopened || xhr.readyState !== 4) return;
      reopened = true;
      FakeXhr.plan = { status: 401, text: 'SECRET', sync: true };
      xhr.open('GET', 'https://private.example/two');
      xhr.send();
    });
    xhr.send();
    await settle();
    // the instance holds the other request's response by now: the outer request is not recorded (the denied one never is)
    expect(events).toEqual([]);
  });
  it('an XMLHttpRequest URL is the one resolved at open, also when the page address changes before send', async () => {
    const host = makeHost();
    const { events } = install(host, { options: parseNetworkCaptureOptions({ denyUrls: ['http://localhost/deep/'] })! });
    const xhr = new (host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>)();
    xhr.open('GET', 'api/items');
    (host as { location: { href: string; origin: string } }).location = { href: 'http://localhost/deep/route/page', origin: 'http://localhost' };
    xhr.send();
    await settle();
    expect(events[0]).toMatchObject({ stage: 'before', url: 'http://localhost/api/items' });
  });
  it('an XMLHttpRequest opened before the options change is checked against the rules in effect at send', async () => {
    const host = makeHost();
    const { events, restore } = install(host, { options: parseNetworkCaptureOptions({ bodyUrls: ['https://body.example/'] })! });
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const a = new XHR();
    a.open('POST', 'https://body.example/a');
    const b = new XHR();
    b.open('POST', 'https://body.example/b');
    restore.update(parseNetworkCaptureOptions({ denyUrls: [/body\.example\/a/] })!);
    a.send('x');
    b.send('{"q":1}');
    await settle();
    expect(events.filter((e) => String(e['url']).endsWith('/a'))).toEqual([]);
    expect(events.find((e) => String(e['url']).endsWith('/b'))!['body']).toBeUndefined();
  });
  it('a response from a redirect target that bodyUrls does not match records no body', async () => {
    const host = makeHost({ fetch: vi.fn(async () => response('{"secret":1}', { status: 200, headers: { 'content-type': 'application/json' }, url: 'https://api.example.com/private' })) as never });
    const { events } = install(host, { options: parseNetworkCaptureOptions({ bodyUrls: ['https://api.example.com/public'] })! });
    await (host.fetch as AnyFn)('https://api.example.com/public');
    await settle();
    const complete = events.find((e) => e['stage'] === 'complete')!;
    expect(complete['redirectedUrl']).toBe('https://api.example.com/private');
    expect(complete['body']).toBeUndefined();
    const same = makeHost({ fetch: vi.fn(async () => response('{"ok":1}', { status: 200, headers: { 'content-type': 'application/json' }, url: 'https://api.example.com/public' })) as never });
    const again = install(same, { options: parseNetworkCaptureOptions({ bodyUrls: ['https://api.example.com/public'] })! });
    await (same.fetch as AnyFn)('https://api.example.com/public');
    await settle();
    expect(again.events.find((e) => e['stage'] === 'complete')!['body']).toBe('{"ok":1}');
  });
  function open(host: NetworkHost, url: string): FakeSocket {
    return new (host.WebSocket as new (u: string) => FakeSocket)(url);
  }
  it('the network filter sees every event and can drop or rewrite it; the redacted event is what it sees', async () => {
    const host = makeHost();
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    const seen: string[] = [];
    bugsee.setNetworkFilter((e) => {
      seen.push(String(e['url']));
      return String(e['url']).includes('drop') ? { drop: true } : { drop: false, event: e };
    });
    await (host.fetch as AnyFn)('https://api.example.com/drop?token=zz');
    await (host.fetch as AnyFn)('https://api.example.com/keep?token=zz');
    await settle();
    // the complete of the kept request has no URL; the dropped request has no complete at all (it never reached the filter)
    expect(seen).toEqual(['https://api.example.com/drop?token=<redacted>', 'https://api.example.com/keep?token=<redacted>', 'undefined']);
    expect(sent(mock).filter((e) => e['stage'] === 'before')).toHaveLength(1);
    // the orphan complete of the dropped request never goes out
    expect(sent(mock)).toHaveLength(2);
  });
  it('a request made from inside the network filter (its synchronous part) is not captured', async () => {
    const host = makeHost();
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    bugsee.setNetworkFilter((e) => {
      void (host.fetch as AnyFn)('https://api.example.com/from-filter');
      return { drop: false, event: e };
    });
    await (host.fetch as AnyFn)('https://api.example.com/real');
    await settle();
    expect(sent(mock).map((e) => e['url']).filter(Boolean)).toEqual(['https://api.example.com/real']);
  });
  it('the AND rule: captureNetwork false wins over a true WebView key; a false WebView key narrows only its source', async () => {
    const run = async (options: Record<string, unknown>, platform = 'android') => {
      const host = makeHost();
      const { mock, bugsee } = make(host, { platform });
      await up(bugsee, mock, options);
      return { host, mock, http: host.XMLHttpRequest !== FakeXhr, socket: host.WebSocket !== FakeSocket };
    };
    expect(await run({}).then((r) => [r.http, r.socket])).toEqual([true, true]);
    expect(await run({ captureNetwork: false }).then((r) => [r.http, r.socket])).toEqual([false, false]);
    expect(await run({ captureNetwork: false, captureWebviewNetwork: true, captureWebviewWebsocket: true }).then((r) => [r.http, r.socket])).toEqual([false, false]);
    expect(await run({ captureWebviewNetwork: false }).then((r) => [r.http, r.socket])).toEqual([false, true]);
    expect(await run({ captureWebviewWebsocket: false }).then((r) => [r.http, r.socket])).toEqual([true, false]);
    expect(await run({ 'com.bugsee.option.capture.webview.network': false, 'com.bugsee.option.capture.webview.websocket': false }).then((r) => [r.http, r.socket])).toEqual([false, false]);
    expect(await run({ captureWebviewNetwork: true, captureWebviewWebsocket: true }).then((r) => [r.http, r.socket])).toEqual([true, true]);
    // iOS: the platform's own WebSocket global narrows the WebSocket too
    expect(await run({ ios: { captureWebsocket: false } }, 'ios').then((r) => [r.http, r.socket])).toEqual([true, false]);
    expect(await run({ ios: { captureWebsocket: false } }, 'android').then((r) => [r.http, r.socket])).toEqual([true, true]); // Android has no such global (the section is dropped)
  });
  it('a false launch key stops fetch recording for real', async () => {
    const host = makeHost();
    const { mock, bugsee } = make(host);
    await up(bugsee, mock, { captureWebviewNetwork: false });
    await (host.fetch as AnyFn)('https://api.example.com/a');
    await settle();
    expect(sent(mock)).toEqual([]);
  });
  it('setNetworkCapture(false) stops new recording and restores; true brings it back; it never turns capture on against a false launch key', async () => {
    const host = makeHost();
    const original = host.fetch;
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    bugsee.setNetworkCapture(false);
    expect(host.fetch).toBe(original);
    await (host.fetch as AnyFn)('https://api.example.com/off');
    bugsee.setNetworkCapture(true);
    expect(host.fetch).not.toBe(original);
    await (host.fetch as AnyFn)('https://api.example.com/on');
    await settle();
    expect(sent(mock).filter((e) => e['stage'] === 'before').map((e) => e['url'])).toEqual(['https://api.example.com/on']);
    // a false launch key
    const host2 = makeHost();
    const second = make(host2);
    await up(second.bugsee, second.mock, { captureWebviewNetwork: false, captureWebviewWebsocket: false });
    second.bugsee.setNetworkCapture(true);
    expect(host2.XMLHttpRequest).toBe(FakeXhr);
    expect(host2.WebSocket).toBe(FakeSocket);
    // captureNetwork false
    const host3 = makeHost();
    const third = make(host3);
    await up(third.bugsee, third.mock, { captureNetwork: false });
    third.bugsee.setNetworkCapture(true, { bodyUrls: ['https://x/'] });
    expect(host3.XMLHttpRequest).toBe(FakeXhr);
  });
  it('setNetworkCapture before launch is remembered; undefined keeps the switch and sets the options; the options apply at once; a call renews the choice', async () => {
    const host = makeHost({ fetch: vi.fn(async () => response('{"a":1}', { headers: { 'content-type': 'application/json' } })) });
    const { mock, bugsee } = make(host);
    bugsee.setNetworkCapture(false);
    await up(bugsee, mock);
    expect(host.XMLHttpRequest).toBe(FakeXhr); // off before launch: never wrapped
    bugsee.setNetworkCapture(undefined, { bodyUrls: ['https://body.example/'] }); // the switch stays off
    expect(host.XMLHttpRequest).toBe(FakeXhr);
    bugsee.setNetworkCapture(true, { bodyUrls: ['https://body.example/'] });
    await (host.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(sent(mock).find((e) => e['stage'] === 'complete')).toMatchObject({ body: '{"a":1}' });
    bugsee.setNetworkCapture(true); // clears the options
    await (host.fetch as AnyFn)('https://body.example/b');
    await settle();
    expect(sent(mock).filter((e) => e['stage'] === 'complete')[1]!['body']).toBeUndefined();
  });
  it('a call that only changes the options does not wrap again (a layer the page added since stays on top, and an unopened XHR keeps recording)', async () => {
    const host = makeHost();
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    const XHR = host.XMLHttpRequest as new () => InstanceType<typeof FakeXhr>;
    const early = new XHR(); // constructed before the call, opened after it
    const pageLayer = ((...a: unknown[]) => (host.fetch as AnyFn).apply(undefined, a)) as AnyFn;
    const ours = host.fetch;
    host.fetch = pageLayer;
    bugsee.setNetworkCapture(undefined, { denyUrls: ['https://deny.example/'] });
    bugsee.setNetworkCapture(true, { denyUrls: ['https://deny.example/'] });
    expect(host.fetch).toBe(pageLayer);
    expect(host.XMLHttpRequest).toBe(XHR);
    early.open('GET', 'https://x.example/early');
    early.send();
    await settle();
    expect(sent(mock).some((e) => e['url'] === 'https://x.example/early')).toBe(true);
    host.fetch = ours;
    await (host.fetch as AnyFn)('https://deny.example/y');
    await settle();
    expect(sent(mock).some((e) => String(e['url']).includes('deny.example'))).toBe(false);
  });
  it('a global the page made read-only does not fail the launch, and the other captures work', async () => {
    const host = makeHost();
    Object.defineProperty(host, 'XMLHttpRequest', { value: FakeXhr, writable: false, configurable: false });
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    await (host.fetch as AnyFn)('https://x.example/ok');
    await settle();
    expect(sent(mock).map((e) => e['stage'])).toEqual(['before', 'complete']);
  });
  it('invalid arguments throw bugsee.setNetworkCapture.invalid synchronously and change nothing', async () => {
    const host = makeHost();
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    const wrapped = host.fetch;
    for (const args of [['yes'], [1], [null], [true, { webSockets: true }], [true, { denyUrls: 'x' }], [true, null], [false, []], [undefined, { headers: [1] }]] as unknown[][]) {
      expect(() => (bugsee.setNetworkCapture as (...a: unknown[]) => void)(...args), JSON.stringify(args)).toThrow(expect.objectContaining({ code: 'bugsee.setNetworkCapture.invalid' }));
    }
    expect(host.fetch).toBe(wrapped);
  });
  it('stop restores the globals, drops the end of a request in flight, and the next launch wraps again with the remembered choice', async () => {
    let release!: (r: Response) => void;
    const host = makeHost({ fetch: vi.fn(() => new Promise<Response>((r) => (release = r))) });
    const original = host.fetch;
    const { mock, bugsee } = make(host);
    await up(bugsee, mock);
    const p = (host.fetch as AnyFn)('https://api.example.com/slow') as Promise<Response>;
    await settle();
    await bugsee.stop();
    expect(host.fetch).toBe(original);
    release(response('x'));
    await p;
    await settle();
    expect(sent(mock).map((e) => e['stage'])).toEqual(['before']);
    host.fetch = vi.fn(async () => response('x'));
    await up(bugsee, mock);
    await (host.fetch as AnyFn)('https://api.example.com/again');
    await settle();
    expect(sent(mock).filter((e) => e['url'] === 'https://api.example.com/again')).toHaveLength(1);
  });
  it('a failed launch wraps nothing', async () => {
    const host = makeHost();
    const original = host.fetch;
    const { mock, bugsee } = make(host);
    mock.rejects['launch'] = new Error('x');
    await expect(bugsee.launch(TOKEN, { captureCrashSignals: 128 })).rejects.toThrow();
    expect(host.fetch).toBe(original);
    expect(host.XMLHttpRequest).toBe(FakeXhr);
    expect(host.WebSocket).toBe(FakeSocket);
  });
  it('events raised while the SDK is not `launched` are not recorded (the channel would flush them into the next launch)', async () => {
    const host = makeHost();
    const { mock, bugsee } = make(host);
    await bugsee.launch(TOKEN, { captureCrashSignals: 128 }); // no status event yet
    await (host.fetch as AnyFn)('https://api.example.com/early');
    await settle();
    expect(sent(mock)).toEqual([]);
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    await (host.fetch as AnyFn)('https://api.example.com/late');
    await settle();
    expect(sent(mock).filter((e) => e['stage'] === 'before')).toHaveLength(1);
  });
  it('the typed size limit and body-without-type options are honoured, capped at 20480', async () => {
    const host = makeHost({ fetch: vi.fn(async () => response('x'.repeat(100), { headers: { 'content-type': 'text/plain' } })) });
    const { mock, bugsee } = make(host);
    await up(bugsee, mock, { captureNetworkBodySizeLimit: 50 });
    bugsee.setNetworkCapture(true, { bodyUrls: ['https://body.example/'] });
    await (host.fetch as AnyFn)('https://body.example/a');
    await settle();
    expect(sent(mock).find((e) => e['stage'] === 'complete')!['body']).toBe('x'.repeat(50));
  });
  it('bursts are rate limited and counted in one diagnostic', async () => {
    const lines: string[] = [];
    const host = makeHost();
    const { mock, bugsee } = make(host, { sink: (l) => lines.push(l) });
    await up(bugsee, mock);
    for (let i = 0; i < 130; i += 1) void (host.fetch as AnyFn)(`https://api.example.com/${i}`);
    await settle();
    await bugsee.stop(); // flushes the dropped count
    expect(sent(mock).filter((e) => e['stage'] === 'before').length).toBeLessThanOrEqual(101);
    expect(lines.some((l) => /networkCapture dropped \d+$/.test(l))).toBe(true);
  });
});

describe('WebView launch keys (A53)', () => {
  const facades: Array<{ stop(): Promise<void> }> = [];
  afterEach(async () => {
    for (const f of facades.splice(0)) await f.stop().catch(() => undefined);
  });
  function make(over: { platform?: string; sink?: (l: string) => void } = {}) {
    const host = makeHost();
    const mock = new MockBridge();
    const bugsee = createBugsee({
      bridge: mock.bridge,
      platform: over.platform ?? 'android',
      window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
      ready: () => Promise.resolve(),
      eventTarget: { addEventListener() {}, removeEventListener() {} },
      navigation: () => ({}),
      network: () => host,
      ...(over.sink ? { sink: over.sink } : {}),
    });
    facades.push(bugsee);
    return { host, mock, bugsee };
  }
  const forwarded = (mock: MockBridge): Record<string, unknown> => JSON.parse((mock.named('launch')[0]!.args as { optionsJson: string }).optionsJson) as Record<string, unknown>;
  const ALL = ['network', 'websocket', 'logs', 'breadcrumbs', 'view-hierarchy', 'errors'];

  it('all six keys (raw) are accepted, never forwarded to the SDK, and never refuse a launch', async () => {
    const { mock, bugsee } = make();
    const options: Record<string, boolean> = { captureCrashSignals: true } as never;
    delete (options as Record<string, unknown>)['captureCrashSignals'];
    for (const n of ALL) options[`com.bugsee.option.capture.webview.${n}`] = false;
    await bugsee.launch(TOKEN, options as never);
    expect(Object.keys(forwarded(mock)).filter((k) => k.includes('capture.webview.') && ALL.some((n) => k.endsWith(`.${n}`)))).toEqual([]);
  });
  it('the typed names are accepted too, undefined means not set, and logs, breadcrumbs and errors are not forwarded and do not affect network capture', async () => {
    const { mock, bugsee, host } = make();
    await bugsee.launch(TOKEN, { captureWebviewLogs: false, captureWebviewBreadcrumbs: false, captureWebviewErrors: false, captureWebviewViewHierarchy: false, captureWebviewNetwork: undefined });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    expect(Object.keys(forwarded(mock)).some((k) => k.includes('webview.logs') || k.includes('webview.errors'))).toBe(false);
    expect(host.XMLHttpRequest).not.toBe(FakeXhr); // network still on
  });
  it('a value that is not a boolean, or a typed name and its raw key that differ, rejects bugsee.launch.invalid naming the key only', async () => {
    const lines: string[] = [];
    const { bugsee, mock } = make({ sink: (l) => lines.push(l) });
    await expect(bugsee.launch(TOKEN, { captureWebviewNetwork: 'no' } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(bugsee.launch(TOKEN, { 'com.bugsee.option.capture.webview.logs': undefined } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(bugsee.launch(TOKEN, { captureWebviewNetwork: true, 'com.bugsee.option.capture.webview.network': false } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    expect(lines.filter((l) => l.includes('rejected')).map((l) => l.replace(/^bugsee: /, ''))).toEqual([
      'launch.options rejected com.bugsee.option.capture.webview.network',
      'launch.options rejected com.bugsee.option.capture.webview.logs',
      'launch.options rejected com.bugsee.option.capture.webview.network',
    ]);
    expect(mock.named('launch')).toEqual([]);
    // the same value twice is fine
    await bugsee.launch(TOKEN, { captureWebviewNetwork: false, 'com.bugsee.option.capture.webview.network': false } as never);
    expect(mock.named('launch')).toHaveLength(1);
  });
  it('a bare relaunch replays the keys; a relaunch with options replaces them; a rejected relaunch leaves the SDK alone', async () => {
    const { mock, bugsee, host } = make();
    await bugsee.launch(TOKEN, { captureWebviewNetwork: false });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    expect(host.XMLHttpRequest).toBe(FakeXhr);
    await bugsee.relaunch();
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    expect(host.XMLHttpRequest).toBe(FakeXhr); // replayed
    await expect(bugsee.relaunch({ captureWebviewNetwork: 3 } as never)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
    expect(mock.named('stop')).toHaveLength(1); // only the first relaunch stopped it
    await bugsee.relaunch({ captureWebviewWebsocket: false });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    expect(host.XMLHttpRequest).not.toBe(FakeXhr); // the new set replaced the old: network is back on
    expect(host.WebSocket).toBe(FakeSocket);
  });
  it('the web path accepts and checks them like launch', async () => {
    const { bugsee } = make({ platform: 'web' });
    await expect(bugsee.launch(TOKEN, { captureWebviewNetwork: false })).resolves.toBeUndefined();
    await expect(bugsee.launch(TOKEN, { captureWebviewNetwork: 'x' } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
    await expect(bugsee.relaunch({ 'com.bugsee.option.capture.webview.errors': 1 } as never)).rejects.toMatchObject({ code: 'bugsee.relaunch.invalid' });
  });
  it('an unknown webview key is still refused by the gate', async () => {
    const { bugsee } = make();
    await expect(bugsee.launch(TOKEN, { 'com.bugsee.option.capture.webview.nonsense': false } as never)).rejects.toMatchObject({ code: 'bugsee.launch.invalid' });
  });
  it('one diagnostic per launch on Android when a false WebView key stops only the wrapper (the SDK\'s own capture continues)', async () => {
    const lines: string[] = [];
    const { bugsee } = make({ sink: (l) => lines.push(l) });
    await bugsee.launch(TOKEN, { captureWebviewNetwork: false, captureWebviewWebsocket: false });
    expect(lines.filter((l) => l.includes('captureWebviewNetwork'))).toHaveLength(1);
    expect(lines.find((l) => l.includes('captureWebviewNetwork'))).toBe('bugsee: launch.options captureWebviewNetwork,captureWebviewWebsocket false wrapperOnly');
    await bugsee.stop();
  });
  it('no diagnostic when the global option is false, the SDK\'s in-page script is off, on iOS, or the keys are true', async () => {
    for (const [platform, options] of [
      ['android', { captureNetwork: false, captureWebviewNetwork: false }],
      ['android', { captureWebviewAdvanced: false, captureWebviewNetwork: false }],
      ['ios', { captureWebviewNetwork: false }],
      ['android', { captureWebviewNetwork: true }],
      ['android', {}],
    ] as Array<[string, Record<string, unknown>]>) {
      const lines: string[] = [];
      const { bugsee } = make({ platform, sink: (l) => lines.push(l) });
      await bugsee.launch(TOKEN, options as never);
      expect(lines.filter((l) => l.includes('wrapper')), JSON.stringify([platform, options])).toEqual([]);
      await bugsee.stop();
    }
  });
});
