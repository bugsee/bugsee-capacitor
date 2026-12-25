import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { decodeQr } from './scan';
import { parseQrPayload } from './token';

const UUID = '3f2b8c1e-9a4d-4e7b-8c55-0123456789ab';

/** Render a QR code as RGBA pixels, the way a camera frame arrives. */
function frame(text: string, scale = 6, margin = 4): { data: Uint8ClampedArray; width: number; height: number } {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const size = (n + margin * 2) * scale;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      if (qr.modules.get(x, y)) for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const i = (((y + margin) * scale + dy) * size + (x + margin) * scale + dx) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
  return { data, width: size, height: size };
}

describe('decodeQr', () => {
  it('reads the dashboard payload from a rendered frame and it parses to the token', () => {
    const f = frame(`BGSAPT:${UUID}`);
    const text = decodeQr(f.data, f.width, f.height);
    expect(text).toBe(`BGSAPT:${UUID}`);
    expect(parseQrPayload(text)).toEqual({ ok: true, token: UUID });
  });
  it('returns null for a frame with no code', () => {
    expect(decodeQr(new Uint8ClampedArray(64 * 64 * 4).fill(255), 64, 64)).toBeNull();
  });
  it('a QR of something else decodes but is rejected by the parser', () => {
    const f = frame('https://example.test/');
    expect(parseQrPayload(decodeQr(f.data, f.width, f.height))).toMatchObject({ ok: false });
  });
});
