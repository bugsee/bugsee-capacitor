import { useEffect, useRef, useState } from 'react';
import { decodeQr } from './lib/scan';

/** Camera preview that reports the first decoded QR text. Any failure (no camera, permission denied) calls `onUnavailable`. */
export function Scanner(props: { onText(text: string): void; onUnavailable(): void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [hint, setHint] = useState('Point the camera at the QR code on the dashboard.');
  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer = 0;
    let done = false;
    const canvas = document.createElement('canvas');
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        const el = video.current;
        if (!el || done) return;
        el.srcObject = stream;
        await el.play();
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
        setHint('Camera not available. Paste the token instead.');
        props.onUnavailable();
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
      <p>{hint}</p>
    </div>
  );
}
