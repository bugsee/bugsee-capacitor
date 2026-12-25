import { beforeEach, describe, expect, it } from 'vitest';
import { FORBIDDEN, FakeElement, SENTINEL, box, chain, wide } from './fake-dom';
import {
  ROOT_CLASS_NAME,
  SECURE_CLASS_NAME,
  VT_MAX_DEPTH,
  VT_MAX_NODES,
  VT_VISIT_FACTOR,
  buildViewTree,
  placeBounds,
} from '../../src/privacy/view-tree';
import type { Rect, TreeElement, ViewTreeEnv, ViewTreeNode } from '../../src/privacy/view-tree';

const android = { originX: 0, originY: 0, scale: 2, decimals: 0 };

function env(over: Partial<ViewTreeEnv> = {}): ViewTreeEnv {
  return {
    placement: android,
    viewport: { width: 400, height: 800 },
    isSecure: () => false,
    secureBoxes: () => null,
    now: () => 0,
    ...over,
  };
}

const all = (n: ViewTreeNode): ViewTreeNode[] => [n, ...(n.subitems ?? []).flatMap(all)];

beforeEach(() => {
  FakeElement.attributeReads = [];
  FakeElement.forbiddenReads = [];
  FakeElement.assignedOptions = [];
});

describe('placeBounds', () => {
  it('scales, adds the origin, then rounds outward (Android: whole pixels)', () => {
    expect(placeBounds([10.2, 20.2, 50.6, 40.1], { originX: 5, originY: 7, scale: 2.75, decimals: 0 })).toEqual([33, 62, 112, 56]);
  });
  it('rounds outward to two digits on iOS and is immune to float noise', () => {
    // 12.34 * 100 is 1233.9999999999998 in doubles: the box must still start at 12.34
    expect(placeBounds([12.34, 1, 20, 2], { originX: 0, originY: 0, scale: 1, decimals: 2 })).toEqual([12.34, 1, 7.66, 1]);
    expect(placeBounds([0.001, 0.001, 0.002, 0.002], { originX: 0, originY: 0, scale: 1, decimals: 2 })).toEqual([0, 0, 0.01, 0.01]);
  });
  it.each([
    ['empty width', [5, 5, 5, 9]],
    ['empty height', [5, 5, 9, 5]],
    ['inverted', [9, 9, 5, 5]],
    ['NaN', [Number.NaN, 0, 1, 1]],
    ['infinite', [0, 0, Number.POSITIVE_INFINITY, 1]],
  ] as Array<[string, Rect]>)('is null for %s', (_n, rect) => expect(placeBounds(rect, android)).toBeNull());
});

