import type { BugseeApi, SdkStatus, Subscription } from 'bugsee-capacitor';
import type { Action } from './types';

export interface LifecycleHarness extends Pick<BugseeApi, 'onLifecycleEvent' | 'onStatusChange' | 'isLaunched' | 'relaunch' | 'getLaunchOptions' | 'getHostLaunchOptions'> {
  getStatus(): SdkStatus | undefined;
}

// What the listeners heard since "Start listening" (most recent last, capped). Module state: the tab is rendered from data only.
const MAX = 50;
let heard: string[] = [];
let subs: Subscription[] = [];

const CRASH_SIGNALS = 'com.bugsee.option.capture.crash-signals';
const LOGS = 'com.bugsee.option.capture.logs';

const show = (options: Readonly<Record<string, unknown>> | null): string => {
  if (options === null) return 'null (not launched)';
  const keys = Object.keys(options).sort();
  return `${keys.length} ${keys.length === 1 ? 'option' : 'options'}\n${keys.map((k) => `${k} = ${JSON.stringify(options[k])}`).join('\n')}`;
};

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
    id: 'relaunch',
    title: 'Relaunch with the same options',
    call: 'Bugsee.relaunch()',
    expect: 'The SDK stops and launches again with the token and options of the last Launch (Setup) or relaunch (after "Relaunch with only crash signals and logs off" it replays those two options). With Start listening on, the status goes (stopping,) stopped, launching, launched. Launch must have been pressed first, otherwise the row shows bugsee.relaunch.unavailable.',
    run: async (api) => (await api.relaunch(), `relaunched (status: ${api.getStatus() ?? 'unknown'})`),
  },
  {
    id: 'relaunch-new',
    title: 'Relaunch with only crash signals and logs off',
    call: `Bugsee.relaunch({ '${CRASH_SIGNALS}': 63, '${LOGS}': false })`,
    expect: 'Replaces the whole option set: every other option goes back to the SDK default. "Show the host options" then lists these two (and nothing else you did not pass); "Show the options in effect" shows capture.logs false.',
    run: async (api) => (await api.relaunch({ [CRASH_SIGNALS]: 63, [LOGS]: false }), `relaunched (status: ${api.getStatus() ?? 'unknown'})`),
  },
  {
    id: 'launch-options',
    title: 'Show the options in effect',
    call: 'Bugsee.getLaunchOptions()',
    expect: 'null before launch and after stop. While launched: the SDK defaults merged with the Launch options, sorted. No key containing $$ appears; enum options show their constant name (for example capture.video.quality), not a number.',
    run: async (api) => show(await api.getLaunchOptions()),
  },
  {
    id: 'host-options',
    title: 'Show the host options',
    call: 'Bugsee.getHostLaunchOptions()',
    expect: 'Only what the app passed to the last Launch or relaunch (per the iOS SDK, only values it accepted; Android not checked). iOS still shows it after Stop and replaces it on the next launch (per the SDK header); Android is unverified, record what you see.',
    run: async (api) => show(await api.getHostLaunchOptions()),
  },
  {
    id: 'unlisten',
    title: 'Stop listening',
    call: 'subscription.remove()',
    expect: 'No further events are recorded.',
    run: async () => (subs.forEach((s) => s.remove()), (subs = []), 'stopped listening'),
  },
];
