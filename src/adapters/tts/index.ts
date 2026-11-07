import { TTSAdapter } from './types';
import { MockTTSAdapter } from './mock';
import { SarvamTTSAdapter } from './sarvam';
import { config } from '../../config';

export * from './types';
export * from './mock';
export * from './sarvam';

export function createTTSAdapter(providerOverride?: string): TTSAdapter {
  const provider = providerOverride || config.tts.provider || 'sarvam';

  if (provider === 'mock') {
    return new MockTTSAdapter();
  }

  return new SarvamTTSAdapter({
    apiKey: config.sarvamApiKey,
    model: config.tts.model,
    speakerTe: config.tts.speakerTe,
    speakerEn: config.tts.speakerEn,
    pace: config.tts.pace,
    timeoutS: config.tts.timeoutS
  });
}
