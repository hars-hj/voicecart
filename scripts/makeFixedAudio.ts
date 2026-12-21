import fs from 'fs';
import path from 'path';
import { createTTSAdapter } from '../src/adapters/tts';
import { config } from '../src/config';

export const FIXED_PHRASES = {
  greeting: "Hello! I'm your shopping assistant. What can I get you today?",
  didnt_catch: "Sorry, I didn't catch that. Could you say it again?",
  error: "Sorry, something went wrong. Please try again.",
  slow: "This is taking a moment, please hold on."
};

export async function generateFixedAudio(outputDir?: string): Promise<Record<string, { durationSec: number; bytes: number }>> {
  const targetDir = outputDir || path.resolve(process.cwd(), 'client', 'public', 'audio');
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  // Uses the SAME adapter and config (no separate settings)
  const adapter = createTTSAdapter();

  console.log(`Generating fixed audio clips into ${targetDir} using model: ${config.tts.model}, speaker: ${config.tts.speakerEn}, pace: ${config.tts.pace}`);

  const results: Record<string, { durationSec: number; bytes: number }> = {};

  for (const [key, text] of Object.entries(FIXED_PHRASES)) {
    const enFile = path.join(targetDir, `${key}_en.wav`);
    const resEn = await adapter.synthesize(text, 'en-IN');
    const enBuf = Buffer.from(resEn.audio_b64, 'base64');
    fs.writeFileSync(enFile, enBuf);
    const byteRateEn = enBuf.readUInt32LE(28);
    const dataSizeEn = enBuf.length - 44;
    const durEn = byteRateEn > 0 ? dataSizeEn / byteRateEn : 0;
    results[`${key}_en.wav`] = { durationSec: durEn, bytes: enBuf.length };
    console.log(`✓ Generated ${key}_en.wav (${durEn.toFixed(2)}s, ${enBuf.length} bytes, synthesis: ${resEn.duration_ms}ms)`);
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
