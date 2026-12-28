import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  DetectedViolation,
  ReviewStatus,
  TAIWAN_TRAFFIC_LAWS,
  ViolationSeverity,
} from '../domain/taiwanTrafficLaws';
import { filterViolations, serializeViolationsToCsv } from '../domain/analytics';

interface EvidenceArchiveViewProps {
  violations: DetectedViolation[];
  selectedViolation: DetectedViolation | null;
  onSelectViolation: (violation: DetectedViolation | null) => void;
  onUpdateStatus: (
    violationId: string,
    status: ReviewStatus,
    notes?: string
  ) => Promise<void>;
  onDeleteViolation: (violationId: string) => Promise<void>;
}

const STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: '待覆核',
  confirmed: '已確認舉發',
  dismissed: '排除誤報',
};

const SEVERITY_LABELS: Record<ViolationSeverity, string> = {
  critical: '重大危險',
  high: '高度違規',
  medium: '一般違規',
};

function triggerDownload(url: string, filename: string) {
  const link = document.createElement('a');
  if (url.includes('/api/evidence/')) {
    const sep = url.includes('?') ? '&' : '?';
    link.href = `${url}${sep}download=1`;
  } else {
    link.href = url;
  }
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export const EvidenceArchiveView: React.FC<EvidenceArchiveViewProps> = ({
  violations,
  selectedViolation,
  onSelectViolation,
  onUpdateStatus,
  onDeleteViolation,
}) => {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ReviewStatus>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | ViolationSeverity>('all');
  const [lawFilter, setLawFilter] = useState<string>('all');
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [showOverlay, setShowOverlay] = useState(true);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = useMemo(
    () =>
      filterViolations(violations, {
        query,
        status: statusFilter,
        severity: severityFilter,
        lawCode: lawFilter,
      }),
    [violations, query, statusFilter, severityFilter, lawFilter]
  );

  // Keep noteDraft synchronized even when selectedViolation is opened from LiveMonitorView
  useEffect(() => {
    setNoteDraft(selectedViolation?.notes ?? '');
  }, [selectedViolation?.id, selectedViolation?.notes]);

  // Allow closing the inspection modal with the Escape key
  useEffect(() => {
    if (!selectedViolation) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onSelectViolation(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedViolation, onSelectViolation]);

  const handleOpenDetail = (v: DetectedViolation) => {
    setNoteDraft(v.notes ?? '');
    onSelectViolation(v);
  };

  const handleAdjudicate = async (status: ReviewStatus) => {
    if (!selectedViolation) return;
    setBusyId(selectedViolation.id);
    try {
      await onUpdateStatus(selectedViolation.id, status, noteDraft);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      await onDeleteViolation(id);
      if (selectedViolation?.id === id) {
        onSelectViolation(null);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleExportCsv = () => {
    const csv = serializeViolationsToCsv(filtered);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `NWT0582_違規存證清單_${new Date().toISOString().slice(0, 10)}.csv`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const counts = useMemo(() => {
    return {
      all: violations.length,
      pending: violations.filter((v) => v.status === 'pending').length,
      confirmed: violations.filter((v) => v.status === 'confirmed').length,
      dismissed: violations.filter((v) => v.status === 'dismissed').length,
    };
  }, [violations]);

  return (
    <div className="space-y-6">
      {/* Filter & Search Toolbar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Status Segmented Tabs */}
          <div
            role="group"
            aria-label="依覆核狀態篩選"
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start"
          >
            {(
              [
                ['all', `全部 (${counts.all})`],
                ['pending', `待覆核 (${counts.pending})`],
                ['confirmed', `已確認舉發 (${counts.confirmed})`],
                ['dismissed', `排除誤報 (${counts.dismissed})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === key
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
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 self-start lg:self-auto cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4 text-slate-500" aria-hidden="true" />
            匯出篩選結果 CSV
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-6 relative">
            <label htmlFor="evidence-search" className="sr-only">
              搜尋違規紀錄
            </label>
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="evidence-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜尋違規原因、法條條文、紀錄編號或備註..."
              className="w-full pl-9 pr-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="md:col-span-3">
            <label htmlFor="law-filter" className="sr-only">
              依台灣法規條文篩選
            </label>
            <select
              id="law-filter"
              value={lawFilter}
              onChange={(e) => setLawFilter(e.target.value)}
              className="w-full px-3 py-2 text-sm text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="all">全部台灣交通法條</option>
              {TAIWAN_TRAFFIC_LAWS.map((law) => (
                <option key={law.code} value={law.code}>
                  {law.code} {law.shortLabel}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <label htmlFor="severity-filter" className="sr-only">
              依嚴重等級篩選
            </label>
            <select
              id="severity-filter"
              value={severityFilter}
              onChange={(e) =>
                setSeverityFilter(e.target.value as 'all' | ViolationSeverity)
              }
              className="w-full px-3 py-2 text-sm text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="all">全部嚴重等級</option>
              <option value="critical">重大危險</option>
              <option value="high">高度違規</option>
              <option value="medium">一般違規</option>
            </select>
          </div>
        </div>
      </section>

      {/* Evidence Grid */}
      {filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-3">
          <p className="text-base font-semibold text-slate-900">查無符合條件的違規存證截圖</p>
          <p className="text-sm text-slate-500 max-w-md mx-auto">
            請調整搜尋關鍵字與篩選條件，或返回「即時監控」執行 AI 違規辨識與截圖存檔。
          </p>
          {(query || statusFilter !== 'all' || severityFilter !== 'all' || lawFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setStatusFilter('all');
                setSeverityFilter('all');
                setLawFilter('all');
              }}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer"
            >
              重設所有篩選條件
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filtered.map((item) => {
            const imgFailed = failedImages[item.id];
            const statusTextClass =
              item.status === 'confirmed'
                ? 'text-emerald-700'
                : item.status === 'dismissed'
                ? 'text-slate-500'
                : 'text-amber-700';

            const severityTextClass =
              item.severity === 'critical'
                ? 'text-red-700'
                : item.severity === 'high'
                ? 'text-amber-700'
                : 'text-slate-700';

            return (
              <article
                key={item.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
              >
                {/* Screenshot Preview */}
                <div className="relative aspect-video bg-slate-900 overflow-hidden">
                  {imgFailed ? (
                    <div className="w-full h-full flex flex-col items-center justify-center text-slate-300 bg-slate-900 p-4 text-center gap-2">
                      <Camera className="w-7 h-7 text-slate-500" aria-hidden="true" />
                      <span className="text-xs font-medium">{item.cameraId} 存證影像</span>
                    </div>
                  ) : (
                    <img
                      src={item.screenshotUrl}
                      alt={`${item.violationTitle} 違規存證截圖`}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        const target = e.currentTarget;
                        if (!target.dataset.fallbackApplied && item.screenshotUrl !== '/api/cam/snapshot') {
                          target.dataset.fallbackApplied = '1';
                          target.src = '/api/cam/snapshot';
                          return;
                        }
                        setFailedImages((prev) => ({ ...prev, [item.id]: true }));
                      }}
                      className={`w-full h-full ${
                        item.screenshotUrl.startsWith('/api/evidence/')
                          ? 'object-contain bg-slate-950'
                          : 'object-cover'
                      }`}
                    />
                  )}

                  {/* Render vector boxes on baseline snapshot URLs that aren't pre-baked JPEGs */}
                  {!item.screenshotUrl.startsWith('/api/evidence/') &&
                    item.boxes.length > 0 && (
                      <svg
                        viewBox="0 0 1000 1000"
                        preserveAspectRatio="none"
                        className="absolute inset-0 w-full h-full pointer-events-none"
                      >
                        {item.boxes.map((b, i) => (
                          <rect
                            key={i}
                            x={b.xmin}
                            y={b.ymin}
                            width={Math.max(20, b.xmax - b.xmin)}
                            height={Math.max(20, b.ymax - b.ymin)}
                            fill={
                              b.isViolation
                                ? 'rgba(220,38,38,0.18)'
                                : 'rgba(56,189,248,0.08)'
                            }
                            stroke={b.isViolation ? '#dc2626' : '#38bdf8'}
                            strokeWidth={b.isViolation ? 5 : 3}
                          />
                        ))}
                      </svg>
                    )}
                </div>

                {/* Card Body — Clean Unboxed Metadata */}
                <div className="p-4 flex-1 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`font-semibold whitespace-nowrap ${severityTextClass}`}>
                          {SEVERITY_LABELS[item.severity]}
                        </span>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <span className="font-mono-tabular text-slate-600 truncate">
                          {item.lawCode}
                        </span>
                      </div>
                      <span className={`font-medium whitespace-nowrap shrink-0 ${statusTextClass}`}>
                        {STATUS_LABELS[item.status]}
                      </span>
                    </div>

                    <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                      {item.violationTitle}
                    </h3>

                    <p className="text-xs text-slate-500 font-mono-tabular">
                      {item.timestamp} · {item.article}
                    </p>

                    <p className="text-xs text-slate-700 leading-relaxed line-clamp-2">
                      {item.reason}
                    </p>
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                    <div className="text-xs text-slate-600 font-mono-tabular">
                      <span>{item.fineRange}</span>
                      <span className="mx-1.5 text-slate-300" aria-hidden="true">
                        /
                      </span>
                      <span>{Math.round(item.confidence * 100)}%</span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleOpenDetail(item)}
                        aria-label={`檢視 ${item.id} 存證詳情`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-[#0F2942] rounded-lg hover:bg-[#163a5c] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                        檢視存證
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          triggerDownload(item.screenshotUrl, `${item.id}.jpg`)
                        }
                        aria-label={`下載 ${item.id} 違規截圖`}
                        className="p-1.5 text-slate-600 border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Detailed Evidence Inspection Modal */}
      {selectedViolation && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="evidence-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              onSelectViolation(null);
            }
          }}
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500 font-mono-tabular">
                  <span>{selectedViolation.id}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {selectedViolation.cameraId} {selectedViolation.cameraName}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedViolation.timestamp}</span>
                </div>
                <h2
                  id="evidence-modal-title"
                  className="text-base font-semibold text-slate-900 mt-0.5"
                >
                  {selectedViolation.violationTitle}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onSelectViolation(null)}
                aria-label="關閉存證詳情視窗"
                className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 max-h-[80vh] overflow-y-auto">
              {/* Left 7 cols: Full-res Screenshot */}
              <div className="lg:col-span-7 space-y-3">
                <div className="relative rounded-lg overflow-hidden bg-slate-950 border border-slate-200 min-h-[220px]">
                  {failedImages[selectedViolation.id] ? (
                    <div className="aspect-video w-full flex flex-col items-center justify-center text-slate-300 bg-slate-900 p-6 text-center gap-2">
                      <Camera className="w-8 h-8 text-slate-500" aria-hidden="true" />
                      <span className="text-xs font-medium">
                        {selectedViolation.cameraId} 存證影像暫時無法載入
                      </span>
                    </div>
                  ) : (
                    <img
                      src={selectedViolation.screenshotUrl}
                      alt={`${selectedViolation.violationTitle} 完整標示截圖`}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        const target = e.currentTarget;
                        if (
                          !target.dataset.fallbackApplied &&
                          selectedViolation.screenshotUrl !== '/api/cam/snapshot'
                        ) {
                          target.dataset.fallbackApplied = '1';
                          target.src = '/api/cam/snapshot';
                          return;
                        }
                        setFailedImages((prev) => ({ ...prev, [selectedViolation.id]: true }));
                      }}
                      className="w-full h-auto block"
                    />
                  )}
                  {showOverlay &&
                    !failedImages[selectedViolation.id] &&
                    !selectedViolation.screenshotUrl.startsWith('/api/evidence/') &&
                    selectedViolation.boxes.length > 0 && (
                      <svg
                        viewBox="0 0 1000 1000"
                        preserveAspectRatio="none"
                        className="absolute inset-0 w-full h-full pointer-events-none"
                      >
                        {selectedViolation.boxes.map((b, i) => (
                          <rect
                            key={i}
                            x={b.xmin}
                            y={b.ymin}
                            width={Math.max(20, b.xmax - b.xmin)}
                            height={Math.max(20, b.ymax - b.ymin)}
                            fill={
                              b.isViolation
                                ? 'rgba(220,38,38,0.18)'
                                : 'rgba(56,189,248,0.08)'
                            }
                            stroke={b.isViolation ? '#dc2626' : '#38bdf8'}
                            strokeWidth={b.isViolation ? 5 : 3}
                          />
                        ))}
                      </svg>
                    )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  {!selectedViolation.screenshotUrl.startsWith('/api/evidence/') && (
                    <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showOverlay}
                        onChange={(e) => setShowOverlay(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      顯示違規目標框選標記
                    </label>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      triggerDownload(
                        selectedViolation.screenshotUrl,
                        `${selectedViolation.id}.jpg`
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer ml-auto"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    下載標示存證截圖 (.jpg)
                  </button>
                </div>
              </div>

              {/* Right 5 cols: Legal Details & Adjudication Controls */}
              <div className="lg:col-span-5 space-y-4">
                <dl className="space-y-3 text-sm border-b border-slate-200 pb-4">
                  <div>
                    <dt className="text-xs text-slate-500">違反法條依據</dt>
                    <dd className="font-semibold text-slate-900 mt-0.5">
                      {selectedViolation.article}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">標示違規原因</dt>
                    <dd className="text-slate-700 leading-relaxed mt-0.5 text-xs">
                      {selectedViolation.reason}
                    </dd>
                  </div>
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div>
                      <dt className="text-xs text-slate-500">法定罰鍰</dt>
                      <dd className="font-mono-tabular font-semibold text-slate-900 mt-0.5 text-xs">
                        {selectedViolation.fineRange}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">違規記點 / 信心度</dt>
                      <dd className="font-mono-tabular font-semibold text-slate-900 mt-0.5 text-xs">
                        {selectedViolation.penaltyPoints} 點 /{' '}
                        {Math.round(selectedViolation.confidence * 100)}%
                      </dd>
                    </div>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">目前覆核狀態</dt>
                    <dd className="font-semibold text-slate-900 mt-0.5 text-xs">
                      {STATUS_LABELS[selectedViolation.status]}
                    </dd>
                  </div>
                </dl>

                <div className="space-y-2">
                  <label
                    htmlFor="adjudication-note"
                    className="block text-xs font-medium text-slate-700"
                  >
                    執法覆核備註
                  </label>
                  <textarea
                    id="adjudication-note"
                    rows={3}
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder="填寫覆核意見、車牌辨識補充或排除原因..."
                    className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busyId === selectedViolation.id}
                    onClick={() => handleAdjudicate('confirmed')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    確認舉發
                  </button>
                  <button
                    type="button"
                    disabled={busyId === selectedViolation.id}
                    onClick={() => handleAdjudicate('dismissed')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap"
                  >
                    <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    排除誤報
                  </button>
                </div>

                <div className="pt-2 border-t border-slate-200 flex justify-end">
                  <button
                    type="button"
                    disabled={busyId === selectedViolation.id}
                    onClick={() => handleDelete(selectedViolation.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-lg cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    刪除此筆存證紀錄
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
