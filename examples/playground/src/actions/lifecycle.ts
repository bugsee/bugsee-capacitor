import type { BugseeApi, SdkStatus, Subscription } from '@bugsee/capacitor';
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

// A relaunch's stop reports `stopped` like an app Stop does. The tab marks its own relaunch in the record so the two can be told apart:
// only while listening (a mark with no listener would show up after the next Start listening cleared the record).
const relaunchWithMarks = async (api: LifecycleHarness, options?: Readonly<Record<string, unknown>>): Promise<string> => {
  const mine = subs; // a Start listening during the relaunch replaces the record: then the later marks would be orphans
  const listening = mine.length > 0;
  const mark = (line: string): void => void (listening && subs === mine && note(line));
  if (listening) note('-- relaunch requested');
  try {
    await (options === undefined ? api.relaunch() : api.relaunch(options));
  } catch (e) {
    mark('-- relaunch failed');
    throw e;
  }
  mark('-- relaunch done');
  return `relaunched (status: ${api.getStatus() ?? 'unknown'})`;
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
    expect: 'Lists events, status changes and the relaunch marks ("-- relaunch ..." lines) in arrival order. Nothing from before "Start listening" is replayed, except that a listener added before launch hears the status native already holds (for example `launched` after a page reload while the SDK kept running).',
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
    expect: 'The SDK stops and launches again with the token and options of the last Launch (Setup) or relaunch (after "Relaunch with only crash signals and logs off" it replays those two options). With Start listening on, the record gets a "relaunch requested" line, then the status goes (stopping,) stopped, launching, launched, and a "relaunch done" line (or "relaunch failed"; a late launched may follow the done line; Stop listening pressed during a relaunch drops the closing mark; Start listening pressed during one clears the record, so the `stopped` of that relaunch shows with no marks), so this stopped is not mistaken for a Stop from Setup. Launch must have been pressed first, otherwise the row shows bugsee.relaunch.unavailable.',
    run: (api) => relaunchWithMarks(api),
  },
  {
    id: 'relaunch-new',
    title: 'Relaunch with only crash signals and logs off',
    call: `Bugsee.relaunch({ '${CRASH_SIGNALS}': 63, '${LOGS}': false })`,
    expect: 'Writes the same relaunch marks as the row above while listening. Replaces the whole option set: every other option goes back to the SDK default. "Show the host options" then lists these two (and nothing else you did not pass); "Show the options in effect" shows capture.logs false.',
    run: (api) => relaunchWithMarks(api, { [CRASH_SIGNALS]: 63, [LOGS]: false }),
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
