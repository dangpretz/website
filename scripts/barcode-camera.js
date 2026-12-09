// Rear-camera barcode scan. Chrome can use BarcodeDetector. iPhone Safari
// cannot, so the fallback is the bundled ZXing reader. The camera only
// opens after the person taps the button, and only on HTTPS.

const ZXING_URL = './vendor/zxing-browser.js';

function denied(err) {
  const name = err && err.name;
  return name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError';
}

async function startZxing(video, onCode) {
  const lib = await import(ZXING_URL);
  const reader = new lib.BrowserMultiFormatReader(undefined, 300);
  const canvas = document.createElement('canvas');
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    try {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0);
        const result = reader.decodeFromCanvas(canvas);
        if (result && typeof result.getText === 'function') onCode(result.getText());
      }
    } catch (err) { /* no code in this frame */ }
    if (!stopped) setTimeout(tick, 400);
  };
  setTimeout(tick, 400);
  return () => {
    stopped = true;
    try { reader.reset(); } catch (err) { /* already stopped */ }
  };
}

async function startNative(video, onCode, signal) {
  const detector = new window.BarcodeDetector({
    formats: ['upc_a', 'upc_e', 'ean_13', 'ean_8', 'code_128'],
  });
  let stopped = false;
  const tick = async () => {
    if (stopped || (signal && signal.aborted)) return;
    try {
      if (video.readyState >= 2) {
        const codes = await detector.detect(video);
        (codes || []).forEach((code) => {
          if (code && code.rawValue) onCode(code.rawValue);
        });
      }
    } catch (err) { /* this frame had no code */ }
    if (!stopped) setTimeout(tick, 250);
  };
  setTimeout(tick, 250);
  return () => { stopped = true; };
}

// eslint-disable-next-line import/prefer-default-export
export async function openRearCamera({ video, onCode }) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const error = new Error('no-camera');
    error.reason = 'unavailable';
    throw error;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    });
  } catch (err) {
    const error = new Error('camera-blocked');
    error.reason = denied(err) ? 'denied' : 'unavailable';
    throw error;
  }
  video.srcObject = stream;
  video.muted = true;
  video.setAttribute('playsinline', 'true');
  try { await video.play(); } catch (err) { /* autoplay can reject until the tap finishes */ }
  let stopDecode = () => {};
  try {
    if (typeof window !== 'undefined' && window.BarcodeDetector) {
      try {
        stopDecode = await startNative(video, onCode);
      } catch (err) {
        stopDecode = await startZxing(video, onCode);
      }
    } else {
      stopDecode = await startZxing(video, onCode);
    }
  } catch (err) {
    stream.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    const error = new Error('decoder-failed');
    error.reason = 'unavailable';
    throw error;
  }
  return {
    stop() {
      stopDecode();
      stream.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    },
  };
}
