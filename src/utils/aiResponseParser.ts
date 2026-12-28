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

