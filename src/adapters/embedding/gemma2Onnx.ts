import { EmbeddingAdapter } from './types';
import { truncateAndNormalize } from './mock';

const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<any>;

export interface Gemma2OnnxOptions {
  modelId?: string;
  dtype?: 'q4' | 'q8' | 'fp32';
  dimensions?: number;
}

/**
 * Local ONNX text-only feature extraction adapter for EmbeddingGemma 2.
 * Uses quantized ONNX weights (fp16 is unsupported by EmbeddingGemma activations)
 * and Matryoshka (MRL) truncation to 256 dimensions by default.
 */
export class Gemma2OnnxEmbeddingAdapter implements EmbeddingAdapter {
  public readonly name = 'onnx_gemma2';
  public readonly modelId: string;
  public readonly dtype: 'q4' | 'q8' | 'fp32';
  public readonly dimensions: number;

  private extractorPromise: Promise<any> | null = null;
  private warmupPromise: Promise<void> | null = null;

  constructor(options: Gemma2OnnxOptions = {}) {
    this.modelId = options.modelId || process.env.EMBEDDING_MODEL || 'onnx-community/embeddinggemma-2-ONNX';
    const rawDtype = (options.dtype || process.env.EMBEDDING_DTYPE || 'q4').toLowerCase();
    this.dtype = rawDtype === 'q8' || rawDtype === 'fp32' ? rawDtype : 'q4';
    this.dimensions = options.dimensions || parseInt(process.env.EMBEDDING_DIM || '256', 10) || 256;
  }

  private async getExtractor(): Promise<any> {
    if (!this.extractorPromise) {
      this.extractorPromise = (async () => {
        const transformers = await dynamicImport('@huggingface/transformers');
        console.log(`[Embedding:Gemma2] Loading text pipeline ${this.modelId} (dtype=${this.dtype}, dim=${this.dimensions})...`);
        const extractor = await transformers.pipeline('feature-extraction', this.modelId, {
          dtype: this.dtype
        });
        console.log(`[Embedding:Gemma2] Pipeline ready`);
        return extractor;
      })().catch((err) => {
        this.extractorPromise = null;
        throw err;
      });
    }
    return this.extractorPromise;
  }

  public async warmup(): Promise<void> {
    if (!this.warmupPromise) {
      this.warmupPromise = (async () => {
        const rssBeforeMb = process.memoryUsage().rss / (1024 * 1024);
        const t0 = performance.now();
        await this.embedQuery('warmup');
        const elapsedMs = Math.round(performance.now() - t0);
        const rssAfterMb = process.memoryUsage().rss / (1024 * 1024);
        const rssDeltaMb = rssAfterMb - rssBeforeMb;
        console.log(
          `[Embedding:Gemma2] Warmup complete in ${elapsedMs}ms (RSS ${rssAfterMb.toFixed(0)} MB, ${rssDeltaMb >= 0 ? '+' : ''}${rssDeltaMb.toFixed(0)} MB)`
        );
      })().catch((err) => {
        this.warmupPromise = null;
        throw err;
      });
    }
    return this.warmupPromise;
  }

  public formatQuery(text: string): string {
    return `task: search result | query: ${text.trim()}`;
  }

  public formatDocument(text: string): string {
    return `title: none | text: ${text.trim()}`;
  }

  public async embedQuery(text: string): Promise<number[]> {
    const extractor = await this.getExtractor();
    const output = await extractor(this.formatQuery(text), {
      pooling: 'mean',
      normalize: true
    });
    const data: ArrayLike<number> = output?.data || [];
    return truncateAndNormalize(data, this.dimensions);
  }

  public async embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const extractor = await this.getExtractor();
    const results: number[][] = [];
    for (const t of texts) {
      const output = await extractor(this.formatDocument(t), {
        pooling: 'mean',
        normalize: true
      });
      const data: ArrayLike<number> = output?.data || [];
      results.push(truncateAndNormalize(data, this.dimensions));
    }
    return results;
  }
}
