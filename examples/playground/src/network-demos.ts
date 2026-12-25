// The real requests the Capture tab's network rows make. Kept out of the action catalogue so the catalogue is testable with fakes.
import { CapacitorHttp } from '@capacitor/core';
import type { NetworkHarness } from './actions/network';

const ECHO = 'https://httpbin.org';
const SOCKET = 'wss://ws.postman-echo.com/raw';

export const networkDemos: Pick<NetworkHarness, 'demoFetch' | 'demoXhr' | 'demoSocket' | 'demoCapacitorHttp'> = {
  demoFetch: async (path) => (await fetch(`${ECHO}${path}`)).status,
  demoXhr: (path) =>
    new Promise<number>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('GET', `${ECHO}${path}`);
      x.onload = () => resolve(x.status);
      x.onerror = () => reject(new Error('XMLHttpRequest failed'));
      x.send();
    }),
  demoSocket: () =>
    new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(SOCKET);
      const timer = setTimeout(() => (ws.close(), reject(new Error('no open within 10 s'))), 10000);
      ws.onopen = () => ws.send('playground');
      ws.onmessage = () => (clearTimeout(timer), ws.close(1000, 'done'), resolve('echoed, closed'));
      ws.onerror = () => (clearTimeout(timer), reject(new Error('WebSocket error')));
    }),
  demoCapacitorHttp: async (path) => (await CapacitorHttp.get({ url: `${ECHO}${path}` })).status,
};
