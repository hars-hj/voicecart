import fs from 'fs';
import path from 'path';
import { processTurn, TurnRequestPayload } from '../src/core/orchestrator';

async function main() {
  const args = process.argv.slice(2);
  let audioPath = '';
  let textInput = '';
  let statePath = '';
  let outputPath = path.resolve(process.cwd(), 'turn_output.wav');
  let llmProfile = '';

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--audio' && args[i + 1]) {
      audioPath = args[++i];
    } else if (args[i] === '--text' && args[i + 1]) {
      textInput = args[++i];
    } else if (args[i] === '--state' && args[i + 1]) {
      statePath = args[++i];
    } else if (args[i] === '--output' && args[i + 1]) {
      outputPath = args[++i];
    } else if (args[i] === '--profile' && args[i + 1]) {
      llmProfile = args[++i];
    }
  }

  let audioBuffer: Buffer | undefined = undefined;
  if (audioPath) {
    const fullAudioPath = path.resolve(process.cwd(), audioPath);
    if (!fs.existsSync(fullAudioPath)) {
      console.error(`Audio file not found: ${fullAudioPath}`);
      process.exit(1);
    }
    audioBuffer = fs.readFileSync(fullAudioPath);
    console.log(`Loaded audio file: ${fullAudioPath} (${audioBuffer.length} bytes)`);
  } else if (!textInput) {
    console.log('Usage: npx tsx scripts/replayTurn.ts [--audio <path.wav>] [--text <text>] [--state <state.json>] [--output <out.wav>]');
    console.log('No input provided; using default demo Telugu text.');
    textInput = 'ఒక కిలో కందిపప్పు, ఒక ప్యాకెట్ పాలు వేయండి.';
  }

  let initialPartialState = {};
  if (statePath && fs.existsSync(statePath)) {
    initialPartialState = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
  }

  const hasApiKey = Boolean(process.env.SARVAM_API_KEY);

  const payload: TurnRequestPayload = {
    turn_id: `cli_${Date.now()}`,
    text: textInput || undefined,
    audioBuffer,
    state: initialPartialState,
    settings: {
      llm_profile: llmProfile || (hasApiKey ? undefined : 'mock'),
      stt_provider: hasApiKey ? undefined : 'mock',
      tts_provider: hasApiKey ? undefined : 'mock'
    }
  };

  console.log('\n--- Processing Turn ---');
  const sentenceAudios: Buffer[] = [];

  const result = await processTurn(payload, {
    onTranscript: (ev) => {
      console.log(`[Transcript] (${ev.user_language}): "${ev.text}"`);
    },
    onStatus: (ev) => {
      console.log(`[Status] ${ev.phase}`);
    },
    onTool: (ev) => {
      console.log(`[Tool] ${ev.name}(${ev.args_summary}) -> ${ev.ok ? 'OK' : 'FAIL'} (${ev.ms}ms)`);
    },
    onProducts: (ev) => {
      console.log(`[Products] (${ev.kind}): ${ev.items.length} items`);
    },
    onState: (ev) => {
      console.log(`[State] Cart Total: ₹${ev.cart_total}, Lines: ${ev.cart_lines.length}`);
      for (const line of ev.cart_lines) {
        console.log(`   - ${line.name} (${line.product_id}) x ${line.qty} = ₹${line.line_total}`);
      }
      if (ev.order_event) {
        console.log(`   *** ORDER PLACED: ID=${ev.order_event.id}, Total=₹${ev.order_event.total} ***`);
      }
    },
    onSentence: (ev) => {
      console.log(`[Sentence #${ev.index}] (${ev.language}, ${ev.ms_tts}ms): "${ev.text}"`);
      if (ev.audio_b64) {
        sentenceAudios.push(Buffer.from(ev.audio_b64, 'base64'));
      }
    },
    onDone: (ev) => {
      console.log(`[Done] Metrics: STT=${ev.metrics.stt_ms}ms, Total=${ev.metrics.total_ms}ms`);
    },
    onError: (ev) => {
      console.error(`[Error] ${ev.code} (spoken_key=${ev.spoken_key}): ${ev.message}`);
    }
  });

  if (sentenceAudios.length > 0) {
    const combined = Buffer.concat(sentenceAudios);
    fs.writeFileSync(outputPath, combined);
    console.log(`\n✓ Assistant reply audio written to ${outputPath} (${combined.length} bytes)`);
  }

  console.log('--- Turn Complete ---\n');
}

if (require.main === module || process.argv[1]?.endsWith('replayTurn.ts')) {
  main().catch((err) => {
    console.error('Fatal replay error:', err);
    process.exit(1);
  });
}
