// The defaults the WebView network capture documents (contract A53) against the vendored option manifests: for every key the manifest carries
// the wrapper's documented default must equal the manifest's, per platform; the `capture.webview.<source>` keys are wrapper-only and pending
// native support, so a manifest that lacks them is tolerated, and one that lists them later must agree (boolean, default true).
import { describe, expect, it } from 'vitest';
import { optionsData } from '../packages/plugin/src/privacy/generated/data';
import { typedOptionNames } from '../packages/plugin/src/privacy/generated/launch-options';
import { splitWebviewOptions } from '../packages/plugin/src/webview-options';

type Platform = 'android' | 'ios';
interface Entry {
  readonly key: string;
  readonly type: string;
  readonly default?: unknown;
  readonly deprecated?: unknown;
}
const PREFIX = 'com.bugsee.option.';
const entries = (platform: Platform): Map<string, Entry> => new Map((optionsData[platform].options as unknown as Entry[]).map((e) => [e.key, e]));
const manifests: Record<Platform, Map<string, Entry>> = { android: entries('android'), ios: entries('ios') };

/** What the wrapper documents (A53 and the facade documentation) for the global switches its capture is gated by. */
const GLOBALS: ReadonlyArray<{ key: string; platforms: Platform[]; default: boolean }> = [
  { key: 'capture.network', platforms: ['android', 'ios'], default: true }, // the master switch of all network capture: ON by default
  { key: 'capture.websocket', platforms: ['ios'], default: true }, // iOS only: on Android an absent global counts as true
  { key: 'capture.logs', platforms: ['android', 'ios'], default: true },
  { key: 'capture.breadcrumbs', platforms: ['android', 'ios'], default: false }, // A47's capture stays an explicit opt-in
];
/** Wrapper-only until a manifest carries them: boolean, default true on both platforms. */
const WEBVIEW_KEYS = ['network', 'websocket', 'logs', 'breadcrumbs', 'view-hierarchy', 'errors'].map((n) => `capture.webview.${n}`);

describe('documented defaults equal the manifests', () => {
  for (const g of GLOBALS) {
    for (const platform of ['android', 'ios'] as Platform[]) {
      const listed = g.platforms.includes(platform);
      it(`${g.key} on ${platform}: ${listed ? `boolean, default ${g.default}` : 'not listed (the platform has no such global)'}`, () => {
        const entry = manifests[platform].get(PREFIX + g.key);
        if (!listed) {
          expect(entry).toBeUndefined();
          return;
        }
        expect(entry, 'listed in the manifest').toBeDefined();
        expect(entry!.type).toBe('boolean');
        expect(entry!.default).toBe(g.default);
        expect(entry!.deprecated).toBeUndefined();
      });
    }
  }
  it('the facade reads the same keys the manifests list (typed names resolve to them)', () => {
    expect(typedOptionNames.shared.captureNetwork).toBe(`${PREFIX}capture.network`);
    expect(typedOptionNames.ios.captureWebsocket).toBe(`${PREFIX}capture.websocket`);
    expect(typedOptionNames.shared.captureWebviewAdvanced).toBe(`${PREFIX}capture.webview.advanced`);
    expect(typedOptionNames.shared.captureNetworkBodySizeLimit).toBe(`${PREFIX}capture.network.body-size-limit`);
    expect(typedOptionNames.shared.captureNetworkBodyWithoutType).toBe(`${PREFIX}capture.network.body-without-type`);
  });
  it('the body-size default the wrapper documents (20480) is the manifest default, and the capture of bodies without a type is off', () => {
    for (const platform of ['android', 'ios'] as Platform[]) {
      expect(manifests[platform].get(`${PREFIX}capture.network.body-size-limit`)?.default, platform).toBe(20480);
      expect(manifests[platform].get(`${PREFIX}capture.network.body-without-type`)?.default, platform).toBe(false);
    }
  });
  it('the SDK\'s in-page script switch the diagnostic relies on is on by default on both platforms', () => {
    for (const platform of ['android', 'ios'] as Platform[]) expect(manifests[platform].get(`${PREFIX}capture.webview.advanced`)?.default, platform).toBe(true);
  });
});

describe('the wrapper-only WebView keys', () => {
  for (const key of WEBVIEW_KEYS) {
    for (const platform of ['android', 'ios'] as Platform[]) {
      it(`${key} on ${platform}: pending native support, or boolean default true once the manifest lists it`, () => {
        const entry = manifests[platform].get(PREFIX + key);
        if (entry === undefined) return; // pending: wrapper-only, default true by the wrapper's own rule
        expect(entry.type).toBe('boolean');
        expect(entry.default).toBe(true);
        expect(entry.deprecated).toBeUndefined();
      });
    }
  }
  it('a key that stays wrapper-only is not in the typed option tables (the facade strips it); one the tables gain must then be handled by the tables', () => {
    const typed = new Set([...Object.values(typedOptionNames.shared), ...Object.values(typedOptionNames.ios), ...Object.values(typedOptionNames.android)]);
    for (const key of WEBVIEW_KEYS) {
      const inManifest = manifests.android.has(PREFIX + key) || manifests.ios.has(PREFIX + key);
      expect(typed.has(PREFIX + key), key).toBe(inManifest);
    }
  });
  it('every key has a typed name and a raw key the facade strips, and the default of every source is on', () => {
    const typedNames: Record<string, string> = {
      network: 'captureWebviewNetwork',
      websocket: 'captureWebviewWebsocket',
      logs: 'captureWebviewLogs',
      breadcrumbs: 'captureWebviewBreadcrumbs',
      'view-hierarchy': 'captureWebviewViewHierarchy',
      errors: 'captureWebviewErrors',
    };
    const camel = (n: string): string => (n === 'view-hierarchy' ? 'viewHierarchy' : n);
    expect(splitWebviewOptions({}).webview).toEqual({});
    for (const [source, typed] of Object.entries(typedNames)) {
      expect(splitWebviewOptions({ [typed]: false }).webview, typed).toEqual({ [camel(source)]: false });
      expect(splitWebviewOptions({ [`${PREFIX}capture.webview.${source}`]: false }).webview, source).toEqual({ [camel(source)]: false });
      expect(splitWebviewOptions({ [typed]: true }).webview).toEqual({ [camel(source)]: true });
      expect(Object.keys(splitWebviewOptions({ [typed]: false, captureNetwork: true }).rest as object)).toEqual(['captureNetwork']);
    }
  });
  it('an own __proto__ key stays an own key of the remaining options', () => {
    const { rest } = splitWebviewOptions(JSON.parse('{"captureWebviewNetwork":false,"__proto__":null}'));
    expect(Object.keys(rest as object).sort()).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(rest)).toBe(Object.prototype);
  });
});
