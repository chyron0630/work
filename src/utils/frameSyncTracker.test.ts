import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceCommittedPlayhead,
  assignTrackIds,
  CommittedPlayheadState,
  computeAdaptiveDelayMs,
  computeBoxIoU,
  createCarryForwardKeyframe,
  extractLumaGrid,
  interpolateKeyframes,
  LumaFrameMeta,
  propagateBoxesAcrossFrames,
  selectSyncedFrameAndKeyframes,
  SyncedAiKeyframe,
  trackBoxByBlockMatching,
  TrackedBox,
} from './frameSyncTracker';

function makeSyntheticLumaFrame(
  width: number,
  height: number,
  rectX: number,
  rectY: number,
  rectW: number,
  rectH: number
): Uint8Array {
  const luma = new Uint8Array(width * height);
  // Subtle road background gradient
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      luma[y * width + x] = 60 + ((x + y) % 10);
    }
  }
  // High-contrast textured moving vehicle patch
  for (let y = rectY; y < rectY + rectH; y++) {
    for (let x = rectX; x < rectX + rectW; x++) {
      if (x >= 0 && x < width && y >= 0 && y < height) {
        luma[y * width + x] = (x - rectX) % 3 === 0 ? 235 : 195;
      }
    }
  }
  return luma;
}

test('extractLumaGrid computes accurate grayscale luminance from RGBA', () => {
  const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
  const luma = extractLumaGrid(rgba, 2, 1);
  assert.equal(luma.length, 2);
  assert.ok(luma[0] >= 254);
  assert.equal(luma[1], 0);
});

test('computeBoxIoU calculates exact overlap ratio', () => {
  const a = { xmin: 100, ymin: 100, xmax: 200, ymax: 200, label: '機車', isViolation: false };
  const b = { xmin: 150, ymin: 100, xmax: 250, ymax: 200, label: '機車', isViolation: false };
  const iou = computeBoxIoU(a, b);
  assert.ok(Math.abs(iou - 1 / 3) < 0.01);
});

test('assignTrackIds preserves trackId for moving vehicles and assigns new IDs for newcomers', () => {
  const prev: TrackedBox[] = [
    { trackId: 1, xmin: 200, ymin: 400, xmax: 300, ymax: 520, label: '機車', isViolation: false },
    { trackId: 2, xmin: 600, ymin: 300, xmax: 680, ymax: 440, label: '行人', isViolation: false },
  ];
  const next = [
    { xmin: 245, ymin: 410, xmax: 345, ymax: 530, label: '機車', isViolation: false },
    { xmin: 820, ymin: 500, xmax: 920, ymax: 640, label: '小客車', isViolation: false },
  ];
  const { boxes, nextTrackId } = assignTrackIds(prev, next, 3);
  assert.equal(boxes[0].trackId, 1);
  assert.equal(boxes[1].trackId, 3);
  assert.equal(nextTrackId, 4);
});

test('trackBoxByBlockMatching accurately follows a moving vehicle across frames', () => {
  const w = 160;
  const h = 90;
  const prevLuma = makeSyntheticLumaFrame(w, h, 40, 30, 24, 18);
  const nextLuma = makeSyntheticLumaFrame(w, h, 46, 33, 24, 18); // shifted +6px X, +3px Y

  const box: TrackedBox = {
    trackId: 1,
    xmin: Math.round((40 / w) * 1000),
    ymin: Math.round((30 / h) * 1000),
    xmax: Math.round((64 / w) * 1000),
    ymax: Math.round((48 / h) * 1000),
    label: '機車',
    isViolation: false,
  };

  const tracked = trackBoxByBlockMatching(box, prevLuma, nextLuma, w, h, 10);
  const expectedXmin = Math.round((46 / w) * 1000);
  const expectedYmin = Math.round((33 / h) * 1000);
  assert.ok(Math.abs(tracked.xmin - expectedXmin) <= 10, `expected xmin ~${expectedXmin}, got ${tracked.xmin}`);
  assert.ok(Math.abs(tracked.ymin - expectedYmin) <= 15, `expected ymin ~${expectedYmin}, got ${tracked.ymin}`);
});

