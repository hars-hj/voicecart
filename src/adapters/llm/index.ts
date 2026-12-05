import { LLMAdapter } from './types';
import { MockLLMAdapter } from './mock';
import { SarvamLLMAdapter } from './sarvam';
import { GeminiLLMAdapter } from './gemini';
import { ScaleMaxLLMAdapter } from './scalemax';
import { ResilientLLMAdapter } from './resilience';
import { config } from '../../config';

export * from './types';
export * from './mock';
export * from './sarvam';
export * from './gemini';
export * from './scalemax';
export * from './resilience';

export function createLLMAdapter(profileOverride?: string): LLMAdapter {
  const profile = profileOverride || config.llm.profile || 'sarvam_105b_conv';

  switch (profile) {
    case 'mock':
      return new MockLLMAdapter();

    case 'scalemax':
    case 'gemini_scalemax':
    case 'gemini-3.8-flash':
    case 'gemini_38_flash':
      return new ScaleMaxLLMAdapter({
        apiKey: config.scalemaxApiKey || config.geminiApiKey,
        baseUrl: config.scalemaxBaseUrl,
        reasoningEffort: config.geminiReasoningEffort,
        temperature: config.llm.temperature,
        timeoutS: config.llm.timeoutS
      });

    case 'gpt-6.1-terra':
    case 'gpt_61_terra':
    case 'scalemax_gpt61':
      return new ScaleMaxLLMAdapter({
        modelId: 'gpt-6.1-terra',
        apiKey: config.scalemaxGptApiKey || config.scalemaxApiKey,
        baseUrl: config.scalemaxBaseUrl,
        reasoningEffort: process.env.SCALEMAX_THINKING_LEVEL || 'none',
        temperature: config.llm.temperature,
        timeoutS: config.llm.timeoutS
      });

    case 'gemini':
    case 'gemini_37_low':
    case 'gemini_36_low':
      if (config.scalemaxApiKey) {
        return new ScaleMaxLLMAdapter({
          apiKey: config.scalemaxApiKey,
          baseUrl: config.scalemaxBaseUrl,
          reasoningEffort: config.geminiReasoningEffort,
          temperature: config.llm.temperature,
          timeoutS: config.llm.timeoutS
        });
      }
      return new GeminiLLMAdapter({
        apiKey: config.geminiApiKey,
        temperature: config.llm.temperature,
        timeoutS: config.llm.timeoutS
      });

    case 'sarvam_105b_conv':
    case 'sarvam_105b_base':
    case 'sarvam':
    default:
      return new SarvamLLMAdapter({
        apiKey: config.sarvamApiKey,
        temperature: config.llm.temperature,
        timeoutS: config.llm.timeoutS
      });
  }
}
