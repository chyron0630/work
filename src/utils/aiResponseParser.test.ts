import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractAndParseModelJson,
  isModelUnavailableError,
  isTransientAiError,
} from './aiResponseParser';

test('extractAndParseModelJson parses clean JSON, fenced markdown, and prose-wrapped JSON', () => {
  assert.deepEqual(extractAndParseModelJson('{"c":2,"m":5,"h":0,"p":1,"lt":"green","s":"順暢","o":[],"vs":[]}'), {
    c: 2,
    m: 5,
    h: 0,
    p: 1,
    lt: 'green',
    s: '順暢',
    o: [],
    vs: [],
  });

  const fenced = '```json\n{"c":1,"m":3,"h":0,"p":0,"lt":"red","s":"停等","o":[],"vs":[]}\n```';
  assert.equal(extractAndParseModelJson(fenced).m, 3);

  const proseWrapped = '以下是辨識結果：{"c":4,"m":8,"h":1,"p":2,"lt":"unknown","s":"車多","o":[],"vs":[]} 完畢。';
  assert.equal(extractAndParseModelJson(proseWrapped).c, 4);

  assert.throws(() => extractAndParseModelJson('無法辨識'), /valid JSON object/);
});

test('isTransientAiError detects 5xx, rate-limit, and network failures but not bad-request errors', () => {
  assert.equal(isTransientAiError(new Error('503 UNAVAILABLE high demand')), true);
  assert.equal(isTransientAiError(new Error('500 INTERNAL server error')), true);
  assert.equal(isTransientAiError(new Error('504 DEADLINE_EXCEEDED')), true);
  assert.equal(isTransientAiError(new Error('TypeError: fetch failed')), true);
  assert.equal(isTransientAiError(new Error('400 INVALID_ARGUMENT: bad api key')), false);
});

test('isModelUnavailableError detects 404/unsupported model errors for GA fallback without catching auth failures', () => {
  assert.equal(
    isModelUnavailableError(new Error('404 NOT_FOUND: models/gemini-3.5-flash-lite is not found')),
    true
  );
  assert.equal(
    isModelUnavailableError(new Error('Model gemini-helium is not supported for this endpoint')),
    true
  );
  assert.equal(
    isModelUnavailableError(new Error('400 INVALID_ARGUMENT: unknown model')),
    true
  );
  assert.equal(
    isModelUnavailableError(new Error('403 PERMISSION_DENIED: API key not valid')),
    false
  );
  assert.equal(
    isModelUnavailableError(new Error('429 RESOURCE_EXHAUSTED: quota exceeded')),
    false
  );
});