test('propagateBoxesAcrossFrames tracks smoothly across multiple sequential frames', () => {
  const w = 160;
  const h = 90;
  const frames: LumaFrameMeta[] = [0, 1, 2, 3].map((idx) => ({
    seq: idx + 1,
    timestampMs: 1000 + idx * 100,
    lumaWidth: w,
    lumaHeight: h,
    luma: makeSyntheticLumaFrame(w, h, 30 + idx * 5, 30 + idx * 2, 24, 18),
  }));

  const startBox: TrackedBox = {
    trackId: 7,
    xmin: Math.round((30 / w) * 1000),
    ymin: Math.round((30 / h) * 1000),
    xmax: Math.round((54 / w) * 1000),
    ymax: Math.round((48 / h) * 1000),
    label: '小客車',
    isViolation: false,
  };

  const tracked = propagateBoxesAcrossFrames([startBox], frames, 1, 4);
  const expectedXmin = Math.round((45 / w) * 1000);
  assert.ok(Math.abs(tracked[0].xmin - expectedXmin) <= 18);
});

test('interpolateKeyframes smoothly interpolates matched track positions between k0 and k1', () => {
  const k0: SyncedAiKeyframe = {
    frameSeq: 10,
    timestampMs: 1000,
    counts: { cars: 1, motorcycles: 0, heavyVehicles: 0, pedestrians: 0 },
    trafficLightState: 'green',
    sceneSummary: '順暢',
    latencyMs: 1200,
    boxes: [{ trackId: 1, xmin: 100, ymin: 200, xmax: 200, ymax: 300, label: '小客車', isViolation: false }],
  };
  const k1: SyncedAiKeyframe = {
    ...k0,
    frameSeq: 20,
    timestampMs: 2000,
    boxes: [{ trackId: 1, xmin: 300, ymin: 240, xmax: 400, ymax: 340, label: '小客車', isViolation: false }],
  };

  const mid = interpolateKeyframes(k0, k1, 1500);
  assert.equal(mid.length, 1);
  assert.equal(mid[0].xmin, 200);
  assert.equal(mid[0].ymin, 220);
  assert.equal(mid[0].xmax, 300);
  assert.equal(mid[0].ymax, 320);
});

test('computeAdaptiveDelayMs scales cleanly with inference latency and clamps bounds', () => {
  assert.equal(computeAdaptiveDelayMs(null), 2800);
  assert.equal(computeAdaptiveDelayMs(1200), 2750);
  assert.equal(computeAdaptiveDelayMs(400), 2200);
  assert.equal(computeAdaptiveDelayMs(5000), 6500);
});

test('selectSyncedFrameAndKeyframes identifies lookahead-locked vs optical-tracked states', () => {
  const frames: LumaFrameMeta[] = [1000, 1500, 2000, 2500].map((ts, i) => ({
    seq: i + 1,
    timestampMs: ts,
    lumaWidth: 16,
    lumaHeight: 9,
    luma: new Uint8Array(144),
  }));
  const k0: SyncedAiKeyframe = {
    frameSeq: 1,
    timestampMs: 1000,
    boxes: [],
    counts: { cars: 0, motorcycles: 0, heavyVehicles: 0, pedestrians: 0 },
    trafficLightState: 'unknown',
    sceneSummary: '',
    latencyMs: 1200,
  };
  const k1: SyncedAiKeyframe = { ...k0, frameSeq: 3, timestampMs: 2000 };

  const locked = selectSyncedFrameAndKeyframes(frames, [k0, k1], 1500);
  assert.equal(locked.mode, 'lookahead-locked');
  assert.equal(locked.frame?.seq, 2);
  assert.equal(locked.k0?.frameSeq, 1);
  assert.equal(locked.k1?.frameSeq, 3);

  const forward = selectSyncedFrameAndKeyframes(frames, [k0, k1], 2500);
  assert.equal(forward.mode, 'optical-tracked');
  assert.equal(forward.frame?.seq, 4);
  assert.equal(forward.k0?.frameSeq, 3);
  assert.equal(forward.k1, null);
});

