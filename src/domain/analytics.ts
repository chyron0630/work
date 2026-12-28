import {
  DetectedViolation,
  ReviewStatus,
  TAIWAN_TRAFFIC_LAWS,
  TrafficCounts,
  TrafficFlowLog,
  ViolationSeverity,
} from './taiwanTrafficLaws';

export interface AnalyticsSummary {
  totalVehicles: number;
  totalPedestrians: number;
  totalFlow: number;
  totalViolations: number;
  confirmedViolations: number;
  pendingViolations: number;
  unacknowledgedAlerts: number;
  complianceRate: number;
  estimatedFineExposureMin: number;
  estimatedFineExposureMax: number;
  peakHourLabel: string;
  peakHourVolume: number;
}

export interface CompositionSlice {
  key: keyof TrafficCounts;
  label: string;
  count: number;
  percentage: number;
  color: string;
}

export interface LawBreakdownItem {
  lawCode: string;
  shortLabel: string;
  article: string;
  count: number;
  severity: ViolationSeverity;
  sharePercent: number;
}

export interface ViolationFilterCriteria {
  query: string;
  status: 'all' | ReviewStatus;
  severity: 'all' | ViolationSeverity;
  lawCode: 'all' | string;
}

export function computeTotalCounts(counts: TrafficCounts): number {
  return (
    Math.max(0, counts.cars) +
    Math.max(0, counts.motorcycles) +
    Math.max(0, counts.heavyVehicles) +
    Math.max(0, counts.pedestrians)
  );
}

export type AnalyticsPeriod = 'all' | 'peak' | 'offpeak';

export const PEAK_HOURS_SET = new Set(['07:00', '08:00', '09:00', '17:00', '18:00', '19:00']);

export function extractHourLabelFromTimestamp(timestamp: string): string | null {
  const match = timestamp.match(/(?:T|\s)(\d{2}):\d{2}/);
  if (match) {
    return `${match[1]}:00`;
  }
  const bareMatch = timestamp.match(/^(\d{2}):\d{2}/);
  return bareMatch ? `${bareMatch[1]}:00` : null;
}

export function filterViolationsByPeriod(
  violations: DetectedViolation[],
  period: AnalyticsPeriod
): DetectedViolation[] {
  if (period === 'all') return violations;
  return violations.filter((v) => {
    const hourLabel = extractHourLabelFromTimestamp(v.timestamp);
    if (!hourLabel) return period === 'offpeak';
    const isPeak = PEAK_HOURS_SET.has(hourLabel);
    return period === 'peak' ? isPeak : !isPeak;
  });
}

export function computeCongestionLevel(
  counts: TrafficCounts
): 'smooth' | 'moderate' | 'congested' {
  const weightedLoad =
    counts.cars * 1 + counts.motorcycles * 0.45 + counts.heavyVehicles * 2.2;
  if (weightedLoad >= 24) return 'congested';
  if (weightedLoad >= 12) return 'moderate';
  return 'smooth';
}

export function computeAnalyticsSummary(
  flowLogs: TrafficFlowLog[],
  violations: DetectedViolation[]
): AnalyticsSummary {
  let totalCars = 0;
  let totalMotorcycles = 0;
  let totalHeavy = 0;
  let totalPedestrians = 0;
  let peakHourLabel = '--:--';
  let peakHourVolume = 0;

  for (const log of flowLogs) {
    totalCars += Math.max(0, log.cars);
    totalMotorcycles += Math.max(0, log.motorcycles);
    totalHeavy += Math.max(0, log.heavyVehicles);
    totalPedestrians += Math.max(0, log.pedestrians);
    if (log.totalVolume > peakHourVolume) {
      peakHourVolume = log.totalVolume;
      peakHourLabel = log.hourLabel;
    }
  }

  const totalVehicles = totalCars + totalMotorcycles + totalHeavy;
  const totalFlow = totalVehicles + totalPedestrians;

  const activeViolations = violations.filter((v) => v.status !== 'dismissed');
  const confirmedViolations = violations.filter((v) => v.status === 'confirmed').length;
  const pendingViolations = violations.filter((v) => v.status === 'pending').length;
  const unacknowledgedAlerts = violations.filter(
    (v) => !v.acknowledged && v.status !== 'dismissed'
  ).length;

  let estimatedFineExposureMin = 0;
  let estimatedFineExposureMax = 0;
  for (const v of activeViolations) {
    const law = TAIWAN_TRAFFIC_LAWS.find((l) => l.code === v.lawCode);
    if (law) {
      estimatedFineExposureMin += law.fineMin;
      estimatedFineExposureMax += law.fineMax;
    }
  }

  let complianceRate = 100;
  if (totalFlow > 0 && activeViolations.length > 0) {
    const rawRate = ((totalFlow - activeViolations.length) / totalFlow) * 100;
    complianceRate = Math.max(0, Math.min(99.99, Number(rawRate.toFixed(2))));
  }

  return {
    totalVehicles,
    totalPedestrians,
    totalFlow,
    totalViolations: activeViolations.length,
    confirmedViolations,
    pendingViolations,
    unacknowledgedAlerts,
    complianceRate,
    estimatedFineExposureMin,
    estimatedFineExposureMax,
    peakHourLabel,
    peakHourVolume,
  };
}

