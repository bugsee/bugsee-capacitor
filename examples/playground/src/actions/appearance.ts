import type { AppearanceApi } from '@bugsee/capacitor';
import type { Action } from './types';

const SAMPLE = { backgroundColor: '#1a1a2e', textColor: '#ffd700', hintColor: '#8888aa', versionColor: '#ff6699', actionBarColor: '#aa3355' } as const;
const ANDROID_ONLY = { actionBarTextColor: '#ffffff', severityLabelActiveColor: '#00ccff' } as const;

export const appearanceActions: ReadonlyArray<Action<AppearanceApi>> = [
  {
    id: 'appearance-set',
    title: 'Set report dialog colors',
    call: `Bugsee.setAppearance(${JSON.stringify(SAMPLE)})`,
    expect:
      'Asks for no launch (that it works before Launch is what VALIDATION R14 checks on Android). The next report dialog (Open the report dialog) shows a dark blue background, gold text, grey-blue hints, a pink version label and a raspberry action bar (iOS: navigation bar).',
    run: async (api) => (await api.setAppearance(SAMPLE), 'done'),
  },
  {
    id: 'appearance-set-android-only',
    title: 'Set Android-only report colors',
    call: `Bugsee.setAppearance(${JSON.stringify(ANDROID_ONLY)})`,
    expect:
      'Android: the action bar text turns white and the active severity label light blue. iOS: nothing changes and the call resolves (the facade would name the skipped colors in a diagnostic, but the Playground has no diagnostic sink, so nothing is printed).',
    run: async (api) => (await api.setAppearance(ANDROID_ONLY), 'done'),
  },
  {
    id: 'appearance-get',
    title: 'Read the report colors',
    call: 'Bugsee.getAppearance()',
    expect: 'Lists the colors the SDK holds as #rrggbbaa, one per line. After "Set report dialog colors" they include the five set there; an Android-only name never appears on iOS.',
    run: async (api) => {
      const colors = await api.getAppearance();
      const lines = Object.entries(colors).sort(([a], [b]) => a.localeCompare(b)).map(([name, color]) => `${name} = ${String(color)}`);
      return lines.length === 0 ? 'no colors held' : lines.join('\n');
    },
  },
  {
    id: 'appearance-invalid',
    title: 'Set a bad report color',
    call: "Bugsee.setAppearance({ textColor: '#ff0000', hintColor: 'red' })",
    expect: 'The call is refused with bugsee.setAppearance.invalid before anything reaches the SDK; not even the valid textColor is set.',
    run: async (api) => {
      try {
        await api.setAppearance({ textColor: '#ff0000', hintColor: 'red' });
        return 'accepted (unexpected)';
      } catch (caught) {
        return (caught as { code?: string }).code ?? 'rejected';
      }
    },
  },
];
