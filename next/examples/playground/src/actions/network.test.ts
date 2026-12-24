import { describe, expect, it } from 'vitest';
import { networkActions, type NetworkHarness } from './network';
import { checkCatalogue } from './types';

function fake() {
  const calls: unknown[][] = [];
  const api: NetworkHarness = {
    setNetworkCapture: (...a: unknown[]) => void calls.push(['setNetworkCapture', ...a]),
    setNetworkFilter: () => undefined,
    demoFetch: (p) => (calls.push(['demoFetch', p]), Promise.resolve(200)),
    demoXhr: (p) => (calls.push(['demoXhr', p]), Promise.resolve(200)),
    demoSocket: () => (calls.push(['demoSocket']), Promise.resolve('echoed, closed')),
    demoCapacitorHttp: (p) => (calls.push(['demoCapacitorHttp', p]), Promise.resolve(200)),
  } as NetworkHarness;
  return { api, calls };
}
const byId = (id: string) => networkActions.find((a) => a.id === id)!;

describe('network actions', () => {
  it('are a well-formed catalogue', () => expect(checkCatalogue(networkActions)).toEqual([]));
  it('the three web view rows and the native row make one request each, the first with a sensitive query value', async () => {
    const { api, calls } = fake();
    for (const id of ['net-fetch', 'net-xhr', 'net-websocket', 'net-capacitor-http']) await byId(id).run(api);
    expect(calls).toEqual([['demoFetch', '/get?token=abc&q=1'], ['demoXhr', '/get?via=xhr'], ['demoSocket'], ['demoCapacitorHttp', '/get?via=capacitor-http']]);
    expect(byId('net-fetch').call).toContain('token=abc');
  });
  it('the switch rows flip the runtime switch', async () => {
    const { api, calls } = fake();
    await byId('net-capture-off').run(api);
    await byId('net-capture-on').run(api);
    expect(calls).toEqual([['setNetworkCapture', false], ['setNetworkCapture', true]]);
  });
  it('the body row narrows to one URL pattern and then requests it', async () => {
    const { api, calls } = fake();
    await byId('net-bodies').run(api);
    const [set, req] = calls as [[string, boolean, { bodyUrls: RegExp[] }], [string, string]];
    expect(set[1]).toBe(true);
    expect(set[2].bodyUrls[0]!.test('https://httpbin.org/anything?via=body')).toBe(true);
    expect(set[2].bodyUrls[0]!.test('https://httpbin.org/get')).toBe(false);
    expect(req).toEqual(['demoFetch', '/anything?via=body']);
  });
});
