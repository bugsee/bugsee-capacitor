// WebView network capture in the wrapper (contract A53). After a successful launch the facade wraps `fetch`, `XMLHttpRequest` and `WebSocket`
// of the page and hands each event to the existing network channel (`channelNetworkEvent`, A2), so the JS network filter and the native
// filter apply to it. Nothing is patched before launch, after a failed launch, or when the launch options say so; `stop()` restores the globals.
//
// Rules (this runs inside the application's own network calls):
//  * observe only: the original runs first, its outcome is returned untouched (same promise, same rejection), all recording is inside `try`
//    and a branch of the original promise that never rejects, so nothing can raise an `unhandledrejection` or change the app's behaviour.
//  * one recorder per request: a request Capacitor's native HTTP layer performs (CapacitorHttp) is recorded by the native SDK and skipped here;
//    `routedNatively` mirrors Capacitor's routing rules. The `/_capacitor_http_interceptor_` URL is never reported.
//  * privacy: bodies are off unless the URL is allow-listed, headers are allow-listed with a deny pattern, URLs lose credentials, fragment and
//    sensitive query values; WebSocket is connection metadata only (no frame payloads).
//  * bounded: bodies are read from a clone with a bounded reader and a 5 s limit; the facade supplies the rate limits and budgets (`NetworkSink`).
//  * no timestamps are sent (the channel stamps events on arrival); durations are measured here with a monotonic clock and sent in `timings`.
import type { NetworkEventData, Outcome } from './core/index.js';
import { monotonicNow } from './console-capture.js';

export interface NetworkCaptureOptions {
  /** URLs never recorded: a string is a prefix of the absolute (redacted) URL, a RegExp is tested against it (its `g` and `y` flags are ignored). */
  readonly denyUrls?: readonly (string | RegExp)[];
  /** URLs whose request and response bodies may be recorded (same matching as `denyUrls`). Bodies are off for every other URL. */
  readonly bodyUrls?: readonly (string | RegExp)[];
  /** Header names recorded in addition to `content-type`, `content-length` and `accept` (a name matching the deny pattern is never recorded). */
  readonly headers?: readonly string[];
}

type UrlMatcher = string | RegExp;
export interface ResolvedNetworkOptions {
  readonly denyUrls: readonly UrlMatcher[];
  readonly bodyUrls: readonly UrlMatcher[];
  readonly headers: ReadonlySet<string>;
}

export const NO_NETWORK_OPTIONS: ResolvedNetworkOptions = Object.freeze({ denyUrls: [], bodyUrls: [], headers: new Set<string>() });

const toStringTag = (v: unknown): string => Object.prototype.toString.call(v);

/** Checks and copies the options of `setNetworkCapture`; undefined when the object has an unknown key or a wrong type. */
export function parseNetworkCaptureOptions(given: unknown): ResolvedNetworkOptions | undefined {
  try {
    if (given === undefined) return NO_NETWORK_OPTIONS;
    if (given === null || typeof given !== 'object' || Array.isArray(given)) return undefined;
    const read = given as Record<string, unknown>;
    for (const key of Object.keys(read)) if (key !== 'denyUrls' && key !== 'bodyUrls' && key !== 'headers') return undefined;
    const matchers = (value: unknown): UrlMatcher[] | undefined => {
      if (value === undefined) return [];
      if (!Array.isArray(value)) return undefined;
      const out: UrlMatcher[] = [];
      for (let i = 0; i < value.length; i += 1) {
        const item: unknown = value[i];
        if (typeof item === 'string') out.push(item);
        else if (toStringTag(item) === '[object RegExp]') {
          const re = item as RegExp;
          out.push(new RegExp(re.source, re.flags.replace(/[gy]/g, '')));
        } else return undefined;
      }
      return out;
    };
    const denyUrls = matchers(read['denyUrls']);
    const bodyUrls = matchers(read['bodyUrls']);
    const rawHeaders = read['headers'];
    const headers = new Set<string>();
    if (rawHeaders !== undefined) {
      if (!Array.isArray(rawHeaders)) return undefined;
      for (let i = 0; i < rawHeaders.length; i += 1) {
        const name: unknown = rawHeaders[i];
        if (typeof name !== 'string') return undefined;
        headers.add(name.toLowerCase());
      }
    }
    if (!denyUrls || !bodyUrls) return undefined;
    return { denyUrls, bodyUrls, headers };
  } catch {
    return undefined; // a throwing getter or Proxy
  }
}

// ---- constants ----------------------------------------------------------------------------------------------------------------

export const MECHANISM_FETCH = 'webview-fetch';
export const MECHANISM_XHR = 'webview-xhr';
export const MECHANISM_WEBSOCKET = 'webview-websocket';
/** Body size cap in JS, whatever the launch option says (the native default). */
export const MAX_BODY_SIZE = 20480;
export const BODY_READ_LIMIT_MS = 5000;
const MAX_HEADERS = 32;
const MAX_HEADER_NAME = 64;
const MAX_HEADER_VALUE = 256;
const MAX_INT = 2147483647;
export const INTERCEPTOR_PATH = '/_capacitor_http_interceptor_';
const REDACTED = '<redacted>';
export const NETWORK_SLOT = Symbol.for('com.bugsee.capacitor.network');

// ---- text helpers -------------------------------------------------------------------------------------------------------------

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // never inside a surrogate pair
  return text.slice(0, end);
}

/** UTF-8 length of a string (a lone surrogate counts 3, as the encoder's replacement character). */
export function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

/** The longest prefix of `text` whose UTF-8 length is at most `maxBytes` (never inside a surrogate pair). */
export function cutUtf8(text: string, maxBytes: number): string {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    let step = 1;
    let bytes: number;
    if (c < 0x80) bytes = 1;
    else if (c < 0x800) bytes = 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes = 4;
      step = 2;
    } else bytes = 3;
    if (n + bytes > maxBytes) return text.slice(0, i);
    n += bytes;
    i += step - 1;
  }
  return text;
}

// ---- URL redaction ------------------------------------------------------------------------------------------------------------

const SENSITIVE_EXACT = new Set(['pass', 'pin', 'sid', 'sig', 'auth', 'authorization', 'key', 'code', 'jwt', 'otp', 'bearer', 'state', 'credit_card', 'creditcard', 'card_number', 'cardnumber', 'cvv', 'cvv2', 'cvc', 'ssn', 'social_security', 'private_key', 'privatekey', 'phpsessid']);
const SENSITIVE_CONTAINS = ['token', 'secret', 'password', 'passwd', 'passcode', 'session', 'apikey', 'api_key', 'api-key', 'signature', 'credential'];
const SENSITIVE_SUFFIX = ['_key', '-key', '_code', '_otp'];

/** True for a query key whose value is replaced (case-insensitive; contract A53). */
export function isSensitiveQueryKey(rawKey: string): boolean {
  let key = rawKey;
  try {
    key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
  } catch {
    // the raw text is tested
  }
  key = key.toLowerCase();
  if (SENSITIVE_EXACT.has(key)) return true;
  for (const part of SENSITIVE_CONTAINS) if (key.includes(part)) return true;
  for (const end of SENSITIVE_SUFFIX) if (key.endsWith(end)) return true;
  return false;
}