test('selectSyncedFrameAndKeyframes and propagateBoxesAcrossFrames never cross segment epoch boundaries', () => {
  const w = 160;
  const h = 90;
  const frames: LumaFrameMeta[] = [
    { seq: 1, timestampMs: 1000, epoch: 1, lumaWidth: w, lumaHeight: h, luma: makeSyntheticLumaFrame(w, h, 30, 30, 24, 18) },
    { seq: 2, timestampMs: 1500, epoch: 1, lumaWidth: w, lumaHeight: h, luma: makeSyntheticLumaFrame(w, h, 36, 30, 24, 18) },
    { seq: 3, timestampMs: 2000, epoch: 2, lumaWidth: w, lumaHeight: h, luma: makeSyntheticLumaFrame(w, h, 100, 30, 24, 18) },
  ];
  const kEpoch1: SyncedAiKeyframe = {
    frameSeq: 1,
    timestampMs: 1000,
    epoch: 1,
    boxes: [{ trackId: 1, xmin: 188, ymin: 333, xmax: 338, ymax: 533, label: '小客車', isViolation: false }],
    counts: { cars: 1, motorcycles: 0, heavyVehicles: 0, pedestrians: 0 },
    trafficLightState: 'green',
    sceneSummary: '順暢',
    latencyMs: 1200,
  };
  const kEpoch2: SyncedAiKeyframe = {
    ...kEpoch1,
    frameSeq: 3,
    timestampMs: 2000,
    epoch: 2,
    boxes: [{ trackId: 2, xmin: 625, ymin: 333, xmax: 775, ymax: 533, label: '小客車', isViolation: false }],
  };

  // Playhead in epoch 1 must NOT bracket with kEpoch2 from a looped video epoch
  const selEpoch1 = selectSyncedFrameAndKeyframes(frames, [kEpoch1, kEpoch2], 1500);
  assert.equal(selEpoch1.mode, 'optical-tracked');
  assert.equal(selEpoch1.k0?.frameSeq, 1);
  assert.equal(selEpoch1.k1, null);

  // Optical propagation from epoch 1 must stop before epoch 2 frame
  const propagated = propagateBoxesAcrossFrames(kEpoch1.boxes, frames, 1, 3);
  assert.ok(propagated[0].xmin < 300, `expected box to stay in epoch 1, got xmin=${propagated[0].xmin}`);
});

test('advanceCommittedPlayhead never releases frames before first AI keyframe completes and never overshoots latest keyframe', () => {
  const frames: LumaFrameMeta[] = [1000, 1200, 1400, 1600, 1800, 2000].map((ts, i) => ({
    seq: i + 1,
    timestampMs: ts,
    epoch: 1,
    lumaWidth: 16,
    lumaHeight: 9,
    luma: new Uint8Array(144),
  }));

  const initial: CommittedPlayheadState = { playheadMs: null, epoch: null };

  // 1) Before any AI keyframe finishes, NO frame may be released
  const beforeAi = advanceCommittedPlayhead(initial, frames, [], 16);
  assert.equal(beforeAi.mode, 'awaiting-first-ai');
  assert.equal(beforeAi.frame, null);

  // 2) After k0 finishes at t=1000ms (with buffered frames already up to 2000ms),
  //    playhead MUST release ONLY t=1000ms and HOLD there without advancing into unanalyzed frames!
  const k0: SyncedAiKeyframe = {
    frameSeq: 1,
    timestampMs: 1000,
    epoch: 1,
    boxes: [{ trackId: 1, xmin: 100, ymin: 100, xmax: 200, ymax: 200, label: '機車', isViolation: false }],
    counts: { cars: 0, motorcycles: 1, heavyVehicles: 0, pedestrians: 0 },
    trafficLightState: 'green',
    sceneSummary: '順暢',
    latencyMs: 1200,
  };
  const step1 = advanceCommittedPlayhead(initial, frames, [k0], 16);
  assert.equal(step1.mode, 'committed-hold');
  assert.equal(step1.frame?.timestampMs, 1000);
  assert.equal(step1.nextState.playheadMs, 1000);

  // Even after 500ms more wall-clock time without k1, playhead remains locked at t=1000ms
  const stepHold = advanceCommittedPlayhead(step1.nextState, frames, [k0], 100);
  assert.equal(stepHold.mode, 'committed-hold');
  assert.equal(stepHold.frame?.timestampMs, 1000);
  assert.equal(stepHold.nextState.playheadMs, 1000);

  // 3) Once k1 finishes at t=2000ms, playhead smoothly plays through [1000..2000] and clamps cleanly at 2000
  const k1: SyncedAiKeyframe = { ...k0, frameSeq: 6, timestampMs: 2000 };
  const stepPlay = advanceCommittedPlayhead(stepHold.nextState, frames, [k0, k1], 100);
  assert.equal(stepPlay.mode, 'committed-playing');
  assert.equal(stepPlay.k0?.frameSeq, 1);
  assert.equal(stepPlay.k1?.frameSeq, 6);
  assert.ok((stepPlay.nextState.playheadMs ?? 0) > 1000 && (stepPlay.nextState.playheadMs ?? 0) <= 1150);

  // Advance to end of k1 and verify hard clamp at 2000ms
  let st = stepPlay.nextState;
  for (let i = 0; i < 20; i++) {
    st = advanceCommittedPlayhead(st, frames, [k0, k1], 100).nextState;
  }
  assert.equal(st.playheadMs, 2000);
});

