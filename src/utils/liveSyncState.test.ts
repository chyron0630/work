import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSyncIntervalSec,
  computeFrameSignatureDelta,
  formatLatencyLabel,
  formatUpstreamFreshness,
  getCaptureParamsForMode,
  isCanvasSecurityError,
  isDuplicateLiveViolation,
  shouldAutoRetryHlsFromFallback,
  shouldForceHlsReconnect,
  shouldRecoverStalledVideo,
  shouldShowFirstFrameCurtain,
  shouldUseCommitCanvas,
} from './liveSyncState';

test('clampSyncIntervalSec snaps to supported live sync cadences including 2s', () => {
  assert.equal(clampSyncIntervalSec(1), 2);
  assert.equal(clampSyncIntervalSec(2), 2);
  assert.equal(clampSyncIntervalSec(3), 3);
  assert.equal(clampSyncIntervalSec(5), 5);
  assert.equal(clampSyncIntervalSec(7), 8);
  assert.equal(clampSyncIntervalSec(30), 15);
  assert.equal(clampSyncIntervalSec(Number.NaN), 3);
});

test('getCaptureParamsForMode returns lower resolution for fast mode and higher for accurate mode', () => {
  const fast = getCaptureParamsForMode('fast');
  const accurate = getCaptureParamsForMode('accurate');
  assert.ok(fast.maxWidth < accurate.maxWidth);
  assert.ok(fast.quality < accurate.quality);
});

test('computeFrameSignatureDelta detects identical vs changed frames', () => {
  assert.equal(computeFrameSignatureDelta([100, 120, 80], [100, 120, 80]), 0);
  assert.equal(computeFrameSignatureDelta([100, 120, 80], [110, 130, 90]), 10);
  assert.equal(computeFrameSignatureDelta(null, [100, 120]), 255);
});

test('isDuplicateLiveViolation prevents alert spam during continuous live sync', () => {
  const now = 100_000;
  const recent = { 'TW-56-1': 90_000, 'TW-44-2': 60_000 };
  assert.equal(isDuplicateLiveViolation('TW-56-1', recent, now, 25_000), true);
  assert.equal(isDuplicateLiveViolation('TW-44-2', recent, now, 25_000), false);
  assert.equal(isDuplicateLiveViolation('TW-53-1', recent, now, 25_000), false);
});

test('formatLatencyLabel formats milliseconds and seconds cleanly', () => {
  assert.equal(formatLatencyLabel(null), '--');
  assert.equal(formatLatencyLabel(740), '740 ms');
  assert.equal(formatLatencyLabel(1450), '1.5 秒');
});

test('shouldRecoverStalledVideo resets on progress and triggers recovery after threshold ticks', () => {
  assert.deepEqual(shouldRecoverStalledVideo(10.0, 12.1, 2, 3), {
    nextStalledTicks: 0,
    shouldRecover: false,
  });
  assert.deepEqual(shouldRecoverStalledVideo(12.1, 12.1, 0, 3), {
    nextStalledTicks: 1,
    shouldRecover: false,
  });
  assert.deepEqual(shouldRecoverStalledVideo(12.1, 12.1, 2, 3), {
    nextStalledTicks: 0,
    shouldRecover: true,
  });
});

test('formatUpstreamFreshness detects fresh vs stale static thumbnails', () => {
  const now = Date.UTC(2026, 11, 28, 7, 0, 0);
  const fresh = formatUpstreamFreshness(new Date(now - 20_000).toISOString(), now, 90_000);
  assert.equal(fresh.isStale, false);
  assert.equal(fresh.ageSec, 20);
  assert.ok(fresh.timeLabel && fresh.timeLabel.includes(':'));

  const stale = formatUpstreamFreshness(new Date(now - 240_000).toISOString(), now, 90_000);
  assert.equal(stale.isStale, true);
  assert.equal(stale.ageSec, 240);

  assert.deepEqual(formatUpstreamFreshness(null, now), {
    timeLabel: null,
    ageSec: null,
    isStale: false,
  });
});

test('isCanvasSecurityError detects DOMException SecurityError and tainted canvas messages', () => {
  assert.equal(isCanvasSecurityError({ name: 'SecurityError', message: 'blocked' }), true);
  assert.equal(
    isCanvasSecurityError(new Error('The canvas has been tainted by cross-origin data.')),
    true
  );
  assert.equal(isCanvasSecurityError(new Error('Network timeout')), false);
  assert.equal(isCanvasSecurityError(null), false);
});

test('shouldUseCommitCanvas disables canvas hiding when cross-origin stream taints canvas', () => {
  assert.equal(shouldUseCommitCanvas(true, false), true);
  assert.equal(shouldUseCommitCanvas(true, true), false);
  assert.equal(shouldUseCommitCanvas(false, false), false);
  assert.equal(shouldUseCommitCanvas(false, true), false);
});

test('shouldForceHlsReconnect triggers full HLS rebuild after repeated failed recoveries', () => {
  assert.equal(shouldForceHlsReconnect(0, 3), false);
  assert.equal(shouldForceHlsReconnect(2, 3), false);
  assert.equal(shouldForceHlsReconnect(3, 3), true);
  assert.equal(shouldForceHlsReconnect(5, 3), true);
});

test('shouldAutoRetryHlsFromFallback retries only when HLS previously succeeded in this session', () => {
  assert.equal(shouldAutoRetryHlsFromFallback(true, 'fallback-snapshot'), true);
  assert.equal(shouldAutoRetryHlsFromFallback(false, 'fallback-snapshot'), false);
  assert.equal(shouldAutoRetryHlsFromFallback(true, 'playing-direct'), false);
  assert.equal(shouldAutoRetryHlsFromFallback(true, 'trying-direct'), false);
});

test('shouldShowFirstFrameCurtain shows only briefly before first AI commit and lifts on timeout, error, or pause', () => {
  const base = {
    effectiveDelayLock: true,
    delayCanvasReady: false,
    firstScanTimedOut: false,
    hasAnalysisError: false,
    liveSyncEnabled: true,
    hasSnapshotError: false,
    waitingForScreenShare: false,
  };
  assert.equal(shouldShowFirstFrameCurtain(base), true);
  assert.equal(shouldShowFirstFrameCurtain({ ...base, delayCanvasReady: true }), false);
  assert.equal(shouldShowFirstFrameCurtain({ ...base, firstScanTimedOut: true }), false);
  assert.equal(shouldShowFirstFrameCurtain({ ...base, hasAnalysisError: true }), false);
  assert.equal(shouldShowFirstFrameCurtain({ ...base, liveSyncEnabled: false }), false);
  assert.equal(shouldShowFirstFrameCurtain({ ...base, hasSnapshotError: true }), false);
  assert.equal(shouldShowFirstFrameCurtain({ ...base, waitingForScreenShare: true }), false);
  assert.equal(shouldShowFirstFrameCurtain({ ...base, effectiveDelayLock: false }), false);
});


