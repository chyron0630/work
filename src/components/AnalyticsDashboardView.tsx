import React, { useMemo, useState } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { FileSpreadsheet } from 'lucide-react';
import {
  DetectedViolation,
  TrafficFlowLog,
} from '../domain/taiwanTrafficLaws';
import {
  AnalyticsPeriod,
  computeAnalyticsSummary,
  computeLawBreakdown,
  computeVehicleComposition,
  filterViolationsByPeriod,
  PEAK_HOURS_SET,
  serializeViolationsToCsv,
} from '../domain/analytics';

interface AnalyticsDashboardViewProps {
  flowLogs: TrafficFlowLog[];
  violations: DetectedViolation[];
}

const CONGESTION_TEXT: Record<TrafficFlowLog['congestionLevel'], string> = {
  smooth: '順暢',
  moderate: '車多',
  congested: '壅塞',
};

export const AnalyticsDashboardView: React.FC<AnalyticsDashboardViewProps> = ({
  flowLogs,
  violations,
}) => {
  const [period, setPeriod] = useState<AnalyticsPeriod>('all');

  const scopedLogs = useMemo(() => {
    if (period === 'all') return flowLogs;
    return flowLogs.filter((l) =>
      period === 'peak' ? PEAK_HOURS_SET.has(l.hourLabel) : !PEAK_HOURS_SET.has(l.hourLabel)
    );
  }, [flowLogs, period]);

  const scopedViolations = useMemo(
    () => filterViolationsByPeriod(violations, period),
    [violations, period]
  );

  const summary = useMemo(
    () => computeAnalyticsSummary(scopedLogs, scopedViolations),
    [scopedLogs, scopedViolations]
  );

  const composition = useMemo(
    () => computeVehicleComposition(scopedLogs),
    [scopedLogs]
  );

  const lawBreakdown = useMemo(
    () => computeLawBreakdown(scopedViolations),
    [scopedViolations]
  );

  const handleExportCsv = () => {
    const csv = serializeViolationsToCsv(scopedViolations);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `NWT0582_交通違規數據報表_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="space-y-6">
      {/* Period Selector & Export Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="統計時段篩選"
          className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
        >
          {(
            [
              ['all', '全日統計'],
              ['peak', '尖峰通勤時段'],
              ['offpeak', '離峰時段'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setPeriod(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                period === key
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F2942] rounded-lg hover:bg-[#163a5c] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
          匯出違規分析報表 (CSV)
        </button>
      </div>

      {/* 4-Column KPI Summary Strip */}
      <section className="bg-white border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
        <div className="p-5">
          <div className="text-xs text-slate-500">累計監測總人車流</div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold text-slate-900 font-mono-tabular">
              {summary.totalFlow.toLocaleString('en-US')}
            </span>
            <span className="text-xs text-slate-500">車次／人次</span>
          </div>
          <div className="mt-1 text-xs text-slate-500 font-mono-tabular">
            尖峰時段 {summary.peakHourLabel}（{summary.peakHourVolume.toLocaleString('en-US')}）
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-500">有效違規偵測件數</div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold text-red-700 font-mono-tabular">
              {summary.totalViolations}
            </span>
            <span className="text-xs text-slate-500">件</span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            已確認舉發 {summary.confirmedViolations} 件 · 待覆核 {summary.pendingViolations} 件
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-500">路口整體守法率</div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold text-emerald-700 font-mono-tabular">
              {summary.complianceRate}%
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            依據台灣道路交通管理處罰條例核算
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-500">法定預估罰鍰區間</div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className="text-xl font-semibold text-slate-900 font-mono-tabular">
              NT${summary.estimatedFineExposureMin.toLocaleString('en-US')}
            </span>
            <span className="text-xs text-slate-400">–</span>
            <span className="text-sm font-medium text-slate-700 font-mono-tabular">
              {summary.estimatedFineExposureMax.toLocaleString('en-US')}
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            不含已排除誤報案件
          </div>
        </div>
      </section>

      {/* Charts Row */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Hourly Traffic Flow & Violation Trend Chart */}
        <section className="xl:col-span-8 bg-white border border-slate-200 rounded-xl p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-slate-900">
              分時交通流量與違規趨勢（NWT0582 中山路1段、新站路）
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              左側縱軸為各時段人車流量（車次／人次），右側紅線為該時段違規件數
            </p>
          </div>
          <div className="h-[320px] w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={280}>
              <ComposedChart
                data={scopedLogs}
                margin={{ top: 10, right: 12, left: -12, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis
                  dataKey="hourLabel"
                  tick={{ fontSize: 12, fill: '#64748b' }}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="left"
                  tick={{ fontSize: 12, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  allowDecimals={false}
                  tick={{ fontSize: 12, fill: '#b91c1c' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#ffffff',
                    borderColor: '#e2e8f0',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                <Bar
                  yAxisId="left"
                  dataKey="motorcycles"
                  name="機車"
                  stackId="flow"
                  fill="#1D4ED8"
                  radius={[0, 0, 0, 0]}
                />
                <Bar
                  yAxisId="left"
                  dataKey="cars"
                  name="自小客車"
                  stackId="flow"
                  fill="#0F2942"
                />
                <Bar
                  yAxisId="left"
                  dataKey="pedestrians"
                  name="行人"
                  stackId="flow"
                  fill="#0284C7"
                />
                <Bar
                  yAxisId="left"
                  dataKey="heavyVehicles"
                  name="大型車"
                  stackId="flow"
                  fill="#94A3B8"
                  radius={[4, 4, 0, 0]}
                />
                <Line
                  yAxisId="right"
                  type="monotone"
                  dataKey="violationCount"
                  name="違規件數"
                  stroke="#DC2626"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: '#DC2626' }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Vehicle & Pedestrian Composition Breakdown */}
        <section className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">用路人車種組成分析</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              板橋車站周邊機車與行人占比監測
            </p>

            <div className="mt-5 space-y-4">
              {composition.map((slice) => (
                <div key={slice.key} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-800">{slice.label}</span>
                    <span className="font-mono-tabular text-slate-600">
                      {slice.count.toLocaleString('en-US')}（{slice.percentage}%）
                    </span>
                  </div>
                  <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      style={{
                        width: `${Math.min(100, slice.percentage)}%`,
                        backgroundColor: slice.color,
                      }}
                      className="h-full rounded-full transition-all duration-300"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 text-xs text-slate-500 leading-relaxed">
            系統會於每次即時 AI 辨識完成後自動累加最新車流與行人計數，反映中山路1段與新站路口尖離峰動態變化。
          </div>
        </section>
      </div>

      {/* Bottom Row: Law Distribution & High-Density Tabular Data Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Violation Distribution by Taiwan Law */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="text-sm font-semibold text-slate-900">台灣交通法規違規類型分布</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            依道路交通管理處罰條例條文統計
          </p>

          {lawBreakdown.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">
              目前尚無有效違規統計資料。
            </p>
          ) : (
            <div className="mt-4 divide-y divide-slate-100">
              {lawBreakdown.map((item) => (
                <div key={item.lawCode} className="py-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-900">
                      {item.shortLabel}
                    </span>
                    <span className="font-mono-tabular text-slate-700 font-medium">
                      {item.count} 件 · {item.sharePercent}%
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">{item.article}</div>
                  <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      style={{ width: `${Math.min(100, item.sharePercent)}%` }}
                      className={`h-full rounded-full ${
                        item.severity === 'critical'
                          ? 'bg-red-600'
                          : item.severity === 'high'
                          ? 'bg-amber-600'
                          : 'bg-slate-600'
                      }`}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Hourly Data Table */}
        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">分時交通流量與違規明細表</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-medium">時段</th>
                  <th className="py-2.5 px-3 font-medium text-right">小客車</th>
                  <th className="py-2.5 px-3 font-medium text-right">機車</th>
                  <th className="py-2.5 px-3 font-medium text-right">大型車</th>
                  <th className="py-2.5 px-3 font-medium text-right">行人</th>
                  <th className="py-2.5 px-3 font-medium text-right">總計</th>
                  <th className="py-2.5 px-3 font-medium text-right">違規</th>
                  <th className="py-2.5 px-4 font-medium text-right">路況</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedLogs.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-2.5 px-4 font-mono-tabular font-medium text-slate-900">
                      {row.hourLabel}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-tabular text-slate-700">
                      {row.cars}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-tabular text-slate-700">
                      {row.motorcycles}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-tabular text-slate-700">
                      {row.heavyVehicles}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-tabular text-slate-700">
                      {row.pedestrians}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-tabular font-semibold text-slate-900">
                      {row.totalVolume}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono-tabular font-semibold ${
                        row.violationCount > 0 ? 'text-red-700' : 'text-slate-400'
                      }`}
                    >
                      {row.violationCount}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-medium ${
                        row.congestionLevel === 'congested'
                          ? 'text-red-700'
                          : row.congestionLevel === 'moderate'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {CONGESTION_TEXT[row.congestionLevel]}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
