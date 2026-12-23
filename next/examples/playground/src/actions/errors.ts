import type { ErrorApi } from 'bugsee-capacitor';
import type { Action } from './types';

export interface ErrorsApi extends ErrorApi {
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
    expect: 'A report appears marked as a crash-type report with the error.',
    run: async (api) => (await api.logUnhandledException(new Error('Unhandled demo error')), done()),
  },
  {
    id: 'js-uncaught',
    title: 'Throw an uncaught JavaScript error',
    call: "setTimeout(() => { throw new Error('Uncaught demo error') })  // reported by the global handler",
    expect: 'The app keeps running; a report appears for "Uncaught demo error" (not when crash detection is off).',
    run: async (api) => (api.throwLater(), 'thrown'),
  },
  {
    id: 'js-test-crash',
    title: 'Test the JavaScript crash path',
    call: 'Bugsee.testJsCrash()  // throws an uncaught error from a fresh task',
    expect: 'The app keeps running; one report appears for "Bugsee test JS crash" (not when crash detection is off or before launch).',
    run: async (api) => (api.testJsCrash(), 'thrown'),
  },
  {
    id: 'js-rejection',
    title: 'Reject a promise nobody handles',
    call: "Promise.reject(new Error('Unhandled rejection demo'))  // reported by the global handler",
    expect: 'The app keeps running; a report appears for "Unhandled rejection demo".',
    run: async (api) => (api.rejectLater(), 'rejected'),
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