/** A URL with credentials and fragment removed and the values of sensitive query keys replaced by `<redacted>`. Path segments are not redacted. */
export function redactParsedUrl(url: URL): string {
  let search = '';
  const raw = url.search;
  if (raw.length > 1) {
    const parts = raw.slice(1).split('&');
    search =
      '?' +
      parts
        .map((pair) => {
          const eq = pair.indexOf('=');
          if (eq < 0) return pair;
          return isSensitiveQueryKey(pair.slice(0, eq)) ? `${pair.slice(0, eq)}=${REDACTED}` : pair;
        })
        .join('&');
  }
  return `${url.protocol}//${url.host}${url.pathname}${search}`;
}

/** True when the URL's host is `bugsee.com` or ends in `.bugsee.com`: the SDK's own endpoints are never captured. */
export function isOwnHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return h === 'bugsee.com' || h.endsWith('.bugsee.com');
}

// Schemes that carry content or nothing on the network: never recorded.
const SKIPPED_SCHEMES = new Set(['data:', 'blob:', 'about:', 'javascript:']);

function parseUrl(raw: string, base: string | undefined): URL | undefined {
  try {
    const url = base === undefined ? new URL(raw) : new URL(raw, base);
    return SKIPPED_SCHEMES.has(url.protocol) ? undefined : url;
  } catch {
    return undefined;
  }
}

function matches(list: readonly UrlMatcher[], url: string): boolean {
  for (const item of list) {
    try {
      if (typeof item === 'string' ? url.startsWith(item) : item.test(url)) return true;
    } catch {
      // a matcher that throws matches nothing
    }
  }
  return false;
}

// ---- headers ------------------------------------------------------------------------------------------------------------------

const HEADER_DENY_EXACT = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'forwarded', 'x-forwarded-for', 'x-real-ip']);
const HEADER_DENY_CONTAINS = ['token', 'secret', 'session', 'password', 'passwd', 'apikey', 'api-key', 'api_key', 'credential', 'signature', 'csrf', 'xsrf'];
const HEADER_BASE = new Set(['content-type', 'content-length', 'accept']);

/** True for a header name that is never recorded, even when the app names it. */
export function isDeniedHeader(name: string): boolean {
  const n = name.toLowerCase();
  if (HEADER_DENY_EXACT.has(n)) return true;
  for (const part of HEADER_DENY_CONTAINS) if (n.includes(part)) return true;
  return false;
}

export function isRecordedHeader(name: string, extra: ReadonlySet<string>): boolean {
  const n = name.toLowerCase();
  return !isDeniedHeader(n) && (HEADER_BASE.has(n) || extra.has(n));
}

class HeaderBag {
  private readonly map = new Map<string, string>();
  constructor(private readonly extra: ReadonlySet<string>) {}
  add(rawName: string, value: string): void {
    const name = rawName.toLowerCase();
    if (!isRecordedHeader(name, this.extra)) return;
    const key = cut(name, MAX_HEADER_NAME);
    const prior = this.map.get(key);
    if (prior === undefined && this.map.size >= MAX_HEADERS) return;
    this.map.set(key, cut(prior === undefined ? value : `${prior}, ${value}`, MAX_HEADER_VALUE));
  }
  get size(): number {
    return this.map.size;
  }
  get(name: string): string | undefined {
    return this.map.get(name);
  }
  toObject(): Record<string, string> | undefined {
    if (this.map.size === 0) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of this.map) out[k] = v;
    return out;
  }
}

/** Reads every header (not only the recorded ones) of a `Headers`-like object into `bag` and returns a reader for single values (content-type, content-length, encoding). */
interface HeadersLike {
  forEach?: (cb: (value: string, name: string) => void) => void;
  get?: (name: string) => string | null;
}

function readHeaders(headers: unknown, extra: ReadonlySet<string>): HeaderBag {
  const bag = new HeaderBag(extra);
  try {
    const h = headers as HeadersLike | undefined;
    if (h && typeof h.forEach === 'function') h.forEach((value, name) => bag.add(String(name), String(value)));
  } catch {
    // unreadable headers are recorded as none
  }
  return bag;
}

