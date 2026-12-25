// Customer secure-region API (contract A36): `secure(element)`, the `data-bugsee-secure` attribute, and `setSecureRectangles(rects)`.
// It sits on the secure-region engine (privacy/secure-regions.ts) and adds no native method: everything crosses as the existing
// `publishSecureRectangles` of the `main` surface. What the customer asked for is kept HERE, on the facade, not on a runtime, so it
// survives `stop()` and a relaunch the way the JS filters do; each launch's runtime gets it again through `attach()`.
import { BugseeError } from './core/index.js';
import type { DiagnosticSink } from './core/index.js';
import { CodeOnlyError, SecureRegionTracker, browserScheduler, domMeasure } from './privacy/index.js';
import type { BrowserLike, Rect, SecureRegionRegistry, TrackedHandle, TrackerScheduler } from './privacy/index.js';

/** The attribute that marks an element secure declaratively. */
export const SECURE_ATTRIBUTE = 'data-bugsee-secure';

/** The surface the web view's own page publishes on (native's name for it). */
const MAIN = 'main';

/**
 * What `secure()` needs from an element: a DOM `Element` satisfies it. Declared structurally so the package has no DOM-library requirement.
 */
export interface SecureElement {
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
  readonly isConnected?: boolean;
  readonly nodeType?: number;
  readonly ownerDocument?: unknown;
}

