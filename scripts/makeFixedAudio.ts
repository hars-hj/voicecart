import fs from 'fs';
import path from 'path';
import { createTTSAdapter, createDummyWavBuffer } from '../src/adapters/tts';
import { config } from '../src/config';

export const FIXED_PHRASES = {
  greeting: {
    en: "Hello! I'm your shopping assistant. What can I get you today?",
    te: "నమస్కారం! నేను మీ షాపింగ్ అసిస్టెంట్‌ని. ఏం కావాలో చెప్పండి."
  },
  didnt_catch: {
    en: "Sorry, I didn't catch that. Could you say it again?",
    te: "క్షమించండి, సరిగ్గా వినిపించలేదు. మళ్లీ చెప్పగలరా?"
  },
  error: {
    en: "Sorry, something went wrong. Please try again.",
    te: "క్షమించండి, ఏదో సమస్య వచ్చింది. దయచేసి మళ్లీ ప్రయత్నించండి."
  },
  slow: {
    en: "This is taking a moment, please hold on.",
    te: "ఇంకొంచెం సమయం పడుతోంది, ఒక్క క్షణం."
  }
};

export async function generateFixedAudio(outputDir?: string): Promise<void> {
  const targetDir = outputDir || path.resolve(process.cwd(), 'static', 'audio');
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const apiKey = process.env.SARVAM_API_KEY || config.sarvamApiKey;
  const adapter = createTTSAdapter(apiKey ? 'sarvam' : 'mock');

  console.log(`Generating fixed audio clips into ${targetDir} using provider: ${adapter.name}`);

  for (const [key, texts] of Object.entries(FIXED_PHRASES)) {
    // English
    const enFile = path.join(targetDir, `${key}_en.wav`);
    try {
      const resEn = await adapter.synthesize(texts.en, 'en-IN');
      fs.writeFileSync(enFile, Buffer.from(resEn.audio_b64, 'base64'));
      console.log(`✓ Generated ${key}_en.wav (${resEn.duration_ms}ms)`);
    } catch (e: any) {
      console.warn(`Falling back to dummy WAV for ${key}_en.wav: ${e.message}`);
      fs.writeFileSync(enFile, createDummyWavBuffer());
    }

    // Telugu
    const teFile = path.join(targetDir, `${key}_te.wav`);
    try {
      const resTe = await adapter.synthesize(texts.te, 'te-IN');
      fs.writeFileSync(teFile, Buffer.from(resTe.audio_b64, 'base64'));
      console.log(`✓ Generated ${key}_te.wav (${resTe.duration_ms}ms)`);
    } catch (e: any) {
      console.warn(`Falling back to dummy WAV for ${key}_te.wav: ${e.message}`);
      fs.writeFileSync(teFile, createDummyWavBuffer());
    }
  }

  console.log('Fixed audio generation complete.');
}

if (require.main === module || process.argv[1]?.endsWith('makeFixedAudio.ts')) {
  generateFixedAudio().catch((err) => {
    console.error('Failed to generate fixed audio:', err);
    process.exit(1);
  });
}
