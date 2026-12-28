import { BoundingBox, CAMERA_METADATA, ViolationSeverity } from '../domain/taiwanTrafficLaws';

export interface AnnotateFrameOptions {
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;
  boxes: BoundingBox[];
  timestamp: string;
  article: string;
  reason: string;
  cameraId?: string;
  cameraName?: string;
}

/**
 * Renders the captured intersection frame onto an offscreen canvas, draws
 * normalized 0..1000 bounding boxes, and stamps an official-style bottom
 * evidentiary bar containing camera ID, timestamp, Taiwan law article, and reason.
 */
export function renderAnnotatedEvidenceDataUrl(options: AnnotateFrameOptions): string {
  const {
    source,
    boxes,
    timestamp,
    article,
    reason,
    cameraId = CAMERA_METADATA.id,
    cameraName = CAMERA_METADATA.name,
  } = options;

  let naturalW = 1280;
  let naturalH = 720;
  if (source instanceof HTMLVideoElement) {
    naturalW = source.videoWidth || 1280;
    naturalH = source.videoHeight || 720;
  } else if (source instanceof HTMLImageElement) {
    naturalW = source.naturalWidth || 1280;
    naturalH = source.naturalHeight || 720;
  } else {
    naturalW = source.width || 1280;
    naturalH = source.height || 720;
  }

  // Normalize output resolution to crisp 1280px max width for fast upload and clear legibility
  const maxWidth = 1280;
  const scale = naturalW > maxWidth ? maxWidth / naturalW : 1;
  const width = Math.max(640, Math.round(naturalW * scale));
  const height = Math.max(360, Math.round(naturalH * scale));
  const bannerHeight = 84;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height + bannerHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context');
  }

  // Draw base traffic image
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height + bannerHeight);
  ctx.drawImage(source, 0, 0, width, height);

  // Draw top-right camera watermark scrim (avoids NWT0582 native top-left CCTV OSD clock)
  const stampText = `${cameraId} 違規存證 · ${timestamp}`;
  ctx.font = '600 13px "JetBrains Mono", "Noto Sans TC", sans-serif';
  const stampW = Math.min(width - 32, ctx.measureText(stampText).width + 24);
  const stampX = width - stampW - 14;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
  ctx.fillRect(stampX, 14, stampW, 30);
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(stampText, stampX + 12, 34);

  // Draw bounding boxes
  for (const box of boxes) {
    const x = Math.round((Math.max(0, Math.min(1000, box.xmin)) / 1000) * width);
    const y = Math.round((Math.max(0, Math.min(1000, box.ymin)) / 1000) * height);
    const x2 = Math.round((Math.max(0, Math.min(1000, box.xmax)) / 1000) * width);
    const y2 = Math.round((Math.max(0, Math.min(1000, box.ymax)) / 1000) * height);
    const bw = Math.max(24, x2 - x);
    const bh = Math.max(24, y2 - y);

    const strokeColor = box.isViolation ? '#dc2626' : '#0284c7';
    ctx.lineWidth = box.isViolation ? 3.5 : 2;
    ctx.strokeStyle = strokeColor;
    ctx.strokeRect(x, y, bw, bh);

    if (box.isViolation) {
      ctx.fillStyle = 'rgba(220, 38, 38, 0.14)';
      ctx.fillRect(x, y, bw, bh);
    }

    const labelText = box.lawCode ? `[${box.lawCode}] ${box.label}` : box.label;
    ctx.font = '600 13px "Noto Sans TC", sans-serif';
    const textMetrics = ctx.measureText(labelText);
    const tagW = textMetrics.width + 16;
    const tagH = 24;
    const tagY = y >= tagH + 4 ? y - tagH : y + 2;

    ctx.fillStyle = box.isViolation ? 'rgba(185, 28, 28, 0.94)' : 'rgba(15, 41, 66, 0.88)';
    ctx.fillRect(x, tagY, tagW, tagH);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(labelText, x + 8, tagY + 16);
  }

  // Draw bottom evidentiary footer bar
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, height, width, bannerHeight);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, height, width, 3);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 16px "Noto Sans TC", sans-serif';
  ctx.fillText(`違規依據：${article}`, 20, height + 32);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '400 14px "Noto Sans TC", sans-serif';
  const maxReasonChars = Math.floor((width - 40) / 14);
  const clippedReason =
    reason.length > maxReasonChars ? `${reason.slice(0, maxReasonChars - 1)}…` : reason;
  ctx.fillText(`判定原因：${clippedReason}`, 20, height + 62);

  return canvas.toDataURL('image/jpeg', 0.9);
}

/**
 * Extracts a compact base64 JPEG from an image or video element for low-latency server-side Gemini Vision analysis.
 */
export function captureRawFrameBase64(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  maxWidth: number = 512,
  quality: number = 0.62
): string {
  let w = 640;
  let h = 360;
  if (source instanceof HTMLVideoElement) {
    w = source.videoWidth || 640;
    h = source.videoHeight || 360;
  } else if (source instanceof HTMLImageElement) {
    w = source.naturalWidth || 640;
    h = source.naturalHeight || 360;
  } else {
    w = source.width || 640;
    h = source.height || 360;
  }
  const scale = w > maxWidth ? maxWidth / w : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(256, Math.round(w * scale));
  canvas.height = Math.max(144, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Generates a lightweight 20x12 grayscale luminance signature (<1ms)
 * to detect whether the live frame actually changed since the last AI sync.
 */
export function computeQuickFrameSignature(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
): number[] | null {
  try {
    const w = 20;
    const h = 12;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const sig: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      sig.push(Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114));
    }
    return sig;
  } catch {
    return null;
  }
}

/**
 * Plays a crisp, non-intrusive dual-tone control-room alert chime using Web Audio API.
 */
export function playViolationAlertTone(severity: ViolationSeverity): void {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const frequencies =
      severity === 'critical' ? [880, 1174.66, 880] : severity === 'high' ? [784, 987.77] : [659.25];

    frequencies.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);

      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.12);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.13);
    });

    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Ignore autoplay-restricted browser contexts
  }
}

export function formatTaiwanTimestamp(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}
