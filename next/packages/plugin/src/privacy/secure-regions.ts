// Secure regions (bridge-contract.md "Secure rectangles").
//
// What JS owns: a registry keyed by (surface, display, owner) that publishes ONLY the per-surface/per-display UNION and only when
// that union changed, plus a tracker that measures DOM elements and feeds the registry. What native owns (NOT here): unit and
// origin conversion, rounding outward, clamping, the version counter, no-op detection on its side, and fail-closed handling of an
// unknown origin. Coordinates cross as CSS pixels relative to the web view's viewport, FRACTIONAL VALUES UNROUNDED, right/bottom
// exclusive.
//
// RESIDUAL EXPOSURE WINDOW, recorded and accepted. No client-side timer closes these completely:
//  1. Between mount and the first successful measurement nothing is published for that element. The first measurement is taken
//     synchronously in `track()` and again before the next paint, so the window is normally zero frames but is unbounded if every
//     measurement throws (the element then stays unprotected; the failure is logged once). The publish of that first measurement
//     is held to the end of the current task (a microtask), so N mounts in one task cross as ONE publish; microtasks run before
//     the next paint, so this adds no frame.
//  2. After the first publish, a region that moves is exposed for up to one re-measure interval (<= 100 ms, MAX_INTERVAL_MS) plus
//     the SDK's own pull lag (it pulls roughly every 100 ms), i.e. up to about 200 ms during a fast scroll. Scroll and resize events
//     trigger an immediate re-measure, which shortens but does not remove the window: a scroll the page does not report (compositor
//     scrolling that dispatches events late, a CSS animation, a transform change) is only caught by the timer.
//  3. A publish the native side rejects leaves native on the previous set until the next retry (the next timer tick, <= 100 ms).
//  4. A hidden or zero-size element contributes NO rectangle (nothing visible to protect). If a layout pass transiently reports a
//     zero box for content that is still painted, that content is unprotected for the interval.
//  5. `visibility:hidden`, opacity and clipping by an ancestor are NOT considered: the element's border box is protected as measured.
//     That over-protects, never under-protects, except for an ancestor that moves the element without changing its rect in the
//     viewport (cannot happen: the rect is measured in viewport space).
// Fail closed on error: when a measurement throws or returns something unusable, the element's LAST rectangle stays published.

import { CodeOnlyError, createOnce, errorClassName, toJsonText } from './safety.js';

/** [left, top, right, bottom] in CSS pixels, viewport-relative, right/bottom exclusive. */
export type Rect = readonly [number, number, number, number];

/** Shaped like the contract's `publishSecureRectangles` / `releaseSecureSurface` plugin methods. */
export interface SecurePublisher {
  publishSecureRectangles(args: { json: string }): unknown;
  releaseSecureSurface(args: { surface: string; page?: number }): unknown;
}

/**
 * The page token (bridge-contract A21): native's page generation, read from `getStatus({}).page` at start and after every stale
 * rejection. Declared structurally here (the core package defines the same shape; this package does not import it). JS sends the token it
 * last read and never invents one.
 */
export interface PageTokenSource {
  /** The token last read, or undefined when none has been read (yet). */
  page(): number | undefined;
  /** Re-read it from native (`getStatus`). Resolves with the new token, or undefined if it could not be read. */
  refreshPage(): Promise<number | undefined>;
}

/** The reject code native uses for a publish carrying an old page token (matched on `code`, never on a message). */
export const STALE_CODE = 'bugsee.publishSecureRectangles.stale';

function isStale(thrown: unknown): boolean {
  try {
    return thrown !== null && typeof thrown === 'object' && (thrown as { code?: unknown }).code === STALE_CODE;
  } catch {
    return false;
  }
}

/**
 * The page scale at MEASUREMENT time (bridge-contract A8): `dpr` = window.devicePixelRatio, `viewportScale` = visualViewport.scale (1 unless
 * pinch-zoomed). Native converts CSS px with `dpr` and serves the surface FAIL CLOSED (one display-bounds rectangle) when `dpr` is missing
 * or <= 0 or `viewportScale != 1`. A change of either is a change of the lane: it is republished even when the rectangles are equal.
 */
export interface ViewportProvider {
  dpr(): number;
  viewportScale(): number;
}

export type OwnerKey = string | number | symbol | object;

const INVALID = 'bugsee.secureRegions.invalid';
const DISPOSED = 'bugsee.registry.disposed';

