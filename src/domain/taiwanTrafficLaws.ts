export type ViolationSeverity = 'critical' | 'high' | 'medium';
export type TargetCategory = 'vehicle' | 'motorcycle' | 'pedestrian';
export type ReviewStatus = 'pending' | 'confirmed' | 'dismissed';

export interface TaiwanTrafficLaw {
  code: string;
  article: string;
  title: string;
  shortLabel: string;
  category: TargetCategory;
  severity: ViolationSeverity;
  fineMin: number;
  fineMax: number;
  penaltyPoints: number;
  description: string;
  aiCriteria: string;
  enabledByDefault: boolean;
}

export interface BoundingBox {
  /** Normalized 0..1000 coordinates [ymin, xmin, ymax, xmax] */
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  label: string;
  isViolation: boolean;
  lawCode?: string;
}

export interface TrafficCounts {
  cars: number;
  motorcycles: number;
  heavyVehicles: number;
  pedestrians: number;
}

export interface DetectedViolation {
  id: string;
  cameraId: string;
  cameraName: string;
  timestamp: string;
  lawCode: string;
  article: string;
  violationTitle: string;
  reason: string;
  targetType: TargetCategory;
  severity: ViolationSeverity;
  fineRange: string;
  penaltyPoints: number;
  confidence: number;
  status: ReviewStatus;
  screenshotUrl: string;
  boxes: BoundingBox[];
  countsAtCapture: TrafficCounts;
  sourceMode: 'live-nwt0582' | 'upload' | 'simulation';
  acknowledged: boolean;
  notes?: string;
}

export interface TrafficFlowLog {
  id: string;
  cameraId: string;
  timestamp: string;
  hourLabel: string;
  cars: number;
  motorcycles: number;
  heavyVehicles: number;
  pedestrians: number;
  totalVolume: number;
  violationCount: number;
  congestionLevel: 'smooth' | 'moderate' | 'congested';
}

export const CAMERA_METADATA = {
  id: 'NWT0582',
  name: '中山路1段、新站路',
  district: '新北市板橋區',
  provider: '新北市政府交通局',
  sourcePageUrl: 'https://tw.live/cam/?id=NWT0582',
  hlsUrl: 'https://cctvatis1.ntpc.gov.tw/hls/C000582/live.m3u8',
  snapshotUpstreamUrl: 'https://assets.tw.live/images/newtaipei/NWT0582.jpg',
} as const;

