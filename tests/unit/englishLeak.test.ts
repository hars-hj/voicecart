import { describe, it, expect, vi } from 'vitest';
import { buildTurnSystemPrompt, buildCurrentStateDict } from '../../src/core/prompt';
import { runToolLoop, sanitizeToolResultForEnglish } from '../../src/core/llmLoop';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { MockSTTAdapter } from '../../src/adapters/stt/mock';
import { defaultCatalog } from '../../src/tools/catalog';
import { ShoppingState } from '../../src/types';

const TELUGU_SCRIPT_REGEX = /[\u0C00-\u0C7F]/;

describe('Stop Telugu from reaching English conversations', () => {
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
        name_te: 'సోనా మసూరి బియ్యం',
        price: 320
      }
    ],
    pending_order: null,
    last_user_language: 'en'
  });

  const sampleProfile = {
    name: 'Ravi',
    diet: 'veg',
    language_pref: 'en',
    past_orders: [
      {
        id: 'ord-1',
        total: 500,
        items: [
          {
            id: 'P001',
            name: 'Sona Masoori Rice 5 kg',
            name_te: 'సోనా మసూరి బియ్యం',
            aliases: ['biyyam', 'rice'],
            aliases_te: ['బియ్యం']
          }
        ]
      }
    ]
  };

  describe('CURRENT_STATE & System Prompt language filtering', () => {
    it('with "en", CURRENT_STATE and turn system prompt contain NO Telugu-script characters', () => {
      const state = getSampleState();
      state.last_user_language = 'en';

      const stateDict = buildCurrentStateDict(state, defaultCatalog, {
        userLanguage: 'en',
        profile: sampleProfile
      });

      const stateJson = JSON.stringify(stateDict);
      expect(TELUGU_SCRIPT_REGEX.test(stateJson)).toBe(false);

      // Verify specific stripped fields
      expect(stateDict.cart[0]).not.toHaveProperty('name_te');
      expect(stateDict.last_shown[0]).not.toHaveProperty('name_te');
      expect(stateDict.profile.past_orders[0].items[0]).not.toHaveProperty('name_te');
      expect(stateDict.profile.past_orders[0].items[0]).not.toHaveProperty('aliases');
      expect(stateDict.profile.past_orders[0].items[0]).not.toHaveProperty('aliases_te');

      const fullPrompt = buildTurnSystemPrompt(state, defaultCatalog, {
        userLanguage: 'en',
        profile: sampleProfile
      });
      expect(TELUGU_SCRIPT_REGEX.test(fullPrompt)).toBe(false);
    });

    it('with "te", CURRENT_STATE and turn system prompt DO contain Telugu-script characters', () => {
      const state = getSampleState();
      state.last_user_language = 'te';

      const stateDict = buildCurrentStateDict(state, defaultCatalog, {
        userLanguage: 'te',
        profile: sampleProfile
      });

      const stateJson = JSON.stringify(stateDict);
      expect(TELUGU_SCRIPT_REGEX.test(stateJson)).toBe(true);
      expect(stateDict.cart[0]).toHaveProperty('name_te');
      expect(stateDict.last_shown[0]).toHaveProperty('name_te');

      const fullPrompt = buildTurnSystemPrompt(state, defaultCatalog, {
        userLanguage: 'te',
        profile: sampleProfile
      });
      expect(TELUGU_SCRIPT_REGEX.test(fullPrompt)).toBe(true);
    });
  });

  describe('Tool result JSON sanitization for model input', () => {
    it('with "en", tool result JSON sent to model contains NO Telugu-script characters and no aliases', async () => {
      const state = getSampleState();
      state.last_user_language = 'en';

      let receivedToolMessages: any[] = [];
      const mockLLM = new MockLLMAdapter([
        {
          toolCalls: [
            { id: 'c1', name: 'search_products', args: { query: 'rice' } },
            { id: 'c2', name: 'view_cart', args: {} },
            { id: 'c3', name: 'add_to_cart', args: { product_id: 'P017', quantity: 1 } },
            { id: 'c4', name: 'compare_products', args: { product_ids: ['P001', 'P002'] } },
            { id: 'c5', name: 'request_order_confirmation', args: {} }
          ]
        },
        {
          text: 'Here are the options and your order summary.'
        }
      ]);

      const recordedCalls: Array<{ systemPrompt: string; messages: any[] }> = [];
      const origGenerateStream = mockLLM.generateStream.bind(mockLLM);
      mockLLM.generateStream = async function* (sys, msgs, tls) {
        recordedCalls.push({ systemPrompt: sys, messages: JSON.parse(JSON.stringify(msgs)) });
        yield* origGenerateStream(sys, msgs, tls);
      };

      const onProductsSpy = vi.fn();

      await runToolLoop('System Prompt', [], state, mockLLM, {
        catalog: defaultCatalog,
        userLanguage: 'en',
        callbacks: {
          onProducts: onProductsSpy
        }
      });

      // The second call to LLM receives the loop messages containing tool results
      const secondCallMessages = recordedCalls[1]?.messages || [];
      const toolMessages = secondCallMessages.filter((m: any) => m.role === 'tool');

      expect(toolMessages.length).toBe(5);

      for (const tm of toolMessages) {
        expect(TELUGU_SCRIPT_REGEX.test(tm.content)).toBe(false);

        const parsed = JSON.parse(tm.content);
        // Verify aliases, aliases_te and name_te are stripped
        if (parsed.products) {
          expect(parsed.products[0]).not.toHaveProperty('name_te');
          expect(parsed.products[0]).not.toHaveProperty('aliases');
          expect(parsed.products[0]).not.toHaveProperty('aliases_te');
        }
        if (parsed.comparison) {
          expect(parsed.comparison[0]).not.toHaveProperty('name_te');
          expect(parsed.comparison[0]).not.toHaveProperty('aliases');
          expect(parsed.comparison[0]).not.toHaveProperty('aliases_te');
        }
        if (parsed.lines) {
          expect(parsed.lines[0]).not.toHaveProperty('name_te');
        }
        if (parsed.cart_summary) {
          expect(parsed.cart_summary[0]).not.toHaveProperty('name_te');
        }
        if (parsed.name_te) {
          expect(parsed).not.toHaveProperty('name_te');
        }
      }

      // But SSE onProducts must still keep name_te!
      expect(onProductsSpy).toHaveBeenCalled();
      const firstProductsEvent = onProductsSpy.mock.calls[0][0];
      expect(firstProductsEvent.items[0]).toHaveProperty('name_te');
      expect(TELUGU_SCRIPT_REGEX.test(firstProductsEvent.items[0].name_te)).toBe(true);
    });

    it('with "te", tool result JSON sent to model still DOES contain Telugu script', async () => {
      const state = getSampleState();
      state.last_user_language = 'te';

      const mockLLM = new MockLLMAdapter([
        {
          toolCalls: [
            { id: 'c1', name: 'search_products', args: { query: 'rice' } }
          ]
        },
        {
          text: 'బియ్యం వివరాలు ఇక్కడ ఉన్నాయి.'
        }
      ]);

      const recordedCalls: Array<{ systemPrompt: string; messages: any[] }> = [];
      const origGenerateStream = mockLLM.generateStream.bind(mockLLM);
      mockLLM.generateStream = async function* (sys, msgs, tls) {
        recordedCalls.push({ systemPrompt: sys, messages: JSON.parse(JSON.stringify(msgs)) });
        yield* origGenerateStream(sys, msgs, tls);
      };

      await runToolLoop('System Prompt', [], state, mockLLM, {
        catalog: defaultCatalog,
        userLanguage: 'te'
      });

      const secondCallMessages = recordedCalls[1]?.messages || [];
      const toolMessages = secondCallMessages.filter((m: any) => m.role === 'tool');
      expect(toolMessages.length).toBe(1);

      expect(TELUGU_SCRIPT_REGEX.test(toolMessages[0].content)).toBe(true);
      const parsed = JSON.parse(toolMessages[0].content);
      expect(parsed.products[0]).toHaveProperty('name_te');
      expect(parsed.products[0]).toHaveProperty('aliases_te');
    });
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
        pending_order: null,
        last_user_language: 'en'
      };

      await processTurn(
        {
          turn_id: 'turn-en-test',
          text: 'Add sona masoori rice and atta please',
          state: initialState,
          messages: [],
          settings: {
            tts_speaker_en: 'meera',
            tts_speaker_te: 'ananya'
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

      // Verify TTS synthesize calls used en-IN and 'meera', never te-IN or 'ananya'
      expect(ttsSpy).toHaveBeenCalled();
      for (const call of ttsSpy.mock.calls) {
        const langCode = call[1];
        const speaker = call[2];
        expect(langCode).toBe('en-IN');
        expect(speaker).toBe('meera');
      }

      // SSE state event must still keep full cart lines with name_te intact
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
            tts_speaker_en: 'meera',
            tts_speaker_te: 'ananya'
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
