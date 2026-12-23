// The managed view tree of a web page (contract A41): what the SDK's `vh` data request is answered with. A plain, serialisable
// description of what is on screen, with NO text. Shape (the one the React Native and Flutter wrappers send):
//   { id, class_name, bounds: [x, y, width, height], options?, subitems?, truncated? }
//
// Privacy, in one place:
//  - No text node, no `textContent`/`innerText`/`value`, no `class`, no `style` (except the computed `display` of an element with no box,
//    see `isHidden`; the secure measurement of `env.secureBoxes` reads more, but only its union box is sent), no `href`/`src`, no `aria-label`, no `title`, no `placeholder`, no `name`: none of these is ever read. The only attribute reads are the four below (besides the secure marker, which `env.isSecure` reads).
//  - `id` and `data-testid`: names the app's developers gave the element (the web's `nativeID` and `testID`). They are kept only when
//    they look like an identifier (letters, digits and `_ . -`, at most 64 characters, starting alphanumeric): a value with a space, an
//    `@`, a colon, a slash, or anything longer is DROPPED, never truncated, so a sentence, a mail address or a URL cannot get through.
//    Anything identifier-shaped (a name, a number with dashes) does pass: that is why apps must not put user data into either
//    (documented on the facade).
//  - `role`: kept only when it is one of the WAI-ARIA roles (a closed list); `type` of an `input` or `button`: only when it is one of the
//    HTML input types (a closed list). A closed vocabulary cannot carry user text.
//  - `class_name` is the element's tag name (letters, digits, `-`, `_`, `.`; at most 64), else `element`. A custom element's name is
//    chosen by the app's developers.
//  - A closed shadow root cannot be seen (as for the secure regions): the host's light DOM is walked instead, as tags, identifiers and boxes.
//  - An element that is secure (`data-bugsee-secure`, or `Bugsee.secure(element)`) is ONE opaque node: fixed class name, its box, no
//    attribute, nothing below it, not even its children's tag names. A secure test that cannot be answered counts as secure.
//
// Bounds are in the SDK's own coordinate space (see `placeBounds`): the element's border box, scaled and moved to where the web view sits
// on the screen, rounded outward. Boxes are NOT clipped to the viewport (an element partly on
// screen keeps its whole box). A node without a box (no layout, no area, a box that cannot be read) is not emitted; what it holds is
// promoted to its nearest emitted ancestor, except under `display: none`, which is not entered at all. A box wholly outside the viewport (the area the screen shows) is not emitted either.
//
// The walk is iterative (an explicit stack of child lists, never recursion), bounded in emitted nodes, depth and visited elements, and
// stops at a time budget. Whatever a cap or the budget cut is marked `truncated` on the nodes that lost children.
export type Rect = readonly [number, number, number, number];

