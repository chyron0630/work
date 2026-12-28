import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Bell,
  BellOff,
  Camera,
  Check,
  ExternalLink,
  Eye,
  Loader2,
  MonitorPlay,
  Pause,
  Play,
  Radio,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import {
  BoundingBox,
  CAMERA_METADATA,
  DetectedViolation,
  findLawByCode,
  formatFineRange,
  TAIWAN_TRAFFIC_LAWS,
  TrafficCounts,
} from '../domain/taiwanTrafficLaws';
import { computeCongestionLevel } from '../domain/analytics';
import {
  captureRawFrameBase64,
  computeQuickFrameSignature,
  formatTaiwanTimestamp,
  playViolationAlertTone,
  renderAnnotatedEvidenceDataUrl,
} from '../utils/evidenceAnnotator';
import {
  ALLOWED_SYNC_INTERVALS_SEC,
  AnalysisSpeedMode,
  clampSyncIntervalSec,
  computeFrameSignatureDelta,
  formatLatencyLabel,
  formatUpstreamFreshness,
  getCaptureParamsForMode,
  HlsConnectionStage,
  isDuplicateLiveViolation,
  LiveFeedMode,
  shouldRecoverStalledVideo,
} from '../utils/liveSyncState';

interface AiAnalysisResponse {
  analyzedAt: string;
  cameraId: string;
  latencyMs?: number;
  modelUsed?: string;
  result: {
    counts: TrafficCounts;
    trafficLightState: 'red' | 'green' | 'yellow' | 'unknown';
    sceneSummary: string;
    objects: BoundingBox[];
    violations: Array<{
      lawCode: string;
      targetType: 'vehicle' | 'motorcycle' | 'pedestrian';
      reason: string;
      confidence: number;
      ymin: number;
      xmin: number;
      ymax: number;
      xmax: number;
    }>;
  };
}

interface LiveMonitorViewProps {
  violations: DetectedViolation[];
  enabledLawCodes: string[];
  soundEnabled: boolean;
  onToggleSound: () => void;
  onNewViolation: (record: DetectedViolation, annotatedImageDataUrl: string) => Promise<void>;
  onRecordFlowScan: (counts: TrafficCounts, violationCount: number) => void;
  onInspectViolation: (violation: DetectedViolation) => void;
  onAcknowledgeAlert: (violationId: string) => void;
}

const SEVERITY_LABEL: Record<DetectedViolation['severity'], string> = {
  critical: '重大危險',
  high: '高度違規',
  medium: '一般違規',
};

const TRAFFIC_LIGHT_LABEL: Record<string, string> = {
  red: '紅燈管制',
  green: '綠燈通行',
  yellow: '黃燈警示',
  unknown: '號誌未入鏡',
};

const CONGESTION_LABEL: Record<'smooth' | 'moderate' | 'congested', string> = {
  smooth: '順暢',
  moderate: '車多緩行',
  congested: '壅塞警示',
};

