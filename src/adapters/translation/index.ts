import { TranslationAdapter } from './types';
import { SarvamTranslationAdapter } from './sarvam';
import { MockTranslationAdapter } from './mock';
import { config } from '../../config';

export * from './types';
export * from './sarvam';
export * from './mock';

export function createTranslationAdapter(providerOverride?: string): TranslationAdapter {
  const provider = providerOverride || config.translation?.provider || 'sarvam';

  switch (provider) {
    case 'mock':
      return new MockTranslationAdapter();
    case 'sarvam':
    default:
      return new SarvamTranslationAdapter({
        apiKey: config.sarvamApiKey,
        model: config.translation?.model,
        mode: config.translation?.mode,
        speakerGender: config.translation?.speakerGender,
        timeoutS: config.translation?.timeoutS
      });
  }
}
