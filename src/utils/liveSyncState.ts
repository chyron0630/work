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

/**
 * Determines whether a live HLS video element has frozen/stalled and requires
 * automatic live-edge seek or reload recovery.
 */
export function shouldRecoverStalledVideo(
  prevTime: number,
  currentTime: number,
  stalledTicks: number,
  thresholdTicks: number = 3
): { nextStalledTicks: number; shouldRecover: boolean } {
  const advanced = Number.isFinite(currentTime) && currentTime > prevTime + 0.05;
  if (advanced) {
    return { nextStalledTicks: 0, shouldRecover: false };
  }
  const nextTicks = stalledTicks + 1;
  if (nextTicks >= thresholdTicks) {
    return { nextStalledTicks: 0, shouldRecover: true };
  }
  return { nextStalledTicks: nextTicks, shouldRecover: false };
}

/**
 * Evaluates whether the upstream static snapshot timestamp (e.g. tw.live poster
 * cached for 5 minutes) is stale compared to current wall-clock time.
 */
export function formatUpstreamFreshness(
  upstreamTimestamp: string | null,
  nowMs: number = Date.now(),
  staleThresholdMs: number = 90_000
): { timeLabel: string | null; ageSec: number | null; isStale: boolean } {
  if (!upstreamTimestamp) {
    return { timeLabel: null, ageSec: null, isStale: false };
  }
  const parsedMs = Date.parse(upstreamTimestamp);
  if (!Number.isFinite(parsedMs)) {
    return { timeLabel: null, ageSec: null, isStale: false };
  }
  const ageMs = Math.max(0, nowMs - parsedMs);
  const ageSec = Math.floor(ageMs / 1000);
  const d = new Date(parsedMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return {
    timeLabel: `${hh}:${mm}:${ss}`,
    ageSec,
    isStale: ageMs >= staleThresholdMs,
  };
}

/**
 * Detects whether a canvas read/capture failure is caused by cross-origin
 * tainting (SecurityError) on direct third-party HLS streams.
 */
export function isCanvasSecurityError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object' && 'name' in err && (err as { name?: unknown }).name === 'SecurityError') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /SecurityError|tainted|cross-origin/i.test(msg);
}

/**
 * Commit-before-display canvas requires pixel readback; if the active source is
 * a cross-origin tainted direct stream, automatically fall back to live video +
 * vector overlay so the viewer is never trapped on a black loading screen.
 */
export function shouldUseCommitCanvas(
  delayLockEnabled: boolean,
  canvasTainted: boolean
): boolean {
  return delayLockEnabled && !canvasTainted;
}

/**
 * Determines whether repeated in-place HLS live-edge recoveries have failed
 * and a full HLS instance rebuild is required to unfreeze the stream.
 */
export function shouldForceHlsReconnect(
  consecutiveRecoveries: number,
  threshold: number = 3
): boolean {
  return Number.isFinite(consecutiveRecoveries) && consecutiveRecoveries >= threshold;
}

/**
 * Automatically retries live HLS from snapshot fallback only when HLS was
 * previously reachable in this browser session (avoids polling loops in
 * geo-blocked environments while healing transient drops for live users).
 */
export function shouldAutoRetryHlsFromFallback(
  hadSuccessfulHls: boolean,
  hlsStage: HlsConnectionStage
): boolean {
  return hadSuccessfulHls && hlsStage === 'fallback-snapshot';
}

/**
 * Controls the opaque first-frame holding curtain in commit-before-display mode.
 * Never traps the viewer on a blank spinner if the first AI scan exceeds the
 * brief grace period, fails with an error, or if live AI sync is paused.
 */
export function shouldShowFirstFrameCurtain(params: {
  effectiveDelayLock: boolean;
  delayCanvasReady: boolean;
  firstScanTimedOut: boolean;
  hasAnalysisError: boolean;
  liveSyncEnabled: boolean;
  hasSnapshotError: boolean;
  waitingForScreenShare: boolean;
}): boolean {
  return (
    params.effectiveDelayLock &&
    !params.delayCanvasReady &&
    !params.firstScanTimedOut &&
    !params.hasAnalysisError &&
    params.liveSyncEnabled &&
    !params.hasSnapshotError &&
    !params.waitingForScreenShare
  );
}



