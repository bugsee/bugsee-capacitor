// The view hierarchy of the web UI (contract A41). Two parts:
//  - `captureViewHierarchy()`, the customer call: asks the SDK for a view-hierarchy pass now (the SDK's own public call);
//  - the handler of the SDK's `vh` data request: walks the DOM (privacy/view-tree.ts) and answers with the tree as JSON text.
// The SDK may ask by itself (when it takes a report snapshot); the call exists for an app that wants a pass at a moment of its choosing.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DataRequest, DataRequestHandler, DiagnosticSink } from './core/index.js';
import { browserViewport } from './privacy/index.js';
import type { ViewportWindowLike } from './privacy/index.js';
import { buildViewTree, VT_BUDGET_MS } from './privacy/view-tree.js';
import type { Rect, TreeElement } from './privacy/view-tree.js';

export interface ViewHierarchyApi {
  /**
   * Asks the SDK for a view-hierarchy pass now, so the next report carries it. The SDK then asks this package for the page's tree, which is
   * a text-free description of the DOM: tag names, a few allow-listed identifiers (`id`, `data-testid`, an ARIA `role`, an `input` or `button` type),
   * and boxes. Each element secured with `secure()` or `data-bugsee-secure` is ONE opaque node with nothing below it (not inside a closed shadow root: see the contract). Never any text, value,
   * class, URL or other attribute. Keep user data out of `id` and `data-testid`: a value that is not a plain identifier is dropped, but one that
   * looks like one is sent.
   *
   * The SDK may also ask for the tree itself when it makes a report snapshot, so most apps never call this. Resolves once the SDK took the
   * call, not when the capture is done. Until a native launch has succeeded, and once a native stop has succeeded, it resolves and does
   * nothing (one diagnostic). With the SDK's `capture.view-hierarchy` option off it resolves and the SDK does nothing (no diagnostic; by the SDK's documentation, not verified on a device). On a platform without a native SDK it does
   * nothing too. Rejects `bugsee.captureViewHierarchy.failed` when native could not hand the call to the SDK (Android only; iOS always resolves).
   */
  captureViewHierarchy(): Promise<void>;
}

export interface ViewHierarchyApiDeps {
  readonly bridge: () => BugseeWrapperBridge;
  /** False on a platform without a native SDK. */
  readonly supported: boolean;
  /** True from a successful native launch until a native stop succeeds. */
  readonly active: () => boolean;
  readonly sink?: DiagnosticSink;
}