test('advanceCommittedPlayhead transitions cleanly across video loop epoch boundaries', () => {
  const frames: LumaFrameMeta[] = [
    { seq: 1, timestampMs: 1000, epoch: 1, lumaWidth: 16, lumaHeight: 9, luma: new Uint8Array(144) },
    { seq: 2, timestampMs: 2000, epoch: 1, lumaWidth: 16, lumaHeight: 9, luma: new Uint8Array(144) },
    { seq: 3, timestampMs: 2500, epoch: 2, lumaWidth: 16, lumaHeight: 9, luma: new Uint8Array(144) },
  ];
  const kEpoch1: SyncedAiKeyframe = {
    frameSeq: 2,
    timestampMs: 2000,
    epoch: 1,
    boxes: [],
    counts: { cars: 1, motorcycles: 0, heavyVehicles: 0, pedestrians: 0 },
    trafficLightState: 'green',
    sceneSummary: '順暢',
    latencyMs: 1000,
  };
  const kEpoch2: SyncedAiKeyframe = { ...kEpoch1, frameSeq: 3, timestampMs: 2500, epoch: 2 };

  const atEndOfEpoch1: CommittedPlayheadState = { playheadMs: 2000, epoch: 1 };
  const transitioned = advanceCommittedPlayhead(atEndOfEpoch1, frames, [kEpoch1, kEpoch2], 33);
  assert.equal(transitioned.nextState.epoch, 2);
  assert.equal(transitioned.frame?.seq, 3);
  assert.equal(transitioned.k0?.frameSeq, 3);
  assert.equal(transitioned.k1, null);
});

