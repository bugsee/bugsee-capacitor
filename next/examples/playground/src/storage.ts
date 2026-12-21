import { Preferences } from '@capacitor/preferences';
import { createSessionStore, type KeyValue } from './lib/session';

const kv: KeyValue = {
  get: async (key) => (await Preferences.get({ key })).value,
  set: (key, value) => Preferences.set({ key, value }),
  remove: (key) => Preferences.remove({ key }),
};

export const session = createSessionStore(kv);