function isRect(r: unknown): r is Rect {
  return Array.isArray(r) && r.length === 4 && r.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/**
 * Canonical form of a set of rectangles: -0 normalised to 0, degenerate rectangles (right <= left or bottom <= top, which native
 * ignores) dropped, exact duplicates removed, sorted. Two owners listing the same rectangles in a different order, or one owner
 * adding a rectangle an other already has, therefore produce the same union and do NOT cause a publish.
 */
export function canonicalRects(rects: readonly Rect[]): Rect[] {
  const seen = new Map<string, Rect>();
  for (const r of rects) {
    const [l, t, rr, b] = r;
    if (!(rr > l) || !(b > t)) continue;
    const n: Rect = [l + 0, t + 0, rr + 0, b + 0];
    seen.set(n.join(','), n);
  }
  return [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
}

/**
 * The most rectangles ONE publish may carry. Mirrors the native per-publish cap (Android `MAX_RECTS_PER_PUBLISH = 4096`): a publish with
 * more is rejected `invalid` and native keeps the PREVIOUS lane, i.e. the new secure regions would be recorded in the clear (fail open).
 * Keep this equal to the native constant; a test pins the number.
 */
export const MAX_RECTS_PER_PUBLISH = 4096;

/**
 * Bring a canonical union down to MAX_RECTS_PER_PUBLISH by OVER-protecting, never dropping: the rectangles (already sorted by left then top,
 * as canonicalRects leaves them) are cut into consecutive groups of ceil(n / MAX) and each group is replaced by its bounding box, so every original
 * rectangle lies inside a published one. Deterministic and a pure function of the input set (same set, same output: no oscillation).
 * At or below the cap the input is returned untouched.
 */
export function capRects(rects: readonly Rect[], max = MAX_RECTS_PER_PUBLISH): Rect[] {
  if (rects.length <= max) return [...rects];
  const group = Math.ceil(rects.length / max);
  const out: Rect[] = [];
  for (let i = 0; i < rects.length; i += group) {
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    for (let k = i; k < Math.min(i + group, rects.length); k++) {
      const q = rects[k]!;
      if (q[0] < l) l = q[0];
      if (q[1] < t) t = q[1];
      if (q[2] > r) r = q[2];
      if (q[3] > b) b = q[3];
    }
    out.push([l, t, r, b]);
  }
  return canonicalRects(out); // bounding boxes of neighbours often coincide or nest; the result is still <= max
}

interface Lane {
  readonly surface: string;
  readonly display: number;
  /** owner -> its own rectangles. An owner only ever touches its own entry. */
  readonly owners: Map<OwnerKey, Rect[]>;
  /** Key of the union last SENT and not known to have failed; undefined = nothing confirmed, so the next flush crosses. */
  sentKey: string | undefined;
  /** Sequence number of the latest send, so a stale rejection cannot invalidate a newer success. */
  seq: number;
  /** Key of the union native has ACCEPTED (its promise resolved, or a synchronous publisher returned); undefined = none yet. */
  ackedKey: string | undefined;
  /** Sends whose outcome is not known yet. The tracker timer must not stop while any lane has one. */
  inflight: number;
  /** Incremented when the registry gives up on unsettled sends; a late settle of an abandoned send no longer touches `inflight`. */
  gen: number;
  /** Tick at which the newest send was made (for the unsettled-too-long rule). */
  sentAt: number;
  /** Consecutive failures of `failedKey` and the tick before which it is not re-sent (capped exponential backoff). */
  failures: number;
  failedKey: string | undefined;
  retryAt: number;
  /** Clock reading when retryAt was set (a clock that went backwards past it counts as due). */
  retrySet: number;
}

interface ReleaseState {
  readonly token: number;
  /** The page token the release was first issued under (re-sent as is on retry); undefined while unknown. */
  readonly page: number | undefined;
  /** 'inflight' = sent, outcome unknown (retry must not re-send); 'failed' = rejected or threw (retry re-sends). */
  state: 'inflight' | 'failed';
  sentAt: number;
  failures: number;
  retryAt: number;
  retrySet: number;
}

/** Retry back-off by ELAPSED TIME (not by retry() calls, so several trackers/timers cannot speed it up): min(100 ms * 2^(n-1), MAX_BACKOFF_MS). */
export const MAX_BACKOFF_MS = 1600;
/** A send whose promise has not settled after this long is treated as failed (native never answered). */
export const UNSETTLED_MS = 5000;
/**
 * Is a back-off window that was opened at `set` (clock reading) and ends at `at` over? A clock that went BACKWARDS past `set`, or one that
 * returns a non-finite value, counts as due: a window must never freeze because the clock misbehaved (the timer still paces the retry).
 */
function isDue(now: number, set: number, at: number): boolean {
  if (!Number.isFinite(now) || !Number.isFinite(set) || !Number.isFinite(at)) return true;
  return now >= at || now < set;
}

/** Elapsed ms since `since`; a negative or non-finite elapsed time is reported as 0 (never "a long time ago"). */
function elapsed(now: number, since: number): number {
  const d = now - since;
  return Number.isFinite(d) && d > 0 ? d : 0;
}

/** The default clock: monotonic when the platform has one (performance.now), else Date.now. */
function defaultNow(): () => number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return perf && typeof perf.now === 'function' ? () => perf.now!() : Date.now;
}

const backoff = (failures: number): number => Math.min(100 * 2 ** Math.max(0, failures - 1), MAX_BACKOFF_MS);

export interface RegistryOptions {
  /** Called once per category with a message naming only an operation or error class. Defaults to silence. */
  readonly log?: (line: string) => void;
  /**
   * Optional own retry timer for a registry that is used WITHOUT a tracker (imperative `set`, `invalidateAll`). It runs only while
   * something needs retry and stops by itself. A tracker's timer also calls `retry()`; both are harmless together.
   */
  readonly scheduler?: { setInterval(fn: () => void, ms: number): () => void };
  readonly retryIntervalMs?: number;
  /** Page scale source. Absent = `dpr`/`viewportScale` go out as null, which native treats as missing and FAILS CLOSED (never an invented 1). */
  readonly viewport?: ViewportProvider;
  /** Clock for back-off and the unsettled-send rule (ms). Default performance.now() (monotonic), Date.now if there is none. */
  readonly now?: () => number;
}

export class SecureRegionRegistry {
  private readonly lanes = new Map<string, Lane>();
  private readonly pendingReleases = new Map<string, ReleaseState>();
  private releaseSeq = 0;
  private readonly waiters = new Map<string, { resolve: () => void; reject: (e: unknown) => void }[]>();
  private disposed = false;
  private batchDepth = 0;
  private readonly now: () => number;
  private cancelOwnTimer: (() => void) | undefined;
  private readonly options: RegistryOptions;
  private scheduler: { setInterval(fn: () => void, ms: number): () => void } | undefined;
  private readonly once: (key: string, line: string) => void;

  private pageRefreshing = false;
  private pageFailures = 0;
  private pageRetryAt = 0;
  private pageRetrySet = 0;
  private pageRefreshSince = 0;
  private pageRefreshGen = 0;
  private staleRefreshSince = 0;
  private staleRefreshGen = 0;
  private staleStreak = 0;
  private reassertPending = false;
  private reassertSet = 0;
  private reassertAt = 0;
  private staleRefreshing = false;
  private pageChangedInFlight: Promise<void> | undefined;
  private pageChangedSince = 0;
  private pageChangedGen = 0;
  private pageChangedAbandon: (() => void) | undefined;

  constructor(
    private readonly publisher: SecurePublisher,
    private readonly pages: PageTokenSource,
    options: RegistryOptions = {},
  ) {
    this.options = options;
    this.scheduler = options.scheduler;
    this.now = options.now ?? defaultNow();
    this.once = createOnce(options.log);
  }

  private laneKey(surface: string, display: number): string {
    return `${display}\u0000${surface}`;
  }

  private checkIds(surface: string, display: number): void {
    if (typeof surface !== 'string' || surface === '' || !Number.isInteger(display) || display < 0) throw new CodeOnlyError(INVALID);
  }

  /** Replace owner's rectangles on (surface, display). Throws CodeOnlyError on a malformed id or rectangle (nothing changes). */
  set(surface: string, display: number, owner: OwnerKey, rects: readonly Rect[]): void {
    if (this.disposed) return;
    this.checkIds(surface, display);
    if (!Array.isArray(rects) || !rects.every(isRect)) throw new CodeOnlyError(INVALID);
    const lane = this.lane(surface, display, true)!;
    lane.owners.set(owner, rects.map((r) => [r[0], r[1], r[2], r[3]] as Rect));
    this.flushIfIdle();
  }

  /**
   * Remove `owner`'s rectangles from the surface (every display, or just `display`). Only that owner's entry goes; the rest are
   * republished as the new union.
   */
  removeOwner(surface: string, owner: OwnerKey, display?: number): void {
    if (this.disposed) return;
    for (const lane of this.lanes.values()) {
      if (lane.surface !== surface || (display !== undefined && lane.display !== display)) continue;
      lane.owners.delete(owner);
    }
    this.flushIfIdle();
  }

  /**
   * Forget a surface: drop every owner and every display lane on it, and tell native to forget it (its lane becomes unknown, so
   * native fails closed until the next publish). The next publish for the surface is a FIRST publish again and always crosses.
   */
  releaseSurface(surface: string): void {
    if (this.disposed) return;
    let had = false;
    for (const [k, lane] of this.lanes) {
      if (lane.surface !== surface) continue;
      this.lanes.delete(k);
      had = true;
    }
    if (had) this.sendRelease(surface);
  }

  /** Run several mutations and publish once at the end (a measurement pass). */
  batch<T>(fn: () => T): T {
    if (this.disposed) return undefined as T; // a disposed registry runs nothing
    this.batchDepth++;
    try {
      return fn();
    } finally {
      this.batchDepth--;
      this.flushIfIdle();
    }
  }

  /**
   * Open a batch that spans calls: every flush is held until the returned closer runs (it is idempotent). Used by the tracker to
   * coalesce the `track()` calls of one task into one publish. On a disposed registry it opens nothing and returns a no-op.
   */
  deferFlush(): () => void {
    if (this.disposed) return () => undefined;
    this.batchDepth++;
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.batchDepth--;
      if (!this.disposed) this.flushIfIdle();
    };
  }

  /**
   * Re-send whatever a failed publish or release left unconfirmed. Call it once per tick (~100 ms). Each call advances the registry's
   * tick counter, which drives the capped exponential back-off of failed sends and the "unsettled for too long" rule.
   */
  retry(): void {
    if (this.disposed) return;
    for (const [surface, r] of [...this.pendingReleases]) {
      if (r.state === 'inflight' && elapsed(this.now(), r.sentAt) > UNSETTLED_MS) r.state = 'failed'; // native never answered
      // A release still in flight is NOT re-sent (its outcome is unknown); a failed one waits for its back-off.
      if (r.state === 'failed' && isDue(this.now(), r.retrySet, r.retryAt)) this.sendRelease(surface, r.failures, r.page);
    }
    // A token refresh that never answers is abandoned (fail closed: nothing is published; back off and ask again).
    if (this.pageRefreshing && elapsed(this.now(), this.pageRefreshSince) > UNSETTLED_MS) {
      this.pageRefreshGen++;
      this.pageRefreshing = false;
      this.pageFailures++;
      this.pageRetrySet = this.now();
      this.pageRetryAt = this.pageRetrySet + backoff(this.pageFailures);
    }
    this.abandonStalePageChange();
    if (this.staleRefreshing && elapsed(this.now(), this.staleRefreshSince) > UNSETTLED_MS) {
      this.staleRefreshGen++;
      this.staleRefreshing = false;
    }
    // The queued re-assert of a changed token runs here, from the timer (a macrotask), when its back-off window is over.
    if (this.reassertPending && isDue(this.now(), this.reassertSet, this.reassertAt)) {
      this.reassertPending = false;
      this.invalidateAll();
    }
    for (const lane of this.lanes.values()) {
      if (lane.inflight > 0 && elapsed(this.now(), lane.sentAt) > UNSETTLED_MS) {
        lane.gen++; // abandon the unsettled sends; a late answer must not confirm anything
        lane.inflight = 0;
        lane.seq++;
        lane.sentKey = undefined;
        lane.failedKey = undefined; // unknown outcome: resend now
      }
    }
    this.flush();
    this.stopOwnTimerIfIdle();
  }

  /**
   * True while a lane has a publish that is unconfirmed (failed or forced by invalidateAll) or a release has not succeeded.
   * `includeInflight` (default true) also counts sends whose outcome is unknown; `surfaces` restricts the question to those surfaces.
   */
  needsRetry(opts: { includeInflight?: boolean; surfaces?: Iterable<string> } = {}): boolean {
    if (this.disposed) return false;
    const only = opts.surfaces ? new Set(opts.surfaces) : undefined;
    const includeInflight = opts.includeInflight !== false;
    if (this.reassertPending || this.pageRefreshing || this.staleRefreshing || this.pageChangedInFlight) return true;
    for (const surface of this.pendingReleases.keys()) if (!only || only.has(surface)) return true;
    for (const lane of this.lanes.values()) {
      if (only && !only.has(lane.surface)) continue;
      if (lane.sentKey === undefined || (includeInflight && lane.inflight > 0)) return true;
    }
    return false;
  }

  /**
   * Make sure `surface` has a lane (an EMPTY one if nothing registered), so its first publish crosses and `confirmed(surface)` can
   * resolve on a page with no secure elements. The integrator calls this for the main surface BEFORE `wrapperReady({})`.
   * Idempotent; an existing lane is untouched.
   */
  declare(surface: string, display = 0): void {
    if (this.disposed) return;
    this.checkIds(surface, display);
    this.lane(surface, display, true);
    this.flushIfIdle();
  }

  /**
   * Forget what was confirmed on every lane so the next `retry()` (the tracker's next tick) re-publishes each of them, even
   * unchanged and even empty. For a page/renderer reload where native marked its lanes unknown (A10, A15).
   */
  invalidateAll(): void {
    if (this.disposed) return;
    this.reassertPending = false; // this IS the re-assert
    for (const lane of this.lanes.values()) {
      lane.seq++; // a rejection of an older send must not matter any more
      lane.sentKey = undefined;
      lane.ackedKey = undefined;
      lane.failedKey = undefined;
    }
    this.flushIfIdle(); // do not wait for a tracker tick: there may be none
  }

  /**
   * Resolves when native has ACCEPTED the surface's current union (on every display lane the surface has). Never rejects: a failed
   * publish is retried and the promise stays pending until one is accepted; the ONE rejection is `bugsee.registry.disposed` (code-only) when the
   * registry is disposed, before or while waiting. Pending forever if the surface has no lane, or after
   * `releaseSurface`, until it is published again. JS uses it to decide when to call `wrapperReady` (A15).
   */
  confirmed(surface: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.disposed) {
        reject(new CodeOnlyError(DISPOSED));
        return;
      }
      if (this.isConfirmed(surface)) {
        resolve();
        return;
      }
      const list = this.waiters.get(surface) ?? [];
      list.push({ resolve, reject });
      this.waiters.set(surface, list);
    });
  }

  private isConfirmed(surface: string): boolean {
    let any = false;
    for (const lane of this.lanes.values()) {
      if (lane.surface !== surface) continue;
      any = true;
      if (lane.ackedKey === undefined || lane.ackedKey !== this.keyOf(this.unionOf(lane))) return false;
    }
    return any;
  }

  private checkWaiters(surface: string): void {
    const list = this.waiters.get(surface);
    if (!list || !this.isConfirmed(surface)) return;
    this.waiters.delete(surface);
    for (const w of list) w.resolve();
  }

  /** The page scale right now; any failure or a non-number is NaN (native fails closed on it). Never throws. */
  private readView(): { dpr: number; scale: number } {
    const num = (f: (() => number) | undefined): number => {
      try {
        const v = f ? f() : NaN;
        return typeof v === 'number' ? v : NaN;
      } catch {
        return NaN;
      }
    };
    const vp = this.options.viewport;
    return { dpr: num(vp ? () => vp.dpr() : undefined), scale: num(vp ? () => vp.viewportScale() : undefined) };
  }

  /** Identity of what a lane publishes: the page scale AND the rectangles (equal rectangles at a new dpr/scale are a NEW publish). */
  private keyOf(union: Rect[], view: { dpr: number; scale: number } = this.readView()): string {
    return `${String(view.dpr)}|${String(view.scale)}|${union.map((r) => r.join(',')).join(';')}`;
  }

  /** The union currently held for a lane, canonical, for diagnostics and tests. */
  union(surface: string, display = 0): Rect[] {
    if (this.disposed) return [];
    const lane = this.lanes.get(this.laneKey(surface, display));
    return lane ? this.unionOf(lane) : [];
  }

  private lane(surface: string, display: number, create: boolean): Lane | undefined {
    const k = this.laneKey(surface, display);
    let lane = this.lanes.get(k);
    if (!lane && create) {
      lane = { surface, display, owners: new Map(), sentKey: undefined, seq: 0, ackedKey: undefined, inflight: 0, gen: 0, sentAt: 0, failures: 0, failedKey: undefined, retryAt: 0, retrySet: 0 };
      this.lanes.set(k, lane);
      // A re-created surface supersedes a release still waiting for confirmation.
      this.pendingReleases.delete(surface);
    }
    return lane;
  }

  private unionOf(lane: Lane): Rect[] {
    const all: Rect[] = [];
    for (const rects of lane.owners.values()) all.push(...rects);
    return capRects(canonicalRects(all));
  }

  private flushIfIdle(): void {
    if (this.batchDepth === 0) this.flush();
  }

  /** The token to send, or undefined (nothing is published without one: native keeps the lane masked/unknown = fail closed). */
  private currentPage(): number | undefined {
    try {
      const p = this.pages.page();
      return typeof p === 'number' && Number.isInteger(p) ? p : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Ask for the token (once at a time); on failure back off by elapsed time and try again from retry(). A refresh that never answers
   * is abandoned after UNSETTLED_MS (see retry()). The token is trusted only if `page()` actually reports it afterwards: a source that
   * resolves a number but keeps answering undefined is treated as unavailable (back-off), never as success.
   */
  private requestPage(): void {
    if (this.pageRefreshing || !isDue(this.now(), this.pageRetrySet, this.pageRetryAt)) return;
    this.pageRefreshing = true;
    this.pageRefreshSince = this.now();
    const gen = ++this.pageRefreshGen;
    const settle = (value: number | undefined): void => {
      if (gen !== this.pageRefreshGen) return; // abandoned: a late answer is ignored
      this.pageRefreshing = false;
      if (typeof value === 'number' && Number.isInteger(value) && this.currentPage() !== undefined) {
        this.pageFailures = 0;
        this.flushIfIdle();
      } else {
        this.pageFailures++;
        this.pageRetrySet = this.now();
        this.pageRetryAt = this.pageRetrySet + backoff(this.pageFailures);
        this.once('page', 'bugsee: secure region page token unavailable');
        this.ensureOwnTimer();
      }
    };
    try {
      Promise.resolve(this.pages.refreshPage()).then(settle, () => settle(undefined));
      this.ensureOwnTimer();
    } catch {
      settle(undefined);
    }
  }

  /**
   * A stale rejection (A21): re-read the token; if it CHANGED, invalidate everything and republish with it, but never from the promise
   * callback: the re-assert is queued and runs from retry() (a macrotask: the registry's timer), at most once per back-off window. The
   * window grows with consecutive stale rejections and resets only when a publish is ACCEPTED, so a native that answers stale forever
   * (with a new token every time) costs one publish per window, not a microtask loop. An unchanged token is not re-asserted at all.
   */
  private onStale(usedPage: number | undefined): void {
    if (this.staleRefreshing) return;
    this.staleRefreshing = true;
    this.staleRefreshSince = this.now();
    const gen = ++this.staleRefreshGen;
    const done = (): void => {
      if (gen !== this.staleRefreshGen) return;
      this.staleRefreshing = false;
      this.staleStreak++;
      if (this.currentPage() === usedPage) return; // nothing to re-assert: the lanes' own (streak) window paces the resend
      this.reassertSet = this.now();
      this.reassertAt = this.reassertSet + backoff(this.staleStreak);
      this.reassertPending = true;
      this.ensureOwnTimer();
    };
    try {
      Promise.resolve(this.pages.refreshPage()).then(done, done);
    } catch {
      done();
    }
  }

  /**
   * The page changed under us (the orchestrator wires core's onPageChanged here): FIRST re-read the token, THEN invalidateAll(), so the
   * republish carries the new token instead of costing a wasted stale round trip with the old one. Never rejects.
   */
  handlePageChanged(): Promise<void> {
    if (this.disposed) return Promise.resolve(); // no refresh, no invalidate
    // A refresh that never answers is abandoned (fail closed: the late answer is ignored) so it cannot swallow later page changes.
    this.abandonStalePageChange();
    // Calls that arrive while a refresh is in flight share it (one getStatus, one invalidateAll), however many events there were.
    if (this.pageChangedInFlight) return this.pageChangedInFlight;
    const gen = ++this.pageChangedGen;
    this.pageChangedSince = this.now();
    let release: () => void = () => undefined;
    const p = new Promise<void>((resolve) => {
      release = resolve;
    });
    const done = (): void => {
      if (gen !== this.pageChangedGen) return; // abandoned: a late answer is ignored
      this.pageChangedInFlight = undefined;
      this.pageChangedAbandon = undefined;
      try {
        this.invalidateAll();
      } catch {
        // a throwing publisher is contained inside send()
      }
      release();
    };
    this.pageChangedInFlight = p;
    this.pageChangedAbandon = release;
    this.ensureOwnTimer(); // a refresh that never answers is abandoned from retry(): something must call it
    try {
      Promise.resolve(this.pages.refreshPage()).then(done, done);
    } catch {
      done();
    }
    return p;
  }

  private abandonStalePageChange(): void {
    if (this.pageChangedInFlight && elapsed(this.now(), this.pageChangedSince) > UNSETTLED_MS) {
      this.pageChangedGen++;
      this.pageChangedInFlight = undefined;
      this.pageChangedAbandon?.();
      this.pageChangedAbandon = undefined;
      // The event that started the refresh is consumed and native has marked its lanes unknown: re-assert with the token we hold. A wrong
      // token is answered stale and the stale path recovers; this runs at most once per unsettled window.
      try {
        this.invalidateAll();
      } catch {
        // a throwing publisher is contained inside send()
      }
    }
  }

  private flush(): void {
    if (this.lanes.size > 0 && this.currentPage() === undefined) {
      this.requestPage();
      return;
    }
    const view = this.readView(); // read at measurement time, once per pass
    for (const lane of this.lanes.values()) {
      const union = this.unionOf(lane);
      const key = this.keyOf(union, view);
      // `sentKey === undefined` means "never sent, or the last send failed": cross even when the union is empty.
      if (lane.sentKey === key) continue;
      // A key that just failed waits for its back-off; a DIFFERENT union (a real change) goes out at once.
      if (lane.sentKey === undefined && lane.failedKey === key && !isDue(this.now(), lane.retrySet, lane.retryAt)) continue;
      this.send(lane, union, key, view);
    }
  }

  private send(lane: Lane, union: Rect[], key: string, view: { dpr: number; scale: number }): void {
    const seq = ++lane.seq;
    const sentPage = this.currentPage();
    const gen = lane.gen;
    lane.sentKey = key;
    lane.sentAt = this.now();
    lane.inflight++;
    let settled = false;
    const settle = (): void => {
      if (!settled) {
        settled = true;
        if (lane.gen === gen) lane.inflight--;
      }
    };
    const failed = (thrown: unknown): void => {
      settle();
      if (this.disposed) return; // a late answer after dispose changes nothing and starts nothing
      const stale = isStale(thrown);
      this.once('publish', `bugsee: secure region publish failed (${errorClassName(thrown)})`);
      // Only the latest send may invalidate: an older failure must not erase a newer success. Mark unconfirmed so retry() re-crosses.
      if (lane.seq === seq && stale) {
        // A stale rejection is paced by ONE window, the stale streak's (grows per consecutive stale, resets on an ACCEPTED publish), not by
        // the lane's own failure count: the window below is the provisional one; onStale() settles the streak once the token is re-read.
        lane.sentKey = undefined;
        lane.failedKey = key;
        lane.retrySet = this.now();
        lane.retryAt = lane.retrySet + backoff(this.staleStreak + 1);
        this.onStale(sentPage);
        this.ensureOwnTimer();
      } else if (lane.seq === seq) {
        lane.sentKey = undefined;
        lane.failures = lane.failedKey === key ? lane.failures + 1 : 1;
        lane.failedKey = key;
        lane.retrySet = this.now();
        lane.retryAt = lane.retrySet + backoff(lane.failures);
        this.ensureOwnTimer();
      }
    };
    try {
      const json = toJsonText({ surface: lane.surface, display: lane.display, page: sentPage, dpr: view.dpr, viewportScale: view.scale, rects: union.map((r) => [r[0], r[1], r[2], r[3]]) });
      const result = this.publisher.publishSecureRectangles({ json });
      const accepted = (): void => {
        settle();
        if (this.disposed) return;
        if (lane.seq !== seq) return; // a newer send (or an invalidation) superseded this one: it confirms nothing
        lane.ackedKey = key;
        this.staleStreak = 0; // only an ACCEPTED publish ends a run of stale rejections
        lane.failures = 0;
        lane.failedKey = undefined;
        this.checkWaiters(lane.surface);
      };
      if (result !== null && typeof result === 'object' && typeof (result as { then?: unknown }).then === 'function') {
        (result as PromiseLike<unknown>).then(accepted, failed);
        this.ensureOwnTimer();
      } else accepted();
    } catch (thrown) {
      failed(thrown);
    }
  }

  /**
   * Tear the registry down (runtime stop / page teardown). Idempotent, never throws, never leaves a timer running.
   *  - cancels the registry's own retry timer and forgets the adopted scheduler;
   *  - drops all lanes, pending releases, the queued re-assert and in-flight refreshes; a late answer of anything in flight changes nothing;
   *  - settles every `confirmed()` waiter by REJECTING it with the code-only `bugsee.registry.disposed`. A promise left pending forever would
   *    leak the async function awaiting it and could let a `wrapperReady` decision hang; resolving would be wrong (nothing was confirmed).
   *    `confirmed()` called afterwards rejects the same way;
   *  - sends NOTHING to native (no release): native fails closed on its own page lifecycle (A10, A21), and a teardown must not publish.
   * Afterwards set / removeOwner / releaseSurface / declare / invalidateAll / retry / batch are silent NO-OPS (a tracker timer or a late
   * measurement racing the teardown must not throw), `handlePageChanged()` resolves without refreshing, `needsRetry()` is false.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.cancelOwnTimer) {
      try {
        this.cancelOwnTimer();
      } catch {
        // ignore
      }
      this.cancelOwnTimer = undefined;
    }
    this.scheduler = undefined;
    this.lanes.clear();
    this.pendingReleases.clear();
    this.reassertPending = false;
    this.pageRefreshing = false;
    this.staleRefreshing = false;
    this.pageRefreshGen++;
    this.staleRefreshGen++;
    this.pageChangedGen++;
    this.pageChangedAbandon?.(); // release waiters of a refresh that never settled
    this.pageChangedAbandon = undefined;
    this.pageChangedInFlight = undefined;
    const waiters = [...this.waiters.values()].flat();
    this.waiters.clear();
    for (const w of waiters) {
      try {
        w.reject(new CodeOnlyError(DISPOSED));
      } catch {
        // ignore
      }
    }
  }

  /**
   * Give the registry a timer source if it has none (a tracker hands over its own scheduler), so a failed publish or release is still
   * retried after the tracker that caused it is disposed. A scheduler given in the options wins.
   */
  adoptScheduler(scheduler: { setInterval(fn: () => void, ms: number): () => void }): void {
    if (this.disposed) return;
    if (!this.scheduler) {
      this.scheduler = scheduler; // a private field: the caller's options object is never written to
      if (this.needsRetry()) this.ensureOwnTimer();
    }
  }

  private trackerTimers = 0;

  /**
   * A tracker's timer calls retry() every tick, so while one runs the registry needs none of its own. Called by the tracker when its
   * timer starts/stops; when the last one stops and something is still unconfirmed the registry's own timer takes over.
   */
  trackerTimer(running: boolean): void {
    if (this.disposed) return;
    this.trackerTimers = Math.max(0, this.trackerTimers + (running ? 1 : -1));
    if (this.trackerTimers === 0 && this.needsRetry()) this.ensureOwnTimer();
    if (this.trackerTimers > 0 && this.cancelOwnTimer) {
      try {
        this.cancelOwnTimer();
      } catch {
        // ignore
      }
      this.cancelOwnTimer = undefined;
    }
  }

  private ensureOwnTimer(): void {
    const sch = this.scheduler;
    if (this.disposed || !sch || this.cancelOwnTimer || this.trackerTimers > 0) return;
    try {
      this.cancelOwnTimer = sch.setInterval(() => this.retry(), this.options.retryIntervalMs ?? 100);
    } catch {
      this.cancelOwnTimer = undefined;
    }
  }

  private stopOwnTimerIfIdle(): void {
    if (!this.cancelOwnTimer || this.needsRetry()) return;
    try {
      this.cancelOwnTimer();
    } catch {
      // ignore
    }
    this.cancelOwnTimer = undefined;
  }

  private sendRelease(surface: string, failuresSoFar = 0, issuedPage?: number): void {
    const page = issuedPage ?? this.currentPage();
    const rel: ReleaseState = { token: ++this.releaseSeq, page, state: 'inflight', sentAt: this.now(), failures: failuresSoFar, retryAt: 0, retrySet: 0 };
    this.pendingReleases.set(surface, rel);
    const current = (): boolean => this.pendingReleases.get(surface) === rel;
    const failed = (thrown: unknown): void => {
      this.once('release', `bugsee: secure surface release failed (${errorClassName(thrown)})`);
      if (current()) {
        rel.state = 'failed'; // stays pending for retry()
        rel.failures++;
        rel.retrySet = this.now();
        rel.retryAt = rel.retrySet + backoff(rel.failures);
        this.ensureOwnTimer();
      }
    };
    const done = (): void => {
      if (current()) this.pendingReleases.delete(surface);
    };
    try {
      // The page token the release was issued under (omitted while unknown): native ignores a non-main release from an older page.
      const result = this.publisher.releaseSecureSurface(page === undefined ? { surface } : { surface, page });
      if (result !== null && typeof result === 'object' && typeof (result as { then?: unknown }).then === 'function') {
        (result as PromiseLike<unknown>).then(done, failed);
        this.ensureOwnTimer();
      } else done();
    } catch (thrown) {
      failed(thrown);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------------

/** What the tracker needs from the platform, all injected so it runs without a DOM. */
export interface TrackerScheduler {
  /** Repeating timer; returns a cancel function. */
  setInterval(fn: () => void, ms: number): () => void;
  /** Run `fn` before the next paint (production: requestAnimationFrame); returns a cancel function. */
  beforePaint(fn: () => void): () => void;
  /** Subscribe to scroll/resize-like events (production: window scroll in the capture phase, resize); returns an unsubscribe. */
  onViewportChange?(fn: () => void): () => void;
}

/**
 * Measure an element: the rectangle(s) it occupies in CSS px relative to the viewport. Return `[]` for an element that is
 * legitimately not on screen (detached, hidden: nothing to protect). THROW, or return `null`, when it cannot be measured now:
 * the tracker then keeps the element's last rectangle (fail closed).
 */
export type MeasureFn<E> = (el: E) => Rect | readonly Rect[] | null;

export const MAX_INTERVAL_MS = 100;
export const MIN_INTERVAL_MS = 10;

export interface TrackerOptions<E> {
  readonly registry: SecureRegionRegistry;
  readonly measure: MeasureFn<E>;
  readonly scheduler: TrackerScheduler;
  /** Re-measure period, clamped into [MIN_INTERVAL_MS, MAX_INTERVAL_MS]. Default MAX_INTERVAL_MS. */
  readonly intervalMs?: number;
  readonly log?: (line: string) => void;
}

export interface TrackOptions {
  /** Surface (web view, modal) the element was measured in. Taken once per mount from the caller's own tree. */
  readonly surface: string;
  readonly display?: number;
}

export interface TrackedHandle {
  /** Measure now (a no-op after dispose). Never throws. */
  remeasure(): void;
  /** Remove this element's rectangles only and stop tracking it. Idempotent. */
  dispose(): void;
}

interface Item<E> {
  readonly id: object;
  readonly el: E;
  readonly surface: string;
  readonly display: number;
  disposed: boolean;
}

function asRects(m: Rect | readonly Rect[]): readonly Rect[] | null {
  if (isRect(m)) return [m];
  if (Array.isArray(m) && (m as readonly unknown[]).every(isRect)) return m as readonly Rect[];
  return null;
}

export class SecureRegionTracker<E = unknown> {
  private readonly items = new Set<Item<E>>();
  private readonly registry: SecureRegionRegistry;
  private readonly measureFn: MeasureFn<E>;
  private readonly scheduler: TrackerScheduler;
  private readonly once: (key: string, line: string) => void;
  private readonly intervalMs: number;
  private cancelTimer: (() => void) | undefined;
  private cancelViewport: (() => void) | undefined;
  private readonly surfaces = new Set<string>();
  private disposedAll = false;
  private cancelFramePending: (() => void) | undefined;
  private framePending = false;
  private readonly touched = new Set<string>();
  /** Closer of the registry batch opened by the first `track()` of the current task; closed in a microtask (or by dispose()). */
  private closeMountBatch: (() => void) | undefined;

  constructor(opts: TrackerOptions<E>) {
    this.registry = opts.registry;
    try {
      opts.registry.adoptScheduler(opts.scheduler);
    } catch {
      // a registry without the method (a test double): nothing to adopt
    }
    this.measureFn = opts.measure;
    this.scheduler = opts.scheduler;
    this.once = createOnce(opts.log);
    const ms = Number.isFinite(opts.intervalMs) ? (opts.intervalMs as number) : MAX_INTERVAL_MS;
    this.intervalMs = Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, ms));
  }

  /** Start protecting `el`. Measures immediately and again before the next paint. Never throws. */
  track(el: E, opts: TrackOptions): TrackedHandle {
    const item: Item<E> = { id: {}, el, surface: opts.surface, display: opts.display ?? 0, disposed: false };
    if (this.disposedAll || typeof item.surface !== 'string' || item.surface === '' || !Number.isInteger(item.display) || item.display < 0) {
      this.once('track', 'bugsee: secure region not tracked (invalid arguments)');
      return { remeasure: () => undefined, dispose: () => undefined };
    }
    this.items.add(item);
    this.surfaces.add(item.surface);
    this.touched.add(item.surface);
    this.ensureRunning();
    this.openMountBatch();
    this.measureItem(item);
    let cancelPaint: (() => void) | undefined;
    try {
      cancelPaint = this.scheduler.beforePaint(() => this.measureItem(item));
    } catch (thrown) {
      this.once('schedule', `bugsee: secure region scheduling failed (${errorClassName(thrown)})`);
    }
    return {
      remeasure: () => this.measureItem(item),
      dispose: () => {
        if (item.disposed) return;
        item.disposed = true;
        try {
          cancelPaint?.();
        } catch {
          // ignore
        }
        this.items.delete(item);
        this.safely(() => this.registry.removeOwner(item.surface, item.id, item.display));
        this.stopIfIdle();
      },
    };
  }

  /**
   * Dispose THIS tracker's elements on `surface`. Only their own item ids leave the registry (A15): rectangles that other owners
   * (imperative `registry.set` owners, other trackers) hold on the same surface are untouched, and native is NOT told to forget the
   * surface. A whole surface is released only by an explicit `registry.releaseSurface(surface)`.
   */
  releaseSurface(surface: string): void {
    for (const item of [...this.items]) {
      if (item.surface !== surface) continue;
      item.disposed = true;
      this.items.delete(item);
      this.safely(() => this.registry.removeOwner(item.surface, item.id, item.display));
    }
    this.surfaces.delete(surface);
    this.stopIfIdle();
  }

  /** Measure every tracked element now (one publish per changed lane). Never throws. */
  measureAll(): void {
    this.safely(() =>
      this.registry.batch(() => {
        for (const item of this.items) this.measureItem(item);
      }),
    );
  }

  /** Dispose every element of THIS tracker (only its own item ids; see `releaseSurface`) and stop its timers once nothing is unconfirmed. */
  dispose(): void {
    if (this.disposedAll) return;
    this.disposedAll = true;
    this.framePending = false;
    this.cancelFramePending?.();
    this.cancelFramePending = undefined;
    for (const item of [...this.items]) {
      item.disposed = true;
      this.items.delete(item);
      this.safely(() => this.registry.removeOwner(item.surface, item.id, item.display));
    }
    this.surfaces.clear();
    this.endMountBatch();
    this.stopIfIdle();
  }

  /**
   * Coalesce the `track()` calls of one task: the first opens a registry batch and a microtask closes it, so N mounts make one
   * publish instead of N (each carrying the growing union). Microtasks run before the next paint: masking is not delayed by a frame.
   * A registry without `deferFlush` (a test double), or one whose `deferFlush` throws, publishes per call as before.
   */
  private openMountBatch(): void {
    if (this.closeMountBatch) return;
    const reg = this.registry as Partial<Pick<SecureRegionRegistry, 'deferFlush'>>;
    if (typeof reg.deferFlush !== 'function') return;
    try {
      this.closeMountBatch = reg.deferFlush();
    } catch {
      return;
    }
    const close = this.closeMountBatch;
    const run = (): void => {
      if (this.closeMountBatch === close) this.endMountBatch();
    };
    try {
      queueMicrotask(run);
    } catch {
      void Promise.resolve().then(run);
    }
  }

  private endMountBatch(): void {
    const close = this.closeMountBatch;
    this.closeMountBatch = undefined;
    if (close) this.safely(close);
  }

  private measureItem(item: Item<E>): void {
    if (item.disposed) return;
    let rects: readonly Rect[] | null;
    try {
      const m = this.measureFn(item.el);
      rects = m === null || m === undefined ? null : asRects(m);
    } catch (thrown) {
      this.once('measure', `bugsee: secure region measurement failed (${errorClassName(thrown)})`);
      return; // fail closed: the last rectangle stays published
    }
    if (rects === null) {
      this.once('measure', 'bugsee: secure region measurement failed (unusable result)');
      return;
    }
    const measured: readonly Rect[] = rects; // a const: TypeScript before 5.4 does not keep a `let`'s narrowing inside the closure
    this.safely(() => this.registry.set(item.surface, item.display, item.id, measured));
  }

  private tick(): void {
    this.safely(() => this.registry.retry());
    this.measureAll();
    this.stopIfIdle();
  }

  /**
   * Stop the timer only when no element is tracked AND nothing is unconfirmed: an all-clear (empty union) or a surface release that
   * native rejected must keep being retried, or the old region would stay redacted / a stale lane would linger (fail closed).
   */
  private stopIfIdle(): void {
    if (this.items.size > 0) return;
    let pending = false;
    try {
      // After a full dispose() this tracker's timers always stop: the REGISTRY's own timer (the tracker's scheduler, adopted at
      // construction) keeps retrying whatever is unconfirmed. Before that, only the lanes this tracker touched count, in-flight included.
      pending = this.disposedAll ? false : this.registry.needsRetry({ surfaces: this.touched });
    } catch {
      pending = false;
    }
    if (!pending) this.stopRunning();
  }

  private ensureRunning(): void {
    if (!this.cancelTimer) {
      try {
        this.cancelTimer = this.scheduler.setInterval(() => this.tick(), this.intervalMs);
        this.safely(() => this.registry.trackerTimer(true));
      } catch (thrown) {
        this.once('schedule', `bugsee: secure region timer failed (${errorClassName(thrown)})`);
      }
    }
    if (!this.cancelViewport && this.scheduler.onViewportChange) {
      try {
        this.cancelViewport = this.scheduler.onViewportChange(() => this.requestFrameMeasure());
      } catch (thrown) {
        this.once('schedule', `bugsee: secure region listener failed (${errorClassName(thrown)})`);
      }
    }
  }

  /** Scroll/resize storms coalesce into at most ONE measureAll per animation frame (the injected `beforePaint`). */
  private requestFrameMeasure(): void {
    if (this.framePending) return;
    this.framePending = true;
    let ranSynchronously = false;
    try {
      const cancel = this.scheduler.beforePaint(() => {
        ranSynchronously = true; // a scheduler may run the callback before returning its cancel function
        this.framePending = false;
        this.cancelFramePending = undefined;
        this.measureAll();
      });
      if (!ranSynchronously && this.framePending) this.cancelFramePending = cancel;
    } catch (thrown) {
      this.framePending = false;
      this.cancelFramePending = undefined;
      this.once('schedule', `bugsee: secure region scheduling failed (${errorClassName(thrown)})`);
      this.measureAll();
    }
  }

  private stopRunning(): void {
    this.framePending = false;
    this.cancelFramePending?.();
    this.cancelFramePending = undefined;
    const hadTimer = this.cancelTimer !== undefined;
    for (const c of [this.cancelTimer, this.cancelViewport]) {
      try {
        c?.();
      } catch {
        // ignore
      }
    }
    this.cancelTimer = undefined;
    if (hadTimer) this.safely(() => this.registry.trackerTimer(false));
    this.cancelViewport = undefined;
  }

  private safely(fn: () => void): void {
    try {
      fn();
    } catch (thrown) {
      this.once('internal', `bugsee: secure region update failed (${errorClassName(thrown)})`);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------------
// Production adapters. They touch DOM types only structurally so the module has no DOM lib requirement.

export interface MeasurableElement {
  readonly isConnected?: boolean;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
}

/**
 * Production `measure`: the element's border box in CSS px relative to the viewport, UNROUNDED (native rounds outward).
 * `getBoundingClientRect` already reflects every ancestor scroll and transform. A detached element has nothing on screen, so `[]`.
 * A non-finite coordinate throws, which the tracker turns into "keep the last rectangle".
 */
export function domMeasure(el: MeasurableElement): readonly Rect[] {
  if (el.isConnected === false) return [];
  const r = el.getBoundingClientRect();
  const rect: Rect = [r.left, r.top, r.right, r.bottom];
  if (!isRect(rect)) throw new CodeOnlyError(INVALID);
  return [rect];
}

/** Structural subset of `window` used by `browserScheduler`. */
export interface BrowserLike {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  requestAnimationFrame(fn: () => void): unknown;
  cancelAnimationFrame(handle: unknown): void;
  addEventListener(type: string, fn: () => void, options?: boolean | { capture?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, fn: () => void, options?: boolean | { capture?: boolean }): void;
}

/** Production scheduler over `window`: rAF for the pre-paint measure, a real timer, scroll (capture phase, so nested scrollers count) and resize. */
export function browserScheduler(win: BrowserLike): TrackerScheduler {
  return {
    setInterval: (fn, ms) => {
      const h = win.setInterval(fn, ms);
      return () => win.clearInterval(h);
    },
    beforePaint: (fn) => {
      const h = win.requestAnimationFrame(fn);
      return () => win.cancelAnimationFrame(h);
    },
    onViewportChange: (fn) => {
      win.addEventListener('scroll', fn, { capture: true, passive: true });
      win.addEventListener('resize', fn);
      return () => {
        win.removeEventListener('scroll', fn, { capture: true });
        win.removeEventListener('resize', fn);
      };
    },
  };
}

/** Structural subset of `window` used by `browserViewport`. */
export interface ViewportWindowLike {
  readonly devicePixelRatio?: number;
  readonly visualViewport?: { readonly scale?: number; readonly width?: number; readonly offsetLeft?: number; readonly offsetTop?: number } | null;
  /** The layout viewport in CSS pixels; only the view-hierarchy walk reads them (with the visual viewport's size and offset, to leave out what is off screen). */
  readonly innerWidth?: number;
  readonly innerHeight?: number;
}

/**
 * Production `ViewportProvider`: `window.devicePixelRatio` and `window.visualViewport?.scale ?? 1`. It NEVER throws: a failing getter or a
 * non-number gives NaN, which crosses as null and makes native serve the surface fail-closed (a guess of 1 would under-mask a zoomed page).
 * `visualViewport` missing entirely means "no pinch zoom": scale 1.
 */
export function browserViewport(win: ViewportWindowLike): ViewportProvider {
  const safe = (f: () => unknown): number => {
    try {
      const v = f();
      return typeof v === 'number' ? v : NaN;
    } catch {
      return NaN;
    }
  };
  return {
    dpr: () => safe(() => win.devicePixelRatio),
    viewportScale: () =>
      safe(() => {
        const vv = win.visualViewport;
        if (vv === undefined || vv === null) return 1;
        const sc = vv.scale;
        return sc === undefined ? 1 : sc;
      }),
  };
}
