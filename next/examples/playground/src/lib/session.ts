// What the sample remembers between runs. The token is entered at run time and lives only in the device's own preferences.
import { parsePastedToken } from './token';

export interface KeyValue {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface Session {
  token: string | null;
  autoLaunch: boolean;
  options: Record<string, unknown>;
}

const K = { token: 'bugsee.playground.token', auto: 'bugsee.playground.auto', options: 'bugsee.playground.options' } as const;

export class SessionError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'SessionError';
    this.code = code;
  }
}

export function createSessionStore(kv: KeyValue) {
  return {
    async load(): Promise<Session> {
      const stored = await kv.get(K.token);
      const parsed = stored === null ? null : parsePastedToken(stored);
      const token = parsed && parsed.ok ? parsed.token : null;
      let options: Record<string, unknown> = {};
      try {
        const raw = await kv.get(K.options);
        const value: unknown = raw === null ? {} : JSON.parse(raw);
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) options = value as Record<string, unknown>;
      } catch {
        options = {};
      }
      return { token, autoLaunch: token !== null && (await kv.get(K.auto)) === '1', options };
    },
    async saveToken(input: string): Promise<void> {
      const parsed = parsePastedToken(input);
      if (!parsed.ok) throw new SessionError('playground.token.invalid');
      await kv.set(K.token, parsed.token);
    },
    async clearToken(): Promise<void> {
      await kv.remove(K.token);
      await kv.remove(K.auto);
    },
    async setAutoLaunch(on: boolean): Promise<void> {
      if (on) await kv.set(K.auto, '1');
      else await kv.remove(K.auto);
    },
    async saveOptions(options: Record<string, unknown>): Promise<void> {
      await kv.set(K.options, JSON.stringify(options));
    },
  };
}
