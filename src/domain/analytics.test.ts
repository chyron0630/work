import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAnalyticsSummary,
  computeCongestionLevel,
  computeLawBreakdown,
  computeVehicleComposition,
  extractHourLabelFromTimestamp,
  filterViolations,
  filterViolationsByPeriod,
  serializeViolationsToCsv,
} from './analytics';
import {
  DetectedViolation,
  findLawByCode,
  formatFineRange,
  TrafficFlowLog,
} from './taiwanTrafficLaws';

const sampleLogs: TrafficFlowLog[] = [
  {
    id: 'log-08',
    cameraId: 'NWT0582',
    timestamp: '2026-12-28T08:00:00+08:00',
    hourLabel: '08:00',
    cars: 120,
    motorcycles: 260,
    heavyVehicles: 20,
    pedestrians: 100,
    totalVolume: 500,
    violationCount: 2,
    congestionLevel: 'congested',
  },
  {
    id: 'log-09',
    cameraId: 'NWT0582',
    timestamp: '2026-12-28T09:00:00+08:00',
    hourLabel: '09:00',
    cars: 80,
    motorcycles: 140,
    heavyVehicles: 10,
    pedestrians: 70,
    totalVolume: 300,
    violationCount: 1,
    congestionLevel: 'moderate',
  },
];

const sampleViolations: DetectedViolation[] = [
  {
    id: 'VIO-001',
    cameraId: 'NWT0582',
    cameraName: '中山路1段、新站路',
    timestamp: '2026-12-28 08:14:22',
    lawCode: 'TW-44-2',
    article: '道路交通管理處罰條例第44條第2項',
    violationTitle: '行經行人穿越道未暫停禮讓行人',
    reason: '白色自小客車右轉進入新站路時未暫停禮讓斑馬線行人，距離不足一個車道寬。',
    targetType: 'vehicle',
    severity: 'critical',
    fineRange: 'NT$1,200 – NT$6,000',
    penaltyPoints: 3,
    confidence: 0.94,
    status: 'confirmed',
    screenshotUrl: '/api/evidence/vio-001.jpg',
    boxes: [],
    countsAtCapture: { cars: 8, motorcycles: 14, heavyVehicles: 1, pedestrians: 6 },
    sourceMode: 'live-nwt0582',
    acknowledged: true,
  },
  {
    id: 'VIO-002',
    cameraId: 'NWT0582',
    cameraName: '中山路1段、新站路',
    timestamp: '2026-12-28 08:31:05',
    lawCode: 'TW-60-2-3',
    article: '道路交通管理處罰條例第60條第2項第3款',
    violationTitle: '不遵守標線指示（佔用機車停等區／跨越槽化線）',
    reason: '休旅車停等紅燈時前輪越線，佔用中山路一段機車停等區。',
    targetType: 'vehicle',
    severity: 'high',
    fineRange: 'NT$900 – NT$1,800',
    penaltyPoints: 0,
    confidence: 0.89,
    status: 'pending',
    screenshotUrl: '/api/evidence/vio-002.jpg',
    boxes: [],
    countsAtCapture: { cars: 10, motorcycles: 19, heavyVehicles: 2, pedestrians: 4 },
    sourceMode: 'live-nwt0582',
    acknowledged: false,
  },
  {
    id: 'VIO-003',
    cameraId: 'NWT0582',
    cameraName: '中山路1段、新站路',
    timestamp: '2026-12-28 09:05:11',
    lawCode: 'TW-53-1',
    article: '道路交通管理處罰條例第53條第1項',
    violationTitle: '闖紅燈（直行或違規左轉）',
    reason: '誤判黃燈尾端通過，人工覆核後排除。',
    targetType: 'motorcycle',
    severity: 'critical',
    fineRange: 'NT$1,800 – NT$5,400',
    penaltyPoints: 3,
    confidence: 0.72,
    status: 'dismissed',
    screenshotUrl: '/api/evidence/vio-003.jpg',
    boxes: [],
    countsAtCapture: { cars: 5, motorcycles: 9, heavyVehicles: 1, pedestrians: 3 },
    sourceMode: 'live-nwt0582',
    acknowledged: true,
  },
];

test('taiwanTrafficLaws lookup and fine formatting work accurately', () => {
  const law = findLawByCode('TW-53-1');
  assert.ok(law);
  assert.equal(law.penaltyPoints, 3);
  assert.equal(formatFineRange(law.fineMin, law.fineMax), 'NT$1,800 – NT$5,400');
  assert.equal(formatFineRange(500, 500), 'NT$500');
});

