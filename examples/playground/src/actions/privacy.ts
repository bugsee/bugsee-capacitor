import type { BlackoutApi, SecureApi, SecureHandle } from '@bugsee/capacitor';
import type { Action } from './types';

const done = (): string => 'done';

/** The two boxes App.tsx renders on every tab: one for the element calls, one for the rectangle calls. */
export const SECURE_SAMPLE_ID = 'secure-sample';
export const SECURE_RECT_SAMPLE_ID = 'secure-rect-sample';

const sample = (id: string): HTMLElement | null => (typeof document === 'undefined' ? null : document.getElementById(id));
const missing = 'the sample box is not on screen';
const handles: SecureHandle[] = [];

/** Blackout and the secure-region calls work before launch too: the Privacy tab is usable without a launched session. */
export const privacyActions: ReadonlyArray<Action<BlackoutApi & SecureApi>> = [
  {
    id: 'blackout-start',
    title: 'Start blackout',
    call: 'Bugsee.startBlackout()',
    expect: 'Video, report screenshots, touches and the view hierarchy stop; logs and network events keep recording. Read blackout shows "on".',
    run: async (api) => (await api.startBlackout(), done()),
  },
  {
    id: 'blackout-end',
    title: 'End blackout',
    call: 'Bugsee.endBlackout()',
    expect: 'Capture resumes. Read blackout shows "off".',
    run: async (api) => (await api.endBlackout(), done()),
  },
  {
    id: 'blackout-read',
    title: 'Read blackout',
    call: 'Bugsee.isBlackout()',
    expect: 'Shows "on" between Start and End, and "off" after End or after Stop (stopping ends a blackout).',
    run: async (api) => ((await api.isBlackout()) ? 'on' : 'off'),
  },
  {
    id: 'secure-element',
    title: 'Secure the sample box (API)',
    call: 'Bugsee.secure(element)',
    expect: 'In the recording and in report screenshots the sample box is black (after the session is launched; a box secured before launch is black from the first frame). Pressing it again adds a second handle (Release releases them all).',
    run: async (api) => {
      const el = sample(SECURE_SAMPLE_ID);
      if (!el) return missing;
      handles.push(api.secure(el));
      return `secured (${handles.length} handle${handles.length === 1 ? '' : 's'})`;
    },
  },
  {
    id: 'secure-release',
    title: 'Release the sample box',
    call: 'handle.release()',
    expect: 'Every handle from the button above is released and the sample box shows in the recording again, at once (unless the attribute below is still on). Safe to press twice.',
    run: async () => (handles.splice(0).forEach((h) => h.release()), done()),
  },
  {
    id: 'secure-attribute-on',
    title: 'Turn the attribute on',
    call: "element.setAttribute('data-bugsee-secure', '')",
    expect: 'The sample box is black in the recording, without any call to Bugsee: the attribute is watched. It also works for a box added later.',
    run: async () => {
      const el = sample(SECURE_SAMPLE_ID);
      if (!el) return missing;
      el.setAttribute('data-bugsee-secure', '');
      return 'attribute on';
    },
  },
  {
    id: 'secure-attribute-off',
    title: 'Turn the attribute off',
    call: "element.removeAttribute('data-bugsee-secure')",
    expect: 'The sample box shows again (unless a Bugsee.secure handle is still held).',
    run: async () => {
      const el = sample(SECURE_SAMPLE_ID);
      if (!el) return missing;
      el.removeAttribute('data-bugsee-secure');
      return 'attribute off';
    },
  },
  {
    id: 'secure-rectangles-set',
    title: 'Secure the rectangle box (rectangles)',
    call: 'Bugsee.setSecureRectangles(rectangles)',
    expect: 'The rectangle box is black in the recording. The region is a fixed rectangle on the screen: scroll the page and it stays where it was.',
    run: async (api) => {
      const el = sample(SECURE_RECT_SAMPLE_ID);
      if (!el) return missing;
      const { x, y, width, height } = el.getBoundingClientRect();
      api.setSecureRectangles([{ x, y, width, height }]);
      return `set ${Math.round(x)},${Math.round(y)} ${Math.round(width)}x${Math.round(height)}`;
    },
  },
  {
    id: 'secure-rectangles-clear',
    title: 'Clear the rectangles',
    call: 'Bugsee.setSecureRectangles([])',
    expect: 'The rectangle box shows again. Elements secured above are not affected.',
    run: async (api) => (api.setSecureRectangles([]), done()),
  },
];