describe('the managed tree', () => {
  it('has a WebView root, ids in document order, class_name the tag, and [x, y, width, height] boxes', () => {
    const html = new FakeElement('html', box(0, 0, 400, 800));
    const body = new FakeElement('body', box(0, 0, 400, 800), { id: 'app' });
    const button = new FakeElement('button', box(10, 20, 110, 60), { 'data-testid': 'pay-button', type: 'submit', role: 'button' });
    html.add(body.add(button));
    const { tree, nodes, truncated } = buildViewTree(html, env());
    expect(truncated).toBe(false);
    expect(nodes).toBe(4);
    expect(tree).toEqual({
      id: '0',
      class_name: ROOT_CLASS_NAME,
      bounds: [0, 0, 800, 1600],
      options: { kind: 'root' },
      subitems: [
        {
          id: '1',
          class_name: 'html',
          bounds: [0, 0, 800, 1600],
          options: { kind: 'element' },
          subitems: [
            {
              id: '2',
              class_name: 'body',
              bounds: [0, 0, 800, 1600],
              options: { kind: 'element', native_id: 'app' },
              subitems: [{ id: '3', class_name: 'button', bounds: [20, 40, 200, 80], options: { kind: 'element', tag: 'pay-button', role: 'button', input_type: 'submit' } }],
            },
          ],
        },
      ],
    });
    expect(JSON.parse(JSON.stringify(tree))).toEqual(tree);
  });

  it('places boxes at the web view origin in the SDK unit (iOS: points)', () => {
    const el = new FakeElement('div', box(10, 20, 110, 60));
    const { tree } = buildViewTree(el, env({ placement: { originX: 0, originY: 59, scale: 1 / 3, decimals: 2 }, viewport: undefined }));
    expect(tree.bounds).toBeUndefined(); // no viewport known: no root box, nothing culled
    expect(tree.subitems![0]!.bounds).toEqual([3.33, 65.66, 33.34, 13.34]);
  });

  it('never reads text, values, class, markup or any attribute outside the four it may use', () => {
    const root = wide(3, 4);
    const input = new FakeElement('input', box(0, 0, 50, 20), { type: 'password', value: 'hunter2', placeholder: 'secret', 'aria-label': 'Card number', name: 'cc', class: 'x', href: 'h', title: 't', style: 's' });
    root.add(input);
    buildViewTree(root, env());
    expect(new Set(FakeElement.attributeReads)).toEqual(new Set(['id', 'data-testid', 'role', 'type']));
    expect(FakeElement.forbiddenReads).toEqual([]);
    const { tree } = buildViewTree(input, env());
    expect(JSON.stringify(tree)).not.toMatch(/hunter2|secret|Card number|"cc"|SENTINEL/);
    expect(FakeElement.forbiddenReads).toEqual([]);
  });

  it('the guard itself works: a read of any forbidden member is recorded and answers the sentinel', () => {
    const el = new FakeElement('div') as unknown as Record<string, unknown>;
    for (const name of FORBIDDEN) expect(el[name], name).toBe(SENTINEL);
    expect(FakeElement.forbiddenReads).toEqual([...FORBIDDEN]);
  });

  describe('identifier attributes (id, data-testid)', () => {
    const ok = ['pay', 'Pay-Button_2', 'a.b-c', 'x'.repeat(64), '9lives'];
    const dropped = ['', ' ', 'two words', 'john@example.com', 'https://x.test/a', 'x'.repeat(65), '-leading-dash', '_under', 'tab\t', 'a/b', 'tel:5551234', ':r1:', 'ünï', 'a\nb', '<b>'];
    it.each(ok)('keeps %j', (value) => {
      const { tree } = buildViewTree(new FakeElement('div', undefined, { id: value, 'data-testid': value }), env());
      expect(tree.subitems![0]!.options).toMatchObject({ native_id: value, tag: value });
    });
    it.each(dropped)('drops %j whole, never truncated or altered', (value) => {
      const { tree } = buildViewTree(new FakeElement('div', undefined, { id: value, 'data-testid': value }), env());
      expect(tree.subitems![0]!.options).toEqual({ kind: 'element' });
    });
  });

  describe('closed vocabularies (role, input type)', () => {
    it('keeps an ARIA role in any case and drops anything else', () => {
      const roleOf = (role: string): string | undefined => buildViewTree(new FakeElement('div', undefined, { role }), env()).tree.subitems![0]!.options!.role;
      expect(roleOf('Navigation')).toBe('navigation');
      expect(roleOf(' tab ')).toBe('tab');
      expect(roleOf('dialog')).toBe('dialog');
      for (const bad of ['', 'john smith', 'button primary', 'widget', 'toolbar x', 'my-role']) expect(roleOf(bad), bad).toBeUndefined();
    });
    it('reads the type of input and button only, and only from the HTML list', () => {
      const typeOf = (tag: string, type: string): string | undefined => buildViewTree(new FakeElement(tag, undefined, { type }), env()).tree.subitems![0]!.options!.input_type;
      expect(typeOf('input', 'PASSWORD')).toBe('password');
      expect(typeOf('input', 'datetime-local')).toBe('datetime-local');
      expect(typeOf('button', 'reset')).toBe('reset');
      expect(typeOf('input', 'my secret')).toBeUndefined();
      expect(typeOf('input', '')).toBeUndefined();
      expect(typeOf('div', 'text')).toBeUndefined();
      expect(FakeElement.attributeReads.filter((n) => n === 'type')).toHaveLength(5); // four inputs and the button, never the div
    });
  });

  it('names a tag only when it is a plain identifier', () => {
    const nameOf = (tag: string): string => buildViewTree(new FakeElement(tag), env()).tree.subitems![0]!.class_name;
    expect(nameOf('DIV')).toBe('div');
    expect(nameOf('ion-button')).toBe('ion-button');
    expect(nameOf('my-card.v2')).toBe('my-card.v2');
    for (const bad of ['', 'a b', '9x', 'x'.repeat(65), 'a<b>', 'john@x', 'mailto:x']) expect(nameOf(bad), bad).toBe('element');
  });

  describe('secure elements', () => {
    it('are one opaque node: fixed name, the secure boxes, no attribute, nothing below, not even tag names', () => {
      const secret = new FakeElement('section', box(10, 100, 200, 300), { id: 'card-form', 'data-testid': 'card', role: 'form' });
      secret.add(new FakeElement('input', box(10, 100, 200, 140), { id: 'pan', type: 'password' }), new FakeElement('my-secret-widget', box(10, 150, 200, 190)));
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(new FakeElement('p', box(0, 0, 50, 20)), secret);
      const probes: TreeElement[] = [];
      const { tree } = buildViewTree(root, env({ isSecure: (e) => e === secret, secureBoxes: (e) => (probes.push(e), [[10, 100, 200, 300]]) }));
      const body = tree.subitems![0]!;
      expect(body.subitems!.map((n) => n.class_name)).toEqual(['p', SECURE_CLASS_NAME]);
      expect(body.subitems![1]).toEqual({ id: '3', class_name: SECURE_CLASS_NAME, bounds: [20, 200, 380, 400], options: { kind: 'secure', secure: true } });
      const text = JSON.stringify(tree);
      expect(text).not.toMatch(/card-form|my-secret-widget|pan|section|password|"form"/);
      expect(secret.children.every((c) => c.rects === 0)).toBe(true); // nothing below was even measured
      expect(secret.rects).toBe(0);
      expect(probes).toEqual([secret]);
      expect(FakeElement.attributeReads).not.toContain('type'); // the secure element's own attributes are not read either
    });

    it('leave the position out when the boxes cannot be measured, never writing zeros', () => {
      const el = new FakeElement('div');
      const { tree } = buildViewTree(el, env({ isSecure: () => true, secureBoxes: () => null }));
      expect(tree.subitems![0]).toEqual({ id: '1', class_name: SECURE_CLASS_NAME, options: { kind: 'secure', secure: true } });
    });

    it('are not emitted when measured as empty (not rendered): a hidden secure route does not use up the cap', () => {
      const el = new FakeElement('div');
      for (const boxes of [[], [[5, 5, 5, 5]] as Rect[]]) {
        const { tree, nodes } = buildViewTree(el, env({ isSecure: () => true, secureBoxes: () => boxes }));
        expect(tree.subitems).toBeUndefined();
        expect(nodes).toBe(1);
      }
    });

    it('an off-screen secure element at the node cap does not stop the walk', () => {
      const far = new FakeElement('div');
      const after = new FakeElement('p', box(0, 0, 10, 10));
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(far, after);
      const { tree, truncated } = buildViewTree(root, env({ maxNodes: 3, isSecure: (e) => e === far, secureBoxes: () => [[0, 5000, 10, 5010]] }));
      expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'body', 'p']);
      expect(truncated).toBe(false);
    });

    it('cover everything a multi-box element covers (the union)', () => {
      const { tree } = buildViewTree(new FakeElement('div'), env({ isSecure: () => true, secureBoxes: () => [[0, 0, 10, 10], [50, 60, 70, 80]] }));
      expect(tree.subitems![0]!.bounds).toEqual([0, 0, 140, 160]);
    });

    it('fail closed: a secure test or a measurement that throws', () => {
      const el = new FakeElement('div', box(0, 0, 10, 10), { id: 'visible-name' });
      el.add(new FakeElement('span'));
      const throwing = buildViewTree(el, env({ isSecure: () => { throw new Error('x'); } }));
      expect(throwing.tree.subitems![0]).toMatchObject({ class_name: SECURE_CLASS_NAME, options: { kind: 'secure', secure: true } });
      expect(JSON.stringify(throwing.tree)).not.toMatch(/visible-name|div|span/);
      const unmeasurable = buildViewTree(el, env({ isSecure: () => true, secureBoxes: () => { throw new Error('x'); } }));
      expect(unmeasurable.tree.subitems![0]).toEqual({ id: '1', class_name: SECURE_CLASS_NAME, options: { kind: 'secure', secure: true } });
    });

    it('a secure root is the only node', () => {
      const root = wide(3, 3);
      const { tree, nodes } = buildViewTree(root, env({ isSecure: () => true }));
      expect(nodes).toBe(2);
      expect(root.rects).toBe(0);
      expect(tree.subitems).toHaveLength(1);
    });

    it('is asked for every element before any attribute or box of it is read', () => {
      const order: string[] = [];
      const el = new FakeElement('div', () => (order.push('rect'), box(0, 0, 10, 10)));
      buildViewTree(el, env({ isSecure: () => (order.push('secure'), false) }));
      expect(order).toEqual(['secure', 'rect']);
    });
  });

  describe('elements that are not emitted', () => {
    it('promotes the children of an element with no box, none of its own area, or no readable box', () => {
      const leaf = new FakeElement('span', box(0, 0, 10, 10));
      const noArea = new FakeElement('div', box(5, 5, 5, 5)).add(new FakeElement('b', box(1, 1, 9, 9)));
      const contents = new FakeElement('div', box(0, 0, 0, 0)).add(leaf);
      const throwing = new FakeElement('div', () => { throw new Error('x'); }).add(new FakeElement('i', box(2, 2, 4, 4)));
      const nan = new FakeElement('div', box(Number.NaN, 0, 1, 1)).add(new FakeElement('u', box(3, 3, 6, 6)));
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(noArea, contents, throwing, nan);
      const { tree } = buildViewTree(root, env());
      expect(tree.subitems![0]!.subitems!.map((n) => n.class_name)).toEqual(['b', 'span', 'i', 'u']);
    });

    it('skips a subtree that is not rendered, so hidden routes do not use up the caps, and still promotes through display: contents', () => {
      const hiddenKids = wide(13, 4); // 2380 elements nobody sees
      const hidden = new FakeElement('section', box(0, 0, 0, 0)).add(hiddenKids);
      const contents = new FakeElement('div', box(0, 0, 0, 0)).add(new FakeElement('b', box(1, 1, 9, 9)));
      const visible = new FakeElement('main', box(0, 0, 100, 100));
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(hidden, contents, visible);
      const asked: FakeElement[] = [];
      const { tree, truncated, visited } = buildViewTree(root, env({ isHidden: (e) => (asked.push(e as FakeElement), e === hidden) }));
      expect(tree.subitems![0]!.subitems!.map((n) => n.class_name)).toEqual(['b', 'main']);
      expect(truncated).toBe(false);
      expect(visited).toBe(5); // body, section, div, b, main: nothing under the hidden section was visited
      expect(asked).toEqual([hidden, contents]); // asked only of the elements with no box
      expect(hiddenKids.rects).toBe(0);
    });

    it('a secure element wholly off screen is not emitted and does not use the node cap; an unmeasurable one still is', () => {
      const far = new FakeElement('div', box(0, 5000, 100, 5100));
      const near = new FakeElement('div', box(0, 0, 100, 100));
      const unknown = new FakeElement('div', box(0, 0, 100, 100));
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(far, near, unknown);
      const boxes = new Map<unknown, Rect[] | null>([[far, [[0, 5000, 100, 5100]]], [near, [[0, 0, 100, 100]]], [unknown, null]]);
      const { tree } = buildViewTree(root, env({ isSecure: (e) => e !== root, secureBoxes: (e) => boxes.get(e) ?? null }));
      const kids = tree.subitems![0]!.subitems!;
      expect(kids.map((n) => n.class_name)).toEqual([SECURE_CLASS_NAME, SECURE_CLASS_NAME]);
      expect(kids.map((n) => n.id)).toEqual(['2', '3']); // no id is spent on the skipped one
      expect(kids[1]!.bounds).toBeUndefined();
    });

    it('the node cap applies to a secure element too, and marks the owner', () => {
      const a = new FakeElement('p', box(0, 0, 10, 10));
      const s = new FakeElement('div', box(0, 0, 10, 10));
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(a, s);
      const { nodes, tree, truncated } = buildViewTree(root, env({ maxNodes: 3, isSecure: (e) => e === s, secureBoxes: () => [[0, 0, 10, 10]] }));
      expect(nodes).toBe(3); // the synthetic root, body, p: the secure element would be the fourth
      expect(truncated).toBe(true);
      expect(tree.subitems![0]!.truncated).toBe(true);
      expect(all(tree).some((n) => n.class_name === SECURE_CLASS_NAME)).toBe(false);
    });

    it('a throwing hidden test means the children are visited', () => {
      const inner = new FakeElement('b', box(1, 1, 9, 9));
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(new FakeElement('div', box(0, 0, 0, 0)).add(inner));
      const { tree } = buildViewTree(root, env({ isHidden: () => { throw new Error('x'); } }));
      expect(tree.subitems![0]!.subitems!.map((n) => n.class_name)).toEqual(['b']);
    });

    it('does not ask whether an element is hidden when it merely lies outside the viewport', () => {
      const far = new FakeElement('div', box(0, 5000, 100, 5100));
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(far);
      let asked = 0;
      buildViewTree(root, env({ isHidden: () => (asked += 1, true) }));
      expect(asked).toBe(0);
    });

    it('leaves out a box wholly outside the viewport, keeps one partly inside, and still reaches visible descendants', () => {
      const inner = new FakeElement('span', box(10, 10, 60, 60));
      const farBelow = new FakeElement('div', box(0, 900, 400, 1000)).add(new FakeElement('p', box(0, 900, 100, 950)));
      const wrapper = new FakeElement('div', box(0, 2000, 400, 2100)).add(inner); // positioned child painted on screen
      const edge = new FakeElement('div', box(390, 790, 600, 900));
      const left = new FakeElement('div', box(-300, 0, 0, 100)); // right edge exactly at 0: outside
      const root = new FakeElement('body', box(0, 0, 400, 800)).add(farBelow, wrapper, edge, left);
      const { tree } = buildViewTree(root, env());
      const kinds = all(tree).map((n) => n.class_name);
      expect(kinds).toEqual([ROOT_CLASS_NAME, 'body', 'span', 'div']);
    });

    it('does not enter or skip wrongly: head/script/style are skipped, svg/img/input/select/iframe are emitted but not entered', () => {
      const svg = new FakeElement('svg', box(0, 0, 20, 20)).add(new FakeElement('path', box(0, 0, 20, 20)));
      const select = new FakeElement('select', box(0, 30, 50, 50)).add(new FakeElement('option', box(0, 30, 50, 40)));
      const frame = new FakeElement('iframe', box(0, 60, 100, 160)).add(new FakeElement('body', box(0, 60, 100, 160)));
      const head = new FakeElement('head', box(0, 0, 10, 10)).add(new FakeElement('meta'));
      const script = new FakeElement('script', box(0, 0, 10, 10));
      const html = new FakeElement('html', box(0, 0, 400, 800)).add(head, new FakeElement('body', box(0, 0, 400, 800)).add(svg, select, frame, script, new FakeElement('style'), new FakeElement('template')));
      const { tree } = buildViewTree(html, env());
      expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'html', 'body', 'svg', 'select', 'iframe']);
      expect(head.rects + script.rects).toBe(0);
      expect(svg.children[0]!.rects + select.children[0]!.rects + frame.children[0]!.rects).toBe(0);
    });
  });

  describe('shadow roots and slots', () => {
    it('walks the flattened tree: a shadow host shows its shadow tree, a slot shows what is assigned', () => {
      const light = new FakeElement('span', box(0, 0, 10, 10), { id: 'slotted' });
      const hidden = new FakeElement('em', box(0, 0, 10, 10), { id: 'unassigned' }); // a light child no slot receives is not rendered
      const slot = new FakeElement('slot', box(0, 0, 0, 0));
      slot.assigned = [light];
      const emptySlot = new FakeElement('slot', box(0, 0, 0, 0)).add(new FakeElement('i', box(0, 20, 10, 30), { id: 'fallback' }));
      const inner = new FakeElement('div', box(0, 0, 100, 100), { id: 'in-shadow' }).add(slot, emptySlot);
      const host = new FakeElement('ion-card', box(0, 0, 100, 100)).add(light, hidden);
      host.shadowRoot = { children: [inner] };
      const { tree } = buildViewTree(host, env());
      const ids = all(tree).map((n) => n.options?.native_id ?? n.class_name);
      expect(ids).toEqual([ROOT_CLASS_NAME, 'ion-card', 'in-shadow', 'slotted', 'fallback']);
      expect(FakeElement.assignedOptions.every((o) => o === undefined)).toBe(true); // not flattened: a slot assigned to a slot is visited, and can be secure
      expect(hidden.rects).toBe(0);
    });

    it('a secure slot is collapsed even when it is itself assigned into another slot', () => {
      const light = new FakeElement('span', box(0, 0, 10, 10), { id: 'private-name' });
      const innerSlot = new FakeElement('slot', box(0, 0, 0, 0));
      innerSlot.assigned = [light];
      const outerSlot = new FakeElement('slot', box(0, 0, 0, 0));
      outerSlot.assigned = [innerSlot];
      const wrapper = new FakeElement('div', box(0, 0, 100, 100)).add(outerSlot);
      const host = new FakeElement('x-host', box(0, 0, 100, 100));
      host.shadowRoot = { children: [wrapper] };
      const { tree } = buildViewTree(host, env({ isSecure: (e) => e === innerSlot, secureBoxes: () => [[0, 0, 10, 10]] }));
      expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'x-host', 'div', SECURE_CLASS_NAME]);
      expect(JSON.stringify(tree)).not.toContain('private-name');
      expect(light.rects).toBe(0);
    });

    it('a secure element inside a shadow tree hides the light content slotted into it', () => {
      const light = new FakeElement('span', box(0, 0, 10, 10), { id: 'slotted-private' });
      const slot = new FakeElement('slot', box(0, 0, 0, 0));
      slot.assigned = [light];
      const secret = new FakeElement('div', box(0, 0, 50, 50)).add(slot);
      const host = new FakeElement('x-host', box(0, 0, 100, 100)).add(light);
      host.shadowRoot = { children: [secret] };
      const { tree } = buildViewTree(host, env({ isSecure: (e) => e === secret, secureBoxes: () => [[0, 0, 50, 50]] }));
      expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'x-host', SECURE_CLASS_NAME]);
      expect(JSON.stringify(tree)).not.toContain('slotted-private');
      expect(light.rects).toBe(0);
    });

    it('a secure light-DOM element that is assigned to a slot is collapsed where it renders', () => {
      const inner = new FakeElement('i', box(0, 0, 5, 5), { id: 'inner-private' });
      const secret = new FakeElement('span', box(0, 0, 10, 10), { id: 'light-private' }).add(inner);
      const slot = new FakeElement('slot', box(0, 0, 0, 0));
      slot.assigned = [secret];
      const host = new FakeElement('x-host', box(0, 0, 100, 100)).add(secret);
      host.shadowRoot = { children: [slot] };
      const { tree } = buildViewTree(host, env({ isSecure: (e) => e === secret, secureBoxes: () => [[0, 0, 10, 10]] }));
      expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'x-host', SECURE_CLASS_NAME]);
      expect(JSON.stringify(tree)).not.toMatch(/private/);
      expect(inner.rects + secret.rects).toBe(0);
    });

    it('an older web view with only assignedNodes still walks the slotted elements, never the fallback', () => {
      const light = new FakeElement('span', box(0, 0, 10, 10), { id: 'slotted' });
      const slot = new FakeElement('slot', box(0, 0, 0, 0)).add(new FakeElement('i', box(0, 0, 10, 10), { id: 'fallback' }));
      slot.assigned = [light];
      (light as unknown as { nodeType: number }).nodeType = 1;
      (slot as unknown as { assignedElements?: unknown }).assignedElements = undefined;
      const host = new FakeElement('x-host', box(0, 0, 100, 100));
      host.shadowRoot = { children: [slot], length: 1 } as never;
      const ids = all(buildViewTree(host, env()).tree).map((n) => n.options?.native_id).filter(Boolean);
      expect(ids).toEqual(['slotted']);
    });

    describe('on an older web view (assignedNodes only) a huge assignment is only looked at up to the visit ceiling', () => {
      const slotWith = (nodes: unknown[], counter: { looked: number }) => {
        const slot = new FakeElement('slot', box(0, 0, 0, 0));
        (slot as unknown as { assignedElements?: unknown }).assignedElements = undefined;
        (slot as unknown as { assignedNodes: () => unknown }).assignedNodes = () =>
          new Proxy(nodes, { get: (target, key) => (typeof key === 'string' && /^\d+$/.test(key) ? (counter.looked++, target[Number(key)]) : Reflect.get(target, key)) });
        const host = new FakeElement('x-host', box(0, 0, 100, 100));
        host.shadowRoot = { children: [slot], length: 1 } as never;
        return host;
      };
      const element = () => {
        const e = new FakeElement('i', box(0, 0, 10, 10)) as unknown as { nodeType: number };
        e.nodeType = 1;
        return e;
      };
      const text = () => ({ nodeType: 3 });

      it('all elements: stops at the ceiling and is marked truncated', () => {
        const counter = { looked: 0 };
        const host = slotWith(Array.from({ length: 40_000 }, element), counter);
        expect(buildViewTree(host, env()).truncated).toBe(true);
        expect(counter.looked).toBeLessThanOrEqual(2000 * 8);
      });

      it('text nodes among sparse elements: fewer elements kept than visits, only the clip can mark the cut', () => {
        const counter = { looked: 0 };
        // one element in ten: the kept part (1600 elements) stays under both the node cap and the visit ceiling
        const nodes = Array.from({ length: 40_000 }, (_, i) => (i % 10 === 0 ? element() : text()));
        const { tree, nodes: emitted, visited, truncated } = buildViewTree(slotWith(nodes, counter), env());
        expect(emitted).toBeLessThan(2000); // the node cap was not what stopped it
        expect(visited).toBeLessThan(2000 * 8); // nor the visit cap
        expect(truncated).toBe(true);
        expect(tree.subitems![0]!.truncated).toBe(true); // the host that owns the slot
        expect(counter.looked).toBeLessThanOrEqual(2000 * 8);
      });

      it('only text nodes before the elements: the slot is marked, not reported empty', () => {
        const counter = { looked: 0 };
        const nodes = [...Array.from({ length: 20_000 }, text), ...Array.from({ length: 100 }, element)];
        const { tree, truncated } = buildViewTree(slotWith(nodes, counter), env());
        expect(truncated).toBe(true);
        expect(JSON.stringify(tree)).toContain('"truncated":true');
        expect(counter.looked).toBeLessThanOrEqual(2000 * 8);
      });

      it('a list within the ceiling is not marked', () => {
        const counter = { looked: 0 };
        const { truncated } = buildViewTree(slotWith(Array.from({ length: 50 }, element), counter), env());
        expect(truncated).toBe(false);
      });
    });

    it('a slot that cannot say what is assigned is marked, and its children are not walked', () => {
      const fallback = new FakeElement('i', box(0, 0, 10, 10), { id: 'fallback' });
      const slot = new FakeElement('slot', box(0, 0, 0, 0)).add(fallback);
      (slot as unknown as { assignedElements?: unknown }).assignedElements = undefined;
      (slot as unknown as { assignedNodes?: unknown }).assignedNodes = undefined;
      const host = new FakeElement('x-host', box(0, 0, 100, 100));
      host.shadowRoot = { children: [slot], length: 1 } as never;
      const { tree } = buildViewTree(host, env());
      expect(all(tree).some((n) => n.options?.native_id === 'fallback')).toBe(false);
      expect(fallback.rects).toBe(0);
    });

    it('a shadow root without a usable child list marks the host and never falls back to the light DOM', () => {
      const light = new FakeElement('span', box(0, 0, 10, 10), { id: 'light-private' });
      const host = new FakeElement('x-host', box(0, 0, 100, 100)).add(light);
      host.shadowRoot = {} as never;
      const { tree } = buildViewTree(host, env());
      expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'x-host']);
      expect(tree.subitems![0]!.truncated).toBe(true);
      expect(light.rects).toBe(0);
    });

    it('a slot with only text assigned shows nothing: its fallback is not rendered', () => {
      const fallback = new FakeElement('i', box(0, 0, 10, 10));
      const slot = new FakeElement('slot', box(0, 0, 0, 0)).add(fallback);
      slot.assignedTextNodes = 1;
      const host = new FakeElement('x-host', box(0, 0, 100, 100));
      host.shadowRoot = { children: [slot] };
      const { tree } = buildViewTree(host, env());
      expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'x-host']);
      expect(fallback.rects).toBe(0);
    });

    it('a secure host hides its shadow tree, and a secure element inside a shadow tree is collapsed', () => {
      const secret = new FakeElement('div', box(0, 0, 10, 10), { id: 'inside' });
      const host = new FakeElement('x-host', box(0, 0, 100, 100));
      host.shadowRoot = { children: [new FakeElement('div', box(0, 0, 50, 50)).add(secret)] };
      const collapsed = buildViewTree(host, env({ isSecure: (e) => e === secret })).tree;
      expect(JSON.stringify(collapsed)).not.toContain('inside');
      expect(all(collapsed).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'x-host', 'div', SECURE_CLASS_NAME]);
      expect(all(buildViewTree(host, env({ isSecure: (e) => e === host })).tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, SECURE_CLASS_NAME]);
    });

    it('survives a slot or a shadow root that throws', () => {
      const slot = new FakeElement('slot', box(0, 0, 10, 10));
      slot.assignedElements = () => { throw new Error('x'); };
      const host = new FakeElement('x-host', box(0, 0, 100, 100));
      Object.defineProperty(host, 'shadowRoot', { get() { throw new Error('x'); } });
      expect(() => buildViewTree(new FakeElement('div', box(0, 0, 9, 9)).add(slot, host), env())).not.toThrow();
    });
  });

  describe('bounds of the work', () => {
    it('caps emitted nodes and marks what lost children truncated, on the nodes and on the root', () => {
      const root = wide(10, 4); // 1 + 10 + 100 + 1000 + 10000 elements
      const { tree, nodes, truncated } = buildViewTree(root, env({ maxNodes: 50 }));
      expect(nodes).toBe(50);
      expect(truncated).toBe(true);
      expect(tree.truncated).toBe(true);
      expect(all(tree)).toHaveLength(50);
      expect(all(tree).filter((n) => n.truncated).length).toBeGreaterThan(1);
      const ids = all(tree).map((n) => Number(n.id));
      expect(ids).toEqual([...ids].sort((a, b) => a - b)); // ids are document order, gap free
      expect(ids).toEqual(ids.map((_, i) => i));
    });

    it('the default cap is 2000 emitted nodes', () => {
      expect(VT_MAX_NODES).toBe(2000);
      expect(buildViewTree(wide(20, 4), env()).nodes).toBe(2000);
    });

    it('caps depth: the node at the limit is truncated and its children are not walked', () => {
      const deep = chain(500);
      const { tree, nodes } = buildViewTree(deep, env({ maxDepth: 10 }));
      const levels = all(tree);
      expect(nodes).toBe(11); // the synthetic root plus ten levels of elements
      expect(levels[levels.length - 1]!.truncated).toBe(true);
      expect(tree.truncated).toBe(true);
    });

    it('a 5000 level chain is walked without recursion and cut at the default depth', () => {
      const { tree, nodes } = buildViewTree(chain(5000), env());
      expect(nodes).toBe(VT_MAX_DEPTH + 1);
      let depth = 0;
      for (let n: ViewTreeNode | undefined = tree; n; n = n.subitems?.[0]) depth += 1;
      expect(depth).toBe(VT_MAX_DEPTH + 1);
      expect(() => JSON.stringify(tree)).not.toThrow();
    });

    it('caps the elements visited, emitted or not, and says so', () => {
      const offscreen = (kids: number): FakeElement => {
        const el = new FakeElement('div', box(0, 5000, 10, 5010));
        for (let i = 0; i < kids; i++) el.add(new FakeElement('div', box(0, 5000, 10, 5010)));
        return el;
      };
      expect(VT_VISIT_FACTOR).toBe(8);
      const within = buildViewTree(offscreen(1000), env({ maxNodes: 200 })); // 1601 visits allowed
      expect(within.visited).toBe(1001);
      expect(within.truncated).toBe(false);
      expect(within.tree.subitems).toBeUndefined(); // none of it is on screen
      const cut = buildViewTree(offscreen(200), env({ maxNodes: 10 })); // 80 visits allowed
      expect(cut.visited).toBe(80);
      expect(cut.truncated).toBe(true);
    });

    it('stops at the time budget (read once per element) and marks the cut', () => {
      let t = 0;
      const root = new FakeElement('div', box(0, 0, 300, 300));
      for (let i = 0; i < 400; i++) root.add(new FakeElement('p', () => ((t += 1), box(0, i, 100, i + 5))));
      const { tree, nodes, truncated } = buildViewTree(root, env({ now: () => t, budgetMs: 100 }));
      expect(truncated).toBe(true);
      expect(nodes).toBe(103); // the synthetic root, the div and 101 paragraphs: each box read moves the clock by 1, and 101 > 100 stops the walk
      expect(all(tree)[1]!.truncated).toBe(true);
      expect(root.children.filter((c) => c.rects > 0)).toHaveLength(101);
    });

    it('checks the clock for every element, so a slow element cannot hide behind the cadence', () => {
      let calls = 0;
      const root = new FakeElement('div', box(0, 0, 300, 300));
      for (let i = 0; i < 10; i++) root.add(new FakeElement('p', box(0, i, 100, i + 5)));
      buildViewTree(root, env({ now: () => (calls += 1) }));
      expect(calls).toBe(1 + 11); // once at the start, once for each of the eleven elements
    });

    it('a child list whose items throw still runs into the visit cap (it cannot spin)', () => {
      const body = new FakeElement('body', box(0, 0, 400, 800));
      const hostile = new Proxy({}, { get: (_t, key) => { if (key === 'length') return 1_000_000_000; throw new Error('x'); } }) as ArrayLike<FakeElement>;
      Object.defineProperty(body, 'children', { value: hostile });
      const { visited, truncated } = buildViewTree(body, env({ maxNodes: 10 }));
      expect(visited).toBe(80);
      expect(truncated).toBe(true);
    });

    it('with no time, still returns a valid tree', () => {
      const { tree } = buildViewTree(wide(3, 3), env({ now: (() => { let t = 0; return () => (t += 1000); })(), budgetMs: 1 }));
      expect(tree.id).toBe('0');
      expect(tree.truncated).toBe(true);
    });
  });

  it('survives hostile elements: throwing getters and odd lists lose only themselves', () => {
    const hostile = new FakeElement('div', box(0, 0, 10, 10));
    Object.defineProperty(hostile, 'children', { get() { throw new Error('x'); } });
    const noAttr = new FakeElement('div', box(0, 0, 10, 10));
    noAttr.getAttribute = () => { throw new Error('x'); };
    const nonString = new FakeElement('div', box(0, 0, 10, 10));
    nonString.getAttribute = () => 42 as never;
    const badName = new FakeElement('div', box(0, 0, 10, 10));
    Object.defineProperty(badName, 'localName', { get() { throw new Error('x'); } });
    const list = new FakeElement('div', box(0, 0, 10, 10));
    (list.children as unknown[]).push(null, undefined, 7, 'str');
    const root = new FakeElement('body', box(0, 0, 400, 800)).add(hostile, noAttr, nonString, badName, list);
    const { tree } = buildViewTree(root, env());
    expect(all(tree).length).toBe(1 + 1 + 5 + 0);
    expect(all(tree)[2]!.truncated).toBe(true); // `hostile`: its child list could not be read, and the node says so
    expect(all(tree).slice(2, 5).every((n) => (n.options as { native_id?: string }).native_id === undefined)).toBe(true);
  });

  it('a very long chain of box-less wrappers (promoted, so the depth cap does not apply) cannot overflow the stack: the visit cap stops it', () => {
    const root = new FakeElement('body', box(0, 0, 400, 800));
    let cur = root;
    for (let i = 0; i < 50_000; i++) {
      const next = new FakeElement('div', box(0, 0, 0, 0));
      cur.add(next);
      cur = next;
    }
    cur.add(new FakeElement('p', box(0, 0, 10, 10)));
    const { visited, truncated, tree } = buildViewTree(root, env());
    expect(visited).toBe(VT_MAX_NODES * VT_VISIT_FACTOR);
    expect(truncated).toBe(true);
    expect(tree.truncated).toBe(true);
  });

  it('a list whose length cannot be read costs that element its children, marked, never the walk', () => {
    const body = new FakeElement('body', box(0, 0, 400, 800));
    const bad = new FakeElement('div', box(0, 0, 10, 10));
    Object.defineProperty(bad, 'children', { value: { get length(): number { throw new Error('x'); } } });
    body.add(bad, new FakeElement('p', box(0, 20, 10, 30)));
    const { tree } = buildViewTree(body, env());
    expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'body', 'div', 'p']);
    expect(tree.subitems![0]!.subitems![0]!.truncated).toBe(true);
  });

  it('a list whose item read throws is marked truncated', () => {
    const body = new FakeElement('body', box(0, 0, 400, 800));
    const list = { length: 2, get 0() { throw new Error('x'); }, 1: new FakeElement('p', box(0, 0, 10, 10)) };
    Object.defineProperty(body, 'children', { value: list });
    const { tree } = buildViewTree(body, env());
    expect(tree.subitems![0]!.truncated).toBe(true);
    expect(all(tree).map((n) => n.class_name)).toEqual([ROOT_CLASS_NAME, 'body', 'p']);
  });
});
