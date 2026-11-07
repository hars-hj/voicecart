import { LLMAdapter } from './types';
import { MockLLMAdapter } from './mock';
import { SarvamLLMAdapter } from './sarvam';
import { GeminiLLMAdapter } from './gemini';
import { config } from '../../config';

export * from './types';
export * from './mock';
export * from './sarvam';
export * from './gemini';

export function createLLMAdapter(profileOverride?: string): LLMAdapter {
  const profile = profileOverride || config.llm.profile || 'sarvam_105b_conv';

  switch (profile) {
    case 'mock':
      return new MockLLMAdapter();

    case 'gemini':
    case 'gemini_37_low':
    case 'gemini_36_low':
    case 'gemini_scalemax':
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
