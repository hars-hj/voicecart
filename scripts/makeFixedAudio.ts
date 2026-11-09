import fs from 'fs';
import path from 'path';
import { createTTSAdapter } from '../src/adapters/tts';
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

export async function generateFixedAudio(outputDir?: string): Promise<Record<string, { durationSec: number; bytes: number }>> {
  const targetDir = outputDir || path.resolve(process.cwd(), 'static', 'audio');
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  // Uses the SAME adapter and config (no separate settings)
  const adapter = createTTSAdapter();

  console.log(`Generating fixed audio clips into ${targetDir} using model: ${config.tts.model}, speaker: ${config.tts.speakerEn}/${config.tts.speakerTe}, pace: ${config.tts.pace}`);

  const results: Record<string, { durationSec: number; bytes: number }> = {};

  for (const [key, texts] of Object.entries(FIXED_PHRASES)) {
    // English
    const enFile = path.join(targetDir, `${key}_en.wav`);
    const resEn = await adapter.synthesize(texts.en, 'en-IN');
    const enBuf = Buffer.from(resEn.audio_b64, 'base64');
    fs.writeFileSync(enFile, enBuf);
    const byteRateEn = enBuf.readUInt32LE(28);
    const dataSizeEn = enBuf.length - 44;
    const durEn = byteRateEn > 0 ? dataSizeEn / byteRateEn : 0;
    results[`${key}_en.wav`] = { durationSec: durEn, bytes: enBuf.length };
    console.log(`✓ Generated ${key}_en.wav (${durEn.toFixed(2)}s, ${enBuf.length} bytes, synthesis: ${resEn.duration_ms}ms)`);

    // Telugu
    const teFile = path.join(targetDir, `${key}_te.wav`);
    const resTe = await adapter.synthesize(texts.te, 'te-IN');
    const teBuf = Buffer.from(resTe.audio_b64, 'base64');
    fs.writeFileSync(teFile, teBuf);
    const byteRateTe = teBuf.readUInt32LE(28);
    const dataSizeTe = teBuf.length - 44;
    const durTe = byteRateTe > 0 ? dataSizeTe / byteRateTe : 0;
    results[`${key}_te.wav`] = { durationSec: durTe, bytes: teBuf.length };
    console.log(`✓ Generated ${key}_te.wav (${durTe.toFixed(2)}s, ${teBuf.length} bytes, synthesis: ${resTe.duration_ms}ms)`);
  }

  console.log('Fixed audio generation complete.');
  return results;
}

if (require.main === module || process.argv[1]?.endsWith('makeFixedAudio.ts')) {
  generateFixedAudio().catch((err) => {
    console.error('Failed to generate fixed audio:', err);
    process.exit(1);
  });
}
