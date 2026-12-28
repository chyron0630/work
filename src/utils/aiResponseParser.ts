export interface CompactModelPayload {
  c?: number;
  m?: number;
  h?: number;
  p?: number;
  lt?: string;
  s?: string;
  o?: unknown[];
  vs?: unknown[];
}

/**
 * Extracts and parses the outermost JSON object from a Gemini response string,
 * safely stripping markdown code fences or accidental leading/trailing prose.
 */
export function extractAndParseModelJson(rawText: string): CompactModelPayload {
  const trimmed = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  try {
    const direct = JSON.parse(trimmed);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as CompactModelPayload;
    }
  } catch {
    // Fall through to balanced JSON object extraction
  }

  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const slice = trimmed.slice(start, end + 1);
    const parsed = JSON.parse(slice);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as CompactModelPayload;
    }
  }

  throw new Error('Model response did not contain a valid JSON object');
}

/**
 * Identifies transient Gemini / network errors that warrant automatic retry or fallback.
 */
export function isTransientAiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /500|502|503|504|429|UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED|high demand|fetch failed|ECONNRESET|ETIMEDOUT|timeout|socket|aborted/i.test(
    msg
  );
}

/**
 * Detects model-not-found or unsupported endpoint errors (e.g. when running
 * on external hosting like Vercel with a public API key lacking sandbox aliases).
 */
export function isModelUnavailableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /404|NOT_FOUND|not found|not supported|unknown model|invalid model|interactions.*400|INVALID_ARGUMENT/i.test(
    msg
  );
}

export interface RateLimitInfo {
  isRateLimit: boolean;
  isDailyQuota: boolean;
  retryAfterSec: number | null;
  modelName: string | null;
}

/**
 * Parses Gemini 429 / RESOURCE_EXHAUSTED errors to distinguish daily quota
 * exhaustion (e.g. Free Tier 20 req/day) from short per-minute throttling.
 */
export function parseRateLimitInfo(err: unknown): RateLimitInfo {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const isRateLimit =
    /\b429\b|RESOURCE_EXHAUSTED|rate limit exceeded|quota exceeded|too many requests/i.test(msg);

  if (!isRateLimit) {
    return { isRateLimit: false, isDailyQuota: false, retryAfterSec: null, modelName: null };
  }

  let retryAfterSec: number | null = null;
  const hmsMatch = msg.match(
    /(?:retry in|retryDelay["':\s]+)\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?!s))?\s*(?:(\d+(?:\.\d+)?)\s*s)?/i
  );
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const hours = Number(hmsMatch[1] || 0);
    const mins = Number(hmsMatch[2] || 0);
    const secs = Math.ceil(Number(hmsMatch[3] || 0));
    const total = hours * 3600 + mins * 60 + secs;
    if (total > 0) {
      retryAfterSec = total;
    }
  }

  const isDailyQuota =
    /per day|daily|free tier/i.test(msg) || (retryAfterSec !== null && retryAfterSec >= 600);

  const modelMatch = msg.match(/for model\s+([a-zA-Z0-9._-]+)/i);
  const modelName = modelMatch ? modelMatch[1] : null;

  return {
    isRateLimit: true,
    isDailyQuota,
    retryAfterSec,
    modelName,
  };
}