export function createViewHierarchyApi(deps: ViewHierarchyApiDeps): ViewHierarchyApi {
  const say = (line: string): void => {
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  return {
    async captureViewHierarchy() {
      const op = 'captureViewHierarchy';
      if (!deps.supported) return say(`${op} unsupported on this platform`);
      if (!deps.active()) return say(`${op} skipped: not launched`);
      try {
        await deps.bridge().captureViewHierarchy({});
      } catch (caught) {
        const code = codeOf(caught, op);
        say(`${op} ${code}`);
        throw new BugseeError(code);
      }
    },
  };
}

/** `document.documentElement` of a document-like value, or undefined. */
export function rootElementOf(document: unknown): TreeElement | undefined {
  try {
    const el = (document as { documentElement?: unknown } | null | undefined)?.documentElement;
    return el !== null && typeof el === 'object' ? (el as TreeElement) : undefined;
  } catch {
    return undefined;
  }
}

/** The host's global window, when it has one (a browser or web view reports a numeric devicePixelRatio). */
export function globalWindow(): ViewportWindowLike | undefined {
  const g = globalThis as { devicePixelRatio?: unknown };
  return typeof g.devicePixelRatio === 'number' ? (globalThis as unknown as ViewportWindowLike) : undefined;
}

/**
 * The viewport the screen shows, in CSS pixels, or undefined when it is unknown. `innerWidth` and `innerHeight` are the layout viewport, which a
 * page that overflows horizontally can make wider than the screen (an Android web view reported 1171 on a 360 wide screen), so each axis is the
 * smallest positive finite value of `innerWidth`, `visualViewport.width` and the root element's `clientWidth` (the height: `innerHeight` and
 * `clientHeight` only, because an open keyboard shrinks `visualViewport.height` without the page area changing). The
 * page scale is 1 when this runs (the gate in the handler), so the visual viewport's width is the screen's; its offset (`offsetLeft`, `offsetTop`) says where in the layout viewport
 * it has been panned to, which moves the culling but not the root box. `clientWidth` of the root element is the viewport only in standards
 * mode (in quirks mode it is the element's own size), so it is read only when `compatMode` says `CSS1Compat`.
 */
export function viewportSizeOf(
  win: ViewportWindowLike | undefined,
  root: TreeElement,
): { width: number; height: number; left: number; top: number } | undefined {
  if (!win) return undefined;
  const standards = (root as { ownerDocument?: { compatMode?: unknown } | null }).ownerDocument?.compatMode === 'CSS1Compat';
  const smallest = (candidates: readonly unknown[]): number | undefined => {
    let best: number | undefined;
    for (const c of candidates) {
      if (typeof c === 'number' && Number.isFinite(c) && c > 0 && (best === undefined || c < best)) best = c;
    }
    return best;
  };
  const vv = win.visualViewport;
  const rootBox = root as { clientWidth?: unknown; clientHeight?: unknown };
  const width = smallest([win.innerWidth, vv?.width, standards ? rootBox.clientWidth : undefined]);
  // The visual viewport's height is not used: an open keyboard shrinks it without the screen's page area changing.
  const height = smallest([win.innerHeight, standards ? rootBox.clientHeight : undefined]);
  if (width === undefined || height === undefined) return undefined;
  // Boxes are relative to the layout viewport: a panned visual viewport (a page wider than the screen, the keyboard) starts at its offset.
  const offset = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  return { width, height, left: offset(vv?.offsetLeft), top: offset(vv?.offsetTop) };
}

/** What the handler reads from the page. */
export interface ViewHierarchyDeps {
  /** The page's root element (`document.documentElement`); undefined when there is no document. */
  readonly root: () => TreeElement | undefined;
  /** The window: `devicePixelRatio`, `visualViewport` (`scale`, `width`, `height`, `offsetLeft`, `offsetTop`), `innerWidth` and `innerHeight`. */
  readonly window: () => ViewportWindowLike | undefined;
  isSecure(element: TreeElement): boolean;
  secureBoxes(element: TreeElement): readonly Rect[] | null;
  /** True while a blackout this facade started or has read is on or asked for: the tree is not sent then (otherwise the SDK's own suppression applies, A41). */
  isBlackout?(): boolean;
  /** True for an element that is not rendered (`display: none`). Default: the window's `getComputedStyle(element).display === 'none'`. */
  isHidden?(element: TreeElement): boolean;
  /** Milliseconds, monotonic. Default: `performance.now()`, else `Date.now()`. */
  readonly now?: () => number;
  readonly sink?: DiagnosticSink;
}

/** Left for the JSON text, the bridge hop and the reply after the walk. */
export const VH_MARGIN_MS = 60;
/** Below this there is no point starting a walk. */
export const VH_MIN_BUDGET_MS = 10;
/** `viewportScale` may differ from 1 by float noise only (A8). */
const SCALE_EPSILON = 1e-6;

/** The computed `display` of an element, compared with `none`: the only style value the walk looks at, and only for an element with no box. */
function displayNoneOf(win: ViewportWindowLike | undefined): (element: TreeElement) => boolean {
  const gcs = (win as { getComputedStyle?: (element: unknown) => { display?: unknown } } | undefined)?.getComputedStyle;
  if (typeof gcs !== 'function') return () => false;
  return (element) => gcs.call(win, element)?.display === 'none';
}

function defaultNow(): number {
  const p = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof p?.now === 'function' ? p.now() : Date.now();
}

/**
 * The handler of the `vh` request. It answers no payload (`undefined`) when it cannot answer safely: no placement from native, a page scale
 * that does not match what native sampled (the boxes would land in the wrong place, A8), a pinch zoom, no document, too little time left, a blackout this facade started or has read, or a page read that throws.
 */
export function createViewHierarchyHandler(deps: ViewHierarchyDeps): DataRequestHandler {
  const now = deps.now ?? defaultNow;
  const say = (line: string): void => {
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  // The SDK can ask often: each reason is said once (per facade), like the other facade diagnostics.
  const said = new Set<string>();
  const skip = (line: string): undefined => {
    if (!said.has(line)) {
      said.add(line);
      say(line);
    }
    return undefined;
  };
  const answerOf = (request: DataRequest): string | undefined => {
    const placement = request.placement;
    if (!placement) return skip('vh skipped: no placement');
    if (deps.isBlackout?.()) return skip('vh skipped: blackout');
    const win = deps.window();
    const view = win ? browserViewport(win) : undefined;
    const dpr = view?.dpr() ?? NaN;
    const viewportScale = view?.viewportScale() ?? NaN;
    if (!Number.isFinite(dpr) || dpr <= 0 || !Number.isFinite(viewportScale) || Math.abs(viewportScale - 1) > SCALE_EPSILON) {
      return skip('vh skipped: page scale');
    }
    if (Math.abs(dpr / placement.density - 1) > placement.tolerance) return skip('vh skipped: density mismatch');
    const budgetMs = Math.min(VT_BUDGET_MS, request.remainingMs - VH_MARGIN_MS);
    if (!(budgetMs >= VH_MIN_BUDGET_MS)) return skip('vh skipped: no time');
    let root: TreeElement | undefined;
    try {
      root = deps.root();
    } catch {
      root = undefined;
    }
    if (!root) return skip('vh skipped: no document');
    const viewport = viewportSizeOf(win, root);
    const result = buildViewTree(root, {
      placement: { originX: placement.originX, originY: placement.originY, scale: dpr * placement.unit, decimals: placement.decimals },
      ...(viewport ? { viewport } : {}),
      isSecure: deps.isSecure,
      secureBoxes: deps.secureBoxes,
      isHidden: deps.isHidden ?? displayNoneOf(win),
      now,
      budgetMs,
    });
    return JSON.stringify(result.tree);
  };
  // Every read of the page (the window, its scale, the viewport size, the DOM) is inside this guard: a hostile page costs the answer only.
  return (request: DataRequest): string | undefined => {
    try {
      return answerOf(request);
    } catch {
      return skip('vh failed');
    }
  };
}