export function computeVehicleComposition(flowLogs: TrafficFlowLog[]): CompositionSlice[] {
  const totals: TrafficCounts = {
    cars: 0,
    motorcycles: 0,
    heavyVehicles: 0,
    pedestrians: 0,
  };

  for (const log of flowLogs) {
    totals.cars += Math.max(0, log.cars);
    totals.motorcycles += Math.max(0, log.motorcycles);
    totals.heavyVehicles += Math.max(0, log.heavyVehicles);
    totals.pedestrians += Math.max(0, log.pedestrians);
  }

  const sum = computeTotalCounts(totals);
  const pct = (val: number) => (sum === 0 ? 0 : Number(((val / sum) * 100).toFixed(1)));

  return [
    { key: 'motorcycles', label: '普通重機／機車', count: totals.motorcycles, percentage: pct(totals.motorcycles), color: '#1D4ED8' },
    { key: 'cars', label: '自小客車／計程車', count: totals.cars, percentage: pct(totals.cars), color: '#0F2942' },
    { key: 'pedestrians', label: '過路行人', count: totals.pedestrians, percentage: pct(totals.pedestrians), color: '#0284C7' },
    { key: 'heavyVehicles', label: '公車／大型貨車', count: totals.heavyVehicles, percentage: pct(totals.heavyVehicles), color: '#64748B' },
  ];
}

export function computeLawBreakdown(violations: DetectedViolation[]): LawBreakdownItem[] {
  const active = violations.filter((v) => v.status !== 'dismissed');
  const countsMap = new Map<string, number>();
  for (const v of active) {
    countsMap.set(v.lawCode, (countsMap.get(v.lawCode) ?? 0) + 1);
  }

  const total = active.length;
  const result: LawBreakdownItem[] = [];
  for (const [lawCode, count] of countsMap.entries()) {
    const law = TAIWAN_TRAFFIC_LAWS.find((l) => l.code === lawCode);
    result.push({
      lawCode,
      shortLabel: law?.shortLabel ?? lawCode,
      article: law?.article ?? lawCode,
      count,
      severity: law?.severity ?? 'medium',
      sharePercent: total === 0 ? 0 : Number(((count / total) * 100).toFixed(1)),
    });
  }

  return result.sort((a, b) => b.count - a.count);
}

export function filterViolations(
  violations: DetectedViolation[],
  criteria: ViolationFilterCriteria
): DetectedViolation[] {
  const q = criteria.query.trim().toLowerCase();
  return violations.filter((item) => {
    if (criteria.status !== 'all' && item.status !== criteria.status) {
      return false;
    }
    if (criteria.severity !== 'all' && item.severity !== criteria.severity) {
      return false;
    }
    if (criteria.lawCode !== 'all' && item.lawCode !== criteria.lawCode) {
      return false;
    }
    if (q) {
      const haystack = [
        item.id,
        item.lawCode,
        item.article,
        item.violationTitle,
        item.reason,
        item.cameraId,
        item.cameraName,
        item.notes ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) {
        return false;
      }
    }
    return true;
  });
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeViolationsToCsv(violations: DetectedViolation[]): string {
  const headers = [
    '紀錄編號',
    '監控點位',
    '發生時間',
    '法規代碼',
    '違反條文',
    '違規項目',
    '判定原因',
    '嚴重等級',
    '法定罰鍰範圍',
    '違規記點',
    'AI信心度(%)',
    '覆核狀態',
    '截圖檔案路徑',
  ];

  const statusMap: Record<ReviewStatus, string> = {
    pending: '待覆核',
    confirmed: '已確認舉發',
    dismissed: '排除誤報',
  };

  const severityMap: Record<ViolationSeverity, string> = {
    critical: '重大危險',
    high: '高度違規',
    medium: '一般違規',
  };

  const rows = violations.map((v) =>
    [
      v.id,
      `${v.cameraId} ${v.cameraName}`,
      v.timestamp,
      v.lawCode,
      v.article,
      v.violationTitle,
      v.reason,
      severityMap[v.severity],
      v.fineRange,
      v.penaltyPoints,
      Math.round(v.confidence * 100),
      statusMap[v.status],
      v.screenshotUrl,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  // Prefix UTF-8 BOM so Microsoft Excel on Windows/macOS renders Traditional Chinese cleanly
  return `\uFEFF${headers.map(escapeCsvCell).join(',')}\n${rows.join('\n')}`;
}
