import { BoundingBox, TrafficCounts } from '../domain/taiwanTrafficLaws';

export interface TrackedBox extends BoundingBox {
  trackId: number;
}

export interface LumaFrameMeta {
  seq: number;
  timestampMs: number;
  lumaWidth: number;
  lumaHeight: number;
  luma: Uint8Array;
  epoch?: number;
}

export interface SyncedAiKeyframe {
  frameSeq: number;
  timestampMs: number;
  boxes: TrackedBox[];
  counts: TrafficCounts;
  trafficLightState: 'red' | 'green' | 'yellow' | 'unknown';
  sceneSummary: string;
  latencyMs: number;
  epoch?: number;
}

export function clampCoord(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1000, Math.round(val)));
}

/**
 * Converts RGBA ImageData buffer into a compact 1-byte-per-pixel luminance grid
 * for sub-millisecond block-matching object tracking.
 */
export function extractLumaGrid(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8Array {
  const total = width * height;
  const luma = new Uint8Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    luma[i] = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
  }
  return luma;
}

export function computeBoxIoU(a: BoundingBox, b: BoundingBox): number {
  const x1 = Math.max(a.xmin, b.xmin);
  const y1 = Math.max(a.ymin, b.ymin);
  const x2 = Math.min(a.xmax, b.xmax);
  const y2 = Math.min(a.ymax, b.ymax);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const inter = interW * interH;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, (a.xmax - a.xmin) * (a.ymax - a.ymin));
  const areaB = Math.max(1, (b.xmax - b.xmin) * (b.ymax - b.ymin));
  return inter / (areaA + areaB - inter);
}

export function computeBoxCenterDistance(a: BoundingBox, b: BoundingBox): number {
  const ax = (a.xmin + a.xmax) * 0.5;
  const ay = (a.ymin + a.ymax) * 0.5;
  const bx = (b.xmin + b.xmax) * 0.5;
  const by = (b.ymin + b.ymax) * 0.5;
  return Math.hypot(ax - bx, ay - by);
}

/**
 * Associates detections across consecutive AI keyframes using IoU + centroid
 * proximity + label affinity so each moving vehicle/pedestrian keeps a stable trackId.
 */