export const LiveMonitorView: React.FC<LiveMonitorViewProps> = ({
  violations,
  enabledLawCodes,
  soundEnabled,
  onToggleSound,
  onNewViolation,
  onRecordFlowScan,
  onInspectViolation,
  onAcknowledgeAlert,
}) => {
  // Default to live HLS stream mode with automatic real-time synchronized AI recognition ON
  const [feedMode, setFeedMode] = useState<LiveFeedMode>('hls');
  const [hlsStage, setHlsStage] = useState<HlsConnectionStage>('trying-direct');
  const [hlsRetryNonce, setHlsRetryNonce] = useState(0);
  const [hlsSnapshotReady, setHlsSnapshotReady] = useState(false);

  // Single-fetch Blob-backed NWT0582 fallback snapshot URL (zero double-fetch, zero flicker)
  const [snapshotUrl, setSnapshotUrl] = useState<string>('');
  const [snapshotLoaded, setSnapshotLoaded] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [upstreamUpdatedAt, setUpstreamUpdatedAt] = useState<string | null>(null);
  const [liveClock, setLiveClock] = useState<string>(() => formatTaiwanTimestamp());

  // Live screen/tab capture stream & uploaded media
  const [screenStreamActive, setScreenStreamActive] = useState(false);
  const [screenError, setScreenError] = useState<string | null>(null);
  const [uploadedMediaUrl, setUploadedMediaUrl] = useState<string | null>(null);
  const [uploadedMediaType, setUploadedMediaType] = useState<'image' | 'video' | null>(null);

  // Real-time synchronized recognition state
  const [liveSyncEnabled, setLiveSyncEnabled] = useState(true);
  const [speedMode, setSpeedMode] = useState<AnalysisSpeedMode>('fast');
  const [syncIntervalSec, setSyncIntervalSec] = useState<number>(3);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [syncedFramesCount, setSyncedFramesCount] = useState(0);
  const [skippedFramesCount, setSkippedFramesCount] = useState(0);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [captureOriginLabel, setCaptureOriginLabel] = useState<string>('NWT0582 即時串流');
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const [liveCounts, setLiveCounts] = useState<TrafficCounts>({
    cars: 8,
    motorcycles: 15,
    heavyVehicles: 1,
    pedestrians: 6,
  });
  const [trafficLightState, setTrafficLightState] = useState<string>('unknown');
  const [sceneSummary, setSceneSummary] = useState<string>(
    '已啟動直播畫面即時同步辨識，系統正連續分析新北市板橋區中山路1段、新站路（NWT0582）最新影格。'
  );
  const [overlayBoxes, setOverlayBoxes] = useState<BoundingBox[]>([]);
  const [lastScanTime, setLastScanTime] = useState<string | null>(null);
  const [activeAlertBanner, setActiveAlertBanner] = useState<DetectedViolation | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const snapshotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const uploadImgRef = useRef<HTMLImageElement | null>(null);
  const uploadVideoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const hlsInstanceRef = useRef<Hls | null>(null);
  const snapshotBlobUrlRef = useRef<string | null>(null);
  const snapshotFetchInFlightRef = useRef(false);
  const snapshotLoadedRef = useRef(false);
  const inFlightRef = useRef(false);
  const recentLawAlertRef = useRef<Record<string, number>>({});
  const lastFrameSignatureRef = useRef<number[] | null>(null);

  // Real-time 1-second control-room clock
  useEffect(() => {
    const t = window.setInterval(() => {
      setLiveClock(formatTaiwanTimestamp());
    }, 1000);
    return () => window.clearInterval(t);
  }, []);

  // Single-fetch, non-overlapping Blob loader for /api/cam/snapshot (prevents no-store double fetch & request pileup)
  const refreshSnapshotSmoothly = useCallback(async (signal?: AbortSignal) => {
    if (snapshotFetchInFlightRef.current) return;
    snapshotFetchInFlightRef.current = true;
    try {
      const resp = await fetch(`/api/cam/snapshot?t=${Date.now()}`, {
        cache: 'no-store',
        signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const updatedHeader = resp.headers.get('X-Upstream-Updated');
      if (updatedHeader) {
        setUpstreamUpdatedAt(updatedHeader);
      }
      const blob = await resp.blob();
      if (signal?.aborted) return;
      const nextBlobUrl = URL.createObjectURL(blob);
      const prevBlobUrl = snapshotBlobUrlRef.current;
      snapshotBlobUrlRef.current = nextBlobUrl;
      setSnapshotUrl(nextBlobUrl);
      snapshotLoadedRef.current = true;
      setSnapshotLoaded(true);
      setSnapshotError(null);
      if (prevBlobUrl) {
        // Delay revoking previous blob URL slightly until the <img> swaps cleanly
        window.setTimeout(() => URL.revokeObjectURL(prevBlobUrl), 1500);
      }
    } catch (err) {
      if (signal?.aborted) return;
      if (!snapshotLoadedRef.current) {
        const detail = err instanceof Error ? err.message : '連線逾時';
        setSnapshotError(`即時影像暫時無法連線（${detail}），請點擊重新整理。`);
      }
    } finally {
      snapshotFetchInFlightRef.current = false;
    }
  }, []);

  const usesHlsTransport = feedMode === 'hls' || feedMode === 'snapshot';
  const isHlsLivePlaying =
    usesHlsTransport && (hlsStage === 'playing-proxy' || hlsStage === 'playing-direct');
  const isHlsConnecting =
    usesHlsTransport && (hlsStage === 'trying-proxy' || hlsStage === 'trying-direct');

  // Show fallback <img> whenever HLS is connecting or unavailable (or before first 1-FPS canvas frame is drawn)
  const showingSnapshotFallback =
    usesHlsTransport &&
    (hlsStage === 'fallback-snapshot' ||
      isHlsConnecting ||
      (feedMode === 'snapshot' && !hlsSnapshotReady));

  // Non-overlapping fallback snapshot polling (runs only when live HLS is not actively supplying frames)
  useEffect(() => {
    if (!showingSnapshotFallback) return;
    const controller = new AbortController();
    let timerId: number | undefined;
    let active = true;

    const pollLoop = async () => {
      await refreshSnapshotSmoothly(controller.signal);
      if (active && !controller.signal.aborted) {
        timerId = window.setTimeout(pollLoop, 3000);
      }
    };

    pollLoop();

    return () => {
      active = false;
      controller.abort();
      if (timerId) window.clearTimeout(timerId);
    };
  }, [showingSnapshotFallback, refreshSnapshotSmoothly]);

  // Direct-first HLS live stream pipeline (powers both HLS continuous stream AND 1-FPS High-Frequency Live Frame mode):
  // 1) Try direct browser HLS (https://cctvatis1.ntpc.gov.tw/hls/C000582/live.m3u8) first — connects fast for Taiwan users just like tw.live
  // 2) If direct fails (e.g. non-TW geo-block), try same-origin server proxy (/api/cam/hls/live.m3u8)
  // 3) If both fail, cleanly fall back to /api/cam/snapshot Blob polling without freezing
  useEffect(() => {
    if (!usesHlsTransport) {
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
      setHlsSnapshotReady(false);
      setHlsStage('idle');
      return;
    }

    const videoEl = videoRef.current;
    if (!videoEl) return;

    let cancelled = false;
    let activeTimeout: number | undefined;
    let recoveryAttempts = 0;

    const cleanupHls = () => {
      if (activeTimeout) {
        window.clearTimeout(activeTimeout);
        activeTimeout = undefined;
      }
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
    };

    const attachHlsUrl = (
      url: string,
      stage: 'trying-direct' | 'trying-proxy',
      timeoutMs: number,
      onFailure: () => void
    ) => {
      if (cancelled) return;
      cleanupHls();
      recoveryAttempts = 0;
      setHlsStage(stage);
      let connected = false;

      activeTimeout = window.setTimeout(() => {
        if (!cancelled && !connected) {
          onFailure();
        }
      }, timeoutMs);

      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: true,
          liveSyncDurationCount: 2,
          liveMaxLatencyDurationCount: 6,
          maxBufferLength: 10,
          manifestLoadingTimeOut: Math.max(3500, timeoutMs - 1500),
          manifestLoadingMaxRetry: stage === 'trying-direct' ? 1 : 0,
          fragLoadingTimeOut: 9000,
          fragLoadingMaxRetry: 3,
        });
        hlsInstanceRef.current = hls;
        hls.loadSource(url);
        hls.attachMedia(videoEl);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (cancelled) return;
          connected = true;
          if (activeTimeout) window.clearTimeout(activeTimeout);
          setHlsStage(stage === 'trying-direct' ? 'playing-direct' : 'playing-proxy');
          videoEl.play().catch(() => {});
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || cancelled) return;
          if (connected && recoveryAttempts < 2) {
            recoveryAttempts += 1;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
              return;
            }
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              hls.startLoad();
              return;
            }
          }
          onFailure();
        });
      } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        videoEl.src = url;
        videoEl.onloadedmetadata = () => {
          if (cancelled) return;
          connected = true;
          if (activeTimeout) window.clearTimeout(activeTimeout);
          setHlsStage(stage === 'trying-direct' ? 'playing-direct' : 'playing-proxy');
          videoEl.play().catch(() => {});
        };
        videoEl.onerror = () => {
          if (!cancelled) onFailure();
        };
      } else {
        onFailure();
      }
    };

    // Step 1: Direct browser HLS (8.5s) -> Step 2: Server proxy (3.8s) -> Step 3: Snapshot fallback
    attachHlsUrl(CAMERA_METADATA.hlsUrl, 'trying-direct', 8500, () => {
      attachHlsUrl('/api/cam/hls/live.m3u8', 'trying-proxy', 3800, () => {
        if (!cancelled) {
          cleanupHls();
          setHlsSnapshotReady(false);
          setHlsStage('fallback-snapshot');
        }
      });
    });

    return () => {
      cancelled = true;
      cleanupHls();
    };
  }, [usesHlsTransport, hlsRetryNonce]);

  // Anti-freeze HLS playback watchdog: automatically jumps back to live edge if video stops advancing
  useEffect(() => {
    if (!isHlsLivePlaying) return;
    let prevTime = videoRef.current?.currentTime ?? 0;
    let stalledTicks = 0;

    const watchdog = window.setInterval(() => {
      const videoEl = videoRef.current;
      const hls = hlsInstanceRef.current;
      if (!videoEl) return;

      const check = shouldRecoverStalledVideo(prevTime, videoEl.currentTime, stalledTicks, 3);
      prevTime = videoEl.currentTime;
      stalledTicks = check.nextStalledTicks;

      if (check.shouldRecover) {
        if (hls) {
          const livePos = hls.liveSyncPosition;
          if (typeof livePos === 'number' && Number.isFinite(livePos) && livePos > 0) {
            try {
              videoEl.currentTime = livePos;
            } catch {
              // Ignore seek errors on unbuffered ranges
            }
          }
          hls.startLoad();
        }
        videoEl.play().catch(() => {});
      }
    }, 2500);

    return () => window.clearInterval(watchdog);
  }, [isHlsLivePlaying]);

  // True 1-FPS Live Frame Sampler for "高頻即時畫面" mode when HLS is connected (never stuck on 5-min static poster)
  useEffect(() => {
    if (feedMode !== 'snapshot' || !isHlsLivePlaying) {
      setHlsSnapshotReady(false);
      return;
    }

    const drawLatestFrame = () => {
      const videoEl = videoRef.current;
      const canvas = snapshotCanvasRef.current;
      if (!videoEl || !canvas || videoEl.readyState < 2 || videoEl.videoWidth === 0) {
        return;
      }
      if (canvas.width !== videoEl.videoWidth || canvas.height !== videoEl.videoHeight) {
        canvas.width = videoEl.videoWidth;
        canvas.height = videoEl.videoHeight;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      try {
        ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        setHlsSnapshotReady(true);
      } catch {
        // Fallback image stays visible if canvas read is restricted
      }
    };

    drawLatestFrame();
    const sampler = window.setInterval(drawLatestFrame, 1000);
    return () => window.clearInterval(sampler);
  }, [feedMode, isHlsLivePlaying]);

  // Cleanup screen capture, snapshot blob, and uploaded blob URLs on unmount
  useEffect(() => {
    return () => {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (uploadedMediaUrl) {
        URL.revokeObjectURL(uploadedMediaUrl);
      }
      if (snapshotBlobUrlRef.current) {
        URL.revokeObjectURL(snapshotBlobUrlRef.current);
      }
    };
  }, [uploadedMediaUrl]);

  const stopScreenCapture = useCallback(() => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    setScreenStreamActive(false);
  }, []);

  const startScreenCapture = async () => {
    setScreenError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setScreenError('目前瀏覽器不支援分頁／視窗直播擷取，請使用桌面版 Chrome 或 Edge。');
      return;
    }
    try {
      stopScreenCapture();
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: false,
      });
      screenStreamRef.current = stream;
      setFeedMode('screen');
      setScreenStreamActive(true);
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        setScreenStreamActive(false);
      });
      requestAnimationFrame(() => {
        if (screenVideoRef.current) {
          screenVideoRef.current.srcObject = stream;
          screenVideoRef.current.play().catch(() => {});
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '已取消視窗擷取';
      setScreenError(`未啟用直播視窗擷取：${msg}`);
    }
  };

  const getActiveVisualSource = useCallback((): {
    element: HTMLImageElement | HTMLVideoElement | null;
    label: string;
  } => {
    if (feedMode === 'screen' && screenStreamActive && screenVideoRef.current) {
      return { element: screenVideoRef.current, label: '直播分頁即時影格' };
    }
    if (feedMode === 'upload') {
      if (uploadedMediaType === 'video' && uploadVideoRef.current) {
        return { element: uploadVideoRef.current, label: '上傳影片即時影格' };
      }
      if (uploadedMediaType === 'image' && uploadImgRef.current) {
        return { element: uploadImgRef.current, label: '上傳影像畫面' };
      }
      return { element: null, label: '等待上傳影像' };
    }
    if (
      usesHlsTransport &&
      (hlsStage === 'playing-proxy' || hlsStage === 'playing-direct') &&
      videoRef.current &&
      videoRef.current.readyState >= 2
    ) {
      return {
        element: videoRef.current,
        label:
          feedMode === 'snapshot'
            ? 'NWT0582 直播即時取幀 (1s)'
            : hlsStage === 'playing-direct'
            ? 'NWT0582 HLS 直播直連影格'
            : 'NWT0582 HLS 直播影格',
      };
    }
    return { element: imgRef.current, label: 'NWT0582 官方縮圖備援' };
  }, [feedMode, hlsStage, screenStreamActive, uploadedMediaType, usesHlsTransport]);

  // Core synchronized frame analysis function (non-overlapping, real-time Gemini Vision)
  const runAiAnalysis = useCallback(
    async (manualTrigger: boolean = false) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setIsAnalyzing(true);
      if (manualTrigger) {
        setAnalysisError(null);
      }

      try {
        let imageBase64: string | undefined;
        const { element: sourceEl, label: sourceLabel } = getActiveVisualSource();
        let resolvedOrigin = sourceLabel;
        const captureParams = getCaptureParamsForMode(speedMode);

        if (sourceEl) {
          // Fast <1ms frame-change gate skips redundant API calls when live frame is pixel-identical
          if (!manualTrigger && syncedFramesCount > 0) {
            const sig = computeQuickFrameSignature(sourceEl);
            if (sig) {
              const delta = computeFrameSignatureDelta(lastFrameSignatureRef.current, sig);
              if (delta < 1.2) {
                setSkippedFramesCount((c) => c + 1);
                return;
              }
              lastFrameSignatureRef.current = sig;
            }
          } else {
            const sig = computeQuickFrameSignature(sourceEl);
            if (sig) lastFrameSignatureRef.current = sig;
          }

          try {
            imageBase64 = captureRawFrameBase64(
              sourceEl,
              captureParams.maxWidth,
              captureParams.quality
            );
          } catch {
            // Cross-origin direct HLS cannot be read by canvas; server fetches latest NWT0582 frame seamlessly
            imageBase64 = undefined;
            resolvedOrigin = 'NWT0582 直播同步（伺服器擷取影格）';
          }
        }

        setCaptureOriginLabel(resolvedOrigin);

        const response = await fetch('/api/analyze-frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageBase64,
            mimeType: 'image/jpeg',
            enabledLawCodes,
            mode: speedMode,
          }),
        });

        const data = (await response.json()) as AiAnalysisResponse & { error?: string };
        if (!response.ok) {
          throw new Error(data.error || `辨識請求失敗 (HTTP ${response.status})`);
        }

        setAnalysisError(null);
        if (typeof data.latencyMs === 'number') {
          setLastLatencyMs(data.latencyMs);
        }
        setSyncedFramesCount((c) => c + 1);

        const {
          counts,
          trafficLightState: light,
          sceneSummary: summary,
          objects,
          violations: detectedList,
        } = data.result;

        setLiveCounts(counts);
        setTrafficLightState(light);
        setSceneSummary(summary);
        setOverlayBoxes(Array.isArray(objects) ? objects : []);
        const scanTs = formatTaiwanTimestamp();
        setLastScanTime(scanTs);

        const validViolations = Array.isArray(detectedList) ? detectedList : [];
        let archivedCount = 0;
        const nowMs = Date.now();

        for (let i = 0; i < validViolations.length; i++) {
          const v = validViolations[i];
          const law = findLawByCode(v.lawCode) ?? TAIWAN_TRAFFIC_LAWS[0];

          // Deduplicate repeated alerts for the same violation type during continuous 3s/5s live sync
          if (
            !manualTrigger &&
            isDuplicateLiveViolation(law.code, recentLawAlertRef.current, nowMs, 25000)
          ) {
            continue;
          }
          recentLawAlertRef.current[law.code] = nowMs;
          archivedCount += 1;

          const recordId = `VIO-${CAMERA_METADATA.id}-${nowMs}-${i + 1}`;
          const vBox: BoundingBox = {
            ymin: v.ymin,
            xmin: v.xmin,
            ymax: v.ymax,
            xmax: v.xmax,
            label: law.shortLabel,
            isViolation: true,
            lawCode: law.code,
          };

          const mergedBoxes: BoundingBox[] = [
            ...(Array.isArray(objects) ? objects.filter((o) => !o.isViolation).slice(0, 6) : []),
            vBox,
          ];

          let annotatedDataUrl = '';
          const fallbackImg = imgRef.current;
          const drawTarget = sourceEl || fallbackImg;
          if (drawTarget) {
            try {
              annotatedDataUrl = renderAnnotatedEvidenceDataUrl({
                source: drawTarget,
                boxes: mergedBoxes,
                timestamp: scanTs,
                article: law.article,
                reason: v.reason,
              });
            } catch {
              // If direct HLS video is cross-origin tainted, annotate from our CORS-clean snapshot ref
              if (fallbackImg && fallbackImg.complete && fallbackImg.naturalWidth > 0) {
                try {
                  annotatedDataUrl = renderAnnotatedEvidenceDataUrl({
                    source: fallbackImg,
                    boxes: mergedBoxes,
                    timestamp: scanTs,
                    article: law.article,
                    reason: v.reason,
                  });
                } catch {
                  annotatedDataUrl = '';
                }
              }
            }
          }

          const newRecord: DetectedViolation = {
            id: recordId,
            cameraId: CAMERA_METADATA.id,
            cameraName: CAMERA_METADATA.name,
            timestamp: scanTs,
            lawCode: law.code,
            article: law.article,
            violationTitle: law.title,
            reason: v.reason,
            targetType: v.targetType || law.category,
            severity: law.severity,
            fineRange: formatFineRange(law.fineMin, law.fineMax),
            penaltyPoints: law.penaltyPoints,
            confidence: Number(Math.min(0.99, Math.max(0.5, v.confidence || 0.86)).toFixed(2)),
            status: 'pending',
            screenshotUrl: `/api/evidence/${recordId}.jpg`,
            boxes: mergedBoxes,
            countsAtCapture: counts,
            sourceMode: feedMode === 'upload' ? 'upload' : 'live-nwt0582',
            acknowledged: false,
          };

          await onNewViolation(newRecord, annotatedDataUrl);
          setActiveAlertBanner(newRecord);
          if (soundEnabled) {
            playViolationAlertTone(law.severity);
          }
        }

        onRecordFlowScan(counts, archivedCount);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'AI 影像辨識失敗';
        setAnalysisError(message);
      } finally {
        inFlightRef.current = false;
        setIsAnalyzing(false);
      }
    },
    [
      enabledLawCodes,
      feedMode,
      getActiveVisualSource,
      onNewViolation,
      onRecordFlowScan,
      soundEnabled,
      speedMode,
      syncedFramesCount,
    ]
  );

  // Continuous non-overlapping synchronized live recognition scheduler
  const runAiAnalysisRef = useRef(runAiAnalysis);
  runAiAnalysisRef.current = runAiAnalysis;

  useEffect(() => {
    if (!liveSyncEnabled) return;

    let cancelled = false;
    let timerId: number | undefined;

    const scheduleCycle = (delayMs: number) => {
      timerId = window.setTimeout(async () => {
        if (cancelled) return;
        await runAiAnalysisRef.current(false);
        if (!cancelled) {
          scheduleCycle(clampSyncIntervalSec(syncIntervalSec) * 1000);
        }
      }, delayMs);
    };

    // Run initial synchronized scan shortly after stream mounts so bounding boxes appear automatically
    scheduleCycle(1800);

    return () => {
      cancelled = true;
      if (timerId) window.clearTimeout(timerId);
    };
  }, [liveSyncEnabled, syncIntervalSec]);

  const triggerAlertDrill = async () => {
    setAnalysisError(null);
    const activeLaws = TAIWAN_TRAFFIC_LAWS.filter((l) => enabledLawCodes.includes(l.code));
    const chosenLaw =
      activeLaws[violations.length % Math.max(1, activeLaws.length)] ?? TAIWAN_TRAFFIC_LAWS[0];

    const ts = formatTaiwanTimestamp();
    const recordId = `VIO-NWT0582-${Date.now().toString().slice(-6)}`;
    const drillBoxes: BoundingBox[] = [
      {
        ymin: 440,
        xmin: 320,
        ymax: 685,
        xmax: 575,
        label: chosenLaw.shortLabel,
        isViolation: true,
        lawCode: chosenLaw.code,
      },
      {
        ymin: 495,
        xmin: 615,
        ymax: 645,
        xmax: 745,
        label: '監測車流目標',
        isViolation: false,
      },
    ];

    const reasonText = `[警報演練] 依據${chosenLaw.article}：於中山路1段、新站路口監測到疑似「${chosenLaw.shortLabel}」行為（${chosenLaw.aiCriteria}），系統已自動截圖標示並存檔。`;

    let annotatedDataUrl = '';
    const { element: sourceEl } = getActiveVisualSource();
    const drawTarget = sourceEl || imgRef.current;
    if (drawTarget) {
      try {
        annotatedDataUrl = renderAnnotatedEvidenceDataUrl({
          source: drawTarget,
          boxes: drillBoxes,
          timestamp: ts,
          article: chosenLaw.article,
          reason: reasonText,
        });
      } catch {
        annotatedDataUrl = '';
      }
    }

    const drillRecord: DetectedViolation = {
      id: recordId,
      cameraId: CAMERA_METADATA.id,
      cameraName: CAMERA_METADATA.name,
      timestamp: ts,
      lawCode: chosenLaw.code,
      article: chosenLaw.article,
      violationTitle: chosenLaw.title,
      reason: reasonText,
      targetType: chosenLaw.category,
      severity: chosenLaw.severity,
      fineRange: formatFineRange(chosenLaw.fineMin, chosenLaw.fineMax),
      penaltyPoints: chosenLaw.penaltyPoints,
      confidence: 0.93,
      status: 'pending',
      screenshotUrl: `/api/evidence/${recordId}.jpg`,
      boxes: drillBoxes,
      countsAtCapture: liveCounts,
      sourceMode: 'simulation',
      acknowledged: false,
    };

    setOverlayBoxes(drillBoxes);
    setLastScanTime(ts);
    setSceneSummary(`已針對 NWT0582 直播畫面完成警報演練存證：${chosenLaw.shortLabel}（${chosenLaw.article}）。`);
    onRecordFlowScan(liveCounts, 1);
    await onNewViolation(drillRecord, annotatedDataUrl);
    setActiveAlertBanner(drillRecord);
    if (soundEnabled) {
      playViolationAlertTone(chosenLaw.severity);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    stopScreenCapture();
    if (uploadedMediaUrl) {
      URL.revokeObjectURL(uploadedMediaUrl);
    }
    const url = URL.createObjectURL(file);
    setUploadedMediaUrl(url);
    setUploadedMediaType(file.type.startsWith('video/') ? 'video' : 'image');
    setFeedMode('upload');
    setOverlayBoxes([]);
    setAnalysisError(null);
  };

  const congestion = computeCongestionLevel(liveCounts);
  const recentAlerts = violations.filter((v) => v.status !== 'dismissed').slice(0, 8);
  const unacknowledgedCount = violations.filter(
    (v) => !v.acknowledged && v.status !== 'dismissed'
  ).length;

  const upstreamFreshness = formatUpstreamFreshness(upstreamUpdatedAt);

  const streamBadgeText =
    feedMode === 'screen' && screenStreamActive
      ? '直播分頁擷取中'
      : feedMode === 'snapshot' && isHlsLivePlaying && hlsSnapshotReady
      ? '高頻即時擷取 (1s)'
      : isHlsLivePlaying
      ? 'HLS 即時直播'
      : feedMode === 'upload'
      ? '本地影像播放'
      : isHlsConnecting
      ? '連線 HLS 直播中'
      : '官方縮圖輪詢 (3s)';

  return (
    <div className="space-y-6">
      {/* Real-time Active Violation Alert Banner */}
      {activeAlertBanner && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3 min-w-0">
            <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-red-700 font-medium">
                <span>即時違規警報</span>
                <span aria-hidden="true">·</span>
                <span>{SEVERITY_LABEL[activeAlertBanner.severity]}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">{activeAlertBanner.timestamp}</span>
              </div>
              <p className="text-sm font-semibold text-slate-900 mt-0.5">
                {activeAlertBanner.article} — {activeAlertBanner.violationTitle}
              </p>
              <p className="text-xs text-slate-700 mt-1 line-clamp-2">
                {activeAlertBanner.reason}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onInspectViolation(activeAlertBanner)}
              className="px-3.5 py-2 text-xs font-medium text-white bg-red-700 rounded-lg hover:bg-red-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              檢視存證截圖
            </button>
            <button
              type="button"
              onClick={() => {
                onAcknowledgeAlert(activeAlertBanner.id);
                setActiveAlertBanner(null);
              }}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              關閉警報
            </button>
          </div>
        </div>
      )}

      {/* Main 12-column Command Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left 8 cols: Dominant Focal Anchor — Live NWT0582 Intersection Stream + Real-Time Sync */}
        <section className="xl:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Monitor Toolbar Header */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className="font-mono-tabular font-semibold text-slate-800">
                  {CAMERA_METADATA.id}
                </span>
                <span aria-hidden="true">·</span>
                <span>{CAMERA_METADATA.district}</span>
                <span aria-hidden="true">·</span>
                <span>{CAMERA_METADATA.provider}</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 mt-0.5">
                {CAMERA_METADATA.name} 直播即時同步辨識
              </h2>
            </div>

            {/* Source Mode Segmented Control */}
            <div
              role="tablist"
              aria-label="直播影像來源切換"
              className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg"
            >
              <button
                type="button"
                role="tab"
                aria-selected={feedMode === 'hls'}
                onClick={() => {
                  stopScreenCapture();
                  setFeedMode('hls');
                  setHlsRetryNonce((n) => n + 1);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  feedMode === 'hls'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                HLS 直播串流
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={feedMode === 'snapshot'}
                onClick={() => {
                  stopScreenCapture();
                  setFeedMode('snapshot');
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  feedMode === 'snapshot'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                高頻即時畫面
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={feedMode === 'screen'}
                onClick={startScreenCapture}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                  feedMode === 'screen'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MonitorPlay className="w-3.5 h-3.5" aria-hidden="true" />
                擷取直播分頁
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={feedMode === 'upload'}
                onClick={() => fileInputRef.current?.click()}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                  feedMode === 'upload'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                上傳影片
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="video/*,image/*"
                onChange={handleFileUpload}
                className="hidden"
                aria-label="上傳行車或路口影片檔案"
              />
            </div>
          </div>

          {/* 16:9 Live Stream Stage */}
          <div
            data-testid="live-monitor-viewport"
            className="relative w-full aspect-video bg-slate-950 overflow-hidden select-none"
          >
            {/* HLS Live Video Element (kept mounted without display:none so Chrome never pauses decoding during 1-FPS sampling) */}
            {usesHlsTransport && (
              <video
                ref={videoRef}
                muted
                autoPlay
                playsInline
                className={`w-full h-full object-contain bg-slate-950 ${
                  feedMode === 'hls' && isHlsLivePlaying
                    ? 'relative z-10 opacity-100'
                    : 'absolute inset-0 opacity-0 pointer-events-none'
                }`}
              />
            )}

            {/* True 1-FPS Live Frame Canvas when High-Frequency Mode is backed by real HLS stream */}
            {feedMode === 'snapshot' && isHlsLivePlaying && (
              <canvas
                ref={snapshotCanvasRef}
                aria-label="新北市板橋區中山路1段、新站路 NWT0582 每秒即時取幀畫面"
                className={`w-full h-full object-contain bg-slate-950 ${
                  hlsSnapshotReady ? 'relative z-10 block' : 'hidden'
                }`}
              />
            )}

            {/* Fallback NWT0582 Snapshot (shown while HLS connects or when NTPC HLS is geo-blocked) */}
            {showingSnapshotFallback && (
              <>
                {snapshotUrl && (
                  <img
                    ref={imgRef}
                    src={snapshotUrl}
                    alt="新北市板橋區中山路1段、新站路 NWT0582 即時交通直播畫面"
                    referrerPolicy="no-referrer"
                    onLoad={() => {
                      snapshotLoadedRef.current = true;
                      setSnapshotLoaded(true);
                      setSnapshotError(null);
                    }}
                    onError={() => {
                      if (!snapshotLoadedRef.current) {
                        setSnapshotError('即時影像暫時無法連線，請點擊重新整理。');
                      }
                    }}
                    className="w-full h-full object-contain bg-slate-950"
                  />
                )}
                {!snapshotLoaded && !snapshotError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/90 text-slate-300 gap-2">
                    <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
                    <span className="text-xs">正在連線 NWT0582 直播畫面...</span>
                  </div>
                )}
                {snapshotError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/95 text-slate-200 p-6 text-center gap-3">
                    <Camera className="w-8 h-8 text-slate-400" aria-hidden="true" />
                    <p className="text-sm max-w-md">{snapshotError}</p>
                    <button
                      type="button"
                      onClick={() => refreshSnapshotSmoothly()}
                      className="px-4 py-2 text-xs font-medium bg-white text-slate-900 rounded-lg hover:bg-slate-100 cursor-pointer"
                    >
                      重新連線畫面
                    </button>
                  </div>
                )}
              </>
            )}

            {/* Live Browser Tab / Window Stream Capture (30fps from tw.live tab) */}
            {feedMode === 'screen' && (
              <div className="w-full h-full flex items-center justify-center bg-slate-950">
                {screenStreamActive ? (
                  <video
                    ref={screenVideoRef}
                    autoPlay
                    muted
                    playsInline
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <div className="p-6 text-center space-y-3 max-w-md text-slate-200">
                    <MonitorPlay className="w-8 h-8 mx-auto text-slate-400" aria-hidden="true" />
                    <p className="text-sm font-medium text-white">
                      擷取 tw.live 直播分頁進行逐幀即時辨識
                    </p>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      若您已在瀏覽器開啟 tw.live 的 NWT0582 直播頁，點擊下方按鈕選擇該分頁即可零延遲擷取直播畫面進行 AI 法規辨識。
                    </p>
                    <button
                      type="button"
                      onClick={startScreenCapture}
                      className="px-4 py-2 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 cursor-pointer"
                    >
                      選擇直播分頁開始同步
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Uploaded Video / Photo Live Sync */}
            {feedMode === 'upload' && uploadedMediaUrl && (
              <div className="w-full h-full flex items-center justify-center bg-slate-950">
                {uploadedMediaType === 'video' ? (
                  <video
                    ref={uploadVideoRef}
                    src={uploadedMediaUrl}
                    autoPlay
                    loop
                    muted
                    controls
                    playsInline
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <img
                    ref={uploadImgRef}
                    src={uploadedMediaUrl}
                    alt="使用者上傳之測試路口影像"
                    className="w-full h-full object-contain"
                  />
                )}
              </div>
            )}

            {/* Real-Time SVG AI Detection Bounding Box Overlay */}
            {overlayBoxes.length > 0 && (
              <svg
                viewBox="0 0 1000 1000"
                preserveAspectRatio="none"
                className="absolute inset-0 z-20 w-full h-full pointer-events-none"
                aria-label="AI 辨識目標框選覆蓋層"
              >
                {overlayBoxes.map((box, index) => {
                  const x = Math.max(0, Math.min(990, box.xmin));
                  const y = Math.max(0, Math.min(990, box.ymin));
                  const w = Math.max(20, Math.min(1000 - x, box.xmax - x));
                  const h = Math.max(20, Math.min(1000 - y, box.ymax - y));
                  const stroke = box.isViolation ? '#dc2626' : '#38bdf8';
                  const fill = box.isViolation
                    ? 'rgba(220, 38, 38, 0.16)'
                    : 'rgba(56, 189, 248, 0.08)';
                  return (
                    <g key={`${box.label}-${index}`}>
                      <rect
                        x={x}
                        y={y}
                        width={w}
                        height={h}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={box.isViolation ? 4 : 2.5}
                      />
                    </g>
                  );
                })}
              </svg>
            )}

            {/* Crisp Non-Stretched HTML Bounding Box Labels */}
            {overlayBoxes.length > 0 && (
              <div className="absolute inset-0 z-20 pointer-events-none overflow-hidden">
                {overlayBoxes.map((box, idx) => {
                  const leftPct = Math.max(0, Math.min(82, box.xmin / 10));
                  const topPct = Math.max(2, Math.min(90, box.ymin / 10));
                  return (
                    <div
                      key={`lbl-${idx}`}
                      style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                      className={`absolute -translate-y-full px-1.5 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap transition-all duration-200 ${
                        box.isViolation
                          ? 'bg-red-700/95 text-white'
                          : 'bg-slate-900/85 text-sky-200'
                      }`}
                    >
                      {box.lawCode ? `${box.lawCode} ${box.label}` : box.label}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Live AI Sync Scanning Indicator (top-right, real active streaming telemetry) */}
            {isAnalyzing && (
              <div className="absolute top-3 right-3 z-20 bg-slate-950/85 text-slate-100 px-3 py-1.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1.5 pointer-events-none">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" aria-hidden="true" />
                <span>即時影格 AI 辨識中</span>
              </div>
            )}

            {/* Measured Scrim Overlay for Live Stream Metadata */}
            <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3.5 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] sm:text-xs text-slate-100 pointer-events-none">
              <div className="flex items-center gap-1.5 font-mono-tabular whitespace-nowrap">
                <span
                  className={`inline-block w-2 h-2 rounded-full ${
                    liveSyncEnabled ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                  aria-hidden="true"
                />
                <span>{streamBadgeText}</span>
                <span aria-hidden="true">·</span>
                <span className="hidden sm:inline">{liveClock}</span>
                <span className="sm:hidden">{liveClock.slice(11)}</span>
              </div>
              <div className="flex items-center gap-1.5 text-slate-200 whitespace-nowrap">
                <span>號誌：{TRAFFIC_LIGHT_LABEL[trafficLightState] ?? '判讀中'}</span>
                <span aria-hidden="true">·</span>
                <span>路況：{CONGESTION_LABEL[congestion]}</span>
              </div>
            </div>
          </div>

          {/* Real-Time Live Sync Status Strip */}
          <div className="px-4 sm:px-5 py-2.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-700">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F2942]">
                <Radio className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                {liveSyncEnabled
                  ? `直播即時同步辨識運行中（每 ${syncIntervalSec} 秒）`
                  : '即時同步辨識已暫停'}
              </span>
              <span className="text-slate-300" aria-hidden="true">
                ·
              </span>
              <span className="text-slate-600">{captureOriginLabel}</span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-tabular text-slate-600">
              <span>已同步 {syncedFramesCount} 幀</span>
              {skippedFramesCount > 0 && (
                <>
                  <span className="text-slate-300" aria-hidden="true">
                    /
                  </span>
                  <span title="畫面無變動自動跳過重複推論">節省 {skippedFramesCount} 幀</span>
                </>
              )}
              <span className="text-slate-300" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900">
                推論耗時 {formatLatencyLabel(lastLatencyMs)}
              </span>
              {usesHlsTransport && hlsStage === 'fallback-snapshot' && (
                <>
                  {upstreamFreshness.timeLabel && (
                    <>
                      <span className="text-slate-300" aria-hidden="true">
                        /
                      </span>
                      <span
                        title="tw.live 靜態縮圖約每 5 分鐘更新，建議重試 HLS 即時串流或擷取直播分頁"
                        className={upstreamFreshness.isStale ? 'text-amber-700 font-medium' : ''}
                      >
                        縮圖更新 {upstreamFreshness.timeLabel}
                      </span>
                    </>
                  )}
                  <span className="text-slate-300" aria-hidden="true">
                    /
                  </span>
                  <button
                    type="button"
                    onClick={() => setHlsRetryNonce((n) => n + 1)}
                    className="text-blue-700 hover:text-blue-900 font-sans font-medium underline cursor-pointer"
                  >
                    重試 HLS 直播
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Action Controls Bar */}
          <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setLiveSyncEnabled((prev) => !prev)}
                aria-pressed={liveSyncEnabled}
                className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  liveSyncEnabled
                    ? 'text-white bg-[#0F2942] hover:bg-[#163a5c]'
                    : 'text-white bg-blue-700 hover:bg-blue-800'
                }`}
              >
                {liveSyncEnabled ? (
                  <Pause className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Play className="w-4 h-4" aria-hidden="true" />
                )}
                {liveSyncEnabled ? '暫停即時同步' : '啟動直播即時同步'}
              </button>

              <button
                type="button"
                onClick={() => runAiAnalysis(true)}
                disabled={isAnalyzing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isAnalyzing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ScanSearch className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                立即單幀辨識
              </button>

              <button
                type="button"
                onClick={triggerAlertDrill}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                違規截圖警報演練
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Speed Mode Segmented Selector */}
              <div
                role="group"
                aria-label="推論速度模式"
                className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-lg"
              >
                <button
                  type="button"
                  onClick={() => setSpeedMode('fast')}
                  aria-pressed={speedMode === 'fast'}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    speedMode === 'fast'
                      ? 'bg-white text-[#0F2942] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  極速模式
                </button>
                <button
                  type="button"
                  onClick={() => setSpeedMode('accurate')}
                  aria-pressed={speedMode === 'accurate'}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    speedMode === 'accurate'
                      ? 'bg-white text-[#0F2942] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  精準模式
                </button>
              </div>
              <label htmlFor="sync-interval" className="sr-only">
                同步辨識頻率
              </label>
              <select
                id="sync-interval"
                value={syncIntervalSec}
                onChange={(e) => setSyncIntervalSec(clampSyncIntervalSec(Number(e.target.value)))}
                className="px-2.5 py-2 text-xs text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {ALLOWED_SYNC_INTERVALS_SEC.map((sec) => (
                  <option key={sec} value={sec}>
                    每 {sec} 秒同步辨識
                  </option>
                ))}
              </select>

              {showingSnapshotFallback && (
                <button
                  type="button"
                  onClick={() => refreshSnapshotSmoothly()}
                  aria-label="立即更新監視器畫面"
                  className="p-2 text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                </button>
              )}

              <button
                type="button"
                onClick={onToggleSound}
                aria-label={soundEnabled ? '關閉即時警報音效' : '開啟即時警報音效'}
                aria-pressed={soundEnabled}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  soundEnabled
                    ? 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                    : 'bg-slate-100 text-slate-500 border-slate-200'
                }`}
              >
                {soundEnabled ? (
                  <Bell className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
                ) : (
                  <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                {soundEnabled ? '警報音效開啟' : '已靜音'}
              </button>

              <a
                href={CAMERA_METADATA.sourcePageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                tw.live 原站
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>

          {(analysisError || screenError) && (
            <div
              role="alert"
              className="mx-4 sm:mx-5 mb-3 px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-center justify-between gap-3"
            >
              <span>{screenError || analysisError}</span>
              <button
                type="button"
                onClick={() => {
                  setAnalysisError(null);
                  setScreenError(null);
                }}
                className="text-amber-800 font-medium underline shrink-0 cursor-pointer"
              >
                關閉
              </button>
            </div>
          )}

          {/* 4-Column Live Traffic Flow Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-t border-slate-200">
            <div className="p-4">
              <div className="text-xs text-slate-500">自小客車／計程車</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold text-slate-900 font-mono-tabular">
                  {liveCounts.cars}
                </span>
                <span className="text-xs text-slate-500">輛</span>
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-slate-500">普通重機／機車</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold text-blue-700 font-mono-tabular">
                  {liveCounts.motorcycles}
                </span>
                <span className="text-xs text-slate-500">輛</span>
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-slate-500">公車／大型車</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold text-slate-900 font-mono-tabular">
                  {liveCounts.heavyVehicles}
                </span>
                <span className="text-xs text-slate-500">輛</span>
              </div>
            </div>
            <div className="p-4">
              <div className="text-xs text-slate-500">路口通行行人</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold text-sky-700 font-mono-tabular">
                  {liveCounts.pedestrians}
                </span>
                <span className="text-xs text-slate-500">人</span>
              </div>
            </div>
          </div>

          {/* AI Scene Summary Footer */}
          <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
            <p className="leading-relaxed">
              <span className="font-semibold text-slate-800 mr-1.5">即時路口判讀：</span>
              {sceneSummary}
            </p>
            <span className="font-mono-tabular text-slate-500 whitespace-nowrap shrink-0">
              {lastScanTime ? `最近同步：${lastScanTime}` : `啟用法規：${enabledLawCodes.length} 項`}
            </span>
          </div>
        </section>

        {/* Right 4 cols: Real-Time Violation Alert Stream */}
        <aside className="xl:col-span-4 bg-white border border-slate-200 rounded-xl flex flex-col">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">即時違規警報佇列</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                未讀警報 <span className="font-mono-tabular font-semibold text-red-700">{unacknowledgedCount}</span> 件
                <span className="mx-1.5" aria-hidden="true">·</span>
                啟用 {enabledLawCodes.length} 項台灣法規
              </p>
            </div>
          </div>

          {recentAlerts.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800">目前無待處理違規警報</p>
              <p className="text-xs text-slate-500 leading-relaxed">
                系統將持續隨直播畫面即時辨識，偵測違規時立即截圖存檔並於此推播警報。
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-200 max-h-[640px] overflow-y-auto">
              {recentAlerts.map((item) => {
                const severityColor =
                  item.severity === 'critical'
                    ? 'text-red-700'
                    : item.severity === 'high'
                    ? 'text-amber-700'
                    : 'text-slate-700';

                return (
                  <li
                    key={item.id}
                    className={`p-4 transition-colors ${
                      !item.acknowledged ? 'bg-red-50/40' : 'bg-white hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className={`font-semibold ${severityColor}`}>
                        {SEVERITY_LABEL[item.severity]} · {item.lawCode}
                      </span>
                      <span className="font-mono-tabular text-slate-500">
                        {item.timestamp.slice(11) || item.timestamp}
                      </span>
                    </div>

                    <p className="text-sm font-semibold text-slate-900 mt-1 leading-snug">
                      {item.violationTitle}
                    </p>
                    <p className="text-xs text-slate-600 mt-1 line-clamp-2 leading-relaxed">
                      {item.reason}
                    </p>

                    <div className="mt-2.5 flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="font-mono-tabular">{item.fineRange}</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onInspectViolation(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 hover:text-blue-900 hover:bg-blue-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                          檢視截圖
                        </button>
                        {!item.acknowledged && (
                          <button
                            type="button"
                            onClick={() => onAcknowledgeAlert(item.id)}
                            aria-label={`確認已讀警報 ${item.id}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            已讀
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
};
