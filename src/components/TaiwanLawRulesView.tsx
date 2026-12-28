import React from 'react';
import {
  formatFineRange,
  TAIWAN_TRAFFIC_LAWS,
  TargetCategory,
  ViolationSeverity,
} from '../domain/taiwanTrafficLaws';

interface TaiwanLawRulesViewProps {
  enabledLawCodes: string[];
  onToggleLaw: (lawCode: string) => void;
  onEnableAll: () => void;
}

const TARGET_LABEL: Record<TargetCategory, string> = {
  vehicle: '汽車／全車種',
  motorcycle: '機車騎士',
  pedestrian: '過路行人',
};

const SEVERITY_LABEL: Record<ViolationSeverity, string> = {
  critical: '重大危險',
  high: '高度違規',
  medium: '一般違規',
};

export const TaiwanLawRulesView: React.FC<TaiwanLawRulesViewProps> = ({
  enabledLawCodes,
  onToggleLaw,
  onEnableAll,
}) => {
  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            台灣道路交通管理處罰條例 — AI 辨識規則引擎
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            已啟用 <span className="font-mono-tabular font-semibold text-slate-900">{enabledLawCodes.length}</span> / {TAIWAN_TRAFFIC_LAWS.length} 項執法判定標準。勾選之法條將即時同步至 AI 視覺辨識引擎與警報系統。
          </p>
        </div>

        <button
          type="button"
          onClick={onEnableAll}
          className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
        >
          全部啟用
        </button>
      </section>

      <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
        {TAIWAN_TRAFFIC_LAWS.map((law) => {
          const enabled = enabledLawCodes.includes(law.code);
          const severityClass =
            law.severity === 'critical'
              ? 'text-red-700'
              : law.severity === 'high'
              ? 'text-amber-700'
              : 'text-slate-700';

          return (
            <div
              key={law.code}
              className="p-5 flex flex-col lg:flex-row lg:items-start justify-between gap-4"
            >
              <div className="space-y-2 max-w-3xl">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono-tabular font-semibold text-slate-900">
                    {law.code}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{law.article}</span>
                  <span aria-hidden="true">·</span>
                  <span>適用對象：{TARGET_LABEL[law.category]}</span>
                  <span aria-hidden="true">·</span>
                  <span className={`font-semibold ${severityClass}`}>
                    {SEVERITY_LABEL[law.severity]}
                  </span>
                </div>

                <h3 className="text-sm font-semibold text-slate-900">{law.title}</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {law.description}
                </p>
                <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  <span className="font-semibold text-slate-900 mr-1.5">AI 視覺判定條件：</span>
                  {law.aiCriteria}
                </p>
              </div>

              <div className="flex lg:flex-col items-center lg:items-end justify-between gap-3 shrink-0 lg:min-w-[180px]">
                <div className="text-left lg:text-right">
                  <div className="text-xs text-slate-500">法定罰鍰 / 記點</div>
                  <div className="text-sm font-semibold text-slate-900 font-mono-tabular mt-0.5">
                    {formatFineRange(law.fineMin, law.fineMax)}
                  </div>
                  <div className="text-xs text-slate-500 font-mono-tabular">
                    違規記點 {law.penaltyPoints} 點
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={`切換啟用 ${law.shortLabel} 偵測`}
                  onClick={() => onToggleLaw(law.code)}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    enabled
                      ? 'bg-[#0F2942] text-white border-[#0F2942] hover:bg-[#163a5c]'
                      : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {enabled ? '偵測已啟用' : '已停用'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
