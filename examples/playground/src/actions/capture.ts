import { LogLevel } from '@bugsee/capacitor';
import type { CaptureApi, LogFilter } from '@bugsee/capacitor';
import type { Action } from './types';

export interface CaptureHarness extends CaptureApi {
  /** A real request to a public echo endpoint, so the SDK's own web view network capture has something to show. */
  fetchDemo(): Promise<number>;
  /** The page's console, which the SDK patches after launch (automatic console capture). */
  console: Pick<Console, 'log' | 'error'>;
  /** The page's history, which the SDK wraps after launch when navigation breadcrumbs are on. */
  history: Pick<History, 'pushState' | 'back'>;
}

const done = (): string => 'done';

/** Masks the word "secret" in a log line. */
export const redactFilter: LogFilter = (event) => ({ drop: false, event: { ...event, message: event.message.replace(/secret/g, '******') } });

const line = (id: string, name: string, level: number): Action<CaptureHarness> => ({
  id: `log-${id}`,
  title: `Log at ${name}`,
  call: `Bugsee.log('Playground ${id} line', LogLevel.${name})`,
  expect: `The session log shows "Playground ${id} line" at level ${name}.`,
  run: async (api) => (await api.log(`Playground ${id} line`, level as never), done()),
});

export const captureActions: ReadonlyArray<Action<CaptureHarness>> = [
  line('error', 'Error', LogLevel.Error),
  line('warning', 'Warning', LogLevel.Warning),
  line('info', 'Info', LogLevel.Info),
  line('debug', 'Debug', LogLevel.Debug),
  {
    id: 'breadcrumb',
    title: 'Add a breadcrumb',
    call: "Bugsee.addBreadcrumb({ message: 'Opened the cart', level: 'info', category: 'ui' })",
    expect: 'The session breadcrumbs list "Opened the cart" in category ui (needs capture.breadcrumbs on).',
    run: async (api) => (await api.addBreadcrumb({ message: 'Opened the cart', level: 'info', category: 'ui' }), done()),
  },
  {
    id: 'network',
    title: 'Add a network event',
    call: "Bugsee.addNetworkEvent({ stage: 'before', method: 'GET', url: 'https://api.example.test/cart' })",
    expect: 'The session shows a GET to api.example.test/cart.',
    run: async (api) => (await api.addNetworkEvent({ stage: 'before', method: 'GET', url: 'https://api.example.test/cart' }), done()),
  },
  {
    id: 'fetch',
    title: 'Make a real web request',
    call: "fetch('https://httpbin.org/get')",
    expect: 'The session shows the request and a 200 response, captured by the SDK for the web view.',
    run: async (api) => `HTTP ${await api.fetchDemo()}`,
  },
  {
    id: 'console-log',
    title: 'Print with console.log',
    call: "console.log('Playground console line', { cart: { items: 2 } })",
    expect: 'The line prints in the console and the session log shows "Playground console line {cart: {items: 2}}" at level Info with tag console. A second copy from the native console mirror is possible (see docs).',
    run: async (api) => (api.console.log('Playground console line', { cart: { items: 2 } }), done()),
  },
  {
    id: 'console-error',
    title: 'Print an Error with console.error',
    call: "console.error('Playground console error', new Error('boom'))",
    expect: 'The session log shows "Playground console error Error: boom" and its first stack lines at level Error, tag console.',
    run: async (api) => (api.console.error('Playground console error', new Error('boom')), done()),
  },
  {
    id: 'console-off',
    title: 'Turn console capture off',
    call: 'Bugsee.setConsoleCapture(false)',
    expect: 'Console lines printed after this are not added by the wrapper (the native console mirror, if any, is not affected).',
    run: async (api) => (api.setConsoleCapture(false), done()),
  },
  {
    id: 'console-on',
    title: 'Turn console capture on',
    call: 'Bugsee.setConsoleCapture(true)',
    expect: 'Console lines are added again (not when the SDK was launched with the log capture option off).',
    run: async (api) => (api.setConsoleCapture(true), done()),
  },
  {
    id: 'navigation-on',
    title: 'Turn navigation breadcrumbs on',
    call: 'Bugsee.setNavigationCapture(true)',
    expect: 'History changes made after this add a breadcrumb in category navigation with the path only (needs a launched session and capture.breadcrumbs on).',
    run: async (api) => (api.setNavigationCapture(true), done()),
  },
  {
    id: 'navigation-push',
    title: 'Change the page address (history.pushState)',
    call: "history.pushState(null, '', '/playground/cart?email=a@b.c#top')",
    expect: 'One breadcrumb "/playground/cart" (data from, to, method pushState). The query and the fragment are not in it. The address of the page stays changed until reload.',
    run: async (api) => (api.history.pushState(null, '', '/playground/cart?email=a@b.c#top'), done()),
  },
  {
    id: 'navigation-push-other',
    title: 'Change the page address to another path',
    call: "history.pushState(null, '', '/playground/orders')",
    expect: 'With navigation breadcrumbs on: one breadcrumb "/playground/orders" with from "/playground/cart". Off: none. The address stays changed until reload.',
    run: async (api) => (api.history.pushState(null, '', '/playground/orders'), done()),
  },
  {
    id: 'navigation-back',
    title: 'Go back in the page history (history.back)',
    call: 'history.back()',
    expect: 'With navigation breadcrumbs on and a different path before it: one breadcrumb with method popstate (from the path you left, to the previous one).',
    run: async (api) => (api.history.back(), done()),
  },
  {
    id: 'navigation-off',
    title: 'Turn navigation breadcrumbs off',
    call: 'Bugsee.setNavigationCapture(false)',
    expect: 'History changes made after this add no breadcrumb.',
    run: async (api) => (api.setNavigationCapture(false), done()),
  },
  {
    id: 'log-secret',
    title: 'Log a line containing "secret"',
    call: "Bugsee.log('card 4111 secret', LogLevel.Info)",
    expect: 'Unfiltered it appears as written; with the redaction filter on it appears as "card 4111 ******".',
    run: async (api) => (await api.log('card 4111 secret', LogLevel.Info), done()),
  },
  {
    id: 'filter-on',
    title: 'Redact the word "secret" in log lines',
    call: 'Bugsee.setLogFilter(redactFilter)',
    expect: 'After this, Log lines containing "secret" reach the session as "******".',
    run: async (api) => (api.setLogFilter(redactFilter), done()),
  },
  {
    id: 'filter-off',
    title: 'Remove the log filter',
    call: 'Bugsee.setLogFilter(null)',
    expect: 'Log lines are sent unchanged again.',
    run: async (api) => (api.setLogFilter(null), done()),
  },
];
