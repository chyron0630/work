import express, { Express } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import {
  CAMERA_METADATA,
  DetectedViolation,
  TAIWAN_TRAFFIC_LAWS,
  TrafficFlowLog,
} from './src/domain/taiwanTrafficLaws.js';
import { createBaselineViolations } from './src/domain/seedData.js';
import {
  extractAndParseModelJson,
  isModelUnavailableError,
  isTransientAiError,
  parseRateLimitInfo,
} from './src/utils/aiResponseParser.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isServerlessRuntime = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
);
const DATA_DIR = isServerlessRuntime
  ? path.join(os.tmpdir(), 'nwt0582-traffic-data')
  : path.resolve(__dirname, 'data');
const EVIDENCE_DIR = path.resolve(DATA_DIR, 'evidence');
const STORE_FILE = path.resolve(DATA_DIR, 'store.json');

let diskWritable = true;
try {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
} catch {
  diskWritable = false;
}

interface LocalStore {
  violations: DetectedViolation[];
  deletedViolationIds: string[];
  flowLogs: TrafficFlowLog[];
}

let storeCache: LocalStore | null = null;
const evidenceMemoryCache = new Map<string, Buffer>();
const MAX_MEMORY_EVIDENCE_ITEMS = 30;

function rememberEvidenceInMemory(filename: string, buffer: Buffer): void {
  if (evidenceMemoryCache.has(filename)) {
    evidenceMemoryCache.delete(filename);
  }
  evidenceMemoryCache.set(filename, buffer);
  if (evidenceMemoryCache.size > MAX_MEMORY_EVIDENCE_ITEMS) {
    const oldestKey = evidenceMemoryCache.keys().next().value;
    if (oldestKey) {
      evidenceMemoryCache.delete(oldestKey);
    }
  }
}