/** A region in CSS pixels relative to the viewport (the shape of a `DOMRect`, so `el.getBoundingClientRect()` can be passed as is). */
export interface SecureRectangle {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SecureHandle {
  /** Stops securing the element and republishes without it at once. Idempotent. */
  release(): void;
}

export interface SecureApi {
  /**
   * Keeps an element out of the recording (video and report screenshots) for as long as the handle is not released. The element's
   * border box is measured continuously (scroll, resize, layout changes) and sent to the SDK as a secure region; an element that is
   * detached or not displayed contributes nothing until it is again. An element with an empty box that is displayed (`display: contents`,
   * or a box of height 0 holding floated or positioned content) is measured through what it holds.
   *
   * The declarative form needs no call: an element with the `data-bugsee-secure` attribute (any value except `false`, in any case and trimmed) is secured while the
   * attribute is on it, including elements added later. It does not see inside shadow roots or iframes: use this method for an element in a
   * shadow root.
   *
   * May be called before `launch()`. The request lives on the facade: it survives `stop()` and applies to the next `launch()` too, so
   * release the handle when the element no longer needs protection (a detached element that is never released is kept alive by the facade).
   * Securing an element twice gives two independent handles; it stays secure until both are released.
   * Throws `bugsee.secure.invalid` (code only) when the argument has no `getBoundingClientRect`, is a node other than an element, or belongs
   * to another document (an element inside an iframe cannot be measured in the page's coordinates: secure the `<iframe>` element itself). On a platform without a native SDK it
   * validates and does nothing.
   */
  secure(element: SecureElement): SecureHandle;
  /**
   * Replaces the imperative secure regions with `rectangles` (CSS pixels, relative to the viewport, like `getBoundingClientRect()`).
   * An empty array clears them. These are kept apart from elements secured with `secure()` or `data-bugsee-secure`: clearing here never
   * uncovers an element and releasing an element never clears these. The regions stay until replaced or cleared, including across
   * `stop()` and the next `launch()`; they are fixed viewport rectangles, so a scrolled page does not move them.
   * The whole call is rejected if any entry is malformed (not finite, or a negative width or height): `bugsee.setSecureRectangles.invalid`,
   * and the previous regions stay. Takes an array (wrap a `DOMRectList` with `Array.from`). Synchronous: the SDK pulls the regions on its own schedule.
   */
  setSecureRectangles(rectangles: readonly SecureRectangle[]): void;
}

/** What the module reads from the page. All injectable; default: `globalThis`. */
export interface SecureDom {
  readonly document?: SecureDocument;
  readonly scheduler?: TrackerScheduler;
  readonly MutationObserver?: new (callback: (records: SecureMutationRecord[]) => void) => SecureObserver;
}

export interface SecureNode {
  readonly nodeType?: number;
  readonly isConnected?: boolean;
}

export interface SecureQueryable extends SecureNode {
  getAttribute?(name: string): string | null;
  querySelectorAll?(selector: string): ArrayLike<SecureElement & SecureQueryable>;
}

export interface SecureDocument extends SecureQueryable {
  createRange?(): { selectNodeContents(node: unknown): void; getBoundingClientRect(): { left: number; top: number; right: number; bottom: number } };
  readonly defaultView?: { getComputedStyle?(el: unknown): { display?: string } } | null;
}

export interface SecureMutationRecord {
  readonly type: string;
  readonly target: SecureNode;
  readonly addedNodes: ArrayLike<SecureNode>;
  readonly removedNodes: ArrayLike<SecureNode>;
}

export interface SecureObserver {
  observe(target: unknown, options: { subtree: boolean; childList: boolean; attributes: boolean; attributeFilter: string[] }): void;
  disconnect(): void;
}

export interface SecureDeps {
  /** False on a platform without a native SDK: calls validate and do nothing, and say so once. */
  readonly supported: boolean;
  readonly platform: string;
  readonly sink?: DiagnosticSink;
  readonly dom?: SecureDom;
}

export interface SecureAttachment {
  /** Stops tracking for this runtime (timers, observer). Call after the runtime was stopped; idempotent. */
  (): void;
}

export interface SecureController {
  readonly api: SecureApi;
  /** Applies everything the customer asked for to `registry` (a launch's runtime) and keeps applying new requests. Returns the detach. */
  attach(registry: SecureRegionRegistry): SecureAttachment;
  /** Measures every tracked element now (the facade calls it once the page has settled, just before the Android hold is lifted). */
  remeasure(): void;
  /**
   * Whether the element is secure right now: it carries the attribute (the attribute decides, also inside a shadow root, which is stricter than
   * the region tracker) or `secure()` was called for it and not released. Used by the view-hierarchy walk. An unreadable attribute counts as secure.
   */
  isSecure(element: SecureElement & SecureQueryable): boolean;
  /** The CSS-pixel boxes the element's secure region covers (the measurement the tracker uses, but bounded: past 2000 elements inside a boxless element it gives up), or null when it cannot be measured now. Never throws. */
  secureBoxes(element: SecureElement): readonly Rect[] | null;
}

function defaultDom(): SecureDom {
  const g = globalThis as unknown as Partial<BrowserLike> & { document?: SecureDocument; MutationObserver?: SecureDom['MutationObserver'] };
  const canSchedule =
    typeof g.setInterval === 'function' &&
    typeof g.clearInterval === 'function' &&
    typeof g.requestAnimationFrame === 'function' &&
    typeof g.cancelAnimationFrame === 'function' &&
    typeof g.addEventListener === 'function' &&
    typeof g.removeEventListener === 'function';
  return {
    ...(g.document ? { document: g.document } : {}),
    ...(canSchedule ? { scheduler: browserScheduler(g as BrowserLike) } : {}),
    ...(typeof g.MutationObserver === 'function' ? { MutationObserver: g.MutationObserver } : {}),
  };
}

interface Entry {
  readonly el: SecureElement;
  tracked: TrackedHandle | undefined;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Validates and snapshots the customer's rectangles; undefined when any entry is malformed. Reads each property once. */
function toRects(rectangles: unknown): Rect[] | undefined {
  try {
    if (!Array.isArray(rectangles)) return undefined;
    const out: Rect[] = [];
    for (const item of rectangles as unknown[]) {
      if (item === null || typeof item !== 'object') return undefined;
      const { x, y, width, height } = item as Record<string, unknown>;
      if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height) || width < 0 || height < 0) return undefined;
      const r: Rect = [x, y, x + width, y + height];
      if (!r.every(Number.isFinite)) return undefined;
      out.push(r);
    }
    return out;
  } catch {
    return undefined; // a throwing getter or Proxy
  }
}

/** The attribute decides: present means secure, except the literal value `false` (any case), which is how some frameworks render a false flag. */
function wantsSecure(el: SecureQueryable): boolean {
  try {
    const v = el.getAttribute?.(SECURE_ATTRIBUTE);
    return typeof v === 'string' && v.trim().toLowerCase() !== 'false';
  } catch {
    return true; // cannot read it: fail closed
  }
}

/** Detached means `isConnected === false`; a host that cannot say is treated as attached (fail closed: it stays secure). */
function connected(el: SecureNode): boolean {
  try {
    return el.isConnected !== false;
  } catch {
    return true;
  }
}

