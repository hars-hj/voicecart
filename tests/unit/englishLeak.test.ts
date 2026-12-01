import { describe, it, expect, vi } from 'vitest';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { MockSTTAdapter } from '../../src/adapters/stt/mock';
import { ShoppingState } from '../../src/types';

describe('English TTS voice selection', () => {
  const getSampleState = (): ShoppingState => ({
    cart: { P001: 2, P005: 1 },
    budget: 1000,
    preferences: { diet: 'veg' },
    instructions: ['Deliver in evening'],
    last_shown: [
      {
        rank: 1,
        product_id: 'P001',
        name: 'Sona Masoori Rice 5 kg',
        price: 320
      }
    ],
    pending_order: null
  });

  describe('TTS voice selection on English turns', () => {
    it('produces only en-IN sentences with English speaker setting on an "en" turn', async () => {
      const mockLLM = new MockLLMAdapter([
        {
          // Model outputs mixed words / loan words
          text: 'Sure, I have added sona masoori rice and atta to your cart. Total is 580 rupees.'
        }
      ]);

      const mockTTS = new MockTTSAdapter();
      const mockSTT = new MockSTTAdapter();
      const ttsSpy = vi.spyOn(mockTTS, 'synthesize');

      const sentenceEvents: any[] = [];
      const stateEvents: any[] = [];

      const initialState: ShoppingState = {
        cart: {},
        budget: null,
        preferences: {},
        instructions: [],
        last_shown: [],
        pending_order: null
      };

      await processTurn(
        {
          turn_id: 'turn-en-test',
          text: 'Add sona masoori rice and atta please',
          state: initialState,
          messages: [],
          settings: {
            tts_speaker_en: 'meera'
          }
        },
        {
          onSentence: (ev) => sentenceEvents.push(ev),
          onState: (st) => stateEvents.push(st)
        },
        {
          llmAdapterOverride: mockLLM,
          ttsAdapterOverride: mockTTS,
          sttAdapterOverride: mockSTT
        }
      );

      expect(sentenceEvents.length).toBeGreaterThan(0);
      for (const ev of sentenceEvents) {
        expect(ev.language).toBe('en');
      }

      // Verify TTS synthesize calls used en-IN and 'meera'
      expect(ttsSpy).toHaveBeenCalled();
      for (const call of ttsSpy.mock.calls) {
        const langCode = call[1];
        const speaker = call[2];
        expect(langCode).toBe('en-IN');
        expect(speaker).toBe('meera');
      }

      expect(stateEvents.length).toBeGreaterThan(0);
    });

    it('offline / no_audio_reply produces only en sentences on an "en" turn', async () => {
      const mockLLM = new MockLLMAdapter([
        {
          text: 'Your cart has been updated. Total is 320 rupees.'
        }
      ]);

      const sentenceEvents: any[] = [];

      await processTurn(
        {
          turn_id: 'turn-en-no-audio',
          text: 'Please show my cart',
          state: getSampleState(),
          messages: [],
          no_audio_reply: true,
          settings: {
            tts_speaker_en: 'meera'
          }
        },
        {
          onSentence: (ev) => sentenceEvents.push(ev)
        },
        {
          llmAdapterOverride: mockLLM
        }
      );

      expect(sentenceEvents.length).toBeGreaterThan(0);
      for (const ev of sentenceEvents) {
        expect(ev.language).toBe('en');
      }
    });
  });
});
