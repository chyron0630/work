import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  BarChart3,
  Camera,
  Cloud,
  FileCheck2,
  LogIn,
  LogOut,
  Menu,
  Scale,
  X,
} from 'lucide-react';
import {
  CAMERA_METADATA,
  DetectedViolation,
  ReviewStatus,
  TAIWAN_TRAFFIC_LAWS,
  TrafficCounts,
  TrafficFlowLog,
} from './domain/taiwanTrafficLaws';
import { computeCongestionLevel, computeTotalCounts } from './domain/analytics';
import { createBaselineFlowLogs, createBaselineViolations } from './domain/seedData';
import {
  auth,
  deleteViolationFromCloud,
  loadViolationsFromCloud,
  saveFlowLogToCloud,
  saveViolationToCloud,
  signInWithGoogle,
  signOutOperator,
  updateViolationInCloud,
} from './firebase';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiveMonitorView } from './components/LiveMonitorView';
import { EvidenceArchiveView } from './components/EvidenceArchiveView';
import { AnalyticsDashboardView } from './components/AnalyticsDashboardView';
import { TaiwanLawRulesView } from './components/TaiwanLawRulesView';

type ActiveTab = 'monitor' | 'evidence' | 'analytics' | 'laws';

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  breadcrumb: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'monitor', label: '即時監控與警報', breadcrumb: '即時監控', icon: Camera },
  { id: 'evidence', label: '違規截圖存證', breadcrumb: '違規存證庫', icon: FileCheck2 },
  { id: 'analytics', label: '後台數據分析', breadcrumb: '交通流量分析', icon: BarChart3 },
  { id: 'laws', label: '台灣交通法規庫', breadcrumb: '法規引擎設定', icon: Scale },
];

