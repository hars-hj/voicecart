import { LLMAdapter } from './types';
import { MockLLMAdapter } from './mock';
import { SarvamLLMAdapter } from './sarvam';
import { GeminiLLMAdapter } from './gemini';
import { OpenAICompatibleLLMAdapter } from './openaiCompatible';
import { ResilientLLMAdapter } from './resilience';
import { config } from '../../config';

export * from './types';
export * from './mock';
export * from './sarvam';
export * from './gemini';
export * from './openaiCompatible';
export * from './resilience';

export interface LLMAdapterOverrides {
  reasoningEffort?: string;
  temperature?: number;
  apiKey?: string;
  baseUrl?: string;
}

export function createLLMAdapter(
  profileOverride?: string,
  overrides: LLMAdapterOverrides = {}
): LLMAdapter {
  const profile = (profileOverride || config.llm.profile || 'openai_compatible:deepseek-v4.1-flash').trim();
  const colonIdx = profile.indexOf(':');
  const provider = (colonIdx >= 0 ? profile.slice(0, colonIdx) : profile).toLowerCase();
  const modelFromProfile = colonIdx >= 0 ? profile.slice(colonIdx + 1).trim() : undefined;

  switch (provider) {
    case 'mock':
      return new MockLLMAdapter();

    case 'openai_compat':
    case 'openai_compatible':
      return new OpenAICompatibleLLMAdapter({
        name: 'openai_compatible',
        apiKeyEnvName: 'OPENAI_COMPATIBLE_API_KEY',
        modelId: modelFromProfile || config.openaiCompatModel,
        apiKey: overrides.apiKey || config.openaiCompatApiKey,
        baseUrl: overrides.baseUrl || config.openaiCompatBaseUrl,
        reasoningEffort: overrides.reasoningEffort ?? config.openaiCompatReasoningEffort,
        temperature: overrides.temperature ?? config.llm.temperature,
        timeoutS: config.llm.timeoutS
      });

    case 'gemini':
      return new GeminiLLMAdapter({
        modelId: modelFromProfile,
        apiKey: overrides.apiKey || config.geminiApiKey,
        temperature: overrides.temperature ?? config.llm.temperature,
        timeoutS: config.llm.timeoutS
      });

    case 'sarvam':
    case 'sarvam_105b_conv':
    case 'sarvam_105b_base':
    default:
      return new SarvamLLMAdapter({
        modelId: modelFromProfile,
        apiKey: overrides.apiKey || config.sarvamApiKey,
        temperature: overrides.temperature ?? config.llm.temperature,
        timeoutS: config.llm.timeoutS
      });
  }
}

export function createResilientLLMAdapter(profileOverride?: string): LLMAdapter {
  return new ResilientLLMAdapter(createLLMAdapter(profileOverride));
}