function headerValue(headers: unknown, name: string): string | undefined {
  try {
    const h = headers as HeadersLike | undefined;
    const v = typeof h?.get === 'function' ? h.get(name) : null;
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

// ---- Capacitor's routing rules ---------------------------------------------------------------------------------------------------

export type RouteKind = 'fetch' | 'xhr';
/** What the `fetch` resource argument was: `Capacitor`'s patched fetch branches on it. */
export type FetchShape = 'string' | 'url' | 'request' | 'other';

export interface RoutingContext {
  /** `Capacitor.getServerUrl()` without a trailing slash (what Capacitor compares with); undefined: unknown. */
  readonly serverUrl: string | undefined;
  /** Capacitor 6.2.4 has no `URL` branch for a GET `fetch`: there a URL object goes to CapacitorHttp whatever its scheme. Default true (the newer versions). */
  readonly urlBranch?: boolean;
  /** `fetch` only. Default `string`. */
  readonly shape?: FetchShape;
  readonly platform?: string;
}

/** Capacitor's `isRelativeOrProxyUrl`, on the raw string. */
export function isRelativeOrProxyUrl(url: unknown): boolean {
  if (typeof url !== 'string') return true;
  return !url || !(url.startsWith('http:') || url.startsWith('https:')) || url.indexOf(INTERCEPTOR_PATH) > -1;
}

const GET_LIKE = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

/** True when `resolvedUrl` is a request to Capacitor's native interceptor (the server's origin, path starting with the interceptor path). */
export function isInterceptorRequest(resolvedUrl: string, serverUrl: string | undefined): boolean {
  if (serverUrl === undefined) return false;
  return resolvedUrl.startsWith(serverUrl + INTERCEPTOR_PATH);
}

/** The real URL behind an interceptor URL (`u` decoded, absolute http(s) only), or undefined. For the skip decision and diagnostics: never put into an event. */
export function interceptorTarget(resolvedUrl: string): string | undefined {
  try {
    const u = new URL(resolvedUrl);
    if (!u.pathname.startsWith(INTERCEPTOR_PATH)) return undefined;
    const real = u.searchParams.get('u');
    return real !== null && /^https?:\/\//i.test(real) ? real : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when Capacitor's HTTP layer (enabled) hands the request to the native stack, which records it itself, so JS skips it. Mirrors the bridge
 * scripts of Capacitor 6.2.4 and 8.x (checked by a drift test): `rawUrl` is the string the app gave (`fetch`: the resource text, `Request.url`
 * for a Request; `xhr`: the `open` argument), `resolvedUrl` that resolved against the page. Only meaningful while CapacitorHttp is enabled.
 */
export function routedNatively(kind: RouteKind, method: string, rawUrl: string, resolvedUrl: string, ctx: RoutingContext): boolean {
  const server = ctx.serverUrl;
  const upper = String(method).toLocaleUpperCase();
  if (kind === 'fetch') {
    // The WebView performs a request to its own server; Capacitor's own interceptor request is performed by the native layer.
    if (server !== undefined && resolvedUrl.startsWith(`${server}/`)) return isInterceptorRequest(resolvedUrl, server);
    if (!GET_LIKE.has(upper)) return true; // every other method goes to CapacitorHttp.request, whatever the scheme
    const shape = ctx.shape ?? 'string';
    if (shape === 'other') return true;
    if (shape === 'url' && ctx.urlBranch === false) return true;
    if (isRelativeOrProxyUrl(rawUrl)) return false; // left unchanged: the WebView performs it
    return true; // the GET interceptor path is performed (and recorded) natively on both platforms (seen on an iPhone and an Android device)
  }
  // XMLHttpRequest: the raw string given to `open`, no resolving and no server check (one test resolves it, for the interceptor).
  if (isInterceptorRequest(resolvedUrl, server)) return true;
  if (isRelativeOrProxyUrl(rawUrl)) return false;
  return true; // GET-like requests go through the native interceptor, the others through CapacitorHttp: both are native
}

// ---- environment --------------------------------------------------------------------------------------------------------------

type Fn = (...args: unknown[]) => unknown;
type Ctor = new (...args: unknown[]) => object;
const apply = Reflect.apply;

export interface NetworkHost {
  fetch?: unknown;
  XMLHttpRequest?: unknown;
  WebSocket?: unknown;
  location?: { href?: unknown; origin?: unknown };
  document?: { baseURI?: unknown };
  Capacitor?: { getServerUrl?: () => unknown };
  CapacitorNativeConfig?: { httpEnabled?: unknown };
  CapacitorHttpAndroidInterface?: { isEnabled?: () => unknown };
  CapacitorWebFetch?: unknown;
  CapacitorWebXMLHttpRequest?: { fullObject?: unknown };
  addEventListener?: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void) => void;
}

export function globalNetworkHost(): NetworkHost {
  return globalThis as unknown as NetworkHost;
}

/** What the facade gives the recorder: the limits, and the one way an event leaves. */
export interface NetworkSink {
  /** One unit per HTTP request (token bucket, breaker and filter budget, counted per request). False: the request is not recorded. */
  admitRequest(): boolean;
  /** One unit per WebSocket event (its own bucket). */
  admitSocket(): boolean;
  /** Submits one event through the channel. Undefined: refused (stopped, not launched, budget): nothing was sent. Never rejects. */
  send(event: NetworkEventData): Promise<Outcome> | undefined;
}

export interface NetworkCaptureConfig {
  readonly platform: string;
  /** Wrap `fetch` and `XMLHttpRequest`. */
  readonly http: boolean;
  /** Wrap `WebSocket`. */
  readonly websocket: boolean;
  readonly options: ResolvedNetworkOptions;
  /** `captureNetworkBodySizeLimit`, already clamped to `MAX_BODY_SIZE`. */
  readonly bodySizeLimit: number;
  /** `captureNetworkBodyWithoutType`. */
  readonly bodyWithoutType: boolean;
}

/** The restore function of an install; `update` swaps the options in effect without touching the globals. */
export type NetworkInstall = (() => void) & { update(options: ResolvedNetworkOptions): void };

export interface NetworkCapture {
  /** Wraps the globals the config asks for; returns the restore function (idempotent). Requests already recorded still send their events after it, until the facade ends them through `sink.send`. */
  install(config: NetworkCaptureConfig, sink: NetworkSink): NetworkInstall;
  /** Runs `fn` with capture paused: requests made inside it (the customer's network filter, the diagnostic sink) run the original only. */
  suppress<T>(fn: () => T): T;
}

interface WrapperEntry {
  live: boolean;
  readonly original: unknown;
}
interface Slot {
  readonly wrappers: WeakMap<object, WrapperEntry>;
  iosHeuristic?: boolean;
}

function slotOf(host: NetworkHost): Slot {
  const h = host as unknown as Record<symbol, unknown>;
  const existing = h[NETWORK_SLOT] as Slot | undefined;
  if (existing && existing.wrappers instanceof WeakMap) return existing;
  const created: Slot = { wrappers: new WeakMap() };
  try {
    Object.defineProperty(h, NETWORK_SLOT, { value: created, configurable: true, writable: true, enumerable: false });
  } catch {
    // a frozen host: this copy still works on its own
  }
  return created;
}

let idCounter = 0;
const idPrefix = Math.random().toString(36).slice(2, 8);
function nextId(): string {
  idCounter += 1;
  return `wv-${idPrefix}-${idCounter.toString(36)}`;
}

function errorName(error: unknown): string {
  try {
    if (error !== null && typeof error === 'object') {
      const name = (error as { name?: unknown }).name;
      if (typeof name === 'string' && name !== '') return cut(name, 64);
    }
  } catch {
    // an unreadable name
  }
  return 'Error';
}

function toDuration(startedAt: number): number {
  const d = monotonicNow() - startedAt;
  return Number.isFinite(d) && d >= 0 ? Math.round(d * 10) / 10 : 0;
}

// ---- request description ------------------------------------------------------------------------------------------------------

interface BodyInfo {
  body?: string;
  bodyByteSize?: number;
  bodyAbsenceReason?: string;
}

const TEXT_TYPE = /^(?:text\/|application\/(?:json|xml|x-www-form-urlencoded)\b|[^;]*\+(?:json|xml)\b)/i;
const STREAMING_TYPE = /^(?:text\/event-stream|application\/x-ndjson|application\/stream\+json|multipart\/x-mixed-replace)\b/i;

/** What to do with a body of this content type: read it, or the reason it is not recorded. */
function bodyTypeVerdict(contentType: string | undefined, withoutType: boolean): 'read' | 'unsupported_content_type' | 'no_content_type' {
  const type = contentType === undefined ? '' : contentType.trim();
  if (type === '') return withoutType ? 'read' : 'no_content_type';
  if (STREAMING_TYPE.test(type)) return 'unsupported_content_type';
  return TEXT_TYPE.test(type) ? 'read' : 'unsupported_content_type';
}

function isUrlSearchParams(v: unknown): boolean {
  return toStringTag(v) === '[object URLSearchParams]';
}

/** The request body as recorded: only a string or URLSearchParams is read (others: `unsupported_content_type`), against the cap. Never touches a stream. */
function describeRequestBody(body: unknown, contentType: string | undefined, limit: number, withoutType: boolean): BodyInfo | undefined {
  if (body === undefined || body === null) return undefined;
  let text: string | undefined;
  let type = contentType;
  try {
    if (typeof body === 'string') {
      text = body;
      if (type === undefined) type = 'text/plain;charset=UTF-8'; // what the browser sends
    } else if (isUrlSearchParams(body)) {
      text = (body as { toString(): string }).toString();
      if (type === undefined) type = 'application/x-www-form-urlencoded;charset=UTF-8';
    }
  } catch {
    return { bodyAbsenceReason: 'cant_read_data' };
  }
  if (text === undefined) return { bodyAbsenceReason: 'unsupported_content_type' };
  const verdict = bodyTypeVerdict(type, withoutType);
  if (verdict !== 'read') return { bodyAbsenceReason: verdict };
  const size = utf8Length(text);
  if (size > limit) return { bodyAbsenceReason: 'size_too_large' };
  return { body: text, ...(size <= MAX_INT ? { bodyByteSize: size } : {}) };
}

/** Reads at most `limit` bytes of the clone's body; stops (and cancels) at the cap or when `limitMs` passes. */
async function readCloneBody(clone: unknown, limit: number, limitMs: number): Promise<BodyInfo> {
  const stream = (clone as { body?: { getReader?: () => unknown } | null }).body;
  if (stream === null || stream === undefined) return { bodyAbsenceReason: 'no_data' };
  if (typeof stream.getReader !== 'function') return { bodyAbsenceReason: 'cant_read_data' };
  const reader = stream.getReader() as { read(): Promise<{ done: boolean; value?: unknown }>; cancel(): Promise<unknown> };
  const Decoder = (globalThis as { TextDecoder?: new () => { decode(input?: Uint8Array, options?: { stream?: boolean }): string } }).TextDecoder;
  if (!Decoder) {
    void reader.cancel().catch(() => undefined);
    return { bodyAbsenceReason: 'cant_read_data' };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  let capped = false;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), limitMs);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    for (;;) {
      const step = await Promise.race([reader.read(), deadline]);
      if (step === 'timeout') {
        timedOut = true;
        break;
      }
      if (step.done) break;
      const value = step.value;
      if (!(value instanceof Uint8Array)) {
        void reader.cancel().catch(() => undefined);
        return { bodyAbsenceReason: 'cant_read_data' };
      }
      if (total + value.byteLength > limit) {
        chunks.push(value.subarray(0, limit - total));
        total = limit;
        capped = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    void reader.cancel().catch(() => undefined);
    return { bodyAbsenceReason: 'cant_read_data' };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (capped || timedOut) void reader.cancel().catch(() => undefined);
  if (total === 0 && !capped) return { bodyAbsenceReason: timedOut ? 'cant_read_data' : 'no_data' };
  const joined = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    joined.set(c, at);
    at += c.byteLength;
  }
  const decoder = new Decoder();
  // A body cut in the middle of a character leaves the incomplete bytes out (stream mode, no flush).
  const text = decoder.decode(joined, { stream: capped || timedOut });
  return { body: text, ...(capped || timedOut ? {} : { bodyByteSize: total }) };
}

function contentLengthOf(headers: unknown): number | undefined {
  const raw = headerValue(headers, 'content-length');
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return undefined;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) ? n : undefined;
}

function plainEncoding(headers: unknown): boolean {
  const enc = headerValue(headers, 'content-encoding');
  return enc === undefined || enc.trim() === '' || enc.trim().toLowerCase() === 'identity';
}

// ---- the recorder -------------------------------------------------------------------------------------------------------------

interface RequestRecord {
  readonly id: string;
  readonly startedAt: number;
  readonly page: number;
  /** Resolves true when the submit of `before` settled and the filter kept it; false when it was dropped (the whole request is then dropped). */
  readonly before: Promise<boolean>;
  done: boolean;
}

interface Described {
  /** The redacted absolute URL: what an event carries. */
  readonly url: string;
  /** The resolved URL (unredacted), for routing and the redirect comparison. */
  readonly resolved: string;
  readonly bodiesAllowed: boolean;
}

interface SocketRecord {
  pageHidden(): void;
}

interface Ctx {
  readonly host: NetworkHost;
  readonly slot: Slot;
  readonly cfg: NetworkCaptureConfig;
  /** The options now in effect (`update` replaces them). */
  readonly options: ResolvedNetworkOptions;
  readonly sink: NetworkSink;
  readonly restores: Array<() => void>;
  readonly sockets: Set<SocketRecord>;
  /** Not restored, and not inside `suppress`. */
  active(): boolean;
  pageEpoch(): number;
  base(): string | undefined;
  serverUrl(): string | undefined;
  unwrap(fn: unknown): unknown;
  isLiveOurs(fn: unknown): boolean;
  route(kind: RouteKind, method: string, raw: string, resolved: string, shape: FetchShape, urlBranch: boolean): boolean;
  describe(raw: string, socket?: boolean): Described | undefined;
  begin(before: NetworkEventData, startedAt?: number): RequestRecord | undefined;
  finish(record: RequestRecord, event: NetworkEventData): void;
  detachPageHide(): void;
}

function stripFragment(href: string): string {
  const i = href.indexOf('#');
  return i < 0 ? href : href.slice(0, i);
}

function outcomeEvent(record: RequestRecord, mechanism: string, kind: 'abort' | 'error', name: string): NetworkEventData {
  return {
    stage: kind,
    id: record.id,
    mechanism,
    ...(kind === 'error' ? { errorShortMessage: name, errorDescription: name } : {}),
    timings: { duration: toDuration(record.startedAt) },
  };
}

function beforeEvent(id: string, mechanism: string, method: string, url: string, bag: HeaderBag, body: BodyInfo | undefined): NetworkEventData {
  const event: NetworkEventData = { stage: 'before', id, mechanism, method: cut(method.toUpperCase(), 32), url };
  const headers = bag.toObject();
  if (headers) event['headers'] = headers;
  if (body) Object.assign(event, body);
  return event;
}

/** The status the A2 schema accepts: 0 (none) or 100 to 599. */
function statusOf(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : 0;
}

// ---- fetch --------------------------------------------------------------------------------------------------------------------

interface FetchPrepared {
  readonly before: NetworkEventData;
  readonly described: Described;
  /** The request's `AbortSignal`, when it has one: an abort with a custom reason rejects with that reason, not an `AbortError`. */
  readonly signal: unknown;
}

function wrapFetch(ctx: Ctx): void {
  const current = ctx.host.fetch;
  if (typeof current !== 'function' || ctx.isLiveOurs(current)) return;
  const original = current as Fn;
  const entry: WrapperEntry = { live: true, original };
  let urlBranch = true; // Capacitor 6.2.4 has none; read from the source of the fetch Capacitor installed
  try {
    // Only Capacitor's own patched fetch can show the version: when the source is not Capacitor's (another wrapper sits on top), a URL object is
    // recorded (a possible duplicate on 6.2.4, never a lost request).
    const text = Function.prototype.toString.call(ctx.unwrap(current));
    urlBranch = /instanceof\s+URL/.test(text) || !/CapacitorHttp/.test(text);
  } catch {
    // keep the default: an unknown fetch is recorded
  }
  const cfg = ctx.cfg;
  // Reads what can be read twice: a `Headers`, an array of pairs or a plain object. A one-shot iterable (a Map iterator, a generator) is left alone, because
  // reading it here would hand the original `fetch` an empty one.
  const headersOf = (value: unknown): unknown => {
    try {
      if (toStringTag(value) === '[object Headers]') return value;
      const proto = value !== null && typeof value === 'object' ? (Object.getPrototypeOf(value) as unknown) : undefined;
      if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return undefined;
      const H = (globalThis as { Headers?: new (init?: unknown) => unknown }).Headers;
      return H ? new H(value) : undefined;
    } catch {
      return undefined;
    }
  };
  const prepare = (args: unknown[]): FetchPrepared | undefined => {
    const resource = args[0];
    const init = args[1] as { method?: unknown; headers?: unknown; body?: unknown; signal?: unknown } | undefined | null;
    const isRequest = resource !== null && typeof resource === 'object' && typeof (resource as { url?: unknown }).url === 'string' && typeof (resource as { method?: unknown }).method === 'string';
    let shape: FetchShape;
    let raw: string;
    let method = 'GET';
    if (typeof resource === 'string') {
      shape = 'string';
      raw = resource;
    } else if (toStringTag(resource) === '[object URL]') {
      shape = 'url';
      raw = String((resource as { href?: unknown }).href);
    } else if (isRequest) {
      shape = 'request';
      raw = (resource as { url: string }).url;
      method = (resource as { method: string }).method;
    } else {
      shape = 'other';
      raw = String(resource); // `new Request(x)` stringifies
    }
    if (init !== null && typeof init === 'object' && typeof init.method === 'string') method = init.method;
    const described = ctx.describe(raw);
    if (!described) return undefined;
    // CapacitorHttp ownership, on the raw and resolved URL (never the redacted one); an interceptor URL is never reported.
    if (ctx.route('fetch', method, raw, described.resolved, shape, urlBranch)) return undefined;
    if (isInterceptorRequest(described.resolved, ctx.serverUrl())) return undefined;
    const hasInitHeaders = init !== null && typeof init === 'object' && init.headers !== undefined;
    const source = hasInitHeaders ? headersOf((init as { headers: unknown }).headers) : isRequest ? (resource as { headers?: unknown }).headers : undefined;
    const bag = readHeaders(source, ctx.options.headers);
    let body: BodyInfo | undefined;
    if (described.bodiesAllowed) {
      let arg: unknown = init !== null && typeof init === 'object' ? init.body : undefined;
      if (arg === undefined && shape === 'request') arg = (resource as { body?: unknown }).body === null ? undefined : { stream: true }; // a Request's own body is a stream: never read
      body = describeRequestBody(arg, headerValue(source, 'content-type'), cfg.bodySizeLimit, cfg.bodyWithoutType);
    }
    // An explicit `signal: null` in the init means no signal (the Request's own is then not used).
    const signal = init !== null && typeof init === 'object' && init.signal !== undefined ? init.signal : isRequest ? (resource as { signal?: unknown }).signal : undefined;
    return { before: beforeEvent(nextId(), MECHANISM_FETCH, method, described.url, bag, body), described, signal };
  };
  const complete = (record: RequestRecord, p: FetchPrepared, response: unknown): void => {
    const r = response as { status?: unknown; statusText?: unknown; headers?: unknown; url?: unknown; type?: unknown; clone?: unknown; bodyUsed?: unknown };
    const event: NetworkEventData = { stage: 'complete', id: record.id, mechanism: MECHANISM_FETCH, responseCode: statusOf(r.status), timings: { duration: toDuration(record.startedAt) } };
    if (typeof r.statusText === 'string' && r.statusText !== '') event['statusText'] = cut(r.statusText, 256);
    const headers = readHeaders(r.headers, ctx.options.headers).toObject();
    if (headers) event['headers'] = headers;
    const length = contentLengthOf(r.headers);
    if (length !== undefined && length <= MAX_INT) event['size'] = length;
    const redirect = redirectedUrl(ctx, p.described.resolved, r.url);
    if (redirect !== undefined) event['redirectedUrl'] = redirect;
    // The body policy applies to the URL the response came from too: a redirect to a URL that is not allowed (or is denied) records no body.
    if (!p.described.bodiesAllowed || !finalAllowsBodies(ctx, p.described.resolved, r.url)) return ctx.finish(record, event);
    const send = (info: BodyInfo): void => {
      Object.assign(event, info);
      ctx.finish(record, event);
    };
    // Opaque responses have no headers and an empty body: checked before the content-type rules.
    if (r.type === 'opaque' || r.type === 'opaqueredirect') return send({ bodyAbsenceReason: 'cant_read_data' });
    const verdict = bodyTypeVerdict(headerValue(r.headers, 'content-type'), cfg.bodyWithoutType);
    if (verdict !== 'read') return send({ bodyAbsenceReason: verdict });
    if (length !== undefined && length > cfg.bodySizeLimit) {
      return send({ bodyAbsenceReason: 'size_too_large', ...(plainEncoding(r.headers) && length <= MAX_INT ? { bodyByteSize: length } : {}) });
    }
    if (typeof r.clone !== 'function' || r.bodyUsed === true) return send({ bodyAbsenceReason: 'cant_read_data' });
    let clone: unknown;
    try {
      clone = apply(r.clone as Fn, response, []);
    } catch {
      return send({ bodyAbsenceReason: 'cant_read_data' });
    }
    readCloneBody(clone, cfg.bodySizeLimit, BODY_READ_LIMIT_MS).then(
      (info) => {
        try {
          send(info);
        } catch {
          // dropped
        }
      },
      () => {
        try {
          send({ bodyAbsenceReason: 'cant_read_data' });
        } catch {
          // dropped
        }
      },
    );
  };
  const failure = (record: RequestRecord, error: unknown, signal?: unknown): void => {
    let aborted = false;
    try {
      aborted = (signal as { aborted?: unknown } | undefined | null)?.aborted === true;
    } catch {
      aborted = false;
    }
    const base = errorName(error);
    const name = aborted && base !== 'TimeoutError' ? 'AbortError' : base;
    ctx.finish(record, outcomeEvent(record, MECHANISM_FETCH, name === 'AbortError' ? 'abort' : 'error', name));
  };
  const wrapper = function (this: unknown, ...args: unknown[]): unknown {
    if (!entry.live || !ctx.active()) return apply(original, this, args);
    let prepared: FetchPrepared | undefined;
    try {
      prepared = prepare(args);
    } catch {
      prepared = undefined;
    }
    let result: unknown;
    try {
      result = apply(original, this, args);
    } catch (thrown) {
      try {
        const record = prepared ? ctx.begin(prepared.before) : undefined;
        if (record) failure(record, thrown, prepared?.signal);
      } catch {
        // observe only
      }
      throw thrown;
    }
    if (prepared) {
      const known = prepared; // a const keeps the narrowing inside the callbacks (TypeScript 5.0)
      try {
        const record = ctx.begin(known.before);
        const then = (result as { then?: unknown } | null | undefined)?.then;
        if (record && typeof then === 'function') {
          const onOk = (response: unknown): unknown => {
            try {
              complete(record, known, response);
            } catch {
              // dropped
            }
            return response;
          };
          const onErr = (error: unknown): never => {
            try {
              failure(record, error, known.signal);
            } catch {
              // dropped
            }
            throw error;
          };
          // The page gets the derived promise: the same Response or the same rejection, and a rejection nobody handles is still an
          // `unhandledrejection` (a side branch would mark the original handled and hide it).
          const derived = apply(then as Fn, result, [onOk, onErr]);
          if (derived !== null && typeof derived === 'object' && typeof (derived as { then?: unknown }).then === 'function') return derived;
        }
      } catch {
        // observe only
      }
    }
    return result;
  };
  // Looks like the function it wraps (name, length, source text).
  try {
    Object.defineProperty(wrapper, 'name', { value: (original as { name?: unknown }).name, configurable: true });
    Object.defineProperty(wrapper, 'length', { value: (original as { length?: unknown }).length, configurable: true });
    Object.defineProperty(wrapper, 'toString', { value: () => Function.prototype.toString.call(original), configurable: true, writable: true });
  } catch {
    // the defaults stay
  }
  ctx.host.fetch = wrapper;
  ctx.slot.wrappers.set(wrapper, entry);
  ctx.restores.push(() => {
    entry.live = false;
    try {
      if (ctx.host.fetch === wrapper) ctx.host.fetch = original;
    } catch {
      // stays as a pass-through
    }
  });
}

/** Whether the body of a response may be recorded, given the URL it came from: a response from another URL than the one requested needs that URL to be allowed (not denied, not our own host) and matched by `bodyUrls`. */
function finalAllowsBodies(ctx: Ctx, requestedResolved: string, responseUrl: unknown): boolean {
  try {
    // The rules in effect now, on the URL the response came from (the requested one when the response names none or the same): an option change during the
    // request (`setNetworkCapture`) that denies the URL or drops it from `bodyUrls` stops the body.
    let target = requestedResolved;
    if (typeof responseUrl === 'string' && responseUrl !== '') {
      const final = parseUrl(responseUrl, ctx.base());
      if (!final) return false;
      if (stripFragment(final.href) !== stripFragment(requestedResolved)) target = responseUrl;
    }
    const d = ctx.describe(target);
    return d !== undefined && d.bodiesAllowed;
  } catch {
    return false;
  }
}

/** `redirectedUrl` of a response: set when the response's URL differs from the requested one (fragment removed), never an interceptor URL. */
function redirectedUrl(ctx: Ctx, requestedResolved: string, responseUrl: unknown): string | undefined {
  if (typeof responseUrl !== 'string' || responseUrl === '') return undefined;
  const final = parseUrl(responseUrl, ctx.base());
  if (!final || isInterceptorRequest(final.href, ctx.serverUrl())) return undefined;
  if (stripFragment(final.href) === stripFragment(requestedResolved)) return undefined;
  return ctx.describe(responseUrl)?.url;
}

// ---- XMLHttpRequest -----------------------------------------------------------------------------------------------------------

interface XhrRecord {
  readonly method: string;
  described: Described;
  readonly headers: HeaderBag;
  sent: boolean;
  ended: boolean;
  /** The state change to DONE was seen (a response, or a failure whose own event follows). */
  done?: boolean;
  outcome?: 'load' | 'abort' | 'error' | 'timeout';
  record?: RequestRecord;
}

function parseResponseHeaders(text: unknown, extra: ReadonlySet<string>): HeaderBag {
  const bag = new HeaderBag(extra);
  if (typeof text !== 'string') return bag;
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) bag.add(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  return bag;
}

function wrapXhr(ctx: Ctx): void {
  const current = ctx.host.XMLHttpRequest;
  if (typeof current !== 'function' || ctx.isLiveOurs(current)) return;
  const entry: WrapperEntry = { live: true, original: current };
  const cfg = ctx.cfg;
  const define = (target: object, name: string, value: unknown): void => {
    Object.defineProperty(target, name, { value, configurable: true, writable: true, enumerable: false });
  };
  const instrument = (xhr: object): void => {
    let state: XhrRecord | undefined;
    // A request the page abandoned (by `open`, from `onreadystatechange`) while it was DONE with no response: the browser still fires its own `error`,
    // `timeout` or `abort` right after the handlers return, in the same task. That event belongs to it, not to the request opened since.
    let lingering: XhrRecord | undefined;
    let aborting = 0; // inside the page's own `abort()` call
    // The method the instance's prototype chain has at call time (Capacitor reassigns them on every construction), called on the instance.
    const inherited = (name: string): Fn => {
      const f = Reflect.get(Object.getPrototypeOf(xhr) as object, name, xhr) as unknown;
      if (typeof f !== 'function') throw new TypeError(`${name} is not a function`);
      return f as Fn;
    };
    const readProp = (name: string): unknown => {
      try {
        return (xhr as Record<string, unknown>)[name];
      } catch {
        return undefined;
      }
    };
    const prepare = (args: unknown[]): XhrRecord | undefined => {
      const method = typeof args[0] === 'string' ? args[0] : String(args[0]);
      const raw = typeof args[1] === 'string' ? args[1] : String(args[1]);
      const described = ctx.describe(raw);
      if (!described) return undefined;
      if (ctx.route('xhr', method, raw, described.resolved, 'string', true)) return undefined;
      if (isInterceptorRequest(described.resolved, ctx.serverUrl())) return undefined;
      return { method, described, headers: new HeaderBag(ctx.options.headers), sent: false, ended: false };
    };
    define(xhr, 'open', function (this: unknown, ...args: unknown[]): unknown {
      const previous = state;
      const pending = previous !== undefined && previous.sent && !previous.ended;
      const abandonedDone = pending && previous.done === true;
      // A real `open` checks its arguments first: when it throws, the request in flight carries on and keeps its own events.
      const result = apply(inherited('open'), this, args);
      state = undefined;
      try {
        if (abandonedDone) {
          // Its own failure event is about to fire (same task): it is applied to this record. The timer only ends the wait if none does.
          lingering = previous;
          setTimeout(() => {
            if (lingering !== previous) return;
            lingering = undefined;
            // No event came (a success with status 0 fires none after a reopen): it ends as an error rather than stay open.
            try {
              if (!previous.ended) {
                previous.ended = true;
                previous.outcome = 'error';
                if (previous.record) finishXhr(previous);
              }
            } catch {
              // observe only
            }
          }, 0);
        } else if (pending && !previous.ended) {
          // Still in flight: the new `open` abandons it (no event of its own follows).
          previous.ended = true;
          previous.outcome = 'abort';
          if (previous.record) finishXhr(previous);
        }
        if (entry.live && ctx.active()) state = prepare(args);
      } catch {
        state = undefined;
      }
      return result;
    });
    define(xhr, 'setRequestHeader', function (this: unknown, ...args: unknown[]): unknown {
      const result = apply(inherited('setRequestHeader'), this, args);
      try {
        const s = state;
        if (s && !s.sent && typeof args[0] === 'string' && args.length > 1) s.headers.add(args[0], String(args[1]));
      } catch {
        // observe only
      }
      return result;
    });
    define(xhr, 'abort', function (this: unknown, ...args: unknown[]): unknown {
      aborting += 1;
      try {
        return apply(inherited('abort'), this, args);
      } finally {
        aborting -= 1;
      }
    });
    define(xhr, 'send', function (this: unknown, ...args: unknown[]): unknown {
      const s = state;
      if (!s || s.sent || !entry.live || !ctx.active()) return apply(inherited('send'), this, args);
      // The options may have changed since `open` (`setNetworkCapture` with other rules): the URL rules in effect at `send` decide whether it is recorded (deny) and whether its bodies are (`bodyUrls`, which may then also allow more).
      // A URL refused at `open` stays unrecorded, and the headers are those the allow-list of `open` and `setRequestHeader` time kept.
      const now = ctx.describe(s.described.resolved); // the URL as resolved at `open`, never resolved again
      if (!now) return apply(inherited('send'), this, args);
      s.described = now;
      s.sent = true;
      let body: BodyInfo | undefined;
      try {
        if (s.described.bodiesAllowed) body = describeRequestBody(args[0], s.headers.get('content-type'), cfg.bodySizeLimit, cfg.bodyWithoutType);
      } catch {
        body = undefined;
      }
      let startedAt: number | undefined;
      try {
        startedAt = monotonicNow(); // a synchronous request finishes inside `send`: its duration runs from here
      } catch {
        startedAt = undefined; // `begin` reads the clock inside its own guard
      }
      const result = apply(inherited('send'), this, args); // a throw records nothing
      try {
        // A synchronous request finished inside `send` (its `loadend` already ran): its record starts now, then ends at once. When the page reopened the
        // instance from its own handler meanwhile, the response is gone (the instance now holds another request's): nothing is recorded for this one.
        if (s.ended && state !== s) return result;
        s.record = ctx.begin(beforeEvent(nextId(), MECHANISM_XHR, s.method, s.described.url, s.headers, body), startedAt);
        if (s.record && s.ended) finishXhr(s);
      } catch {
        // observe only
      }
      return result;
    });
    const finishXhr = (s: XhrRecord): void => {
      const record = s.record;
      if (!record) return;
      if (s.outcome === 'abort') return ctx.finish(record, outcomeEvent(record, MECHANISM_XHR, 'abort', 'AbortError'));
      if (s.outcome === 'error') return ctx.finish(record, outcomeEvent(record, MECHANISM_XHR, 'error', 'NetworkError'));
      if (s.outcome === 'timeout') return ctx.finish(record, outcomeEvent(record, MECHANISM_XHR, 'error', 'TimeoutError'));
      const status = statusOf(readProp('status'));
      const event: NetworkEventData = { stage: 'complete', id: record.id, mechanism: MECHANISM_XHR, responseCode: status, timings: { duration: toDuration(record.startedAt) } };
      const statusText = readProp('statusText');
      if (typeof statusText === 'string' && statusText !== '') event['statusText'] = cut(statusText, 256);
      let allText = '';
      try {
        const getAll = (xhr as { getAllResponseHeaders?: () => unknown }).getAllResponseHeaders;
        if (typeof getAll === 'function') allText = String(apply(getAll as Fn, xhr, []) ?? '');
      } catch {
        allText = '';
      }
      const bag = parseResponseHeaders(allText, ctx.options.headers);
      const headers = bag.toObject();
      if (headers) event['headers'] = headers;
      const lengthText = bag.get('content-length');
      const length = lengthText !== undefined && /^\d+$/.test(lengthText.trim()) ? Number(lengthText.trim()) : undefined;
      if (length !== undefined && Number.isSafeInteger(length) && length <= MAX_INT) event['size'] = length;
      const redirect = redirectedUrl(ctx, s.described.resolved, readProp('responseURL'));
      if (redirect !== undefined) event['redirectedUrl'] = redirect;
      if (s.described.bodiesAllowed && finalAllowsBodies(ctx, s.described.resolved, readProp('responseURL'))) Object.assign(event, xhrBody(xhr, bag, length));
      ctx.finish(record, event);
    };
    const xhrBody = (target: object, bag: HeaderBag, length: number | undefined): BodyInfo => {
      const verdict = bodyTypeVerdict(bag.get('content-type'), cfg.bodyWithoutType);
      if (verdict !== 'read') return { bodyAbsenceReason: verdict };
      if (length !== undefined && length > cfg.bodySizeLimit) return { bodyAbsenceReason: 'size_too_large' };
      try {
        const type = (target as { responseType?: unknown }).responseType;
        let text: string | undefined;
        if (type === '' || type === 'text' || type === undefined) text = (target as { responseText?: string }).responseText;
        else if (type === 'json') text = JSON.stringify((target as { response?: unknown }).response);
        else return { bodyAbsenceReason: 'unsupported_content_type' };
        if (typeof text !== 'string') return { bodyAbsenceReason: 'cant_read_data' };
        if (text === '') return { bodyAbsenceReason: 'no_data' };
        const size = utf8Length(text);
        return { body: size > cfg.bodySizeLimit ? cutUtf8(text, cfg.bodySizeLimit) : text, ...(size <= MAX_INT ? { bodyByteSize: size } : {}) };
      } catch {
        return { bodyAbsenceReason: 'cant_read_data' };
      }
    };
    const listen = (type: string, fn: () => void): void => {
      try {
        const add = (xhr as { addEventListener?: unknown }).addEventListener;
        if (typeof add === 'function') apply(add as Fn, xhr, [type, fn]);
      } catch {
        // no listener for this event
      }
    };
    // The record is read when the event fires, before the page's own handlers (ours was added at construction) can `open` the instance again: a handler
    // that reuses the instance cannot take the outcome of the request that just ended. `loadend` is not used: it fires after those handlers.
    // The response is taken at the state change to DONE, before any handler of the page runs (the page may reuse or abort the instance there, which resets
    // status and headers and suppresses `load`). A status of 0 is a failure: its own event (or the page's `open`) ends it.
    listen('readystatechange', () => {
      try {
        const s = state;
        if (!s || !s.sent || s.ended || readProp('readyState') !== 4) return;
        s.done = true;
        if (statusOf(readProp('status')) === 0) return;
        s.ended = true;
        s.outcome = 'load';
        if (s.record) finishXhr(s);
      } catch {
        // observe only
      }
    });
    for (const type of ['load', 'abort', 'error', 'timeout'] as const) {
      listen(type, () => {
        try {
          // Only a failure event can belong to the abandoned request, and not one raised by the page's own `abort()` call (it is for the request opened since).
          const lingers = lingering !== undefined && type !== 'load' && aborting === 0;
          const s = lingers ? lingering : state;
          if (lingers) lingering = undefined;
          if (!s || !s.sent || s.ended) return;
          s.ended = true;
          s.outcome = type;
          if (s.record) finishXhr(s);
        } catch {
          // observe only
        }
      });
    }
  };
  const proxy: unknown = new Proxy(current as unknown as Ctor, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget === proxy ? target : (newTarget as Ctor));
      try {
        if (entry.live && ctx.active()) instrument(instance);
      } catch {
        // an instance left as it is
      }
      return instance;
    },
  });
  ctx.host.XMLHttpRequest = proxy;
  ctx.slot.wrappers.set(proxy as object, entry);
  ctx.restores.push(() => {
    entry.live = false;
    try {
      if (ctx.host.XMLHttpRequest === proxy) ctx.host.XMLHttpRequest = current;
    } catch {
      // stays as a pass-through
    }
  });
}

