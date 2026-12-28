export type LiveFeedMode = 'hls' | 'snapshot' | 'screen' | 'upload';
export type AnalysisSpeedMode = 'fast' | 'accurate';

export type HlsConnectionStage =
  | 'idle'
  | 'trying-proxy'
  | 'trying-direct'
  | 'playing-proxy'
  | 'playing-direct'
  | 'fallback-snapshot';

export const ALLOWED_SYNC_INTERVALS_SEC = [2, 3, 5, 8, 15] as const;

export function clampSyncIntervalSec(value: number): number {
  if (!Number.isFinite(value)) return 3;
  if (value <= 2) return 2;
  if (value <= 3) return 3;
  if (value <= 5) return 5;
  if (value <= 8) return 8;
  return 15;
}

export function getCaptureParamsForMode(mode: AnalysisSpeedMode): {
  maxWidth: number;
  quality: number;
} {
  if (mode === 'fast') {
    return { maxWidth: 512, quality: 0.62 };
  }
  return { maxWidth: 800, quality: 0.8 };
}

/**
 * Computes mean absolute luminance difference (0..255) between two downsampled
 * frame signatures to skip redundant AI calls on identical static frames.
 */
export function computeFrameSignatureDelta(
  prev: number[] | null,
  next: number[] | null
): number {
  if (!prev || !next || prev.length === 0 || prev.length !== next.length) {
    return 255;
  }
  let sum = 0;
  for (let i = 0; i < prev.length; i++) {
    sum += Math.abs(prev[i] - next[i]);
  }
  return sum / prev.length;
}

/**
 * Determines whether a newly detected violation should be deduplicated
 * against recent alerts from continuous live-stream sync so the same parked
 * or slow-moving vehicle does not spam duplicate screenshots every 2–5 seconds.
 */
export function isDuplicateLiveViolation(
  lawCode: string,
  recentTimestampsByLaw: Record<string, number>,
  nowMs: number,
  cooldownMs: number = 25000
): boolean {
  const lastSeen = recentTimestampsByLaw[lawCode];
  if (typeof lastSeen !== 'number') return false;
  return nowMs - lastSeen < cooldownMs;
}

export function formatLatencyLabel(latencyMs: number | null): string {
  if (latencyMs === null || !Number.isFinite(latencyMs) || latencyMs < 0) {
    return '--';
  }
  if (latencyMs < 1000) {
    return `${Math.round(latencyMs)} ms`;
  }
  return `${(Math.round(latencyMs / 100) / 10).toFixed(1)} 秒`;
}
