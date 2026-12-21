import { describe, expect, it } from 'vitest';
import { parsePastedToken, parseQrPayload } from './token';

const UUID = '3f2b8c1e-9a4d-4e7b-8c55-0123456789ab';

describe('parseQrPayload (what the dashboard QR carries: BGSAPT:<uuid>)', () => {
  it('accepts the exact payload and returns the lower-cased uuid', () => {
    expect(parseQrPayload(`BGSAPT:${UUID.toUpperCase()}`)).toEqual({ ok: true, token: UUID });
  });
  it('tolerates surrounding whitespace only', () => {
    expect(parseQrPayload(`  BGSAPT:${UUID}\n`)).toEqual({ ok: true, token: UUID });
    expect(parseQrPayload(`BGSAPT: ${UUID}`)).toMatchObject({ ok: false });
    expect(parseQrPayload(`BGSAPT:${UUID.slice(0, 8)} ${UUID.slice(8)}`)).toMatchObject({ ok: false });
  });
  it('the prefix check is case sensitive', () => {
    expect(parseQrPayload(`bgsapt:${UUID}`)).toMatchObject({ ok: false });
  });
  it('rejects a bare uuid, other prefixes, urls, malformed uuids and non-strings', () => {
    for (const bad of [UUID, `BGSTOKEN:${UUID}`, `https://x.test/?t=${UUID}`, 'BGSAPT:', `BGSAPT:${UUID}0`, `BGSAPT:${UUID.replace(/-/g, '')}`, `BGSAPT:${UUID.replace('3f', 'zz')}`, '', 5, null, undefined]) {
      expect(parseQrPayload(bad as never)).toEqual({ ok: false, reason: 'not-a-bugsee-token' });
    }
  });
  it('never echoes the input in the result', () => {
    expect(JSON.stringify(parseQrPayload('secret-looking-text'))).not.toContain('secret-looking-text');
  });
});

describe('parsePastedToken (field input: the prefixed payload or the bare uuid)', () => {
  it('accepts both forms', () => {
    expect(parsePastedToken(UUID.toUpperCase())).toEqual({ ok: true, token: UUID });
    expect(parsePastedToken(`BGSAPT:${UUID}`)).toEqual({ ok: true, token: UUID });
  });
  it('rejects anything else', () => {
    expect(parsePastedToken('hello')).toEqual({ ok: false, reason: 'not-a-bugsee-token' });
    expect(parsePastedToken(`bgsapt:${UUID}`)).toMatchObject({ ok: false });
  });
});