function readStore(): LocalStore {
  if (storeCache) {
    return storeCache;
  }
  if (diskWritable) {
    try {
      if (fs.existsSync(STORE_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8')) as Partial<LocalStore>;
        storeCache = {
          violations: Array.isArray(parsed.violations) ? parsed.violations : [],
          deletedViolationIds: Array.isArray(parsed.deletedViolationIds)
            ? parsed.deletedViolationIds.filter((id): id is string => typeof id === 'string')
            : [],
          flowLogs: Array.isArray(parsed.flowLogs) ? parsed.flowLogs : [],
        };
        return storeCache;
      }
    } catch (err) {
      console.error('Failed to read local store:', err);
    }
  }
  storeCache = { violations: [], deletedViolationIds: [], flowLogs: [] };
  return storeCache;
}

function writeStore(store: LocalStore): void {
  storeCache = store;
  if (!diskWritable) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${STORE_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf-8');
    fs.renameSync(tmpFile, STORE_FILE);
  } catch (err) {
    console.warn('Local disk store write skipped (ephemeral/read-only fs):', err);
  }
}

let cachedSnapshotBuffer: Buffer | null = null;
let cachedSnapshotUpdatedAt = '';
let cachedSnapshotEtag = '';

async function fetchLatestCameraSnapshot(): Promise<{
  buffer: Buffer;
  updatedAt: string;
  etag: string;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const url = `${CAMERA_METADATA.snapshotUpstreamUrl}?t=${Date.now()}`;
    const resp = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; TrafficMonitor/1.0)',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
        Referer: 'https://tw.live/',
      },
    });
    if (!resp.ok) {
      throw new Error(`Upstream snapshot returned HTTP ${resp.status}`);
    }
    const arrayBuf = await resp.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    if (buffer.length < 1024) {
      throw new Error('Upstream snapshot payload too small');
    }
    cachedSnapshotBuffer = buffer;
    cachedSnapshotUpdatedAt = resp.headers.get('last-modified') || new Date().toISOString();
    cachedSnapshotEtag = resp.headers.get('etag') || `${buffer.length}`;
    return { buffer, updatedAt: cachedSnapshotUpdatedAt, etag: cachedSnapshotEtag };
  } catch (err) {
    if (cachedSnapshotBuffer) {
      return {
        buffer: cachedSnapshotBuffer,
        updatedAt: cachedSnapshotUpdatedAt,
        etag: cachedSnapshotEtag,
      };
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

let sharedGeminiClient: GoogleGenAI | null = null;
let cachedApiKeyFingerprint = '';
const modelCooldownUntil = new Map<string, { untilMs: number; isDailyQuota: boolean; retryAfterSec: number; message: string }>();
let lastRateLimitLogAt = 0;

function resolveGeminiApiKey(): string | null {
  const raw = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  const unquoted = raw.replace(/^["']|["']$/g, '').trim();
  if (!unquoted || unquoted === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return unquoted;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  const fingerprint = `${apiKey.slice(0, 6)}:${apiKey.slice(-4)}:${apiKey.length}`;
  if (!sharedGeminiClient || cachedApiKeyFingerprint !== fingerprint) {
    sharedGeminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedApiKeyFingerprint = fingerprint;
    modelCooldownUntil.clear();
  }
  return sharedGeminiClient;
}

function setModelCooldown(model: string, err: unknown): void {
  const info = parseRateLimitInfo(err);
  if (!info.isRateLimit) return;
  const rawRetrySec = info.retryAfterSec ?? (info.isDailyQuota ? 3600 : 30);
  // Cap in-memory server cooldown to 10 minutes so upgrading a key or quota reset recovers smoothly
  const cooldownMs = Math.min(10 * 60 * 1000, Math.max(20_000, rawRetrySec * 1000));
  const msg = err instanceof Error ? err.message : String(err);
  modelCooldownUntil.set(model, {
    untilMs: Date.now() + cooldownMs,
    isDailyQuota: info.isDailyQuota,
    retryAfterSec: rawRetrySec,
    message: msg,
  });
}

function getActiveCooldown(model: string, bypassShortCooldown: boolean): { untilMs: number; isDailyQuota: boolean; retryAfterSec: number; message: string } | null {
  const entry = modelCooldownUntil.get(model);
  if (!entry) return null;
  const now = Date.now();
  if (now >= entry.untilMs) {
    modelCooldownUntil.delete(model);
    return null;
  }
  if (bypassShortCooldown && !entry.isDailyQuota) {
    modelCooldownUntil.delete(model);
    return null;
  }
  return entry;
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{3,80}$/;

export function createApiApp(): Express {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      camera: CAMERA_METADATA,
      geminiConfigured: Boolean(resolveGeminiApiKey()),
    });
  });

  // Live NWT0582 snapshot proxy (CORS-safe for canvas capture & Gemini Vision)
  app.get('/api/cam/snapshot', async (_req, res) => {
    try {
      const { buffer, updatedAt, etag } = await fetchLatestCameraSnapshot();
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('X-Camera-Id', CAMERA_METADATA.id);
      res.setHeader('X-Upstream-Updated', updatedAt);
      res.setHeader('X-Upstream-Etag', etag);
      res.setHeader('Access-Control-Expose-Headers', 'X-Upstream-Updated, X-Upstream-Etag');
      res.send(buffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to fetch live camera snapshot';
      res.status(502).json({ error: message });
    }
  });

  // Cached server-side HLS reachability probe (always HTTP 200 so clients never trigger console 502 errors)
  let hlsProbeCache: { available: boolean; checkedAt: number } | null = null;
  app.get('/api/cam/hls/status', async (_req, res) => {
    const now = Date.now();
    if (hlsProbeCache && now - hlsProbeCache.checkedAt < 60_000) {
      return res.json({ available: hlsProbeCache.available });
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const upstream = await fetch(CAMERA_METADATA.hlsUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; TrafficMonitor/1.0)',
          Referer: 'https://tw.live/',
        },
      });
      hlsProbeCache = { available: upstream.ok, checkedAt: now };
    } catch {
      hlsProbeCache = { available: false, checkedAt: now };
    } finally {
      clearTimeout(timeout);
    }
    return res.json({ available: hlsProbeCache.available });
  });

  // Optional HLS manifest & segment proxy (enables CORS-clean canvas capture when upstream is reachable)
  app.get('/api/cam/hls/live.m3u8', async (_req, res) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    try {
      const upstream = await fetch(CAMERA_METADATA.hlsUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; TrafficMonitor/1.0)',
          Referer: 'https://tw.live/',
        },
      });
      if (!upstream.ok) {
        return res.status(502).json({ error: `HLS upstream HTTP ${upstream.status}` });
      }
      const manifest = await upstream.text();
      const rewritten = manifest
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) return line;
          return `/api/cam/hls/segment?file=${encodeURIComponent(trimmed)}`;
        })
        .join('\n');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(rewritten);
    } catch {
      return res.status(502).json({ error: 'HLS upstream unreachable from server region' });
    } finally {
      clearTimeout(timeout);
    }
  });

  app.get('/api/cam/hls/segment', async (req, res) => {
    const file = typeof req.query.file === 'string' ? req.query.file : '';
    if (!/^[a-zA-Z0-9._-]{1,120}$/.test(file)) {
      return res.status(400).json({ error: 'Invalid segment name' });
    }
    const base = CAMERA_METADATA.hlsUrl.replace(/live\.m3u8$/, '');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const upstream = await fetch(`${base}${file}`, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; TrafficMonitor/1.0)',
          Referer: 'https://tw.live/',
        },
      });
      if (!upstream.ok) {
        return res.status(502).end();
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'video/mp2t');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buf);
    } catch {
      return res.status(502).end();
    } finally {
      clearTimeout(timeout);
    }
  });

  // Server-side Gemini Vision traffic flow & Taiwan law violation analysis (ultra-low-latency wire schema)
  app.post('/api/analyze-frame', async (req, res) => {
    const startedAt = Date.now();
    try {
      const { imageBase64, mimeType, enabledLawCodes, mode, manual } = req.body as {
        imageBase64?: string;
        mimeType?: string;
        enabledLawCodes?: string[];
        mode?: 'fast' | 'accurate';
        manual?: boolean;
      };

      const isFastMode = mode !== 'accurate';
      const isManualTrigger = Boolean(manual);

      let cleanBase64 = '';
      let resolvedMime = mimeType || 'image/jpeg';

      if (typeof imageBase64 === 'string' && imageBase64.length > 100) {
        const match = imageBase64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match) {
          resolvedMime = match[1];
          cleanBase64 = match[2];
        } else {
          cleanBase64 = imageBase64;
        }
      } else {
        const { buffer } = await fetchLatestCameraSnapshot();
        cleanBase64 = buffer.toString('base64');
        resolvedMime = 'image/jpeg';
      }

      const activeCodes =
        Array.isArray(enabledLawCodes) && enabledLawCodes.length > 0
          ? enabledLawCodes
          : TAIWAN_TRAFFIC_LAWS.map((l) => l.code);

      const activeLaws = TAIWAN_TRAFFIC_LAWS.filter((l) => activeCodes.includes(l.code));
      const compactLawList = activeLaws.map((l) => `${l.code}:${l.shortLabel}`).join('、');

      const ai = getGeminiClient();

      const maxBoxes = isFastMode ? 4 : 10;
      const fastSystemInstruction = `台灣板橋路口(NWT0582)極速交通辨識。僅回傳單行精簡JSON(無空白換行、無markdown)：{"c":小客車數,"m":機車數,"h":大車數,"p":行人數,"lt":"red|green|yellow|unknown","s":"15字內繁中路況","o":[[y1,x1,y2,x2,"繁中類別",0或1違規]],"vs":[["法規碼","vehicle|motorcycle|pedestrian","簡短繁中原因",0.9,y1,x1,y2,x2]]}。o最多${maxBoxes}個主要目標(座標0-1000整數)；依台灣法規(${compactLawList})嚴謹判違規，無明確違規時vs為[]。`;
      const structuredSystemInstruction = `台灣板橋路口(NWT0582)即時交通辨識。回傳精簡JSON(全繁中)：
1.計數 c=小客車,m=機車,h=大型車,p=行人。
2.lt=號誌(red/green/yellow/unknown)，s=20字內路況摘要。
3.o=最多${maxBoxes}個主要目標框(0-1000整數 y1,x1,y2,x2,l中文類別,v是否違規)。
4.依台灣法規(${compactLawList})嚴謹判違規，有明確違規才填vs(lc法規碼,t目標,r簡短原因,cf信心度0-1,y1,x1,y2,x2)，無違規回傳[]。`;
      const systemInstruction = isFastMode ? fastSystemInstruction : structuredSystemInstruction;

      const compactSchema = {
        type: 'object',
        properties: {
          c: { type: 'integer' },
          m: { type: 'integer' },
          h: { type: 'integer' },
          p: { type: 'integer' },
          lt: { type: 'string', enum: ['red', 'green', 'yellow', 'unknown'] },
          s: { type: 'string' },
          o: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                y1: { type: 'integer' },
                x1: { type: 'integer' },
                y2: { type: 'integer' },
                x2: { type: 'integer' },
                l: { type: 'string' },
                v: { type: 'boolean' },
                lc: { type: 'string' },
              },
              required: ['y1', 'x1', 'y2', 'x2', 'l', 'v'],
            },
          },
          vs: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                lc: { type: 'string' },
                t: { type: 'string', enum: ['vehicle', 'motorcycle', 'pedestrian'] },
                r: { type: 'string' },
                cf: { type: 'number' },
                y1: { type: 'integer' },
                x1: { type: 'integer' },
                y2: { type: 'integer' },
                x2: { type: 'integer' },
              },
              required: ['lc', 't', 'r', 'cf', 'y1', 'x1', 'y2', 'x2'],
            },
          },
        },
        required: ['c', 'm', 'h', 'p', 'lt', 's', 'o', 'vs'],
      };

      const responseFormat = isFastMode
        ? { type: 'text' as const, mime_type: 'application/json' as const }
        : { type: 'text' as const, mime_type: 'application/json' as const, schema: compactSchema };

      const modelCandidates = ['gemini-3.5-flash-lite', 'gemini-helium'] as const;
      let rawText: string | undefined;
      let modelUsed: string = modelCandidates[0];
      let lastErr: unknown = null;
      let usedGenerateContentFallback = false;
      let shouldTryFallbackModels = false;

      for (const candidate of modelCandidates) {
        const activeCooldown = getActiveCooldown(candidate, isManualTrigger);
        if (activeCooldown) {
          lastErr = new Error(activeCooldown.message);
          shouldTryFallbackModels = true;
          continue;
        }
        try {
          const interaction = await ai.interactions.create({
            model: candidate,
            system_instruction: systemInstruction,
            input: [
              {
                type: 'image',
                mime_type: resolvedMime,
                data: cleanBase64,
              },
              {
                type: 'text',
                text: isFastMode ? '辨識' : '辨識此影格人車數、目標框與違規。',
              },
            ],
            generation_config: {
              thinking_level: 'minimal',
            },
            store: false,
            response_format: responseFormat,
          });
          rawText = interaction.output_text?.trim();
          modelUsed = candidate;
          if (rawText) break;
        } catch (err) {
          lastErr = err;
          const rateInfo = parseRateLimitInfo(err);
          if (rateInfo.isRateLimit) {
            setModelCooldown(candidate, err);
            shouldTryFallbackModels = true;
            continue;
          }
          if (isModelUnavailableError(err)) {
            shouldTryFallbackModels = true;
            continue;
          }
          if (!isTransientAiError(err)) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, 300));
        }
      }

      // Fallback for external deployments (e.g. Vercel) or when primary models are rate-limited/unavailable
      if (!rawText && (shouldTryFallbackModels || isModelUnavailableError(lastErr))) {
        const publicFallbackModels = ['gemini-2.5-flash-lite', 'gemini-2.5-flash'] as const;
        for (const fallbackModel of publicFallbackModels) {
          const activeCooldown = getActiveCooldown(fallbackModel, isManualTrigger);
          if (activeCooldown) {
            lastErr = new Error(activeCooldown.message);
            continue;
          }
          try {
            const genResp = await ai.models.generateContent({
              model: fallbackModel,
              contents: [
                {
                  inlineData: {
                    mimeType: resolvedMime,
                    data: cleanBase64,
                  },
                },
                isFastMode ? '辨識' : '辨識此影格人車數、目標框與違規。',
              ],
              config: {
                systemInstruction,
                responseMimeType: 'application/json',
              },
            });
            rawText = genResp.text?.trim();
            modelUsed = fallbackModel;
            usedGenerateContentFallback = true;
            if (rawText) break;
          } catch (fbErr) {
            lastErr = fbErr;
            if (parseRateLimitInfo(fbErr).isRateLimit) {
              setModelCooldown(fallbackModel, fbErr);
              continue;
            }
            if (!isModelUnavailableError(fbErr) && !isTransientAiError(fbErr)) {
              throw fbErr;
            }
          }
        }
      }

      if (!rawText) {
        if (lastErr) throw lastErr;
        return res.status(502).json({ error: 'AI 模型未回傳有效的辨識結果，請稍後重試。' });
      }

      let compact: ReturnType<typeof extractAndParseModelJson>;
      try {
        compact = extractAndParseModelJson(rawText);
      } catch {
        let retryParsed: ReturnType<typeof extractAndParseModelJson> | null = null;
        if (usedGenerateContentFallback) {
          try {
            const retryResp = await ai.models.generateContent({
              model: modelUsed,
              contents: [
                { inlineData: { mimeType: resolvedMime, data: cleanBase64 } },
                '辨識此影格人車數、目標框與違規。',
              ],
              config: {
                systemInstruction: structuredSystemInstruction,
                responseMimeType: 'application/json',
              },
            });
            const retryText = retryResp.text?.trim();
            if (retryText) {
              retryParsed = extractAndParseModelJson(retryText);
            }
          } catch {
            // Handled below
          }
        } else {
          for (const candidate of [modelUsed, ...modelCandidates.filter((m) => m !== modelUsed)]) {
            try {
              const retryInteraction = await ai.interactions.create({
                model: candidate,
                system_instruction: structuredSystemInstruction,
                input: [
                  {
                    type: 'image',
                    mime_type: resolvedMime,
                    data: cleanBase64,
                  },
                  {
                    type: 'text',
                    text: '辨識此影格人車數、目標框與違規。',
                  },
                ],
                generation_config: {
                  thinking_level: 'minimal',
                },
                store: false,
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: compactSchema,
                },
              });
              const retryText = retryInteraction.output_text?.trim();
              if (retryText) {
                retryParsed = extractAndParseModelJson(retryText);
                modelUsed = candidate;
                break;
              }
            } catch (retryErr) {
              if (!isTransientAiError(retryErr) && !isModelUnavailableError(retryErr)) {
                break;
              }
            }
          }
        }
        if (!retryParsed) {
          return res.status(502).json({ error: 'AI 模型回傳格式異常，請稍後重試。' });
        }
        compact = retryParsed;
      }

      const normalizeLabel = (raw: unknown): string => {
        const s = String(raw || '').trim();
        const lower = s.toLowerCase();
        if (lower === 'car' || lower === 'taxi' || lower === 'suv' || lower === 'vehicle' || lower === 'c') return '小客車';
        if (lower === 'motorcycle' || lower === 'scooter' || lower === 'motorbike' || lower === 'bike' || lower === 'm') return '機車';
        if (lower === 'pedestrian' || lower === 'person' || lower === 'p') return '行人';
        if (lower === 'bus') return '公車';
        if (lower === 'truck' || lower === 'heavy' || lower === 'h') return '大型車';
        return s || '目標';
      };

      const validLt =
        compact.lt === 'red' || compact.lt === 'green' || compact.lt === 'yellow' || compact.lt === 'unknown'
          ? compact.lt
          : 'unknown';

      const normalizedObjects = (Array.isArray(compact.o) ? compact.o : [])
        .map((item) => {
          if (Array.isArray(item) && item.length >= 5) {
            return {
              ymin: Number(item[0]) || 0,
              xmin: Number(item[1]) || 0,
              ymax: Number(item[2]) || 0,
              xmax: Number(item[3]) || 0,
              label: normalizeLabel(item[4]),
              isViolation: Boolean(item[5]),
              lawCode: typeof item[6] === 'string' ? item[6] : undefined,
            };
          }
          if (item && typeof item === 'object') {
            const box = item as Record<string, unknown>;
            return {
              ymin: Number(box.y1 ?? box.ymin) || 0,
              xmin: Number(box.x1 ?? box.xmin) || 0,
              ymax: Number(box.y2 ?? box.ymax) || 0,
              xmax: Number(box.x2 ?? box.xmax) || 0,
              label: normalizeLabel(box.l ?? box.label),
              isViolation: Boolean(box.v ?? box.isViolation),
              lawCode: typeof (box.lc ?? box.lawCode) === 'string' ? String(box.lc ?? box.lawCode) : undefined,
            };
          }
          return null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null && x.ymax > x.ymin && x.xmax > x.xmin);

      const normalizeTargetType = (raw: unknown): 'vehicle' | 'motorcycle' | 'pedestrian' => {
        const s = String(raw || '').toLowerCase();
        if (s.includes('motor') || s.includes('機車') || s.includes('scooter')) return 'motorcycle';
        if (s.includes('ped') || s.includes('行人') || s.includes('person')) return 'pedestrian';
        return 'vehicle';
      };

      const normalizedViolations = (Array.isArray(compact.vs) ? compact.vs : [])
        .map((item) => {
          if (Array.isArray(item) && item.length >= 8) {
            return {
              lawCode: String(item[0] || ''),
              targetType: normalizeTargetType(item[1]),
              reason: String(item[2] || ''),
              confidence: Number(item[3]) || 0.85,
              ymin: Number(item[4]) || 0,
              xmin: Number(item[5]) || 0,
              ymax: Number(item[6]) || 0,
              xmax: Number(item[7]) || 0,
            };
          }
          if (item && typeof item === 'object') {
            const vio = item as Record<string, unknown>;
            return {
              lawCode: String(vio.lc ?? vio.lawCode ?? ''),
              targetType: normalizeTargetType(vio.t ?? vio.targetType),
              reason: String(vio.r ?? vio.reason ?? ''),
              confidence: Number(vio.cf ?? vio.confidence) || 0.85,
              ymin: Number(vio.y1 ?? vio.ymin) || 0,
              xmin: Number(vio.x1 ?? vio.xmin) || 0,
              ymax: Number(vio.y2 ?? vio.ymax) || 0,
              xmax: Number(vio.x2 ?? vio.xmax) || 0,
            };
          }
          return null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null && Boolean(x.lawCode) && Boolean(x.reason));

      const normalized = {
        counts: {
          cars: Number(compact.c) || 0,
          motorcycles: Number(compact.m) || 0,
          heavyVehicles: Number(compact.h) || 0,
          pedestrians: Number(compact.p) || 0,
        },
        trafficLightState: validLt,
        sceneSummary: typeof compact.s === 'string' && compact.s.trim() ? compact.s.trim() : '即時路口監控中',
        objects: normalizedObjects,
        violations: normalizedViolations,
      };

      return res.json({
        analyzedAt: new Date().toISOString(),
        cameraId: CAMERA_METADATA.id,
        latencyMs: Date.now() - startedAt,
        modelUsed,
        mode: isFastMode ? 'fast' : 'accurate',
        result: normalized,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'GEMINI_API_KEY_MISSING') {
        return res.status(503).json({
          code: 'API_KEY_MISSING',
          error: '尚未設定 GEMINI_API_KEY，請於部署平台（如 Vercel Environment Variables 或 AI Studio Secrets）設定金鑰。',
        });
      }
      const rateInfo = parseRateLimitInfo(err);
      if (rateInfo.isRateLimit) {
        const now = Date.now();
        if (now - lastRateLimitLogAt > 60_000) {
          lastRateLimitLogAt = now;
          console.warn('Gemini rate limit reached (throttled log):', message);
        }
        const retrySec = rateInfo.retryAfterSec ?? (rateInfo.isDailyQuota ? 3600 : 30);
        res.setHeader('Retry-After', String(retrySec));
        return res.status(429).json({
          code: rateInfo.isDailyQuota ? 'QUOTA_EXHAUSTED' : 'RATE_LIMITED',
          retryAfterSec: retrySec,
          error: rateInfo.isDailyQuota
            ? 'Gemini API 免費額度今日已達上限，系統已暫停連續 AI 辨識（即時路口畫面不受影響）。請於 AI Studio「Settings > Secrets」或部署平台切換付費 API 金鑰，或稍後手動點擊「立即單幀辨識」。'
            : `Gemini API 請求過於頻繁，系統將於 ${Math.min(60, Math.max(15, retrySec))} 秒後自動重試。`,
        });
      }
      console.error('Gemini frame analysis failed:', message);
      return res.status(502).json({
        code: 'UPSTREAM_ERROR',
        error: `AI 辨識服務發生錯誤：${message}`,
      });
    }
  });

  // Persist annotated violation screenshot image & metadata record
  app.post('/api/evidence', async (req, res) => {
    try {
      const { record, imageDataUrl } = req.body as {
        record?: DetectedViolation;
        imageDataUrl?: string;
      };

      if (!record || !record.id || !SAFE_ID_REGEX.test(record.id)) {
        return res.status(400).json({ error: '無效的違規紀錄編號。' });
      }

      const filename = `${record.id}.jpg`;
      let savedUrl = `/api/evidence/${filename}`;
      let savedImageFile = false;

      const writeEvidenceBytes = (buf: Buffer) => {
        rememberEvidenceInMemory(filename, buf);
        if (diskWritable) {
          try {
            fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
            fs.writeFileSync(path.join(EVIDENCE_DIR, filename), buf);
          } catch {
            // In-memory cache already holds the image in serverless runtimes
          }
        }
      };

      if (typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:image/')) {
        const match = imageDataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/);
        if (match) {
          const imgBuffer = Buffer.from(match[2], 'base64');
          if (imgBuffer.length > 8 * 1024 * 1024) {
            return res.status(413).json({ error: '截圖檔案超過 8MB 上限。' });
          }
          writeEvidenceBytes(imgBuffer);
          savedImageFile = true;
        }
      }

      if (!savedImageFile) {
        try {
          const { buffer } = await fetchLatestCameraSnapshot();
          writeEvidenceBytes(buffer);
          savedImageFile = true;
        } catch {
          savedUrl = '/api/cam/snapshot';
        }
      }

      const finalRecord: DetectedViolation = {
        ...record,
        screenshotUrl: savedUrl,
      };

      const store = readStore();
      const existingIdx = store.violations.findIndex((v) => v.id === finalRecord.id);
      if (existingIdx >= 0) {
        store.violations[existingIdx] = finalRecord;
      } else {
        store.violations.unshift(finalRecord);
      }
      store.violations = store.violations.slice(0, 200);
      writeStore(store);

      return res.status(201).json({ record: finalRecord });
    } catch (err) {
      const message = err instanceof Error ? err.message : '儲存違規截圖失敗';
      return res.status(500).json({ error: message });
    }
  });

  // Serve saved violation screenshot image (supports ?download=1, gracefully backfills if ephemeral disk reset)
  app.get('/api/evidence/:filename', async (req, res) => {
    const filename = req.params.filename;
    if (!/^[a-zA-Z0-9_-]{3,80}\.jpg$/.test(filename)) {
      return res.status(400).json({ error: 'Invalid evidence filename' });
    }
    res.setHeader('Content-Type', 'image/jpeg');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="NWT0582_${filename}"`);
    }
    const cachedMem = evidenceMemoryCache.get(filename);
    if (cachedMem) {
      return res.send(cachedMem);
    }
    const targetPath = path.join(EVIDENCE_DIR, filename);
    if (diskWritable && fs.existsSync(targetPath)) {
      return res.sendFile(targetPath);
    }
    try {
      const { buffer } = await fetchLatestCameraSnapshot();
      res.setHeader('X-Evidence-Fallback', '1');
      return res.send(buffer);
    } catch {
      return res.status(404).json({ error: 'Screenshot not found' });
    }
  });

  // List persisted local violation records & flow logs
  app.get('/api/records', (_req, res) => {
    const store = readStore();
    res.json(store);
  });

  // Update review status / notes / acknowledged flag (supports both persisted and baseline records)
  app.patch('/api/records/:id', (req, res) => {
    const id = req.params.id;
    if (!SAFE_ID_REGEX.test(id)) {
      return res.status(400).json({ error: 'Invalid record ID' });
    }
    const { status, acknowledged, notes } = req.body as Partial<DetectedViolation>;
    const store = readStore();
    let idx = store.violations.findIndex((v) => v.id === id);
    if (idx < 0) {
      const baselineMatch = createBaselineViolations().find((v) => v.id === id);
      if (!baselineMatch || store.deletedViolationIds.includes(id)) {
        return res.status(404).json({ error: 'Record not found' });
      }
      store.violations.push({ ...baselineMatch });
      idx = store.violations.length - 1;
    }
    if (status && ['pending', 'confirmed', 'dismissed'].includes(status)) {
      store.violations[idx].status = status;
    }
    if (typeof acknowledged === 'boolean') {
      store.violations[idx].acknowledged = acknowledged;
    }
    if (typeof notes === 'string') {
      store.violations[idx].notes = notes.slice(0, 500);
    }
    writeStore(store);
    return res.json({ record: store.violations[idx] });
  });

  // Delete a violation record & its screenshot file (tracks tombstone so baseline records stay deleted)
  app.delete('/api/records/:id', (req, res) => {
    const id = req.params.id;
    if (!SAFE_ID_REGEX.test(id)) {
      return res.status(400).json({ error: 'Invalid record ID' });
    }
    const store = readStore();
    store.violations = store.violations.filter((v) => v.id !== id);
    if (!store.deletedViolationIds.includes(id)) {
      store.deletedViolationIds.push(id);
      store.deletedViolationIds = store.deletedViolationIds.slice(-300);
    }
    writeStore(store);

    evidenceMemoryCache.delete(`${id}.jpg`);
    if (diskWritable) {
      try {
        const imgPath = path.join(EVIDENCE_DIR, `${id}.jpg`);
        if (fs.existsSync(imgPath)) {
          fs.unlinkSync(imgPath);
        }
      } catch {
        // Ignore cleanup failure on ephemeral filesystems
      }
    }
    return res.json({ deleted: id });
  });

  // Save or upsert traffic flow log entry by hourLabel so hourly updates persist cleanly
  app.post('/api/flow-logs', (req, res) => {
    const log = req.body as TrafficFlowLog;
    if (!log || !log.id || !SAFE_ID_REGEX.test(log.id) || typeof log.hourLabel !== 'string') {
      return res.status(400).json({ error: 'Invalid flow log' });
    }
    const store = readStore();
    const existingIdx = store.flowLogs.findIndex((item) => item.hourLabel === log.hourLabel);
    if (existingIdx >= 0) {
      store.flowLogs[existingIdx] = log;
    } else {
      store.flowLogs.push(log);
    }
    store.flowLogs = store.flowLogs.slice(-200);
    writeStore(store);
    return res.status(201).json({ log });
  });

  return app;
}
