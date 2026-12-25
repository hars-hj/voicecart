import { describe, it, expect, vi } from 'vitest';
import {
  MockEmbeddingAdapter,
  l2Normalize,
  truncateAndNormalize
} from '../../src/adapters/embedding/mock';
import { Gemma2OnnxEmbeddingAdapter } from '../../src/adapters/embedding/gemma2Onnx';

function cosineSim(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

describe('EmbeddingGemma 2 & Vector Helpers', () => {
  it('truncates MRL vectors to 256 dimensions and L2 normalizes to unit norm', () => {
    const raw768 = Array.from({ length: 768 }, (_, i) => (i % 7) + 0.5);
    const vec256 = truncateAndNormalize(raw768, 256);

    expect(vec256).toHaveLength(256);
    const norm = Math.sqrt(vec256.reduce((acc, v) => acc + v * v, 0));
    expect(norm).toBeCloseTo(1.0, 5);
  });

  it('handles zero vectors cleanly in l2Normalize', () => {
    const zero = [0, 0, 0, 0];
    expect(l2Normalize(zero)).toEqual([0, 0, 0, 0]);
  });

  it('produces deterministic 256-dim MockEmbeddingAdapter vectors with higher similarity for related items', async () => {
    const mock = new MockEmbeddingAdapter(256);
    const q = await mock.embedQuery('basmati rice');
    const [riceDoc, soapDoc] = await mock.embedDocuments([
      'India Gate Aged Basmati Rice 1 kg',
      'Dettol Original Germ Protection Bath Soap 100 g'
    ]);

    expect(q).toHaveLength(256);
    expect(cosineSim(q, riceDoc)).toBeGreaterThan(cosineSim(q, soapDoc));
  });

  it('formats EmbeddingGemma 2 query and document task prefixes and defaults to q4 / 256d', () => {
    const adapter = new Gemma2OnnxEmbeddingAdapter();
    expect(adapter.name).toBe('onnx_gemma2');
    expect(adapter.dtype).toBe('q4');
    expect(adapter.dimensions).toBe(256);
    expect(adapter.formatQuery('cooking oil')).toBe('task: search result | query: cooking oil');
    expect(adapter.formatDocument('Fortune Sunflower Oil 1 L')).toBe(
      'title: none | text: Fortune Sunflower Oil 1 L'
    );
  });

  it('deduplicates concurrent warmup() calls and retries after a failure', async () => {
    const adapter = new Gemma2OnnxEmbeddingAdapter();
    const spy = vi
      .spyOn(adapter, 'embedQuery')
      .mockRejectedValueOnce(new Error('load failed'))
      .mockResolvedValueOnce(new Array(256).fill(0));

    await expect(adapter.warmup()).rejects.toThrow('load failed');
    await Promise.all([adapter.warmup(), adapter.warmup()]);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(1, 'warmup');
    expect(spy).toHaveBeenNthCalledWith(2, 'warmup');
  });
});