// ---- WebSocket ----------------------------------------------------------------------------------------------------------------

function wrapWebSocket(ctx: Ctx): void {
  const current = ctx.host.WebSocket;
  if (typeof current !== 'function' || ctx.isLiveOurs(current)) return;
  const entry: WrapperEntry = { live: true, original: current };
  const record = (socket: object, rawUrl: unknown): void => {
    const described = ctx.describe(typeof rawUrl === 'string' ? rawUrl : String(rawUrl), true);
    if (!described) return;
    const id = nextId();
    const startedAt = monotonicNow();
    let openedAt: number | undefined;
    let closed = false;
    let chain: Promise<unknown> = Promise.resolve();
    const emit = (type: 'open' | 'close' | 'error', extra: NetworkEventData = {}): void => {
      if (!ctx.sink.admitSocket()) return;
      const event: NetworkEventData = { stage: 'websocket', id, mechanism: MECHANISM_WEBSOCKET, url: described.url, webSocketEventType: type, ...extra };
      // In order per socket: an event goes after the one before it settled.
      chain = chain.then(
        () => ctx.sink.send(event),
        () => undefined,
      );
      chain.then(undefined, () => undefined);
    };
    const handle: SocketRecord = {
      pageHidden() {
        if (closed) return;
        closed = true;
        ctx.sockets.delete(handle);
        emit('close', { statusText: 'page hidden', timings: { duration: toDuration(openedAt ?? startedAt) } });
        ctx.detachPageHide();
      },
    };
    ctx.sockets.add(handle);
    const done = (): void => {
      closed = true;
      ctx.sockets.delete(handle);
      ctx.detachPageHide();
    };
    const add = (socket as { addEventListener?: unknown }).addEventListener;
    if (typeof add !== 'function') {
      ctx.sockets.delete(handle);
      return;
    }
    const listen = (type: 'open' | 'error' | 'close', fn: (event: unknown) => void): void => {
      try {
        apply(add as Fn, socket, [
          type,
          (event: unknown) => {
            try {
              if (!closed) fn(event);
            } catch {
              // observe only
            }
          },
        ]);
      } catch {
        // no listener for this event
      }
    };
    listen('open', () => {
      openedAt = monotonicNow();
      emit('open');
    });
    listen('error', () => emit('error'));
    listen('close', (event) => {
      let code: unknown;
      try {
        code = (event as { code?: unknown }).code;
      } catch {
        code = undefined;
      }
      done();
      emit('close', { ...(typeof code === 'number' && Number.isInteger(code) ? { statusText: `code ${code}` } : {}), timings: { duration: toDuration(openedAt ?? startedAt) } });
    });
  };
  const proxy: unknown = new Proxy(current as unknown as Ctor, {
    construct(target, args, newTarget) {
      const socket = Reflect.construct(target, args, newTarget === proxy ? target : (newTarget as Ctor));
      try {
        if (entry.live && ctx.active()) record(socket, args[0]);
      } catch {
        // a socket left as it is
      }
      return socket;
    },
  });
  ctx.host.WebSocket = proxy;
  ctx.slot.wrappers.set(proxy as object, entry);
  ctx.restores.push(() => {
    entry.live = false;
    try {
      if (ctx.host.WebSocket === proxy) ctx.host.WebSocket = current;
    } catch {
      // stays as a pass-through
    }
  });
}

