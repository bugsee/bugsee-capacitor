import { LogLevel } from 'bugsee-capacitor';
import type { CaptureApi, LogFilter } from 'bugsee-capacitor';
import type { Action } from './types';

export interface CaptureHarness extends CaptureApi {
  /** A real request to a public echo endpoint, so the SDK's own web view network capture has something to show. */
  fetchDemo(): Promise<number>;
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
    call: "Bugsee.addNetworkEvent({ stage: 'request', method: 'GET', url: 'https://api.example.test/cart' })",
    expect: 'The session shows a GET to api.example.test/cart.',
    run: async (api) => (await api.addNetworkEvent({ stage: 'request', method: 'GET', url: 'https://api.example.test/cart' }), done()),
  },
  {
    id: 'fetch',
    title: 'Make a real web request',
    call: "fetch('https://httpbin.org/get')",
    expect: 'The session shows the request and a 200 response, captured by the SDK for the web view.',
    run: async (api) => `HTTP ${await api.fetchDemo()}`,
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
