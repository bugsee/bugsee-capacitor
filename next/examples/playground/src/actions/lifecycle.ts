import type { LifecycleApi, SdkStatus, Subscription } from 'bugsee-capacitor';
import type { Action } from './types';

export interface LifecycleHarness extends Pick<LifecycleApi, 'onLifecycleEvent' | 'onStatusChange' | 'isLaunched'> {
  getStatus(): SdkStatus | undefined;
}

// What the listeners heard since "Start listening" (most recent last, capped). Module state: the tab is rendered from data only.
const MAX = 50;
let heard: string[] = [];
let subs: Subscription[] = [];

const note = (line: string): void => {
  heard = [...heard, line].slice(-MAX);
};

export const lifecycleActions: ReadonlyArray<Action<LifecycleHarness>> = [
  {
    id: 'listen',
    title: 'Start listening',
    call: 'Bugsee.onLifecycleEvent(listener); Bugsee.onStatusChange(listener)',
    expect: 'Press Stop and Launch from Setup, then "Show what was heard": every lifecycle event and status change is listed, in order. Listeners survive stop and relaunch.',
    run: async (api) => {
      subs.forEach((s) => s.remove());
      heard = [];
      subs = [
        api.onLifecycleEvent((e) => note(`event ${e.name}${e.data === null ? '' : ` ${e.data}`}`)),
        api.onStatusChange((s) => note(`status ${s}`)),
      ];
      return 'listening';
    },
  },
  {
    id: 'heard',
    title: 'Show what was heard',
    call: 'listener output since Start listening',
    expect: 'Lists events and status changes in arrival order. Nothing from before "Start listening" is replayed, except that a listener added before launch hears the status native already holds (for example `launched` after a page reload while the SDK kept running).',
    run: async () => (heard.length === 0 ? 'nothing yet' : heard.join('\n')),
  },
  {
    id: 'is-launched',
    title: 'Is the SDK launched?',
    call: 'Bugsee.isLaunched()',
    expect: 'true while the SDK is running, false before launch and after stop.',
    run: async (api) => `isLaunched: ${api.isLaunched()} (status: ${api.getStatus() ?? 'unknown'})`,
  },
  {
    id: 'unlisten',
    title: 'Stop listening',
    call: 'subscription.remove()',
    expect: 'No further events are recorded.',
    run: async () => (subs.forEach((s) => s.remove()), (subs = []), 'stopped listening'),
  },
];
