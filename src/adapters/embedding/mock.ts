import { EmbeddingAdapter } from './types';

export function l2Normalize(vec: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm === 0) {
    return vec.slice();
  }
  return vec.map((v) => v / norm);
}

export function truncateAndNormalize(vec: ArrayLike<number>, dimensions: number): number[] {
  const sliced: number[] = [];
  const limit = Math.min(dimensions, vec.length);
  for (let i = 0; i < limit; i++) {
    sliced.push(Number(vec[i]) || 0);
  }
  while (sliced.length < dimensions) {
    sliced.push(0);
  }
  return l2Normalize(sliced);
}

function hashToken(token: string): number {
  let h = 2166136261;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic offline embedding adapter using character trigrams and word hashing.
 * Produces normalized vectors so unit/integration tests require zero model downloads.
 */
export class MockEmbeddingAdapter implements EmbeddingAdapter {
  public readonly name = 'mock';
  public readonly dimensions: number;

  constructor(dimensions = 256) {
    this.dimensions = dimensions;
  }

  private encode(text: string): number[] {
    const vec = new Array<number>(this.dimensions).fill(0);
    const cleaned = String(text || '').toLowerCase().trim();
    if (!cleaned) return vec;

    const words = cleaned.split(/[^a-z0-9]+/).filter(Boolean);
    for (const w of words) {
      const idx = hashToken(w) % this.dimensions;
      vec[idx] += 2.0;

      for (let i = 0; i <= w.length - 3; i++) {
        const tri = w.slice(i, i + 3);
        const triIdx = hashToken(tri) % this.dimensions;
        vec[triIdx] += 1.0;
      }
    }

    return l2Normalize(vec);
  }

  public async embedQuery(text: string): Promise<number[]> {
    return this.encode(text);
  }

  public async embedDocuments(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.encode(t));
  }
}
