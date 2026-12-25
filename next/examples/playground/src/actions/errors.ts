import type { BugseeApi, ErrorApi } from 'bugsee-capacitor';
import type { Action } from './types';

export interface ErrorsApi extends ErrorApi, Pick<BugseeApi, 'setGlobalErrorsAsCrash'> {
  /** Throws an uncaught error from a timer, so the global handler (not the caller) sees it. */
  throwLater(): void;
  /** Rejects a promise nobody handles. */
  rejectLater(): void;
}

const done = (): string => 'done';

export const errorActions: ReadonlyArray<Action<ErrorsApi>> = [
  {
    id: 'handled',
    title: 'Log a handled exception',
    call: "Bugsee.logException(new Error('Handled demo error'), { domain: 'playground' })",
    expect: 'A report appears in the domain "playground" for a `CapacitorWebException` whose reason is the JSON document: error name, message and JavaScript frames.',
    run: async (api) => (await api.logException(new Error('Handled demo error'), { domain: 'playground' }), done()),
  },
  {
    id: 'handled-string',
    title: 'Log a thrown string',
    call: "Bugsee.logException('Something was thrown as a string')",
    expect: 'A report appears for a `CapacitorWebException` whose document carries the string as its message, with no JavaScript frames.',
    run: async (api) => (await api.logException('Something was thrown as a string'), done()),
  },
  {
    id: 'unhandled',
    title: 'Log an unhandled exception',
    call: "Bugsee.logUnhandledException(new Error('Unhandled demo error'))",
    expect: 'An ERROR report (not a crash report, so it never takes the single crash slot of the run, #193) appears for the error, with the unhandled signature (always, whatever the global capture choice).',
    run: async (api) => (await api.logUnhandledException(new Error('Unhandled demo error')), done()),
  },
  {
    id: 'js-uncaught',
    title: 'Throw an uncaught JavaScript error',
    call: "setTimeout(() => { throw new Error('Uncaught demo error') })  // reported by the global handler",
    expect: 'The app keeps running; an ERROR report (not a crash) appears for "Uncaught demo error" (not when crash detection is off). After "Report global errors as crashes" it is a crash report.',
    run: async (api) => (api.throwLater(), 'thrown'),
  },
  {
    id: 'js-test-crash',
    title: 'Test the JavaScript crash path',
    call: 'Bugsee.testJsCrash()  // throws an uncaught error from a fresh task',
    expect: 'The app keeps running; one ERROR report (a crash report after "Report global errors as crashes") appears for "Bugsee test JS crash" (not when crash detection is off or before launch). A second tap within 30 s adds nothing.',
    run: async (api) => (api.testJsCrash(), 'thrown'),
  },
  {
    id: 'js-rejection',
    title: 'Reject a promise nobody handles',
    call: "Promise.reject(new Error('Unhandled rejection demo'))  // reported by the global handler",
    expect: 'The app keeps running; an ERROR report (a crash report after "Report global errors as crashes") appears for "Unhandled rejection demo".',
    run: async (api) => (api.rejectLater(), 'rejected'),
  },
  {
    id: 'global-as-crash',
    title: 'Report global errors as crashes',
    call: 'Bugsee.setGlobalErrorsAsCrash(true)',
    expect: 'Uncaught errors and unhandled rejections thrown after this are filed as crash reports (takes effect at once, kept across stop and relaunch).',
    run: async (api) => (api.setGlobalErrorsAsCrash(true), done()),
  },
  {
    id: 'global-as-error',
    title: 'Report global errors as errors (default)',
    call: 'Bugsee.setGlobalErrorsAsCrash(false)',
    expect: 'Uncaught errors and unhandled rejections thrown after this are filed as error reports again.',
    run: async (api) => (api.setGlobalErrorsAsCrash(false), done()),
  },
  {
    id: 'native-crash',
    title: 'Crash the app (a native crash on iOS)',
    call: 'Bugsee.testNativeCrash()',
    expect: 'The app closes. After the next start with auto-launch on, a crash report is uploaded: a native one on iOS, a Java-exception one on Android (the native one is unsymbolicated here).',
    destructive: true,
    run: async (api) => (await api.testNativeCrash(), 'the SDK refused'),
  },
];
