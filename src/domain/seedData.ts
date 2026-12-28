import {
  CAMERA_METADATA,
  DetectedViolation,
  TrafficFlowLog,
} from './taiwanTrafficLaws.js';

/**
 * Deterministic baseline hourly flow profile modeled after Banqiao Zhongshan Rd. Sec 1 & Xinzhan Rd.
 * (NWT0582 — major commuter corridor adjacent to Banqiao Station & Mega City).
 * New real-time AI scans dynamically increment and append to this dataset.
 */
export function createBaselineFlowLogs(): TrafficFlowLog[] {
  const hourlyPattern: Array<{
    hour: string;
    cars: number;
    motorcycles: number;
    heavy: number;
    pedestrians: number;
    violations: number;
  }> = [
    { hour: '06:00', cars: 64, motorcycles: 112, heavy: 14, pedestrians: 38, violations: 0 },
    { hour: '07:00', cars: 138, motorcycles: 294, heavy: 24, pedestrians: 96, violations: 1 },
    { hour: '08:00', cars: 215, motorcycles: 468, heavy: 31, pedestrians: 184, violations: 3 },
    { hour: '09:00', cars: 176, motorcycles: 325, heavy: 26, pedestrians: 142, violations: 2 },
    { hour: '10:00', cars: 142, motorcycles: 218, heavy: 22, pedestrians: 118, violations: 1 },
    { hour: '11:00', cars: 158, motorcycles: 236, heavy: 25, pedestrians: 154, violations: 1 },
    { hour: '12:00', cars: 184, motorcycles: 288, heavy: 24, pedestrians: 226, violations: 2 },
    { hour: '13:00', cars: 162, motorcycles: 245, heavy: 22, pedestrians: 178, violations: 1 },
    { hour: '14:00', cars: 148, motorcycles: 212, heavy: 20, pedestrians: 135, violations: 0 },
    { hour: '15:00', cars: 155, motorcycles: 229, heavy: 23, pedestrians: 148, violations: 1 },
    { hour: '16:00', cars: 178, motorcycles: 274, heavy: 26, pedestrians: 168, violations: 1 },
    { hour: '17:00', cars: 228, motorcycles: 492, heavy: 34, pedestrians: 246, violations: 3 },
    { hour: '18:00', cars: 246, motorcycles: 534, heavy: 32, pedestrians: 285, violations: 4 },
    { hour: '19:00', cars: 194, motorcycles: 368, heavy: 26, pedestrians: 214, violations: 2 },
  ];

  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dd = String(today.getDate()).padStart(2, '0');

  return hourlyPattern.map((p, idx) => {
    const totalVolume = p.cars + p.motorcycles + p.heavy + p.pedestrians;
    const congestionLevel =
      totalVolume >= 750 ? 'congested' : totalVolume >= 480 ? 'moderate' : 'smooth';
    return {
      id: `baseline-${yyyy}${mm}${dd}-${String(idx + 6).padStart(2, '0')}`,
      cameraId: CAMERA_METADATA.id,
      timestamp: `${yyyy}-${mm}-${dd}T${p.hour}:00+08:00`,
      hourLabel: p.hour,
      cars: p.cars,
      motorcycles: p.motorcycles,
      heavyVehicles: p.heavy,
      pedestrians: p.pedestrians,
      totalVolume,
      violationCount: p.violations,
      congestionLevel,
    };
  });
}

export function createBaselineViolations(): DetectedViolation[] {
  return [
    {
      id: 'VIO-NWT0582-0814',
      cameraId: CAMERA_METADATA.id,
      cameraName: CAMERA_METADATA.name,
      timestamp: '2026-12-28 08:14:22',
      lawCode: 'TW-44-2',
      article: '道路交通管理處罰條例第44條第2項',
      violationTitle: '行經行人穿越道未暫停禮讓行人',
      reason: '深色休旅車自中山路1段右轉進入新站路時，未暫停禮讓已踏入斑馬線之行人，車頭距行人不足一個車道寬。',
      targetType: 'vehicle',
      severity: 'critical',
      fineRange: 'NT$1,200 – NT$6,000',
      penaltyPoints: 3,
      confidence: 0.94,
      status: 'pending',
      screenshotUrl: '/api/cam/snapshot',
      boxes: [
        {
          ymin: 460,
          xmin: 360,
          ymax: 690,
          xmax: 590,
          label: '自小客車 未禮讓行人',
          isViolation: true,
          lawCode: 'TW-44-2',
        },
        {
          ymin: 510,
          xmin: 605,
          ymax: 675,
          xmax: 670,
          label: '斑馬線行人',
          isViolation: false,
        },
      ],
      countsAtCapture: { cars: 9, motorcycles: 18, heavyVehicles: 2, pedestrians: 7 },
      sourceMode: 'live-nwt0582',
      acknowledged: false,
    },
    {
      id: 'VIO-NWT0582-1208',
      cameraId: CAMERA_METADATA.id,
      cameraName: CAMERA_METADATA.name,
      timestamp: '2026-12-28 12:08:47',
      lawCode: 'TW-60-2-3',
      article: '道路交通管理處罰條例第60條第2項第3款',
      violationTitle: '不遵守標線指示（佔用機車停等區／跨越槽化線）',
      reason: '自小客車於路口紅燈停等階段越過停止線，車身前半部明顯佔據白色機車停等區，壓縮機車停等空間。',
      targetType: 'vehicle',
      severity: 'high',
      fineRange: 'NT$900 – NT$1,800',
      penaltyPoints: 0,
      confidence: 0.91,
      status: 'confirmed',
      screenshotUrl: '/api/cam/snapshot',
      boxes: [
        {
          ymin: 540,
          xmin: 210,
          ymax: 760,
          xmax: 455,
          label: '自小客車 佔用機車停等區',
          isViolation: true,
          lawCode: 'TW-60-2-3',
        },
      ],
      countsAtCapture: { cars: 11, motorcycles: 16, heavyVehicles: 1, pedestrians: 9 },
      sourceMode: 'live-nwt0582',
      acknowledged: true,
      notes: '已檢核號誌與地面白線，確認違規事實明確。',
    },
    {
      id: 'VIO-NWT0582-1742',
      cameraId: CAMERA_METADATA.id,
      cameraName: CAMERA_METADATA.name,
      timestamp: '2026-12-28 17:42:15',
      lawCode: 'TW-56-1',
      article: '道路交通管理處罰條例第56條第1項',
      violationTitle: '紅線或交岔路口十公尺內違規停車',
      reason: '白色廂型車違規臨停於路口轉角紅實線區域超過 3 分鐘，造成新站路右轉車流受阻並遮擋視線。',
      targetType: 'vehicle',
      severity: 'high',
      fineRange: 'NT$600 – NT$1,200',
      penaltyPoints: 0,
      confidence: 0.88,
      status: 'pending',
      screenshotUrl: '/api/cam/snapshot',
      boxes: [
        {
          ymin: 420,
          xmin: 640,
          ymax: 630,
          xmax: 870,
          label: '廂型車 紅線違規停車',
          isViolation: true,
          lawCode: 'TW-56-1',
        },
      ],
      countsAtCapture: { cars: 14, motorcycles: 26, heavyVehicles: 2, pedestrians: 12 },
      sourceMode: 'live-nwt0582',
      acknowledged: false,
    },
  ];
}
