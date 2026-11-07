import { STTAdapter } from './types';
import { MockSTTAdapter } from './mock';
import { SarvamSTTAdapter } from './sarvam';
import { config } from '../../config';

export * from './types';
export * from './mock';
export * from './sarvam';

export function createSTTAdapter(providerOverride?: string): STTAdapter {
  const provider = providerOverride || config.stt.provider || 'sarvam';

  if (provider === 'mock') {
    return new MockSTTAdapter();
  }

  return new SarvamSTTAdapter({
    apiKey: config.sarvamApiKey,
    mode: config.stt.mode,
    timeoutS: config.stt.timeoutS
  });
}
