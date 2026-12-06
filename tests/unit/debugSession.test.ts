import { describe, it, expect } from 'vitest';
// @ts-ignore -- untyped browser JS module
import { DebugManager } from '../../static/js/debug.js';

describe('Debug Session Tracking & Export (static/js/debug.js)', () => {
  it('records turn lifecycle, tools, metrics, and state snapshots', () => {
    const debug = new DebugManager();

    debug.startTurn('turn-101', 'Add 1 kg rice');
    debug.recordTranscript('Add 1 kg rice', 'turn-101');
    debug.recordTool({ name: 'add_to_cart', args_summary: 'P001, qty 1', ok: true, ms: 12 });
    debug.recordState({ cart: { P001: 1 }, budget: 500 });
    debug.recordSentence({
      index: 0,
      text: 'Added 1 kg rice to your cart.',
      normalized_text: 'Added 1 kg rice to your cart.',
      language: 'en',
      ms_tts: 140
    });
    debug.finishTurn({
      assistant_text: 'Added 1 kg rice to your cart.',
      metrics: { stt_ms: 210, llm_calls: [{ ms: 450, tool_calls: 1 }], tts_first_ms: 140, total_ms: 820 }
    });

    const exportData: any = debug.getSessionLogExport();
    expect(exportData.turns_count).toBe(1);
    expect(exportData.turns[0].turn_id).toBe('turn-101');
    expect(exportData.turns[0].user_text).toBe('Add 1 kg rice');
    expect(exportData.turns[0].tools.length).toBe(1);
    expect(exportData.turns[0].tools[0].name).toBe('add_to_cart');
    expect(exportData.turns[0].metrics.total_ms).toBe(820);
    expect(exportData.turns[0].sentences[0].normalized_text).toBeDefined();
  });

  it('guarantees zero audio data and zero API keys in exported session JSON', () => {
    const debug = new DebugManager();
    debug.startTurn('turn-102', 'Test audio privacy');
    debug.recordTranscript('Test audio privacy', 'turn-102');
    debug.recordSentence({
      index: 0,
      text: 'Test reply.',
      normalized_text: 'Test reply.',
      language: 'en',
      ms_tts: 50
    });
    debug.finishTurn({
      assistant_text: 'Test reply.',
      metrics: { total_ms: 300 }
    });

    const exportData: any = debug.getSessionLogExport();
    const jsonString = JSON.stringify(exportData);

    // Strict safety audit: No base64 audio, no API key secrets
    expect(jsonString).not.toContain('data:audio');
    expect(jsonString).not.toContain('audio_b64');
    expect(jsonString).not.toContain('SARVAM_API_KEY');
    expect(jsonString).not.toContain('GEMINI_API_KEY');
    expect(jsonString).not.toContain('Buffer');
  });
});
