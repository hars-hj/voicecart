import { EmbeddingAdapter } from './types';
import { MockEmbeddingAdapter } from './mock';
import { Gemma2OnnxEmbeddingAdapter } from './gemma2Onnx';
import { config } from '../../config';

export * from './types';
export * from './mock';
export * from './gemma2Onnx';

export function createEmbeddingAdapter(providerOverride?: string): EmbeddingAdapter | null {
  const provider = (providerOverride || config.embedding.provider || 'onnx_gemma2').toLowerCase();

  if (provider === 'disabled' || provider === 'none' || provider === 'off') {
    return null;
  }
  if (provider === 'mock') {
    return new MockEmbeddingAdapter(config.embedding.dimensions);
  }
  return new Gemma2OnnxEmbeddingAdapter({
    modelId: config.embedding.model,
    dtype: config.embedding.dtype,
    dimensions: config.embedding.dimensions
  });
}