export function assignTrackIds(
  prevBoxes: TrackedBox[],
  nextRawBoxes: BoundingBox[],
  nextTrackIdStart: number,
  maxDistance: number = 210
): { boxes: TrackedBox[]; nextTrackId: number } {
  if (nextRawBoxes.length === 0) {
    return { boxes: [], nextTrackId: nextTrackIdStart };
  }

  const candidates: Array<{
    prevIdx: number;
    nextIdx: number;
    score: number;
  }> = [];

  for (let p = 0; p < prevBoxes.length; p++) {
    for (let n = 0; n < nextRawBoxes.length; n++) {
      const prev = prevBoxes[p];
      const next = nextRawBoxes[n];
      const dist = computeBoxCenterDistance(prev, next);
      if (dist > maxDistance) continue;

      const iou = computeBoxIoU(prev, next);
      const sameLabel = prev.label === next.label ? 0.25 : 0;
      const proximityScore = 1 - dist / maxDistance;
      // Scale consistency penalizes matching a tiny pedestrian to a large bus
      const areaP = Math.max(1, (prev.xmax - prev.xmin) * (prev.ymax - prev.ymin));
      const areaN = Math.max(1, (next.xmax - next.xmin) * (next.ymax - next.ymin));
      const sizeRatio = Math.min(areaP, areaN) / Math.max(areaP, areaN);
      if (sizeRatio < 0.22 && iou < 0.1) continue;

      const score = iou * 2.0 + proximityScore * 1.1 + sameLabel + sizeRatio * 0.25;
      candidates.push({ prevIdx: p, nextIdx: n, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const usedPrev = new Set<number>();
  const matchedTrackIdByNext = new Map<number, number>();

  for (const cand of candidates) {
    if (usedPrev.has(cand.prevIdx) || matchedTrackIdByNext.has(cand.nextIdx)) {
      continue;
    }
    usedPrev.add(cand.prevIdx);
    matchedTrackIdByNext.set(cand.nextIdx, prevBoxes[cand.prevIdx].trackId);
  }

  let nextId = nextTrackIdStart;
  const assigned: TrackedBox[] = nextRawBoxes.map((raw, idx) => {
    const existingId = matchedTrackIdByNext.get(idx);
    const trackId = existingId !== undefined ? existingId : nextId++;
    return {
      ...raw,
      ymin: clampCoord(raw.ymin),
      xmin: clampCoord(raw.xmin),
      ymax: clampCoord(raw.ymax),
      xmax: clampCoord(raw.xmax),
      trackId,
    };
  });

  return { boxes: assigned, nextTrackId: nextId };
}

/**
 * Tracks a single bounding box from prevLuma -> nextLuma using coarse-to-fine
 * Sum of Absolute Differences (SAD) template block matching on a downsampled
 * luminance grid (e.g. 160x90). Runs in <0.15ms per box.
 */
export function trackBoxByBlockMatching(
  box: TrackedBox,
  prevLuma: Uint8Array,
  nextLuma: Uint8Array,
  width: number,
  height: number,
  maxSearchPx: number = 10
): TrackedBox {
  const x0Full = Math.max(0, Math.min(width - 2, Math.floor((box.xmin / 1000) * width)));
  const y0Full = Math.max(0, Math.min(height - 2, Math.floor((box.ymin / 1000) * height)));
  const x1Full = Math.max(x0Full + 2, Math.min(width, Math.ceil((box.xmax / 1000) * width)));
  const y1Full = Math.max(y0Full + 2, Math.min(height, Math.ceil((box.ymax / 1000) * height)));

  const boxW = x1Full - x0Full;
  const boxH = y1Full - y0Full;
  if (boxW < 3 || boxH < 3) {
    return box;
  }

  // Focus template on inner 80% core of the object to avoid background bleed
  const padX = boxW >= 8 ? Math.floor(boxW * 0.1) : 0;
  const padY = boxH >= 8 ? Math.floor(boxH * 0.1) : 0;
  const tx0 = x0Full + padX;
  const ty0 = y0Full + padY;
  const tx1 = Math.max(tx0 + 2, x1Full - padX);
  const ty1 = Math.max(ty0 + 2, y1Full - padY);

  const stepX = tx1 - tx0 > 18 ? 2 : 1;
  const stepY = ty1 - ty0 > 14 ? 2 : 1;

  const evalSad = (dx: number, dy: number): number => {
    const nx0 = tx0 + dx;
    const ny0 = ty0 + dy;
    const nx1 = tx1 + dx;
    const ny1 = ty1 + dy;
    if (nx0 < 0 || ny0 < 0 || nx1 > width || ny1 > height) {
      return Number.POSITIVE_INFINITY;
    }
    let sum = 0;
    let count = 0;
    for (let y = ty0; y < ty1; y += stepY) {
      const prevRow = y * width;
      const nextRow = (y + dy) * width;
      for (let x = tx0; x < tx1; x += stepX) {
        sum += Math.abs(prevLuma[prevRow + x] - nextLuma[nextRow + x + dx]);
        count++;
      }
    }
    if (count === 0) return Number.POSITIVE_INFINITY;
    // Slight stationary regularization prevents micro-jitter on parked vehicles
    return sum / count + 0.28 * (Math.abs(dx) + Math.abs(dy));
  };

  const zeroCost = evalSad(0, 0);
  let bestCost = zeroCost;
  let bestDx = 0;
  let bestDy = 0;

  // Coarse 2px pass
  for (let dy = -maxSearchPx; dy <= maxSearchPx; dy += 2) {
    for (let dx = -maxSearchPx; dx <= maxSearchPx; dx += 2) {
      const cost = evalSad(dx, dy);
      if (cost < bestCost) {
        bestCost = cost;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  // Fine 1px neighborhood refinement around coarse winner
  const coarseDx = bestDx;
  const coarseDy = bestDy;
  for (let dy = coarseDy - 1; dy <= coarseDy + 1; dy++) {
    for (let dx = coarseDx - 1; dx <= coarseDx + 1; dx++) {
      if (Math.abs(dx) > maxSearchPx || Math.abs(dy) > maxSearchPx) continue;
      const cost = evalSad(dx, dy);
      if (cost < bestCost) {
        bestCost = cost;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  // Require clear improvement over stationary position & bounded appearance mismatch
  if ((bestDx === 0 && bestDy === 0) || bestCost > 48 || zeroCost - bestCost < 0.6) {
    return box;
  }

  const shiftXNorm = (bestDx / width) * 1000;
  const shiftYNorm = (bestDy / height) * 1000;
  const normW = box.xmax - box.xmin;
  const normH = box.ymax - box.ymin;
  const nextXmin = Math.max(0, Math.min(1000 - normW, box.xmin + shiftXNorm));
  const nextYmin = Math.max(0, Math.min(1000 - normH, box.ymin + shiftYNorm));

  return {
    ...box,
    xmin: clampCoord(nextXmin),
    ymin: clampCoord(nextYmin),
    xmax: clampCoord(nextXmin + normW),
    ymax: clampCoord(nextYmin + normH),
  };
}

/**
 * Propagates a set of bounding boxes across sequential buffered luma frames
 * so boxes smoothly follow moving vehicles on every intermediate video frame.
 */
export function propagateBoxesAcrossFrames(
  initialBoxes: TrackedBox[],
  frames: LumaFrameMeta[],
  startSeq: number,
  targetSeq: number
): TrackedBox[] {
  if (initialBoxes.length === 0 || targetSeq <= startSeq) {
    return initialBoxes;
  }

  const startIdx = frames.findIndex((f) => f.seq >= startSeq);
  if (startIdx < 0) return initialBoxes;

  const startEpoch = frames[startIdx].epoch ?? 0;
  let currentBoxes = initialBoxes;
  for (let i = startIdx; i < frames.length - 1; i++) {
    const curr = frames[i];
    const next = frames[i + 1];
    if (curr.seq >= targetSeq) break;
    if ((curr.epoch ?? 0) !== startEpoch || (next.epoch ?? 0) !== startEpoch) {
      break;
    }
    if (curr.lumaWidth !== next.lumaWidth || curr.lumaHeight !== next.lumaHeight) {
      continue;
    }
    currentBoxes = currentBoxes.map((box) =>
      trackBoxByBlockMatching(box, curr.luma, next.luma, curr.lumaWidth, curr.lumaHeight)
    );
    if (next.seq >= targetSeq) break;
  }

  return currentBoxes;
}

/**
 * Smoothly blends matched objects between two bracketing AI keyframes (k0 -> k1)
 * using lookahead interpolation, optionally blended with optical-flow forward tracking
 * for accurate curved trajectories.
 */
export function interpolateKeyframes(
  k0: SyncedAiKeyframe,
  k1: SyncedAiKeyframe,
  playTimestampMs: number,
  forwardTrackedFromK0?: TrackedBox[]
): TrackedBox[] {
  const span = Math.max(1, k1.timestampMs - k0.timestampMs);
  const alpha = Math.max(0, Math.min(1, (playTimestampMs - k0.timestampMs) / span));

  const k1ById = new Map<number, TrackedBox>();
  for (const box of k1.boxes) {
    k1ById.set(box.trackId, box);
  }
  const trackedById = new Map<number, TrackedBox>();
  if (forwardTrackedFromK0) {
    for (const box of forwardTrackedFromK0) {
      trackedById.set(box.trackId, box);
    }
  }

  const result: TrackedBox[] = [];
  const emittedIds = new Set<number>();

  for (const b0 of k0.boxes) {
    const b1 = k1ById.get(b0.trackId);
    const bTracked = trackedById.get(b0.trackId);
    if (b1) {
      // Exact linear trajectory between AI ground-truth k0 and lookahead k1
      const linXmin = b0.xmin + (b1.xmin - b0.xmin) * alpha;
      const linYmin = b0.ymin + (b1.ymin - b0.ymin) * alpha;
      const linXmax = b0.xmax + (b1.xmax - b0.xmax) * alpha;
      const linYmax = b0.ymax + (b1.ymax - b0.ymax) * alpha;

      // Blend optical tracker most in the middle of the interval (bell curve 4*a*(1-a)),
      // while snapping cleanly to ground-truth k0 at alpha=0 and k1 at alpha=1!
      const flowWeight = bTracked ? 0.72 * (4 * alpha * (1 - alpha)) : 0;
      const finalXmin = bTracked ? linXmin * (1 - flowWeight) + bTracked.xmin * flowWeight : linXmin;
      const finalYmin = bTracked ? linYmin * (1 - flowWeight) + bTracked.ymin * flowWeight : linYmin;
      const finalXmax = bTracked ? linXmax * (1 - flowWeight) + bTracked.xmax * flowWeight : linXmax;
      const finalYmax = bTracked ? linYmax * (1 - flowWeight) + bTracked.ymax * flowWeight : linYmax;

      result.push({
        ...b0,
        label: alpha >= 0.5 ? b1.label : b0.label,
        isViolation: b0.isViolation || b1.isViolation,
        lawCode: b1.lawCode || b0.lawCode,
        xmin: clampCoord(finalXmin),
        ymin: clampCoord(finalYmin),
        xmax: clampCoord(finalXmax),
        ymax: clampCoord(finalYmax),
      });
      emittedIds.add(b0.trackId);
    } else if (alpha < 0.72) {
      // Object exited before k1: keep tracking forward smoothly until near k1
      result.push(bTracked ?? b0);
      emittedIds.add(b0.trackId);
    }
  }

  // Newly entered objects in k1 appear smoothly once playhead approaches k1
  if (alpha >= 0.65) {
    for (const b1 of k1.boxes) {
      if (!emittedIds.has(b1.trackId)) {
        result.push(b1);
      }
    }
  }

  return result;
}

/**
 * Computes the adaptive display delay (ms) so AI inference completes BEFORE
 * the delayed playhead renders each frame, guaranteeing zero-drift box lock.
 */
export function computeAdaptiveDelayMs(
  lastLatencyMs: number | null,
  minDelayMs: number = 2200,
  maxDelayMs: number = 6500
): number {
  if (lastLatencyMs === null || !Number.isFinite(lastLatencyMs) || lastLatencyMs <= 0) {
    return 2800;
  }
  // 1.75x latency + 650ms headroom ensures bracketing keyframe k1 arrives in time
  const target = Math.round(lastLatencyMs * 1.75 + 650);
  return Math.max(minDelayMs, Math.min(maxDelayMs, target));
}

/**
 * Selects the buffered frame matching playTimestampMs and finds the bracketing
 * AI keyframes (k0 <= playTime <= k1) for exact frame-locked display.
 */
export function selectSyncedFrameAndKeyframes<T extends LumaFrameMeta>(
  frames: T[],
  keyframes: SyncedAiKeyframe[],
  playTimestampMs: number
): {
  frame: T | null;
  k0: SyncedAiKeyframe | null;
  k1: SyncedAiKeyframe | null;
  mode: 'lookahead-locked' | 'optical-tracked' | 'keyframe-hold' | 'buffering';
} {
  if (frames.length === 0) {
    return { frame: null, k0: null, k1: null, mode: 'buffering' };
  }

  // Find buffered frame closest to playTimestampMs (preferring <= playTimestampMs)
  let selectedFrame = frames[0];
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].timestampMs <= playTimestampMs) {
      selectedFrame = frames[i];
    } else {
      break;
    }
  }

  const frameEpoch = selectedFrame.epoch ?? 0;
  const sameEpochKeyframes = keyframes.filter((kf) => (kf.epoch ?? 0) === frameEpoch);

  if (sameEpochKeyframes.length === 0) {
    return { frame: selectedFrame, k0: null, k1: null, mode: 'buffering' };
  }

  let k0: SyncedAiKeyframe | null = null;
  let k1: SyncedAiKeyframe | null = null;

  for (const kf of sameEpochKeyframes) {
    if (kf.timestampMs <= selectedFrame.timestampMs) {
      k0 = kf;
    } else if (!k1) {
      k1 = kf;
    }
  }

  if (k0 && k1 && k1.timestampMs - k0.timestampMs <= 7000) {
    return { frame: selectedFrame, k0, k1, mode: 'lookahead-locked' };
  }
  if (k0) {
    return { frame: selectedFrame, k0, k1: null, mode: 'optical-tracked' };
  }
  // Playhead is slightly behind the very first keyframe in this segment: hold first keyframe once close
  const firstKf = sameEpochKeyframes[0];
  if (firstKf && firstKf.timestampMs - selectedFrame.timestampMs <= 2000) {
    return { frame: selectedFrame, k0: firstKf, k1: null, mode: 'keyframe-hold' };
  }
  return { frame: selectedFrame, k0: null, k1: null, mode: 'buffering' };
}

export interface CommittedPlayheadState {
  playheadMs: number | null;
  epoch: number | null;
}

export interface CommittedPlayheadOptions {
  /**
   * Maximum milliseconds the playhead may smoothly coast ahead of latestInEpoch
   * using optical-flow forward tracking while awaiting a slow AI response
   * (0 = strict hard stop at latestInEpoch).
   */
  maxOpticalCoastMs?: number;
  /**
   * When true (e.g. user paused AI recognition), allow playhead to keep
   * advancing smoothly across buffered frames so the live video never freezes.
   */
  allowUnboundedLive?: boolean;
}

export interface CommittedPlayheadStep<T extends LumaFrameMeta> {
  nextState: CommittedPlayheadState;
  frame: T | null;
  k0: SyncedAiKeyframe | null;
  k1: SyncedAiKeyframe | null;
  mode: 'committed-playing' | 'optical-coast' | 'committed-hold' | 'awaiting-first-ai';
  bufferAheadMs: number;
  playbackRate: number;
}

/**
 * Clones the most recent AI keyframe onto a newly captured visually-identical
 * video frame so skipping redundant Gemini API calls never starves or pauses
 * the committed playhead.
 */
export function createCarryForwardKeyframe(
  prevKf: SyncedAiKeyframe,
  nextFrame: Pick<LumaFrameMeta, 'seq' | 'timestampMs' | 'epoch'>,
  trackedBoxes?: TrackedBox[]
): SyncedAiKeyframe {
  return {
    ...prevKf,
    frameSeq: nextFrame.seq,
    timestampMs: nextFrame.timestampMs,
    epoch: nextFrame.epoch ?? prevKf.epoch ?? 0,
    boxes: trackedBoxes ?? prevKf.boxes,
    latencyMs: 0,
  };
}

function findBestFrameAtOrBefore<T extends LumaFrameMeta>(
  frames: T[],
  targetTimestampMs: number
): T | null {
  if (frames.length === 0) return null;
  let chosen = frames[0];
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].timestampMs <= targetTimestampMs) {
      chosen = frames[i];
    } else {
      break;
    }
  }
  return chosen;
}

/**
 * Commit-before-display playhead controller with anti-freeze optical coasting.
 * Hard invariant: NEVER releases any frame before the first AI keyframe completes.
 * Smoothly plays recognized [k0 .. k1] intervals with gentle cushion pacing, and
 * when maxOpticalCoastMs > 0 (or allowUnboundedLive is true), coasts forward
 * smoothly via optical tracking instead of freezing video playback during slow AI spikes.
 */
export function advanceCommittedPlayhead<T extends LumaFrameMeta>(
  state: CommittedPlayheadState,
  frames: T[],
  keyframes: SyncedAiKeyframe[],
  dtMs: number,
  options?: CommittedPlayheadOptions
): CommittedPlayheadStep<T> {
  if (frames.length === 0 || keyframes.length === 0) {
    return {
      nextState: state,
      frame: null,
      k0: null,
      k1: null,
      mode: 'awaiting-first-ai',
      bufferAheadMs: 0,
      playbackRate: 0,
    };
  }

  const maxOpticalCoastMs = Math.max(0, options?.maxOpticalCoastMs ?? 0);
  const allowUnboundedLive = Boolean(options?.allowUnboundedLive);

  const oldestFrameTs = frames[0].timestampMs;
  const backedKeyframes = keyframes.filter((kf) => kf.timestampMs >= oldestFrameTs - 250);
  const usableKeyframes =
    backedKeyframes.length > 0 ? backedKeyframes : [keyframes[keyframes.length - 1]];

  // Initialize playhead cleanly on the earliest backed committed keyframe
  if (state.playheadMs === null || state.epoch === null) {
    const firstKf = usableKeyframes[0];
    const startEpoch = firstKf.epoch ?? 0;
    const epochFrames = frames.filter((f) => (f.epoch ?? 0) === startEpoch);
    const candidateFrames = epochFrames.length > 0 ? epochFrames : frames;
    const frame = findBestFrameAtOrBefore(candidateFrames, firstKf.timestampMs);
    const sameEpochKfs = usableKeyframes.filter((kf) => (kf.epoch ?? 0) === startEpoch);
    const nextKf = sameEpochKfs.length > 1 ? sameEpochKfs[1] : null;
    const latestInEpoch = sameEpochKfs[sameEpochKfs.length - 1];
    const bufferAheadMs = Math.max(0, latestInEpoch.timestampMs - firstKf.timestampMs);
    const newestFrameTs = candidateFrames[candidateFrames.length - 1].timestampMs;
    const canCoastInitial =
      !nextKf &&
      (allowUnboundedLive || maxOpticalCoastMs > 0) &&
      newestFrameTs > firstKf.timestampMs + 50;
    return {
      nextState: { playheadMs: firstKf.timestampMs, epoch: startEpoch },
      frame,
      k0: firstKf,
      k1: nextKf,
      mode: nextKf ? 'committed-playing' : canCoastInitial ? 'optical-coast' : 'committed-hold',
      bufferAheadMs,
      playbackRate: nextKf ? 1.0 : canCoastInitial ? 0.85 : 0,
    };
  }

  let activeEpoch = state.epoch;
  let currentPlayheadMs = state.playheadMs;
  let epochKeyframes = usableKeyframes.filter((kf) => (kf.epoch ?? 0) === activeEpoch);
  let latestInEpoch = epochKeyframes.length > 0 ? epochKeyframes[epochKeyframes.length - 1] : null;

  // Cleanly transition to a newer epoch (e.g. after video loop) once the old epoch finishes
  const newerEpochKf = usableKeyframes.find((kf) => (kf.epoch ?? 0) > activeEpoch);
  if (!latestInEpoch || (newerEpochKf && currentPlayheadMs >= latestInEpoch.timestampMs - 15)) {
    const targetKf = newerEpochKf ?? usableKeyframes[usableKeyframes.length - 1];
    activeEpoch = targetKf.epoch ?? 0;
    currentPlayheadMs = targetKf.timestampMs;
    epochKeyframes = usableKeyframes.filter((kf) => (kf.epoch ?? 0) === activeEpoch);
    latestInEpoch = epochKeyframes[epochKeyframes.length - 1];
  }

  let epochFrames = frames.filter((f) => (f.epoch ?? 0) === activeEpoch);
  let candidateFrames = epochFrames.length > 0 ? epochFrames : frames;
  let newestFrameTs = candidateFrames[candidateFrames.length - 1].timestampMs;

  // If the current epoch's video frames are exhausted and newer-epoch frames are already arriving
  // (e.g. uploaded video looped while AI is paused or between scans), transition cleanly instead of freezing
  const newerEpochFrame = frames.find((f) => (f.epoch ?? 0) > activeEpoch);
  if (
    newerEpochFrame &&
    currentPlayheadMs >= newestFrameTs - 15 &&
    (allowUnboundedLive ||
      (maxOpticalCoastMs > 0 &&
        frames[frames.length - 1].timestampMs - newestFrameTs > 400))
  ) {
    activeEpoch = newerEpochFrame.epoch ?? activeEpoch + 1;
    currentPlayheadMs = newerEpochFrame.timestampMs;
    epochFrames = frames.filter((f) => (f.epoch ?? 0) === activeEpoch);
    candidateFrames = epochFrames.length > 0 ? epochFrames : frames;
    newestFrameTs = candidateFrames[candidateFrames.length - 1].timestampMs;
    const nextEpochKfs = usableKeyframes.filter((kf) => (kf.epoch ?? 0) === activeEpoch);
    if (nextEpochKfs.length > 0) {
      epochKeyframes = nextEpochKfs;
      latestInEpoch = nextEpochKfs[nextEpochKfs.length - 1];
    }
  }

  const sameEpochLatest = (latestInEpoch.epoch ?? 0) === activeEpoch;
  const coastAnchorMs = sameEpochLatest
    ? latestInEpoch.timestampMs
    : candidateFrames[0].timestampMs;

  // Determine playback ceiling: strict latestInEpoch by default, or bounded optical-coast window when enabled
  const maxCeilingMs = allowUnboundedLive
    ? Math.max(latestInEpoch.timestampMs, newestFrameTs)
    : maxOpticalCoastMs > 0
    ? Math.min(newestFrameTs, coastAnchorMs + maxOpticalCoastMs)
    : latestInEpoch.timestampMs;

  // Keep playhead within valid backed range of this epoch without jumping past maxCeilingMs
  const minValidTs = sameEpochLatest
    ? Math.max(candidateFrames[0].timestampMs, epochKeyframes[0].timestampMs)
    : candidateFrames[0].timestampMs;
  if (currentPlayheadMs < minValidTs) {
    currentPlayheadMs = minValidTs;
  }
  if (currentPlayheadMs > maxCeilingMs) {
    currentPlayheadMs = maxCeilingMs;
  }

  const cushionBeforeStep = sameEpochLatest
    ? Math.max(0, latestInEpoch.timestampMs - currentPlayheadMs)
    : 0;
  const safeDt = Math.max(0, Math.min(100, Number.isFinite(dtMs) ? dtMs : 0));

  let playbackRate = 0;
  let nextPlayheadMs = currentPlayheadMs;
  let isCoasting = false;

  if (cushionBeforeStep > 1) {
    if (cushionBeforeStep < 900) {
      playbackRate = 0.78;
    } else if (cushionBeforeStep > 4500) {
      playbackRate = 1.15;
    } else {
      playbackRate = 1.0;
    }
    nextPlayheadMs = Math.min(latestInEpoch.timestampMs, currentPlayheadMs + safeDt * playbackRate);
  } else if (currentPlayheadMs < maxCeilingMs - 1) {
    // Smoothly coast forward on buffered video frames using optical tracking instead of pausing
    isCoasting = true;
    playbackRate = allowUnboundedLive ? 1.0 : 0.85;
    nextPlayheadMs = Math.min(maxCeilingMs, currentPlayheadMs + safeDt * playbackRate);
  }

  const selectedFrame = findBestFrameAtOrBefore(candidateFrames, nextPlayheadMs);
  const effectiveTs = selectedFrame
    ? Math.min(selectedFrame.timestampMs, maxCeilingMs)
    : nextPlayheadMs;

  let k0: SyncedAiKeyframe = epochKeyframes[0];
  let k1: SyncedAiKeyframe | null = null;
  if (sameEpochLatest) {
    for (const kf of epochKeyframes) {
      if (kf.timestampMs <= effectiveTs) {
        k0 = kf;
      } else if (!k1) {
        k1 = kf;
      }
    }
  } else {
    k0 = latestInEpoch;
    k1 = null;
  }

  // Only interpolate across reasonable keyframe gaps (up to 15.5s for 15s sync mode)
  if (k1 && k1.timestampMs - k0.timestampMs > 15_500) {
    k1 = null;
  }

  const remainingBufferMs = sameEpochLatest
    ? Math.max(0, latestInEpoch.timestampMs - nextPlayheadMs)
    : 0;
  const mode: CommittedPlayheadStep<T>['mode'] =
    isCoasting || (playbackRate > 0 && !k1 && (!sameEpochLatest || effectiveTs > latestInEpoch.timestampMs))
      ? 'optical-coast'
      : playbackRate > 0 && k1
      ? 'committed-playing'
      : 'committed-hold';

  return {
    nextState: { playheadMs: nextPlayheadMs, epoch: activeEpoch },
    frame: selectedFrame,
    k0,
    k1,
    mode,
    bufferAheadMs: remainingBufferMs,
    playbackRate,
  };
}