test('computeCongestionLevel classifies traffic density tiers', () => {
  assert.equal(
    computeCongestionLevel({ cars: 4, motorcycles: 4, heavyVehicles: 0, pedestrians: 5 }),
    'smooth'
  );
  assert.equal(
    computeCongestionLevel({ cars: 10, motorcycles: 8, heavyVehicles: 1, pedestrians: 4 }),
    'moderate'
  );
  assert.equal(
    computeCongestionLevel({ cars: 18, motorcycles: 15, heavyVehicles: 2, pedestrians: 10 }),
    'congested'
  );
});

test('computeAnalyticsSummary excludes dismissed violations and computes compliance rate', () => {
  const summary = computeAnalyticsSummary(sampleLogs, sampleViolations);
  assert.equal(summary.totalVehicles, 630);
  assert.equal(summary.totalPedestrians, 170);
  assert.equal(summary.totalFlow, 800);
  assert.equal(summary.totalViolations, 2);
  assert.equal(summary.confirmedViolations, 1);
  assert.equal(summary.pendingViolations, 1);
  assert.equal(summary.unacknowledgedAlerts, 1);
  assert.equal(summary.peakHourLabel, '08:00');
  assert.equal(summary.peakHourVolume, 500);
  assert.equal(summary.complianceRate, 99.75);
  assert.equal(summary.estimatedFineExposureMin, 2100);
  assert.equal(summary.estimatedFineExposureMax, 7800);

  // Even with high traffic flow and 1 violation, compliance rate must never round up to 100%
  const highFlowSummary = computeAnalyticsSummary(
    [{ ...sampleLogs[0], cars: 5000, motorcycles: 5000, heavyVehicles: 0, pedestrians: 0, totalVolume: 10000 }],
    [sampleViolations[0]]
  );
  assert.ok(highFlowSummary.complianceRate < 100);
});

test('computeVehicleComposition calculates accurate percentage shares', () => {
  const slices = computeVehicleComposition(sampleLogs);
  const moto = slices.find((s) => s.key === 'motorcycles');
  assert.ok(moto);
  assert.equal(moto.count, 400);
  assert.equal(moto.percentage, 50);
});

test('computeLawBreakdown ranks active violations by frequency', () => {
  const breakdown = computeLawBreakdown(sampleViolations);
  assert.equal(breakdown.length, 2);
  assert.equal(breakdown[0].sharePercent, 50);
});

test('filterViolations filters by status, severity, lawCode, and query', () => {
  assert.equal(
    filterViolations(sampleViolations, {
      query: '',
      status: 'pending',
      severity: 'all',
      lawCode: 'all',
    }).length,
    1
  );
  assert.equal(
    filterViolations(sampleViolations, {
      query: '斑馬線',
      status: 'all',
      severity: 'critical',
      lawCode: 'TW-44-2',
    }).length,
    1
  );
  assert.equal(
    filterViolations(sampleViolations, {
      query: '不存在的關鍵字',
      status: 'all',
      severity: 'all',
      lawCode: 'all',
    }).length,
    0
  );
});

test('serializeViolationsToCsv includes UTF-8 BOM and escapes commas/quotes', () => {
  const csv = serializeViolationsToCsv([
    {
      ...sampleViolations[0],
      reason: '車輛"未禮讓", 距離過近',
    },
  ]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"車輛""未禮讓"", 距離過近"'));
  assert.ok(csv.includes('已確認舉發'));
});

test('filterViolationsByPeriod splits peak and offpeak violations accurately by timestamp hour', () => {
  assert.equal(extractHourLabelFromTimestamp('2026-12-28 08:14:22'), '08:00');
  assert.equal(extractHourLabelFromTimestamp('2026-12-28T12:08:47+08:00'), '12:00');

  const mixed: DetectedViolation[] = [
    sampleViolations[0], // 08:14 (peak)
    { ...sampleViolations[1], id: 'VIO-OFFPEAK', timestamp: '2026-12-28 12:31:05' }, // 12:31 (offpeak)
  ];

  const peakOnly = filterViolationsByPeriod(mixed, 'peak');
  const offpeakOnly = filterViolationsByPeriod(mixed, 'offpeak');
  assert.equal(peakOnly.length, 1);
  assert.equal(peakOnly[0].id, 'VIO-001');
  assert.equal(offpeakOnly.length, 1);
  assert.equal(offpeakOnly[0].id, 'VIO-OFFPEAK');
  assert.equal(filterViolationsByPeriod(mixed, 'all').length, 2);
});