export const TAIWAN_TRAFFIC_LAWS: TaiwanTrafficLaw[] = [
  {
    code: 'TW-53-1',
    article: '道路交通管理處罰條例第53條第1項',
    title: '闖紅燈（直行或違規左轉）',
    shortLabel: '闖紅燈',
    category: 'vehicle',
    severity: 'critical',
    fineMin: 1800,
    fineMax: 5400,
    penaltyPoints: 3,
    description: '汽車駕駛人行經有燈光號誌管制之交岔路口闖紅燈者，處新臺幣 1,800 元以上 5,400 元以下罰鍰，並記違規點數 3 點。',
    aiCriteria: '紅燈亮起時，車輛前輪或車身明顯超越停止線並持續駛入路口中央或行人穿越道。',
    enabledByDefault: true,
  },
  {
    code: 'TW-44-2',
    article: '道路交通管理處罰條例第44條第2項',
    title: '行經行人穿越道未暫停禮讓行人',
    shortLabel: '未禮讓行人',
    category: 'vehicle',
    severity: 'critical',
    fineMin: 1200,
    fineMax: 6000,
    penaltyPoints: 3,
    description: '汽車駕駛人駕駛汽車行近行人穿越道或其他依法可供行人穿越之交岔路口，有行人穿越時，不暫停讓行人先行通過者，最高罰鍰 6,000 元並接受道安講習。',
    aiCriteria: '斑馬線上已有行人通行，車輛前緣距離行人不足一個車道寬（約 3 公尺）仍強行搶先通過。',
    enabledByDefault: true,
  },
  {
    code: 'TW-45-1-3',
    article: '道路交通管理處罰條例第45條第1項第3款',
    title: '不依規定駛入來車道（逆向／跨越雙黃線）',
    shortLabel: '逆向／跨雙黃線',
    category: 'vehicle',
    severity: 'critical',
    fineMin: 600,
    fineMax: 1800,
    penaltyPoints: 1,
    description: '不依規定駛入來車道或任意跨越分向限制線（雙黃實線）超車、迴轉，危害對向車流安全。',
    aiCriteria: '車輛車輪跨越中央雙黃實線或沿相反行車方向行駛於對向車道。',
    enabledByDefault: true,
  },
  {
    code: 'TW-56-1',
    article: '道路交通管理處罰條例第56條第1項',
    title: '紅線或交岔路口十公尺內違規停車',
    shortLabel: '違規紅線停車',
    category: 'vehicle',
    severity: 'high',
    fineMin: 600,
    fineMax: 1200,
    penaltyPoints: 0,
    description: '在禁止臨時停車處所（紅實線）、交岔路口、公車招呼站十公尺內或人行道違規停車，影響轉彎視距與通行。',
    aiCriteria: '車輛靜止停放於路緣紅線內側、斑馬線上方、槽化線或明顯佔據路口轉角十公尺範圍內。',
    enabledByDefault: true,
  },
  {
    code: 'TW-60-2-3',
    article: '道路交通管理處罰條例第60條第2項第3款',
    title: '不遵守標線指示（佔用機車停等區／跨越槽化線）',
    shortLabel: '佔用機車停等區',
    category: 'vehicle',
    severity: 'high',
    fineMin: 900,
    fineMax: 1800,
    penaltyPoints: 0,
    description: '汽車駕駛人不遵守道路交通標誌、標線、號誌之指示，如紅燈時汽車壓線佔用機車停等區或駛入槽化線。',
    aiCriteria: '自小客車或大型車於路口停等紅燈時，車身進入白色框線標示之機車停等區或槽化島。',
    enabledByDefault: true,
  },
  {
    code: 'TW-48-1-2',
    article: '道路交通管理處罰條例第48條第1項第2款',
    title: '未依標誌標線號誌指示轉彎（違規未兩段式左轉／禁左）',
    shortLabel: '違規轉彎',
    category: 'motorcycle',
    severity: 'high',
    fineMin: 600,
    fineMax: 1800,
    penaltyPoints: 0,
    description: '轉彎時不依標誌、標線、號誌指示，包含普通重型機車未依規定兩段式左轉或未先駛入內外側車道即強行轉彎。',
    aiCriteria: '機車於設有機慢車兩段式左轉標誌路口直接內側左轉，或汽車自外側車道直接跨越車流左轉。',
    enabledByDefault: true,
  },
  {
    code: 'TW-31-6',
    article: '道路交通管理處罰條例第31條第6項',
    title: '機車駕駛人或附載座人未依規定戴安全帽',
    shortLabel: '未戴安全帽',
    category: 'motorcycle',
    severity: 'medium',
    fineMin: 500,
    fineMax: 500,
    penaltyPoints: 0,
    description: '機車駕駛人或附載座人未依規定配戴安全帽者，處駕駛人新臺幣 500 元罰鍰。',
    aiCriteria: '行駛或停等於車道上之機車騎士或後座乘客頭部明顯未配戴安全帽。',
    enabledByDefault: true,
  },
  {
    code: 'TW-78-1',
    article: '道路交通管理處罰條例第78條第1項',
    title: '行人未依標誌標線號誌指示擅自穿越車道',
    shortLabel: '行人違規穿越',
    category: 'pedestrian',
    severity: 'high',
    fineMin: 500,
    fineMax: 500,
    penaltyPoints: 0,
    description: '行人在道路上不依標誌、標線、號誌之指示，或於設有行人穿越道一百公尺範圍內擅自橫越車道、闖紅燈。',
    aiCriteria: '行人於紅燈狀態踏入車道，或避開鄰近斑馬線直接由快慢車道中央橫越馬路。',
    enabledByDefault: true,
  },
];

export function findLawByCode(code: string): TaiwanTrafficLaw | undefined {
  return TAIWAN_TRAFFIC_LAWS.find((law) => law.code === code);
}

export function formatFineRange(min: number, max: number): string {
  if (min === max) {
    return `NT$${min.toLocaleString('en-US')}`;
  }
  return `NT$${min.toLocaleString('en-US')} – NT$${max.toLocaleString('en-US')}`;
}
