// App token parsing for the Setup screen. The dashboard's "Show as QR code" encodes `BGSAPT:<uuid>`.
// Results never carry the input back (a rejected scan may be anything the camera saw).
export type TokenResult = { ok: true; token: string } | { ok: false; reason: 'not-a-bugsee-token' };

const PREFIX = 'BGSAPT:';
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const REJECT: TokenResult = { ok: false, reason: 'not-a-bugsee-token' };

function uuidOf(text: string): TokenResult {
  return UUID.test(text) ? { ok: true, token: text.toLowerCase() } : REJECT;
}

/** A scanned QR payload: exactly `BGSAPT:<uuid>`. The prefix is case sensitive; only outer whitespace is ignored. */
export function parseQrPayload(input: unknown): TokenResult {
  if (typeof input !== 'string') return REJECT;
  const text = input.trim();
  return text.startsWith(PREFIX) ? uuidOf(text.slice(PREFIX.length)) : REJECT;
}

/** A pasted value: the prefixed payload or the bare uuid. */
export function parsePastedToken(input: unknown): TokenResult {
  if (typeof input !== 'string') return REJECT;
  const text = input.trim();
  return text.startsWith(PREFIX) ? uuidOf(text.slice(PREFIX.length)) : uuidOf(text);
}
