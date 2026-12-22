// Rear-camera barcode scan. Chrome can use BarcodeDetector. iPhone Safari
// cannot, so the fallback is the bundled ZXing reader. The camera only
// opens after the person taps the button, and only on HTTPS.

const ZXING_URL = './vendor/zxing-browser.js';

export const NATIVE_FORMATS = [
  'upc_a', 'upc_e', 'ean_13', 'ean_8', 'code_128', 'itf', 'code_39',
  'code_93', 'codabar', 'qr_code', 'data_matrix', 'pdf417',
];

export function nativeDetectorFormats(supported) {
  const available = Array.isArray(supported) ? supported : [];
  if (!available.length) return NATIVE_FORMATS.slice();
  const enabled = available.filter((format) => typeof format === 'string' && format);
  return enabled.length ? enabled : NATIVE_FORMATS.slice();
}

export function zxingPossibleFormats(BarcodeFormat) {
  if (!BarcodeFormat) return [];
  return [
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.CODE_128,
    BarcodeFormat.ITF,
    BarcodeFormat.CODE_39,
    BarcodeFormat.CODE_93,
    BarcodeFormat.CODABAR,
    BarcodeFormat.QR_CODE,
    BarcodeFormat.DATA_MATRIX,
    BarcodeFormat.PDF_417,
  ].filter((format) => format != null);
}

function denied(err) {
  const name = err && err.name;
  return name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError';
}

async function startZxing(video, onCode) {
  const lib = await import(ZXING_URL);
  const hints = new Map();
  // Bundled ZXing does not export DecodeHintType. 2 = POSSIBLE_FORMATS,
  // 3 = TRY_HARDER.
  hints.set(2, zxingPossibleFormats(lib.BarcodeFormat));
  hints.set(3, true);
  const reader = new lib.BrowserMultiFormatReader(hints);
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
    if (!stopped) setTimeout(tick, 280);
  };
  setTimeout(tick, 280);
  return () => {
    stopped = true;
    try { reader.reset(); } catch (err) { /* already stopped */ }
  };
}

async function startNative(video, onCode, signal) {
  let formats = NATIVE_FORMATS.slice();
  if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
    try {
      formats = nativeDetectorFormats(await window.BarcodeDetector.getSupportedFormats());
    } catch (err) { /* use the full requested list */ }
  }
  const detector = new window.BarcodeDetector({ formats });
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

async function openStream() {
  const attempts = [
    {
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    },
    {
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    },
    {
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    },
  ];
  let lastError = null;
  let i = 0;
  while (i < attempts.length) {
    try {
      // Sequential fallback is required: a phone may reject 1080p.
      // eslint-disable-next-line no-await-in-loop
      return await navigator.mediaDevices.getUserMedia(attempts[i]);
    } catch (err) {
      lastError = err;
      if (denied(err)) throw err;
    }
    i += 1;
  }
  throw lastError || new Error('camera-blocked');
}

async function tapToFocus(track, event, video) {
  if (!track || typeof track.applyConstraints !== 'function') return;
  const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
  const next = {};
  if (caps.focusMode && caps.focusMode.includes('single-shot')) {
    next.focusMode = 'single-shot';
  } else if (caps.focusMode && caps.focusMode.includes('continuous')) {
    next.focusMode = 'continuous';
  }
  if (caps.pointsOfInterest && event && video) {
    const rect = video.getBoundingClientRect();
    if (rect.width && rect.height) {
      next.pointsOfInterest = [{
        x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
        y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
      }];
    }
  }
  if (!Object.keys(next).length) return;
  try {
    await track.applyConstraints({ advanced: [next] });
  } catch (err) { /* device does not support tap focus */ }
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
    stream = await openStream();
  } catch (err) {
    const error = new Error('camera-blocked');
    error.reason = denied(err) ? 'denied' : 'unavailable';
    throw error;
  }
  video.srcObject = stream;
  video.muted = true;
  video.setAttribute('playsinline', 'true');
  try { await video.play(); } catch (err) { /* autoplay can reject until the tap finishes */ }
  const track = stream.getVideoTracks()[0];
  const onTap = (event) => { tapToFocus(track, event, video); };
  video.addEventListener('click', onTap);
  if (track && typeof track.applyConstraints === 'function') {
    try {
      const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
      if (caps.focusMode && caps.focusMode.includes('continuous')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      }
    } catch (err) { /* keep the default focus mode */ }
  }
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
    video.removeEventListener('click', onTap);
    stream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
    video.srcObject = null;
    const error = new Error('decoder-failed');
    error.reason = 'unavailable';
    throw error;
  }
  return {
    stop() {
      stopDecode();
      video.removeEventListener('click', onTap);
      stream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
      video.srcObject = null;
    },
  };
}
