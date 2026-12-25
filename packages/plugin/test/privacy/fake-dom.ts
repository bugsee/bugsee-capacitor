// A structural stand-in for DOM elements, enough for the view-hierarchy walk. Every member the walk must NEVER read (text, values,
// class, markup) is recorded when touched and answers a sentinel text, and every attribute read is recorded too, so a test can prove what
// was and was not looked at. (A member that merely threw would prove nothing: the walk wraps its reads, so a forbidden read would be swallowed.)
import type { TreeElement } from '../../src/privacy/view-tree';

export interface FakeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What every forbidden member answers: it must never appear in a payload. */
export const SENTINEL = 'SENTINEL-TEXT-THAT-MUST-NOT-LEAK';

export const FORBIDDEN = ['textContent', 'innerText', 'innerHTML', 'outerHTML', 'nodeValue', 'value', 'className', 'classList', 'style', 'attributes', 'dataset', 'href', 'src', 'title', 'childNodes', 'firstChild', 'id', 'name', 'placeholder', 'ariaLabel', 'outerText', 'getAttributeNames'] as const;

export class FakeElement implements TreeElement {
  readonly children: FakeElement[] = [];
  shadowRoot: { children: FakeElement[] } | null = null;
  /** For a slot: what is assigned to it. */
  assigned: FakeElement[] | undefined;
  rects = 0;
  static attributeReads: string[] = [];
  /** Every forbidden member the code under test touched, by name. */
  static forbiddenReads: string[] = [];
  /** The options of every `assignedElements` call. */
  static assignedOptions: unknown[] = [];

  constructor(
    readonly localName: string,
    public rect: FakeRect | (() => FakeRect) = { left: 0, top: 0, right: 100, bottom: 100 },
    private readonly attrs: Record<string, string> = {},
  ) {
    for (const name of FORBIDDEN) {
      Object.defineProperty(this, name, {
        get() {
          FakeElement.forbiddenReads.push(name);
          return SENTINEL;
        },
      });
    }
  }

  add(...kids: FakeElement[]): this {
    this.children.push(...kids);
    return this;
  }

  getBoundingClientRect(): FakeRect {
    this.rects += 1;
    return typeof this.rect === 'function' ? this.rect() : this.rect;
  }

  getAttribute(name: string): string | null {
    FakeElement.attributeReads.push(name);
    return name in this.attrs ? (this.attrs[name] as string) : null;
  }

  assignedElements(options?: unknown): FakeElement[] {
    FakeElement.assignedOptions.push(options);
    if (this.localName !== 'slot') throw new Error('not a slot');
    const assigned = this.assigned ?? [];
    if (!(options as { flatten?: boolean } | undefined)?.flatten) return assigned;
    // flatten: true replaces an assigned slot by what is assigned to that slot (what a browser does), so a nested slot is never seen
    return assigned.flatMap((e) => (e.localName === 'slot' ? e.assignedElements(options) : [e]));
  }

  /** Text nodes assigned to a slot (a count is all the walk asks for). */
  assignedTextNodes = 0;
  assignedNodes(): unknown[] {
    return [...(this.assigned ?? []), ...Array.from({ length: this.assignedTextNodes }, () => 'text')];
  }
}

export const box = (left: number, top: number, right: number, bottom: number): FakeRect => ({ left, top, right, bottom });

/** A tree where every node has `fanout` children down to `depth` levels. */
export function wide(fanout: number, depth: number, tag = 'div'): FakeElement {
  const make = (d: number, i: number): FakeElement => {
    const el = new FakeElement(tag, box(0, i, 300, i + 10), { id: `n${d}-${i}` });
    if (d < depth) for (let k = 0; k < fanout; k++) el.add(make(d + 1, k));
    return el;
  };
  return make(1, 0);
}

/** A chain `depth` deep. */
export function chain(depth: number): FakeElement {
  const root = new FakeElement('div');
  let cur = root;
  for (let i = 1; i < depth; i++) {
    const next = new FakeElement('div');
    cur.add(next);
    cur = next;
  }
  return root;
}