test('advanceCommittedPlayhead smoothly optical-coasts during slow AI calls instead of pausing video, and resumes committed-playing when k1 arrives', () => {
  const frames: LumaFrameMeta[] = [1000, 1500, 2000, 2500, 3000, 3500].map((ts, i) => ({
    seq: i + 1,
    timestampMs: ts,
    epoch: 1,
    lumaWidth: 16,
    lumaHeight: 9,
    luma: new Uint8Array(144),
  }));
  const k0: SyncedAiKeyframe = {
    frameSeq: 1,
    timestampMs: 1000,
    epoch: 1,
    boxes: [{ trackId: 1, xmin: 100, ymin: 100, xmax: 200, ymax: 200, label: '機車', isViolation: false }],
    counts: { cars: 0, motorcycles: 1, heavyVehicles: 0, pedestrians: 0 },
    trafficLightState: 'green',
    sceneSummary: '順暢',
    latencyMs: 1200,
  };

  // With maxOpticalCoastMs enabled, playhead advances cleanly past k0 using optical-coast instead of freezing
  let state: CommittedPlayheadState = { playheadMs: 1000, epoch: 1 };
  const stepCoast = advanceCommittedPlayhead(state, frames, [k0], 100, { maxOpticalCoastMs: 2000 });
  assert.equal(stepCoast.mode, 'optical-coast');
  assert.ok((stepCoast.nextState.playheadMs ?? 0) > 1000);
  assert.equal(stepCoast.k0?.frameSeq, 1);

  // Coasting respects the maxOpticalCoastMs ceiling (1000 + 1000 = 2000ms)
  state = stepCoast.nextState;
  for (let i = 0; i < 30; i++) {
    state = advanceCommittedPlayhead(state, frames, [k0], 100, { maxOpticalCoastMs: 1000 }).nextState;
  }
  assert.equal(state.playheadMs, 2000);

  // When AI sync is paused (allowUnboundedLive: true), playhead continues smoothly to newest video frame (3500ms)
  for (let i = 0; i < 30; i++) {
    state = advanceCommittedPlayhead(state, frames, [k0], 100, { allowUnboundedLive: true }).nextState;
  }
  assert.equal(state.playheadMs, 3500);

  // When k1 arrives ahead of playhead, mode seamlessly returns to committed-playing
  const k1: SyncedAiKeyframe = { ...k0, frameSeq: 6, timestampMs: 3500 };
  const resumed = advanceCommittedPlayhead({ playheadMs: 1800, epoch: 1 }, frames, [k0, k1], 100, {
    maxOpticalCoastMs: 8000,
  });
  assert.equal(resumed.mode, 'committed-playing');
  assert.equal(resumed.k0?.frameSeq, 1);
  assert.equal(resumed.k1?.frameSeq, 6);
});

test('createCarryForwardKeyframe advances keyframe timestamp on unchanged frames with zero latency', () => {
  const prevKf: SyncedAiKeyframe = {
    frameSeq: 5,
    timestampMs: 2000,
    epoch: 1,
    boxes: [{ trackId: 2, xmin: 120, ymin: 220, xmax: 260, ymax: 360, label: '小客車', isViolation: false }],
    counts: { cars: 1, motorcycles: 0, heavyVehicles: 0, pedestrians: 0 },
    trafficLightState: 'red',
    sceneSummary: '紅燈停等',
    latencyMs: 1300,
  };
  const carried = createCarryForwardKeyframe(prevKf, { seq: 25, timestampMs: 4000, epoch: 1 });
  assert.equal(carried.frameSeq, 25);
  assert.equal(carried.timestampMs, 4000);
  assert.equal(carried.latencyMs, 0);
  assert.deepEqual(carried.boxes, prevKf.boxes);
});

test('advanceCommittedPlayhead advances into newer epoch frames when AI is paused so looped videos never freeze', () => {
  const frames: LumaFrameMeta[] = [
    { seq: 1, timestampMs: 1000, epoch: 1, lumaWidth: 16, lumaHeight: 9, luma: new Uint8Array(144) },
    { seq: 2, timestampMs: 2000, epoch: 1, lumaWidth: 16, lumaHeight: 9, luma: new Uint8Array(144) },
    { seq: 3, timestampMs: 2500, epoch: 2, lumaWidth: 16, lumaHeight: 9, luma: new Uint8Array(144) },
    { seq: 4, timestampMs: 3000, epoch: 2, lumaWidth: 16, lumaHeight: 9, luma: new Uint8Array(144) },
  ];
  const kEpoch1: SyncedAiKeyframe = {
    frameSeq: 1,
    timestampMs: 1000,
    epoch: 1,
    boxes: [],
    counts: { cars: 1, motorcycles: 0, heavyVehicles: 0, pedestrians: 0 },
    trafficLightState: 'green',
    sceneSummary: '順暢',
    latencyMs: 1000,
  };

  const step = advanceCommittedPlayhead(
    { playheadMs: 2000, epoch: 1 },
    frames,
    [kEpoch1],
    100,
    { allowUnboundedLive: true }
  );
  assert.equal(step.nextState.epoch, 2);
  assert.equal(step.mode, 'optical-coast');
  assert.ok((step.nextState.playheadMs ?? 0) >= 2500);
});




