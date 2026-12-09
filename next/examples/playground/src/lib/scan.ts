// Decodes one camera frame. The scanner decodes in the web view so it needs no native scanner plugin
// (and so no plugin version has to match the Capacitor version under test).
import jsQR from 'jsqr';

export function decodeQr(data: Uint8ClampedArray, width: number, height: number): string | null {
  const found = jsQR(data, width, height, { inversionAttempts: 'dontInvert' });
  return found ? found.data : null;
}