export function createSecure(deps: SecureDeps): SecureController {
  const dom = deps.dom ?? defaultDom();
  const warned = new Set<string>();
  const diag = (key: string, line: string): void => {
    if (warned.has(key)) return;
    warned.add(key);
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  const invalid = (op: string): BugseeError => new BugseeError(`bugsee.${op}.invalid`);

  const entries = new Set<Entry>();
  // How many live `secure()` handles each element has, so the view-hierarchy walk asks per element in constant time.
  const handlesOf = new Map<SecureElement, number>();
  let manual: Rect[] = [];
  const MANUAL_OWNER = {};
  interface Live {
    readonly registry: SecureRegionRegistry;
    readonly tracker: SecureRegionTracker<SecureElement> | undefined;
    readonly declared: Map<SecureElement, TrackedHandle>;
    observer: SecureObserver | undefined;
  }
  let live: Live | undefined;

  // `display: contents` element: no box of its own, its content paints. Measured as its text and element boxes (one Range), plus the boxes of
  // children that have their own, descending through nested `display: contents` children and open shadow roots. A closed shadow root cannot
  // be seen from here (documented).
  const MAX_CONTENTS_DEPTH = 32;
  /** The most elements (children, those of boxless descendants and of open shadow roots) a view-hierarchy request looks at inside one secure element before it gives up (the node comes out without a box). The tracker is not bounded this way. */
  const HIERARCHY_MEASURE_VISITS = 2000;
  let sharedRange: RangeLike | undefined;
  const displayOf = (el: SecureElement): string | undefined => dom.document?.defaultView?.getComputedStyle?.(el)?.display;
  const boxOf = (el: SecureElement): Rect | undefined => {
    const r = domMeasure(el)[0];
    return r && r[2] > r[0] && r[3] > r[1] ? r : undefined;
  };
  type RangeLike = NonNullable<ReturnType<NonNullable<SecureDocument['createRange']>>>;
  /** A spent budget ends a bounded measurement (the hierarchy walk's): thrown, so the caller answers null and nothing partial is used. */
  class OverBudget extends Error {}
  const contentsRects = (el: SecureElement, depth: number, out: Rect[], range: RangeLike, budget?: { left: number }): void => {
    const tree = el as SecureElement & { children?: ArrayLike<SecureElement>; shadowRoot?: (SecureElement & { children?: ArrayLike<SecureElement> }) | null };
    // A Range over the element covers its text and the boxes of the elements directly inside. Engines differ on whether text nested inside a
    // selected child element is counted, so every boxless element visited gets its own Range (over-measuring, never under-measuring). An open
    // shadow root is its own tree, so each one gets a Range too.
    for (const node of [el, tree.shadowRoot]) {
      if (!node) continue;
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      const whole: Rect = [r.left, r.top, r.right, r.bottom];
      if (!whole.every(Number.isFinite)) throw new CodeOnlyError('bugsee.secureRegions.invalid'); // the tracker keeps the last rectangle
      if (whole[2] > whole[0] && whole[3] > whole[1]) out.push(whole);
    }
    // It does not see what a child without a box holds (`display: contents`, or a box of height 0 with floated children): descend into those,
    // unless the child is not displayed.
    for (const list of [tree.children, tree.shadowRoot?.children]) {
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const child = list[i]!;
        if (budget && --budget.left < 0) throw new OverBudget();
        // A child of a shadow host that no slot receives is not rendered at all.
        if (list === tree.children && tree.shadowRoot && (child as { assignedSlot?: unknown }).assignedSlot === null) continue;
        const box = boxOf(child);
        if (box) {
          out.push(box);
          continue;
        }
        const display = displayOf(child);
        if (display === undefined) throw new CodeOnlyError('bugsee.secureRegions.invalid'); // cannot tell: the tracker keeps the last rectangle
        if (display === 'none') continue;
        if (depth >= MAX_CONTENTS_DEPTH) {
          // Not measuring a subtree would under-mask it: fail the whole measurement instead, so the tracker keeps the last rectangle.
          diag('depth', 'secure measurement nesting too deep');
          throw new CodeOnlyError('bugsee.secureRegions.invalid');
        }
        contentsRects(child, depth + 1, out, range, budget);
      }
    }
  };
  // Is the element laid out at all? `display: none` on it or on an ancestor leaves it with no client rects (a box of height 0 still has one).
  // A `display: contents` element has none of its own either, so the question is asked of its nearest ancestor that has a box. Unknown: yes.
  const rendered = (el: SecureElement, display: string): boolean => {
    let node: (SecureElement & { parentElement?: SecureElement | null; getClientRects?(): ArrayLike<unknown> }) | null | undefined = el;
    let shown: string | undefined = display; // the first node's style was read by the caller
    for (let hops = 0; node && hops < 256; hops++) {
      if (typeof node.getClientRects !== 'function') return true;
      if ((shown ?? displayOf(node)) !== 'contents') return node.getClientRects().length > 0;
      shown = undefined;
      node = node.parentElement;
    }
    return true;
  };
  const measure = (el: SecureElement, budget?: { left: number }): readonly Rect[] | null => {
    // An element adopted into another document would be measured in that document's coordinates: not measurable here, keep the last rectangle.
    const home = dom.document;
    if (home && el.ownerDocument !== undefined && el.ownerDocument !== home) throw new CodeOnlyError('bugsee.secureRegions.invalid');
    const rects = domMeasure(el);
    const box = rects[0];
    if (!box || (box[2] > box[0] && box[3] > box[1])) return rects;
    // A zero border box: nothing to protect when the element is not displayed. Otherwise its content can still paint: a `display: contents`
    // element has no box at all, and a box of height 0 can hold floated or positioned children and text that overflows it.
    let display: string | undefined;
    try {
      display = displayOf(el);
    } catch {
      return null; // cannot tell: keep the last rectangle
    }
    if (display === undefined) return null; // no way to read the style: cannot tell either
    if (display === 'none' || !rendered(el, display)) return rects;
    // One Range for the controller's life: a live Range stays registered with the document (and slows its mutations) until it is collected.
    const range = (sharedRange ??= dom.document?.createRange?.());
    if (!range) return null;
    const out: Rect[] = [];
    try {
      contentsRects(el, 0, out, range, budget);
    } finally {
      // Point the Range back at the document: its boundary would otherwise keep a removed subtree (a shadow root's host) alive.
      try {
        if (dom.document) range.selectNodeContents(dom.document);
      } catch {
        // a Range that cannot be reset is only a memory matter
      }
    }
    return out;
  };

  const trackElement = (l: Live, el: SecureElement): TrackedHandle | undefined => l.tracker?.track(el, { surface: MAIN });

  // The declarative path: one observer per attached runtime, started with a scan of the document.
  const syncDeclared = (l: Live, el: SecureElement & SecureQueryable): void => {
    const has = l.declared.get(el);
    if (connected(el) && wantsSecure(el)) {
      if (!has) {
        const h = trackElement(l, el);
        if (h) l.declared.set(el, h);
      }
    } else if (has) {
      has.dispose();
      l.declared.delete(el);
    }
  };
  const scan = (l: Live, root: SecureQueryable): void => {
    if (root.nodeType === 1) syncDeclared(l, root as SecureElement & SecureQueryable);
    const found = root.querySelectorAll?.(`[${SECURE_ATTRIBUTE}]`);
    if (found) for (let i = 0; i < found.length; i++) syncDeclared(l, found[i]!);
  };
  const sweep = (l: Live): void => {
    for (const [el, h] of l.declared) {
      if (!connected(el)) {
        h.dispose();
        l.declared.delete(el);
      }
    }
  };
  const startObserver = (l: Live): void => {
    const doc = dom.document;
    const Observer = dom.MutationObserver;
    if (!doc || !Observer) {
      diag('observer', 'secure attribute unavailable (no DOM)');
      return;
    }
    try {
      const observer = new Observer((records) => {
        if (live !== l) return;
        let removed = false;
        for (const r of records) {
          // One record that cannot be handled must not drop the rest of the batch (that would leave later elements unsecured).
          try {
            if (r.type === 'attributes') {
              syncDeclared(l, r.target as SecureElement & SecureQueryable);
              continue;
            }
            for (let i = 0; i < r.addedNodes.length; i++) {
              const n = r.addedNodes[i] as SecureQueryable;
              if (n.nodeType === 1) scan(l, n);
            }
            if (r.removedNodes.length > 0) removed = true;
          } catch {
            // an observer callback must never throw into the page's error handlers
            diag('observer-callback', 'secure attribute update failed');
          }
        }
        // Only a removal can leave a tracked element behind, and one pass over the tracked set (never the removed subtrees) finds them.
        try {
          if (removed && l.declared.size > 0) sweep(l);
        } catch {
          diag('observer-callback', 'secure attribute update failed');
        }
      });
      observer.observe(doc, { subtree: true, childList: true, attributes: true, attributeFilter: [SECURE_ATTRIBUTE] });
      l.observer = observer;
    } catch {
      diag('observer', 'secure attribute unavailable (observer failed)');
      return;
    }
    try {
      scan(l, doc);
    } catch {
      diag('scan', 'secure attribute scan failed');
    }
  };

  const attachEntry = (l: Live, e: Entry): void => {
    if (!l.tracker) return diag('scheduler', 'secure elements unavailable (no DOM)');
    e.tracked = trackElement(l, e.el);
  };

  const api: SecureApi = {
    secure(element) {
      let usable = false;
      try {
        const doc: unknown = dom.document;
        usable =
          element !== null &&
          typeof element === 'object' &&
          typeof element.getBoundingClientRect === 'function' &&
          (element.nodeType === undefined || element.nodeType === 1) &&
          (element.ownerDocument === undefined || doc === undefined || element.ownerDocument === doc);
      } catch {
        usable = false;
      }
      if (!usable) throw invalid('secure');
      if (!deps.supported) {
        diag('unsupported', `secure unsupported on ${deps.platform}`);
        return { release: () => undefined };
      }
      const entry: Entry = { el: element, tracked: undefined };
      entries.add(entry);
      handlesOf.set(element, (handlesOf.get(element) ?? 0) + 1);
      if (live) attachEntry(live, entry);
      let released = false;
      return {
        release() {
          if (!released) {
            released = true;
            const left = (handlesOf.get(element) ?? 1) - 1;
            if (left > 0) handlesOf.set(element, left);
            else handlesOf.delete(element);
          }
          entries.delete(entry);
          const t = entry.tracked;
          entry.tracked = undefined;
          try {
            t?.dispose();
          } catch {
            // the tracker never throws; a broken one must not break the caller
          }
        },
      };
    },
    setSecureRectangles(rectangles) {
      const rects = toRects(rectangles);
      if (!rects) throw invalid('setSecureRectangles');
      if (!deps.supported) {
        diag('unsupported', `secure unsupported on ${deps.platform}`);
        return;
      }
      manual = rects;
      if (live) applyManual(live);
    },
  };

  function detach(): void {
    const l = live;
    if (!l) return;
    live = undefined;
    try {
      l.observer?.disconnect();
    } catch {
      // ignore
    }
    l.observer = undefined;
    l.declared.clear();
    for (const e of entries) e.tracked = undefined;
    l.tracker?.dispose();
  }

  function applyManual(l: Live): void {
    try {
      if (manual.length === 0) l.registry.removeOwner(MAIN, MANUAL_OWNER);
      else l.registry.set(MAIN, 0, MANUAL_OWNER, manual);
    } catch {
      diag('manual', 'secure rectangles update failed');
    }
  }

  return {
    api,
    isSecure(element) {
      return handlesOf.has(element) || wantsSecure(element);
    },
    secureBoxes(element) {
      try {
        return measure(element, { left: HIERARCHY_MEASURE_VISITS });
      } catch {
        return null;
      }
    },
    remeasure() {
      try {
        live?.tracker?.measureAll();
      } catch {
        // measureAll never throws; a broken tracker must not break the launch
      }
    },
    attach(registry) {
      detach();
      const scheduler = dom.scheduler;
      const l: Live = {
        registry,
        tracker: scheduler ? new SecureRegionTracker<SecureElement>({ registry, measure, scheduler, ...(deps.sink ? { log: deps.sink } : {}) }) : undefined,
        declared: new Map(),
        observer: undefined,
      };
      live = l;
      // Nothing here may throw: a half-attached state would be left behind with no detach to return.
      try {
        for (const e of entries) attachEntry(l, e);
        if (manual.length > 0) applyManual(l);
        if (l.tracker) startObserver(l);
        else if (dom.document) diag('scheduler', 'secure elements unavailable (no DOM)'); // a page that cannot be tracked: say so even if only the attribute is used
      } catch {
        diag('attach', 'secure attach failed');
      }
      return () => {
        if (live === l) detach();
      };
    },
  };
}
