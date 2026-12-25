import type { BugseeApi } from '@bugsee/capacitor';
import type { Action } from './types';

/** The calls and requests the network rows make. The requests are real (public echo endpoints), so the capture has something to show. */
export interface NetworkHarness extends Pick<BugseeApi, 'setNetworkCapture' | 'setNetworkFilter'> {
  demoFetch(path: string): Promise<number>;
  demoXhr(path: string): Promise<number>;
  demoSocket(): Promise<string>;
  demoCapacitorHttp(path: string): Promise<number>;
}

const done = (): string => 'done';

/** What each row shows in the session's network list (the report's `network.json`); see VALIDATION.md "Network capture (wrapper)". */
export const networkActions: ReadonlyArray<Action<NetworkHarness>> = [
  {
    id: 'net-fetch',
    title: 'Network capture: fetch',
    call: "fetch('https://httpbin.org/get?token=abc&q=1')",
    expect: 'One request in the session (a before and a complete event, mechanism webview-fetch, status 200; on Android also timings.duration). The URL shows token=<redacted> and q=1; there is no fragment and no credentials.',
    run: async (api) => `HTTP ${await api.demoFetch('/get?token=abc&q=1')}`,
  },
  {
    id: 'net-xhr',
    title: 'Network capture: XMLHttpRequest',
    call: "new XMLHttpRequest().open('GET', 'https://httpbin.org/get?via=xhr')",
    expect: 'One request in the session, mechanism webview-xhr, status 200.',
    run: async (api) => `HTTP ${await api.demoXhr('/get?via=xhr')}`,
  },
  {
    id: 'net-websocket',
    title: 'Network capture: WebSocket',
    call: "new WebSocket('wss://ws.postman-echo.com/raw')",
    expect: 'Connection events only (open, close; on Android with "code 1000"), mechanism webview-websocket. No message text and no frame sizes.',
    run: async (api) => api.demoSocket(),
  },
  {
    id: 'net-capacitor-http',
    title: 'Network capture: CapacitorHttp.get (native)',
    call: "CapacitorHttp.get({ url: 'https://httpbin.org/get?via=capacitor-http' })",
    expect: 'The native layer records it (a mechanism other than webview-*). The wrapper adds nothing for it.',
    run: async (api) => `HTTP ${await api.demoCapacitorHttp('/get?via=capacitor-http')}`,
  },
  {
    id: 'net-denied',
    title: 'Network capture: a denied URL (data:)',
    call: "fetch('data:text/plain,hello')",
    expect: 'Nothing in the session for this request (data:, blob:, about: and javascript: URLs, and bugsee.com hosts, are never recorded).',
    run: async () => {
      const r = await fetch('data:text/plain,hello');
      return `read ${(await r.text()).length} bytes`;
    },
  },
  {
    id: 'net-capture-off',
    title: 'Turn the wrapper network capture off',
    call: 'Bugsee.setNetworkCapture(false)',
    expect: 'Requests made after this are not recorded by the wrapper (the native layer, if it records anything, is not affected). A launch option set to false stays false whatever this call says.',
    run: async (api) => (api.setNetworkCapture(false), done()),
  },
  {
    id: 'net-capture-on',
    title: 'Turn the wrapper network capture on',
    call: 'Bugsee.setNetworkCapture(true)',
    expect: 'Requests are recorded again, unless launch was given captureNetwork: false or captureWebviewNetwork: false (then nothing changes).',
    run: async (api) => (api.setNetworkCapture(true), done()),
  },
  {
    id: 'net-bodies',
    title: 'Record bodies of one URL',
    call: "Bugsee.setNetworkCapture(true, { bodyUrls: [/httpbin\\.org\\/anything/] })",
    expect: 'A fetch of httpbin.org/anything after this has its JSON response body in the session (bounded by the body size limit); other URLs stay without bodies.',
    run: async (api) => {
      api.setNetworkCapture(true, { bodyUrls: [/httpbin\.org\/anything/] });
      return `HTTP ${await api.demoFetch('/anything?via=body')}`;
    },
  },
];