/** What the walk needs of a DOM element. A DOM `Element` satisfies it; the module has no DOM-library requirement. */
export interface TreeElement {
  readonly localName?: string;
  readonly children?: ArrayLike<TreeElement> | null;
  readonly shadowRoot?: { readonly children?: ArrayLike<TreeElement> | null } | null;
  getBoundingClientRect(): { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
  getAttribute?(name: string): string | null;
  assignedElements?(options?: { flatten?: boolean }): ArrayLike<TreeElement>;
  assignedNodes?(): ArrayLike<unknown>;
}

/** Where CSS pixels land: `sdk = css * scale + origin`, rounded outward to `decimals` digits. `scale` is `devicePixelRatio * unit`. */
export interface TreePlacement {
  readonly originX: number;
  readonly originY: number;
  readonly scale: number;
  readonly decimals: number;
}

export interface ViewTreeEnv {
  readonly placement: TreePlacement;
  /**
   * The viewport the screen shows, in CSS pixels; boxes wholly outside it are not emitted. Absent: nothing is culled. The root box is
   * `[0, 0, width, height]`; `left` and `top` (default 0) are the visual viewport's pan offset in the page's layout coordinates; they only widen the culling
   * (to the far edge of the screen), so a panned page keeps what is on screen.
   */
  readonly viewport?: { readonly width: number; readonly height: number; readonly left?: number; readonly top?: number };
  /** True when the element is secure. A throw counts as true. */
  isSecure(element: TreeElement): boolean;
  /** The CSS-pixel boxes a secure element covers (the same measurement the secure regions use); null when it cannot be measured. */
  secureBoxes(element: TreeElement): readonly Rect[] | null;
  /**
   * True when the element is not rendered at all (`display: none`), so nothing under it can ever be drawn. Asked only of an element with no
   * box of its own; such a subtree is skipped, while a boxless `display: contents` wrapper still has its children promoted. A throw counts
   * as false (the children are visited).
   */
  isHidden?(element: TreeElement): boolean;
  /** Milliseconds, monotonic. */
  now(): number;
  readonly budgetMs?: number;
  readonly maxNodes?: number;
  readonly maxDepth?: number;
}

export interface ViewTreeNode {
  id: string;
  class_name: string;
  bounds?: [number, number, number, number];
  options?: { kind: 'root' | 'element' | 'secure'; secure?: true; native_id?: string; tag?: string; role?: string; input_type?: string };
  subitems?: ViewTreeNode[];
  truncated?: true;
}

export const VT_BUDGET_MS = 100;
export const VT_MAX_NODES = 2000;
/** 150 levels of elements below the synthetic root; with the root that is 151 levels, about 302 levels of JSON nesting, below the 512 that some JSON parsers refuse. */
export const VT_MAX_DEPTH = 150;
/** A ceiling on elements visited (emitted or not), so a huge page of off-screen or boxless elements cannot make the walk unbounded. */
export const VT_VISIT_FACTOR = 8;
export const SECURE_CLASS_NAME = 'BugseeSecureView';
export const ROOT_CLASS_NAME = 'WebView';
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const TAG = /^[a-z][a-z0-9_.-]{0,63}$/;

/** Elements that paint nothing of their own or are not rendered: not emitted and not entered. */
const SKIP = new Set(['head', 'script', 'style', 'template', 'noscript', 'link', 'meta', 'title', 'base']);
/** Elements emitted but not entered: their insides are graphics, media, another document, or text-only controls. */
const OPAQUE = new Set(['svg', 'math', 'canvas', 'video', 'audio', 'img', 'picture', 'object', 'embed', 'iframe', 'select', 'datalist', 'textarea', 'input']);

/** WAI-ARIA 1.2 roles (abstract roles excluded). */
const ROLES = new Set(
  (
    'alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition ' +
    'deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main ' +
    'marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio ' +
    'radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript superscript switch tab ' +
    'table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem'
  ).split(' '),
);
/** HTML `input` types and `button` types. */
const INPUT_TYPES = new Set(
  'button checkbox color date datetime-local email file hidden image month number password radio range reset search submit tel text time url week'.split(' '),
);

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function readAttribute(element: TreeElement, name: string): string | undefined {
  try {
    const v = element.getAttribute?.(name);
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

function identifierAttribute(element: TreeElement, name: string): string | undefined {
  const v = readAttribute(element, name);
  return v !== undefined && IDENTIFIER.test(v) ? v : undefined;
}

function tagOf(element: TreeElement): string {
  try {
    const name = element.localName;
    return typeof name === 'string' ? name.toLowerCase() : '';
  } catch {
    return '';
  }
}

/** Floors (`up` false) or ceils to `decimals` digits, immune to the float noise of `12.34 * 100`. */
function snap(value: number, decimals: number, up: boolean): number {
  const factor = 10 ** decimals;
  const scaled = Number((value * factor).toFixed(6));
  return (up ? Math.ceil(scaled) : Math.floor(scaled)) / factor;
}

/** A box in CSS pixels to `[x, y, width, height]` in the SDK's space: scaled, moved to the view's origin, THEN rounded outward. Null for an empty or non-finite box. */
export function placeBounds(box: Rect, p: TreePlacement): [number, number, number, number] | null {
  const [l, t, r, b] = box;
  if (!isFiniteNumber(l) || !isFiniteNumber(t) || !isFiniteNumber(r) || !isFiniteNumber(b) || !(r > l) || !(b > t)) return null;
  const left = snap(l * p.scale + p.originX, p.decimals, false);
  const top = snap(t * p.scale + p.originY, p.decimals, false);
  const right = snap(r * p.scale + p.originX, p.decimals, true);
  const bottom = snap(b * p.scale + p.originY, p.decimals, true);
  const width = snap(right - left, p.decimals, true);
  const height = snap(bottom - top, p.decimals, true);
  if (![left, top, width, height].every(Number.isFinite) || !(width > 0) || !(height > 0)) return null;
  return [left, top, width, height];
}

function unionOf(boxes: readonly Rect[]): Rect | null {
  let out: [number, number, number, number] | undefined;
  for (const [l, t, r, b] of boxes) {
    if (!(r > l) || !(b > t)) continue;
    out = out ? [Math.min(out[0], l), Math.min(out[1], t), Math.max(out[2], r), Math.max(out[3], b)] : [l, t, r, b];
  }
  return out ?? null;
}

/** `clipped`: the list was cut short on purpose (more nodes existed than were scanned), so the caller marks the owner as truncated. */
type Kids = { readonly list: ArrayLike<TreeElement>; readonly length: number; readonly clipped?: true };

/**
 * The children that are RENDERED under `element`: a slot shows what is assigned to it (else its fallback), a shadow host shows its shadow tree.
 * Undefined: nothing below. Null: the list could not be read (the caller marks what was lost). The length is read here, inside the guard.
 */
function childrenOf(element: TreeElement, tag: string, maxVisits: number): Kids | undefined | null {
  try {
    if (tag === 'slot') {
      if (typeof element.assignedElements === 'function') {
        const assigned = element.assignedElements();
        if (assigned && assigned.length > 0) return { list: assigned, length: assigned.length };
        // Only text assigned: the fallback is not rendered then.
        if (typeof element.assignedNodes === 'function' && element.assignedNodes().length > 0) return undefined;
      } else if (typeof element.assignedNodes === 'function') {
        // An older web view (before Chrome 65) has only assignedNodes: keep the elements among them.
        const nodes = element.assignedNodes();
        const elements: TreeElement[] = [];
        // Scan at most as many nodes as the walk may visit: a bound on the work done for one slot. Elements past it may be dropped even when the
        // walk could have visited them (text nodes do not use visits), so the list is marked cut and the owner is marked truncated.
        const end = Math.min(nodes.length, maxVisits);
        const clipped = end < nodes.length;
        for (let i = 0; i < end; i++) {
          const node = nodes[i] as TreeElement & { nodeType?: number };
          if (node && typeof node === 'object' && node.nodeType === 1) elements.push(node);
        }
        if (elements.length > 0) return clipped ? { list: elements, length: elements.length, clipped: true } : { list: elements, length: elements.length };
        if (clipped) return { list: elements, length: 0, clipped: true };
        if (nodes.length > 0) return undefined;
      } else {
        // No way to ask what is assigned: the slot's own children may be a fallback that is not shown, so say it was not walked.
        return null;
      }
    }
    const shadow = element.shadowRoot;
    // An open shadow root shows ONLY its own tree: if its list is not usable the node is marked, never the light DOM instead (fail closed).
    if (shadow) {
      const inner = shadow.children;
      if (!inner || typeof inner !== 'object') return null;
      return inner.length > 0 ? { list: inner, length: inner.length } : undefined;
    }
    const list = element.children ?? undefined;
    return list && list.length > 0 ? { list, length: list.length } : undefined;
  } catch {
    return null;
  }
}

interface Frame {
  readonly list: ArrayLike<TreeElement>;
  readonly length: number;
  i: number;
  /** The emitted node that receives what this list yields. */
  readonly owner: ViewTreeNode;
  /** The level, counted from the synthetic root as 1, of `owner`; the elements this list yields sit one level lower. */
  readonly depth: number;
}

export interface ViewTreeResult {
  readonly tree: ViewTreeNode;
  readonly nodes: number;
  readonly visited: number;
  readonly truncated: boolean;
}

function hiddenOf(env: ViewTreeEnv, element: TreeElement): boolean {
  try {
    return env.isHidden!(element) === true;
  } catch {
    return false;
  }
}

/**
 * Walks `root` (normally `document.documentElement`) and returns the tree. Never throws on a hostile element: a read that fails loses
 * that element (it is promoted past, or marked truncated), never the walk.
 */
export function buildViewTree(root: TreeElement, env: ViewTreeEnv): ViewTreeResult {
  const budgetMs = env.budgetMs ?? VT_BUDGET_MS;
  const maxNodes = env.maxNodes ?? VT_MAX_NODES;
  const maxDepth = env.maxDepth ?? VT_MAX_DEPTH;
  const maxVisits = maxNodes * VT_VISIT_FACTOR;
  const startedAt = env.now();
  const { placement, viewport } = env;

  let counter = 0;
  const nextId = (): string => String(counter++);
  const rootBounds = viewport ? placeBounds([0, 0, viewport.width, viewport.height], placement) : null;
  const top: ViewTreeNode = { id: nextId(), class_name: ROOT_CLASS_NAME, options: { kind: 'root' } };
  if (rootBounds) top.bounds = rootBounds;
  let nodes = 1;
  let visited = 0;
  let stopped = false;
  let anyTruncated = false;
  const truncate = (node: ViewTreeNode): void => {
    node.truncated = true;
    anyTruncated = true;
  };
  const attach = (owner: ViewTreeNode, node: ViewTreeNode): void => {
    (owner.subitems ??= []).push(node);
  };

  const stack: Frame[] = [];
  const enter = (element: TreeElement, tag: string, owner: ViewTreeNode, depth: number): void => {
    const list = childrenOf(element, tag, maxVisits);
    if (list === null || list?.clipped) truncate(owner);
    if (list) stack.push({ list: list.list, length: list.length, i: 0, owner, depth });
  };

  // The root element itself is the first thing visited, under the synthetic root.
  const first: ArrayLike<TreeElement> = [root];
  stack.push({ list: first, length: 1, i: 0, owner: top, depth: 1 });

  // Boxes are in layout coordinates, which do not move with a panned visual viewport (and are placed as they are, as before): the area is kept
  // from the page's own origin to the far edge of the screen, so nothing that is on screen is dropped; only what lies beyond it is.
  const viewRight = viewport ? (viewport.left ?? 0) + viewport.width : 0;
  const viewBottom = viewport ? (viewport.top ?? 0) + viewport.height : 0;
  const visible = (box: Rect): boolean => !viewport || (box[2] > 0 && box[3] > 0 && box[0] < viewRight && box[1] < viewBottom);

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    if (frame.i >= frame.length) {
      stack.pop();
      continue;
    }
    if (stopped) break;
    // The time is read once per element (cheap next to the layout read below), so one element's work is all that can overrun the budget.
    if (visited >= maxVisits || env.now() - startedAt > budgetMs) {
      stopped = true;
      break;
    }
    visited += 1; // counted before the read: a list whose items throw still runs into the caps
    let element: TreeElement | undefined;
    try {
      element = frame.list[frame.i++];
    } catch {
      truncate(frame.owner);
      continue;
    }
    if (!element || typeof element !== 'object') continue;
    const tag = tagOf(element);
    if (SKIP.has(tag)) continue;

    // Secure next, before any attribute or box of the element is read (only its tag name was, to skip what is never walked): one opaque node, nothing below it.
    let secure: boolean;
    try {
      secure = env.isSecure(element);
    } catch {
      secure = true;
    }
    if (secure) {
      let boxes: readonly Rect[] | null = null;
      try {
        boxes = env.secureBoxes(element);
      } catch {
        boxes = null;
      }
      const union = boxes ? unionOf(boxes) : null;
      // Measured as empty (not rendered, no area) or wholly off screen: nothing to show, and it must not use up the node cap. Sending less
      // cannot leak. A box that could not be measured at all (null, a throw) still gives the node, without a position.
      if (boxes && !union) continue;
      if (union && !visible(union)) continue;
      if (nodes >= maxNodes) {
        truncate(frame.owner);
        stopped = true;
        break;
      }
      const node: ViewTreeNode = { id: nextId(), class_name: SECURE_CLASS_NAME, options: { kind: 'secure', secure: true } };
      const bounds = union ? placeBounds(union, placement) : null;
      if (bounds) node.bounds = bounds; // a position that is not known is left out, never written as zeros
      nodes += 1;
      attach(frame.owner, node);
      continue;
    }

    let box: Rect | undefined;
    try {
      const r = element.getBoundingClientRect();
      box = [r.left, r.top, r.right, r.bottom];
    } catch {
      box = undefined;
    }
    const bounds = box && visible(box) ? placeBounds(box, placement) : null;
    const opaque = OPAQUE.has(tag);
    if (!bounds) {
      // No box and nothing rendered (a hidden route, tab or modal kept in the DOM): not entered, so it cannot use up the caps.
      const boxless = !box || !(box[2] > box[0] && box[3] > box[1]);
      if (boxless && env.isHidden && hiddenOf(env, element)) continue;
      // Nothing to draw for this element: what it holds is promoted to the nearest emitted ancestor (a `display: contents` wrapper, a
      // zero-height container with positioned children, something scrolled out of view that still holds visible descendants).
      if (!opaque) enter(element, tag, frame.owner, frame.depth);
      continue;
    }
    if (nodes >= maxNodes) {
      truncate(frame.owner);
      stopped = true;
      break;
    }
    const options: NonNullable<ViewTreeNode['options']> = { kind: 'element' };
    const domId = identifierAttribute(element, 'id');
    if (domId !== undefined) options.native_id = domId;
    const testId = identifierAttribute(element, 'data-testid');
    if (testId !== undefined) options.tag = testId;
    const role = readAttribute(element, 'role')?.trim().toLowerCase();
    if (role !== undefined && ROLES.has(role)) options.role = role;
    if (tag === 'input' || tag === 'button') {
      const type = readAttribute(element, 'type')?.trim().toLowerCase();
      if (type !== undefined && INPUT_TYPES.has(type)) options.input_type = type;
    }
    const node: ViewTreeNode = { id: nextId(), class_name: TAG.test(tag) ? tag : 'element', bounds, options };
    nodes += 1;
    attach(frame.owner, node);
    if (opaque) continue;
    const kids = childrenOf(element, tag, maxVisits);
    if (kids === null || kids?.clipped) truncate(node);
    if (!kids) continue;
    if (frame.depth >= maxDepth) {
      truncate(node);
      continue;
    }
    stack.push({ list: kids.list, length: kids.length, i: 0, owner: node, depth: frame.depth + 1 });
  }

  if (stopped) {
    // Everything still on the stack lost children: say so on the nodes that were waiting for them.
    for (const f of stack) if (f.i < f.length) truncate(f.owner);
  }
  if (anyTruncated) top.truncated = true;
  return { tree: top, nodes, visited, truncated: anyTruncated };
}
