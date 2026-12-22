import type { BlackoutApi } from 'bugsee-capacitor';
import type { Action } from './types';

const done = (): string => 'done';

/** Blackout works before launch too: the Privacy tab is usable without a launched session. */
export const privacyActions: ReadonlyArray<Action<BlackoutApi>> = [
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
];
