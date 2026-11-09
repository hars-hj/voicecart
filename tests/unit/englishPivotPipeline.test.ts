import { describe, it, expect, vi } from 'vitest';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockSTTAdapter } from '../../src/adapters/stt/mock';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { MockTranslationAdapter } from '../../src/adapters/translation/mock';
import { defaultCatalog } from '../../src/tools/catalog';

describe('English Pivot Pipeline', () => {
  it('handles Telugu voice turn: Saaras STT translate mode -> English LLM -> Mayura translate -> Telugu TTS', async () => {
    // 1. Mock STT returning translated English transcript with te-IN language code
    const stt = new MockSTTAdapter();
    stt.setScriptedTranscripts([
      { text: 'add 1 kg potato and 500 g sugar', language_code: 'te-IN' }
    ]);

    // 2. Mock LLM executing add_items and returning English reply
    const llm = new MockLLMAdapter();
    let receivedSystemPrompt = '';
    let receivedHistory: any[] = [];

    llm.setHandler((prompt, messages) => {
      receivedSystemPrompt = prompt;
      receivedHistory = messages;

      // First call executes tool
      if (messages[messages.length - 1].role === 'user') {
        return [
          {
            type: 'tool_call',
            tool_call_id: 'call_add_1',
            tool_name: 'add_items',
            tool_args: {
              items: [
                { text: '1 kg potato', query: 'potato', quantity: 1, unit: 'kg' },
                { text: '500 g sugar', query: 'sugar', quantity: 0.5, unit: 'kg' }
              ]
            }
          },
          { type: 'done' }
        ];
      }

      // Second call returns final spoken English reply
      return [
        {
          type: 'text_delta',
          text: 'I added one kg potatoes and 500 grams sugar to your cart. Total is 85 rupees.'
        },
        { type: 'done' }
      ];
    });

    // 3. Mock Translation Adapter with realistic Telugu translation
    const trans = new MockTranslationAdapter({
      'i added one kg potatoes and 500 grams sugar to your cart. total is 85 rupees.':
        'నేను మీ కార్ట్‌కి ఒక కిలో బంగాళాదుంపలు మరియు 500 గ్రాముల చక్కెరను జోడించాను. మొత్తం 85 రూపాయలు.'
    });
    const transSpy = vi.spyOn(trans, 'translate');

    const tts = new MockTTSAdapter();
    const events: Array<{ type: string; data: any }> = [];
    const dummyAudio = Buffer.from('RIFF....WAVEfmt ');

    await processTurn(
      {
        turn_id: 'turn_te_voice_1',
        audioBuffer: dummyAudio,
        settings: {
          architecture: 'en_pivot'
        }
      },
      {
        onTranscript: (d) => events.push({ type: 'transcript', data: d }),
        onState: (d) => events.push({ type: 'state', data: d }),
        onSentence: (d) => events.push({ type: 'sentence', data: d }),
        onProducts: (d) => events.push({ type: 'products', data: d }),
        onTool: (d) => events.push({ type: 'tool', data: d })
      },
      {
        catalog: defaultCatalog,
        sttAdapterOverride: stt,
        llmAdapterOverride: llm,
        translationAdapterOverride: trans,
        ttsAdapterOverride: tts
      }
    );

    // Assertions
    // A. Verify LLM received English system prompt
    expect(receivedSystemPrompt).toContain('You are a calm, professional voice shopping assistant for a grocery store.');
    // B. Verify user language detected as Telugu
    const transcriptEvent = events.find(e => e.type === 'transcript');
    expect(transcriptEvent?.data.user_language).toBe('te');
    expect(transcriptEvent?.data.text).toBe('add 1 kg potato and 500 g sugar');

    // C. Verify translation was called exactly once for the output reply
    expect(transSpy).toHaveBeenCalledTimes(1);
    expect(transSpy).toHaveBeenCalledWith(
      'I added one kg potatoes and 500 grams sugar to your cart. Total is 85 rupees.',
      expect.objectContaining({ source_language_code: 'en-IN', target_language_code: 'te-IN' })
    );

    // D. Verify state event emitted with both Telugu display text and English text
    const stateEvent = events.find(e => e.type === 'state');
    expect(stateEvent).toBeDefined();
    expect(stateEvent?.data.assistant_text).toBe('నేను మీ కార్ట్‌కి ఒక కిలో బంగాళాదుంపలు మరియు 500 గ్రాముల చక్కెరను జోడించాను. మొత్తం 85 రూపాయలు.');
    expect(stateEvent?.data.assistant_text_en).toBe('I added one kg potatoes and 500 grams sugar to your cart. Total is 85 rupees.');
    expect(stateEvent?.data.cart_total).toBeGreaterThan(0);

    // E. Verify SSE ordering: state event strictly before sentence events
    const stateIndex = events.findIndex(e => e.type === 'state');
    const firstSentenceIndex = events.findIndex(e => e.type === 'sentence');
    expect(stateIndex).toBeLessThan(firstSentenceIndex);

    // F. Verify Telugu TTS sentence synthesized
    const sentenceEvent = events.find(e => e.type === 'sentence');
    expect(sentenceEvent?.data.language).toBe('te');
  });

  it('handles English voice turn: bypasses translation layer completely', async () => {
    const stt = new MockSTTAdapter();
    stt.setScriptedTranscripts([
      { text: 'add 1 kg potato', language_code: 'en-IN' }
    ]);

    const llm = new MockLLMAdapter();
    llm.setHandler((_p, messages) => {
      if (messages[messages.length - 1].role === 'user') {
        return [
          {
            type: 'tool_call',
            tool_call_id: 'call_1',
            tool_name: 'add_items',
            tool_args: {
              items: [{ text: '1 kg potato', query: 'potato', quantity: 1, unit: 'kg' }]
            }
          },
          { type: 'done' }
        ];
      }
      return [
        { type: 'text_delta', text: 'Added one kg potato to your cart.' },
        { type: 'done' }
      ];
    });

    const trans = new MockTranslationAdapter();
    const transSpy = vi.spyOn(trans, 'translate');
    const tts = new MockTTSAdapter();
    const events: Array<{ type: string; data: any }> = [];

    await processTurn(
      {
        turn_id: 'turn_en_voice_1',
        audioBuffer: Buffer.from('RIFF....WAVEfmt '),
        settings: {
          architecture: 'en_pivot'
        }
      },
      {
        onTranscript: (d) => events.push({ type: 'transcript', data: d }),
        onState: (d) => events.push({ type: 'state', data: d }),
        onSentence: (d) => events.push({ type: 'sentence', data: d })
      },
      {
        catalog: defaultCatalog,
        sttAdapterOverride: stt,
        llmAdapterOverride: llm,
        translationAdapterOverride: trans,
        ttsAdapterOverride: tts
      }
    );

    // Translation MUST NOT be called for English users
    expect(transSpy).not.toHaveBeenCalled();

    const stateEvent = events.find(e => e.type === 'state');
    expect(stateEvent?.data.assistant_text).toBe('Added one kg potato to your cart.');
    expect(stateEvent?.data.assistant_text_en).toBe('Added one kg potato to your cart.');

    const sentenceEvent = events.find(e => e.type === 'sentence');
    expect(sentenceEvent?.data.language).toBe('en');
  });

  it('handles typed Telugu text input: translates input to English then translates reply to Telugu', async () => {
    const llm = new MockLLMAdapter();
    let receivedUserMessage = '';

    llm.setHandler((_p, messages) => {
      const lastUser = messages.filter(m => m.role === 'user').pop();
      receivedUserMessage = lastUser?.content || '';
      return [
        { type: 'text_delta', text: 'Here are the available milk options.' },
        { type: 'done' }
      ];
    });

    const trans = new MockTranslationAdapter({
      'నాకు పాలు కావాలి': 'I want milk',
      'here are the available milk options.': 'ఇక్కడ అందుబాటులో ఉన్న పాల ఎంపికలు ఉన్నాయి.'
    });
    const transSpy = vi.spyOn(trans, 'translate');
    const tts = new MockTTSAdapter();

    const events: Array<{ type: string; data: any }> = [];

    await processTurn(
      {
        turn_id: 'turn_typed_te_1',
        text: 'నాకు పాలు కావాలి',
        settings: {
          architecture: 'en_pivot'
        }
      },
      {
        onState: (d) => events.push({ type: 'state', data: d }),
        onSentence: (d) => events.push({ type: 'sentence', data: d })
      },
      {
        catalog: defaultCatalog,
        llmAdapterOverride: llm,
        translationAdapterOverride: trans,
        ttsAdapterOverride: tts
      }
    );

    // Translation should be called twice: once for input (te -> en), once for output (en -> te)
    expect(transSpy).toHaveBeenCalledTimes(2);

    // Verify LLM received English user message
    expect(receivedUserMessage).toBe('I want milk');

    const stateEvent = events.find(e => e.type === 'state');
    expect(stateEvent?.data.assistant_text).toBe('ఇక్కడ అందుబాటులో ఉన్న పాల ఎంపికలు ఉన్నాయి.');
    expect(stateEvent?.data.assistant_text_en).toBe('Here are the available milk options.');
  });

  it('preserves 100% English history across turns using text_en without re-translation', async () => {
    const llm = new MockLLMAdapter();
    let receivedHistory: any[] = [];

    llm.setHandler((_p, messages) => {
      receivedHistory = messages;
      return [
        { type: 'text_delta', text: 'Your total is 45 rupees.' },
        { type: 'done' }
      ];
    });

    const trans = new MockTranslationAdapter();
    const tts = new MockTTSAdapter();

    await processTurn(
      {
        turn_id: 'turn_history_2',
        text: 'what is my cart total',
        messages: [
          { role: 'user', text: 'add 1 kg potato' },
          {
            role: 'assistant',
            text: 'నేను మీ కార్ట్‌కి బంగాళాదుంపలను జోడించాను.',
            text_en: 'Added one kg potato to your cart.'
          } as any
        ],
        settings: {
          architecture: 'en_pivot'
        }
      },
      {},
      {
        catalog: defaultCatalog,
        llmAdapterOverride: llm,
        translationAdapterOverride: trans,
        ttsAdapterOverride: tts
      }
    );

    // Verify assistant history provided to LLM used text_en (pure English)
    const assistantInHistory = receivedHistory.find(m => m.role === 'assistant');
    expect(assistantInHistory?.content).toBe('Added one kg potato to your cart.');
    expect(assistantInHistory?.content).not.toContain('నేను');
  });
});