// ---- the capture --------------------------------------------------------------------------------------------------------------

export function createNetworkCapture(env?: () => NetworkHost): NetworkCapture {
  let paused = 0;
  return {
    suppress<T>(fn: () => T): T {
      paused += 1;
      try {
        return fn();
      } finally {
        paused -= 1;
      }
    },
    install(cfg, sink) {
      const host = (env ?? globalNetworkHost)();
      const slot = slotOf(host);
      let live = true;
      let epoch = 0;
      const sockets = new Set<SocketRecord>();
      const restores: Array<() => void> = [];
      const baseOf = (): string | undefined => {
        try {
          const b = host.document?.baseURI;
          if (typeof b === 'string' && b !== '') return b;
          const href = host.location?.href;
          return typeof href === 'string' && href !== '' ? href : undefined;
        } catch {
          return undefined;
        }
      };
      const serverUrlOf = (): string | undefined => {
        try {
          const fromCapacitor = host.Capacitor?.getServerUrl?.();
          if (typeof fromCapacitor === 'string' && fromCapacitor !== '') return fromCapacitor.replace(/\/+$/, '');
          const origin = host.location?.origin;
          return typeof origin === 'string' && origin !== '' && origin !== 'null' ? origin : undefined;
        } catch {
          return undefined;
        }
      };
      const unwrap = (fn: unknown): unknown => {
        let at = fn;
        for (let i = 0; i < 8 && at !== null && (typeof at === 'function' || typeof at === 'object'); i += 1) {
          const e = slot.wrappers.get(at as object);
          if (!e) break;
          at = e.original;
        }
        return at;
      };
      const isLiveOurs = (fn: unknown): boolean => fn !== null && (typeof fn === 'function' || typeof fn === 'object') && slot.wrappers.get(fn as object)?.live === true;
      // Is CapacitorHttp enabled in this runtime? Version dependent, mirrored (A53).
      const httpEnabled = (): boolean => {
        try {
          if (cfg.platform === 'android') return host.CapacitorHttpAndroidInterface?.isEnabled?.() === true;
          if (cfg.platform === 'ios') {
            // Capacitor 7 and later define the config object: its answer is final. Capacitor 6 does not define it.
            if (host.CapacitorNativeConfig !== undefined && host.CapacitorNativeConfig !== null) return host.CapacitorNativeConfig.httpEnabled === true;
            // Capacitor 6 asks native through a synchronous prompt that cannot be repeated: it replaces BOTH fetch and XHR when enabled.
            // Decided once per JS runtime, at the first install, ignoring our own wrappers; when the two disagree: disabled.
            if (slot.iosHeuristic === undefined) {
              const webFetch = host.CapacitorWebFetch;
              const webXhr = host.CapacitorWebXMLHttpRequest?.fullObject;
              // A page library that replaced both globals before launch also makes them differ: the fetch Capacitor installs for CapacitorHttp names it in its
              // source, so a replacement that does not is taken as "not enabled" (a possible duplicate, never a lost request).
              const current = unwrap(host.fetch);
              let named = false;
              try {
                named = typeof current === 'function' && /CapacitorHttp/.test(Function.prototype.toString.call(current));
              } catch {
                named = false;
              }
              slot.iosHeuristic = typeof webFetch === 'function' && webXhr !== undefined && current !== webFetch && unwrap(host.XMLHttpRequest) !== webXhr && named;
            }
            return slot.iosHeuristic;
          }
        } catch {
          // unreadable: treated as disabled, so the error is a duplicate, never a lost request
        }
        return false;
      };
      const capacitorHttp = cfg.http ? httpEnabled() : false;
      let pageHideAttached = false;
      const onPageHide = (): void => {
        epoch += 1; // a request in flight sends nothing more
        for (const s of [...sockets]) s.pageHidden();
      };
      const detachPageHide = (): void => {
        if (!pageHideAttached || live || sockets.size > 0) return;
        pageHideAttached = false;
        try {
          host.removeEventListener?.('pagehide', onPageHide);
        } catch {
          // nothing to do
        }
      };
      let options = cfg.options;
      const ctx: Ctx = {
        host,
        slot,
        cfg,
        get options() {
          return options;
        },
        sink,
        restores,
        sockets,
        active: () => live && paused === 0,
        pageEpoch: () => epoch,
        base: baseOf,
        serverUrl: serverUrlOf,
        unwrap,
        isLiveOurs,
        route: (kind, method, raw, resolved, shape, urlBranch) =>
          capacitorHttp &&
          routedNatively(kind, method, raw, resolved, {
            serverUrl: serverUrlOf(),
            shape,
            urlBranch,
            platform: cfg.platform,
          }),
        describe(raw, socket = false) {
          const parsed = parseUrl(raw, baseOf());
          if (!parsed || isOwnHost(parsed.hostname)) return undefined;
          const resolved = parsed.href;
          if (socket && parsed.protocol === 'http:') parsed.protocol = 'ws:';
          else if (socket && parsed.protocol === 'https:') parsed.protocol = 'wss:';
          const url = redactParsedUrl(parsed);
          if (matches(options.denyUrls, url)) return undefined;
          return { url, resolved, bodiesAllowed: matches(options.bodyUrls, url) };
        },
        begin(before, startedAt) {
          if (!sink.admitRequest()) return undefined;
          const sent = sink.send(before);
          if (sent === undefined) return undefined;
          return {
            id: before['id'] as string,
            startedAt: startedAt ?? monotonicNow(),
            page: epoch,
            before: sent.then(
              // A held `before` ('queued') has not met the customer's filter yet: its outcome could become an orphan, so the request ends there.
              (outcome) => outcome === 'submitted',
              () => false,
            ),
            done: false,
          };
        },
        finish(record, event) {
          if (record.done) return;
          record.done = true;
          // Sequencing: the outcome goes only after `before` settled; when the filter dropped `before` the whole request is dropped.
          void record.before.then(
            (ok) => {
              try {
                if (ok && record.page === epoch) void sink.send(event);
              } catch {
                // dropped
              }
            },
            () => undefined,
          );
        },
        detachPageHide,
      };
      if ((cfg.http || cfg.websocket) && typeof host.addEventListener === 'function') {
        try {
          host.addEventListener('pagehide', onPageHide);
          pageHideAttached = true;
        } catch {
          // no page lifecycle
        }
      }
      // A global the page made unreadable or read-only is left alone (that one capture is off); nothing here may fail a launch.
      const guarded = (wrap: (c: Ctx) => void): void => {
        try {
          wrap(ctx);
        } catch {
          // this global stays as it is
        }
      };
      if (cfg.http) {
        guarded(wrapFetch);
        guarded(wrapXhr);
      }
      if (cfg.websocket) guarded(wrapWebSocket);
      const restore = (): void => {
        if (!live) return;
        live = false;
        for (const r of restores.splice(0)) r();
        detachPageHide(); // stays attached while a recorded socket is open (it still gets its `close` at pagehide)
      };
      return Object.assign(restore, {
        update(next: ResolvedNetworkOptions): void {
          if (live) options = next;
        },
      });
    },
  };
}