function TrafficMonitoringWorkspace() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('monitor');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [violations, setViolations] = useState<DetectedViolation[]>(() =>
    createBaselineViolations()
  );
  const [flowLogs, setFlowLogs] = useState<TrafficFlowLog[]>(() =>
    createBaselineFlowLogs()
  );
  const [enabledLawCodes, setEnabledLawCodes] = useState<string[]>(() =>
    TAIWAN_TRAFFIC_LAWS.filter((l) => l.enabledByDefault).map((l) => l.code)
  );
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [selectedViolation, setSelectedViolation] = useState<DetectedViolation | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const flowLogsRef = useRef<TrafficFlowLog[]>(flowLogs);
  flowLogsRef.current = flowLogs;

  // Hydrate locally persisted server records on mount
  useEffect(() => {
    let active = true;
    fetch('/api/records')
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            violations?: DetectedViolation[];
            deletedViolationIds?: string[];
            flowLogs?: TrafficFlowLog[];
          } | null
        ) => {
          if (!active || !data) return;
          const deletedSet = new Set(
            Array.isArray(data.deletedViolationIds) ? data.deletedViolationIds : []
          );
          const persistedViolations = Array.isArray(data.violations) ? data.violations : [];
          if (persistedViolations.length > 0 || deletedSet.size > 0) {
            setViolations((prev) => {
              const seen = new Set(persistedViolations.map((v) => v.id));
              const remaining = prev.filter((p) => !seen.has(p.id) && !deletedSet.has(p.id));
              return [...persistedViolations, ...remaining];
            });
          }
          if (Array.isArray(data.flowLogs) && data.flowLogs.length > 0) {
            setFlowLogs((prev) => {
              const byHour = new Map<string, TrafficFlowLog>();
              for (const item of prev) {
                byHour.set(item.hourLabel, item);
              }
              for (const persisted of data.flowLogs!) {
                byHour.set(persisted.hourLabel, persisted);
              }
              return Array.from(byHour.values()).sort((a, b) =>
                a.hourLabel.localeCompare(b.hourLabel)
              );
            });
          }
        }
      )
      .catch(() => {
        // Keep baseline state cleanly if local store is empty
      });
    return () => {
      active = false;
    };
  }, []);

  // Subscribe to Firebase Auth state and load cloud records when authenticated
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!authReady || !user) return;
    let active = true;
    loadViolationsFromCloud(user)
      .then((cloudRecords) => {
        if (!active || cloudRecords.length === 0) return;
        setViolations((prev) => {
          const seen = new Set(cloudRecords.map((r) => r.id));
          return [...cloudRecords, ...prev.filter((p) => !seen.has(p.id))];
        });
      })
      .catch((err) => {
        console.error('Failed to sync cloud violations:', err);
      });
    return () => {
      active = false;
    };
  }, [authReady, user]);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      const signedInUser = await signInWithGoogle();
      if (signedInUser) {
        setSyncNotice('已連線雲端 Firestore，新增違規截圖與流量紀錄將自動同步。');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '登入失敗';
      setAuthError(msg);
    }
  };

  const handleSignOut = async () => {
    await signOutOperator();
    setSyncNotice(null);
  };

  const handleNewViolation = useCallback(
    async (record: DetectedViolation, annotatedImageDataUrl: string) => {
      let persistedRecord = record;
      try {
        const resp = await fetch('/api/evidence', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ record, imageDataUrl: annotatedImageDataUrl }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { record: DetectedViolation };
          persistedRecord = data.record;
        }
      } catch (err) {
        console.error('Failed to persist evidence to server:', err);
      }

      setViolations((prev) => [persistedRecord, ...prev]);

      if (user) {
        try {
          await saveViolationToCloud(user, persistedRecord);
        } catch (err) {
          console.error('Cloud sync failed for new violation:', err);
        }
      }
    },
    [user]
  );

  const handleRecordFlowScan = useCallback(
    (counts: TrafficCounts, violationCount: number) => {
      const now = new Date();
      const hourLabel = `${String(now.getHours()).padStart(2, '0')}:00`;
      const deltaTotal = computeTotalCounts(counts);

      const currentLogs = flowLogsRef.current;
      const existingIdx = currentLogs.findIndex((l) => l.hourLabel === hourLabel);

      let persistedLog: TrafficFlowLog;
      if (existingIdx >= 0) {
        const curr = currentLogs[existingIdx];
        const nextCars = curr.cars + counts.cars;
        const nextMoto = curr.motorcycles + counts.motorcycles;
        const nextHeavy = curr.heavyVehicles + counts.heavyVehicles;
        const nextPed = curr.pedestrians + counts.pedestrians;
        persistedLog = {
          ...curr,
          cars: nextCars,
          motorcycles: nextMoto,
          heavyVehicles: nextHeavy,
          pedestrians: nextPed,
          totalVolume: nextCars + nextMoto + nextHeavy + nextPed,
          violationCount: curr.violationCount + violationCount,
          congestionLevel: computeCongestionLevel(counts),
        };
      } else {
        persistedLog = {
          id: `scan-${Date.now()}`,
          cameraId: CAMERA_METADATA.id,
          timestamp: now.toISOString(),
          hourLabel,
          cars: counts.cars,
          motorcycles: counts.motorcycles,
          heavyVehicles: counts.heavyVehicles,
          pedestrians: counts.pedestrians,
          totalVolume: deltaTotal,
          violationCount,
          congestionLevel: computeCongestionLevel(counts),
        };
      }

      setFlowLogs((prev) => {
        const idx = prev.findIndex((l) => l.hourLabel === hourLabel);
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = persistedLog;
          return updated;
        }
        return [...prev, persistedLog].sort((a, b) => a.hourLabel.localeCompare(b.hourLabel));
      });

      if (user) {
        saveFlowLogToCloud(user, persistedLog).catch(() => {});
      }
      fetch('/api/flow-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(persistedLog),
      }).catch(() => {});
    },
    [user]
  );

  const handleAcknowledgeAlert = useCallback(
    (violationId: string) => {
      setViolations((prev) =>
        prev.map((v) => (v.id === violationId ? { ...v, acknowledged: true } : v))
      );
      fetch(`/api/records/${violationId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledged: true }),
      }).catch(() => {});
      if (user) {
        updateViolationInCloud(violationId, { acknowledged: true }).catch(() => {});
      }
    },
    [user]
  );

  const handleUpdateViolationStatus = useCallback(
    async (violationId: string, status: ReviewStatus, notes?: string) => {
      setViolations((prev) =>
        prev.map((v) =>
          v.id === violationId
            ? { ...v, status, acknowledged: true, notes: notes ?? v.notes }
            : v
        )
      );
      setSelectedViolation((prev) =>
        prev && prev.id === violationId
          ? { ...prev, status, acknowledged: true, notes: notes ?? prev.notes }
          : prev
      );

      await fetch(`/api/records/${violationId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, acknowledged: true, notes }),
      }).catch(() => {});

      if (user) {
        await updateViolationInCloud(violationId, {
          status,
          acknowledged: true,
          notes,
        }).catch(() => {});
      }
    },
    [user]
  );

  const handleDeleteViolation = useCallback(
    async (violationId: string) => {
      setViolations((prev) => prev.filter((v) => v.id !== violationId));
      await fetch(`/api/records/${violationId}`, { method: 'DELETE' }).catch(() => {});
      if (user) {
        await deleteViolationFromCloud(violationId).catch(() => {});
      }
    },
    [user]
  );

  const handleInspectViolation = (violation: DetectedViolation) => {
    setSelectedViolation(violation);
    setActiveTab('evidence');
  };

  const handleToggleLaw = (lawCode: string) => {
    setEnabledLawCodes((prev) => {
      if (prev.includes(lawCode)) {
        // Keep at least 1 law active
        return prev.length > 1 ? prev.filter((c) => c !== lawCode) : prev;
      }
      return [...prev, lawCode];
    });
  };

  const unacknowledgedAlerts = violations.filter(
    (v) => !v.acknowledged && v.status !== 'dismissed'
  ).length;

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Left Sidebar (248px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[248px] bg-white border-r border-slate-200 shrink-0 sticky top-0 h-screen">
        <div className="px-5 py-5 border-b border-slate-200">
          <div className="text-base font-bold tracking-tight text-[#0F2942] whitespace-nowrap">
            新北交通違規辨識系統
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono-tabular">
            {CAMERA_METADATA.id} · {CAMERA_METADATA.name}
          </div>
        </div>

        <nav aria-label="主導覽選單" className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-slate-100 text-[#0F2942]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      active ? 'text-blue-700' : 'text-slate-400'
                    }`}
                  />
                  <span>{item.label}</span>
                </span>
                {item.id === 'evidence' && (
                  <span className="text-xs font-mono-tabular text-slate-500">
                    {violations.length}
                  </span>
                )}
                {item.id === 'monitor' && unacknowledgedAlerts > 0 && (
                  <span className="text-xs font-mono-tabular font-semibold text-red-700">
                    {unacknowledgedAlerts}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Cloud Sync / Operator Auth Panel in Sidebar Footer */}
        <div className="p-4 border-t border-slate-200 space-y-2.5">
          {user ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-emerald-700 font-medium">
                <Cloud className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>雲端資料庫同步中</span>
              </div>
              <div className="text-xs text-slate-600 truncate" title={user.email || ''}>
                {user.displayName || user.email}
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                登出帳號
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-xs text-slate-500 leading-relaxed">
                登入 Google 帳號以啟用 Firebase 雲端存證同步。
              </div>
              <button
                type="button"
                onClick={handleSignIn}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                登入啟用雲端同步
              </button>
              {authError && (
                <p className="text-[11px] text-red-700 leading-snug">{authError}</p>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[80vw] bg-white h-full flex flex-col z-10 border-r border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <span className="text-sm font-bold text-[#0F2942]">新北交通違規辨識系統</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="關閉選單"
                className="p-2 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg ${
                      active ? 'bg-slate-100 text-[#0F2942]' : 'text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Contextual Top Bar */}
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="開啟主選單"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <nav aria-label="目前位置" className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 hidden sm:inline">板橋區監控點位</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-mono-tabular text-slate-600 hidden md:inline">
                {CAMERA_METADATA.id}
              </span>
              <span className="text-slate-300 hidden md:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 truncate">
                {currentNav.breadcrumb}
              </h1>
            </nav>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {activeTab !== 'evidence' ? (
              <button
                type="button"
                onClick={() => setActiveTab('evidence')}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F2942] rounded-lg hover:bg-[#163a5c] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                違規存證庫（{violations.length}）
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('monitor')}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F2942] rounded-lg hover:bg-[#163a5c] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                返回即時監控
              </button>
            )}
          </div>
        </header>

        {syncNotice && (
          <div className="bg-emerald-50 border-b border-emerald-200 px-6 py-2 text-xs text-emerald-800 flex items-center justify-between gap-2">
            <span>{syncNotice}</span>
            <button
              type="button"
              onClick={() => setSyncNotice(null)}
              className="underline font-medium cursor-pointer"
            >
              關閉
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'monitor' && (
            <LiveMonitorView
              violations={violations}
              enabledLawCodes={enabledLawCodes}
              soundEnabled={soundEnabled}
              onToggleSound={() => setSoundEnabled((prev) => !prev)}
              onNewViolation={handleNewViolation}
              onRecordFlowScan={handleRecordFlowScan}
              onInspectViolation={handleInspectViolation}
              onAcknowledgeAlert={handleAcknowledgeAlert}
            />
          )}

          {activeTab === 'evidence' && (
            <EvidenceArchiveView
              violations={violations}
              selectedViolation={selectedViolation}
              onSelectViolation={setSelectedViolation}
              onUpdateStatus={handleUpdateViolationStatus}
              onDeleteViolation={handleDeleteViolation}
            />
          )}

          {activeTab === 'analytics' && (
            <AnalyticsDashboardView flowLogs={flowLogs} violations={violations} />
          )}

          {activeTab === 'laws' && (
            <TaiwanLawRulesView
              enabledLawCodes={enabledLawCodes}
              onToggleLaw={handleToggleLaw}
              onEnableAll={() =>
                setEnabledLawCodes(TAIWAN_TRAFFIC_LAWS.map((l) => l.code))
              }
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <TrafficMonitoringWorkspace />
    </ErrorBoundary>
  );
}
