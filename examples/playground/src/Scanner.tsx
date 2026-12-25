import { useEffect, useRef } from 'react';
import { decodeQr } from './lib/scan';

/**
 * Camera preview that reports the first decoded QR text. Any failure (no camera, permission denied) calls `onUnavailable`; the parent
 * shows the message, because it unmounts this component in response.
 */
export function Scanner(props: { onText(text: string): void; onUnavailable(): void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer = 0;
    let done = false;
    const canvas = document.createElement('canvas');
    (async () => {
      try {
        const acquired = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        const el = video.current;
        if (!el || done) {
          // Unmounted while the permission prompt was up: the cleanup already ran, so release the camera here.
          acquired.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = acquired;
        el.srcObject = stream;
        await el.play();
        if (done) return; // unmounted during play(): the cleanup stopped the stream; do not start sampling
        timer = window.setInterval(() => {
          if (el.videoWidth === 0) return;
          canvas.width = el.videoWidth;
          canvas.height = el.videoHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;
          ctx.drawImage(el, 0, 0);
          const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const text = decodeQr(image.data, image.width, image.height);
          if (text !== null) props.onText(text);
        }, 250);
      } catch {
        if (!done) props.onUnavailable();
      }
    })();
    return () => {
      done = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div>
      <video ref={video} playsInline muted style={{ width: '100%', borderRadius: 8, background: '#000' }} />
      <p>Point the camera at the QR code on the dashboard.</p>
    </div>
  );
}
