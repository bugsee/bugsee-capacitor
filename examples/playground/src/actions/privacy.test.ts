import { afterEach, describe, expect, it } from 'vitest';
import type { BlackoutApi, SecureApi } from '@bugsee/capacitor';
import { SECURE_RECT_SAMPLE_ID, SECURE_SAMPLE_ID, privacyActions } from './privacy';
import { checkCatalogue } from './types';

function fake(state = false): BlackoutApi & SecureApi & { calls: string[]; released: number; rects: unknown[] } {
  const calls: string[] = [];
  const self = {
    released: 0,
    rects: [] as unknown[],
    secure: () => (calls.push('secure'), { release: () => void (self.released += 1) }),
    setSecureRectangles: (r: readonly unknown[]) => (calls.push('setSecureRectangles'), void (self.rects = [...r])),
    calls,
    startBlackout: () => (calls.push('startBlackout'), (state = true), Promise.resolve()),
    endBlackout: () => (calls.push('endBlackout'), (state = false), Promise.resolve()),
    isBlackout: () => (calls.push('isBlackout'), Promise.resolve(state)),
  };
  return self;
}

class Box {
  attrs = new Map<string, string>();
  setAttribute(n: string, v: string) { this.attrs.set(n, v); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  getBoundingClientRect() { return { x: 10.5, y: 20, width: 100, height: 40 }; }
}
function withBoxes(): Record<string, Box> {
  const boxes = { [SECURE_SAMPLE_ID]: new Box(), [SECURE_RECT_SAMPLE_ID]: new Box() };
  (globalThis as { document?: unknown }).document = { getElementById: (id: string) => boxes[id as keyof typeof boxes] ?? null };
  return boxes;
}
afterEach(async () => {
  await byId('secure-release').run(fake()); // the handles are module state
  delete (globalThis as { document?: unknown }).document;
});

const byId = (id: string) => privacyActions.find((a) => a.id === id)!;

describe('privacy actions', () => {
  it('every action names its exact call and what to expect, with unique ids', () => {
    expect(checkCatalogue(privacyActions)).toEqual([]);
  });
  it('the call text matches the call that is made', async () => {
    withBoxes();
    for (const action of privacyActions) {
      if (action.id === 'secure-release' || action.id.startsWith('secure-attribute')) continue; // no Bugsee call: handle.release() and DOM attribute edits
      const api = fake();
      await action.run(api);
      expect(action.call, action.id).toContain(`${api.calls[0]}(`);
    }
  });
  it('start, read and end show the state', async () => {
    const api = fake();
    expect(await byId('blackout-read').run(api)).toBe('off');
    await byId('blackout-start').run(api);
    expect(await byId('blackout-read').run(api)).toBe('on');
    await byId('blackout-end').run(api);
    expect(await byId('blackout-read').run(api)).toBe('off');
  });
  it('an action that fails rejects with the code only', async () => {
    const api = fake();
    api.startBlackout = () => Promise.reject({ code: 'bugsee.startBlackout.failed' });
    await expect(byId('blackout-start').run(api)).rejects.toMatchObject({ code: 'bugsee.startBlackout.failed' });
  });
  it('secure and release: every handle is released, and pressing release twice is harmless', async () => {
    withBoxes();
    const api = fake();
    expect(await byId('secure-element').run(api)).toBe('secured (1 handle)');
    expect(await byId('secure-element').run(api)).toBe('secured (2 handles)');
    await byId('secure-release').run(api);
    await byId('secure-release').run(api);
    expect(api.released).toBe(2);
  });
  it('the attribute actions edit the sample box only', async () => {
    const boxes = withBoxes();
    await byId('secure-attribute-on').run(fake());
    expect(boxes[SECURE_SAMPLE_ID]!.attrs.get('data-bugsee-secure')).toBe('');
    expect(boxes[SECURE_RECT_SAMPLE_ID]!.attrs.size).toBe(0);
    await byId('secure-attribute-off').run(fake());
    expect(boxes[SECURE_SAMPLE_ID]!.attrs.size).toBe(0);
  });
  it('the rectangle actions send the rectangle box position and clear it', async () => {
    withBoxes();
    const api = fake();
    await byId('secure-rectangles-set').run(api);
    expect(api.rects).toEqual([{ x: 10.5, y: 20, width: 100, height: 40 }]);
    await byId('secure-rectangles-clear').run(api);
    expect(api.rects).toEqual([]);
  });
  it('without the sample boxes the element actions say so instead of failing', async () => {
    const api = fake();
    for (const id of ['secure-element', 'secure-attribute-on', 'secure-attribute-off', 'secure-rectangles-set']) {
      expect(await byId(id).run(api), id).toBe('the sample box is not on screen');
    }
    expect(api.calls).toEqual([]);
  });
});
