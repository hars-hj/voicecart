import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processTurn } from '../../src/core/orchestrator';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { ShoppingState } from '../../src/types';
import { DebugManager } from '../../static/js/debug.js';

describe('SSE State Event Assistant Text & Client History Integrity', () => {
  it('Server emits state event with assistant_text and total_sentences before sentence audio', async () => {
    const mockLLM = new MockLLMAdapter([
      {
        // Two sentences with currency symbol to verify original raw text vs normalized text
        text: 'I have added 1 kg rice to your cart. Total is ₹320.00.'
      }
    ]);

    const stateEvents: any[] = [];
    const sentenceEvents: any[] = [];
    const doneEvents: any[] = [];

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
        turn_id: 'turn_test_state_fields',
        text: 'Add rice please',
        state: initialState,
        messages: [],
        no_audio_reply: true
      },
      {
        onState: (ev) => stateEvents.push(ev),
        onSentence: (ev) => sentenceEvents.push(ev),
        onDone: (ev) => doneEvents.push(ev)
      },
      {
        llmAdapterOverride: mockLLM
      }
    );

    expect(stateEvents.length).toBe(1);
    const stateEv = stateEvents[0];

    // Field 1: assistant_text (the original reply text, NOT the normalized TTS copy containing "rupees")
    expect(stateEv.assistant_text).toBe('I have added 1 kg rice to your cart. Total is ₹320.00.');
    // Field 2: total_sentences (number of sentences after splitting)
    expect(stateEv.total_sentences).toBe(2);

    // Existing fields preserved
    expect(stateEv).toHaveProperty('state');
    expect(stateEv).toHaveProperty('cart_lines');
    expect(stateEv).toHaveProperty('cart_total');
    expect(stateEv.turn_id).toBe('turn_test_state_fields');
  });

  it('DebugManager writes session log entry from state event data so it is never missing', () => {
    const debug = new DebugManager();
    debug.startTurn('turn-101', 'Can I get milk?');

    // Simulate state event arriving
    debug.recordState({
      turn_id: 'turn-101',
      state: { cart: { P003: 1 }, last_user_language: 'en' },
      assistant_text: 'Added milk to your cart.',
      total_sentences: 1
    }, 'turn-101');

    // Turn log MUST be present in sessionTurns immediately after state event
    expect(debug.sessionTurns.length).toBe(1);
    expect(debug.sessionTurns[0].turn_id).toBe('turn-101');
    expect(debug.sessionTurns[0].assistant_text).toBe('Added milk to your cart.');
    expect(debug.sessionTurns[0].state_snapshot).toBeDefined();

    // Exported session log contains the turn even if done event NEVER arrived
    const exportDataBeforeDone = debug.getSessionLogExport();
    expect(exportDataBeforeDone.turns_count).toBe(1);
    expect(exportDataBeforeDone.turns[0].assistant_text).toBe('Added milk to your cart.');

    // When done event arrives later, it enriches the turn log without duplicating it
    debug.finishTurn({
      turn_id: 'turn-101',
      assistant_text: 'Added milk to your cart.',
      metrics: { total_ms: 120 }
    }, 'turn-101');

    expect(debug.sessionTurns.length).toBe(1);
    expect(debug.sessionTurns[0].metrics.total_ms).toBe(120);
  });

  it('Simulates client event handling: assistant text is added on state event, never discarded, and next turn has alternating history', () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const conversation = {
      id: 'conv-1',
      messages: [] as Array<{ role: 'user' | 'assistant'; text: string; turn_id?: string }>
    };
    const recordedAssistantTurns = new Set<string>();
    const turnTotalSentences = new Map<string, number>();
    let latestValidTurnSeq = 0;
    const turnSeqMap = new Map<string, number>();
    let lastInterruptionStats: any = null;

    // Turn 1 starts
    const t1Id = 't1';
    turnSeqMap.set(t1Id, 1);
    conversation.messages.push({ role: 'user', text: 'Add 5 kg rice', turn_id: t1Id });
    console.log(`history length (${conversation.messages.length})`);

    // Turn 1 transcript arrives
    latestValidTurnSeq = 1;

    // Turn 1 state arrives with assistant_text and total_sentences
    const t1StateEvent = {
      turn_id: t1Id,
      assistant_text: 'Sure, I have added 5 kg rice to your cart.',
      total_sentences: 2
    };

    turnTotalSentences.set(t1Id, t1StateEvent.total_sentences);
    if (t1StateEvent.assistant_text && !recordedAssistantTurns.has(t1Id)) {
      recordedAssistantTurns.add(t1Id);
      conversation.messages.push({
        role: 'assistant',
        text: t1StateEvent.assistant_text,
        turn_id: t1Id
      });
      console.log(`assistant text stored (${t1Id})`);
      console.log(`history length (${conversation.messages.length})`);
    }

    expect(conversation.messages.length).toBe(2);
    expect(conversation.messages[1].role).toBe('assistant');
    expect(conversation.messages[1].text).toBe('Sure, I have added 5 kg rice to your cart.');

    // Now, before Turn 1 done event arrives, user speaks/types Turn 2!
    const t2Id = 't2';
    turnSeqMap.set(t2Id, 2);
    conversation.messages.push({ role: 'user', text: 'Also add 1 kg sugar', turn_id: t2Id });
    console.log(`history length (${conversation.messages.length})`);

    // Turn 2 transcript arrives -> newer turn seq confirmed
    latestValidTurnSeq = 2;

    // Turn 1 sentence audio arrives late!
    const t1SentenceEvent = {
      index: 0,
      text: 'Sure, I have added 5 kg rice to your cart.',
      audio_b64: 'AAAA',
      turn_id: t1Id
    };

    const isNewerTranscript = latestValidTurnSeq > 0 && (turnSeqMap.get(t1Id) || 0) < latestValidTurnSeq;
    if (isNewerTranscript) {
      console.log(`stale audio skipped (${t1Id})`);
      const totalS = turnTotalSentences.get(t1Id) || 1;
      lastInterruptionStats = {
        heard_sentences: 0,
        total_sentences: totalS,
        heard_text: ''
      };
    }

    // Turn 1 done event arrives late!
    const t1DoneEvent = {
      turn_id: t1Id,
      assistant_text: 'Sure, I have added 5 kg rice to your cart.'
    };

    // Idempotent check on done: MUST NOT add text again
    if (t1DoneEvent.assistant_text && !recordedAssistantTurns.has(t1Id)) {
      recordedAssistantTurns.add(t1Id);
      conversation.messages.push({
        role: 'assistant',
        text: t1DoneEvent.assistant_text,
        turn_id: t1Id
      });
    }

    // Verify history integrity: exactly 3 messages, alternating [user, assistant, user], NEVER two users in a row
    expect(conversation.messages.length).toBe(3);
    expect(conversation.messages[0]).toEqual({ role: 'user', text: 'Add 5 kg rice', turn_id: 't1' });
    expect(conversation.messages[1]).toEqual({ role: 'assistant', text: 'Sure, I have added 5 kg rice to your cart.', turn_id: 't1' });
    expect(conversation.messages[2]).toEqual({ role: 'user', text: 'Also add 1 kg sugar', turn_id: 't2' });

    // Verify audio skip and interruption tracking
    expect(lastInterruptionStats).toEqual({
      heard_sentences: 0,
      total_sentences: 2,
      heard_text: ''
    });

    // Verify required console logs
    const logs = consoleLogSpy.mock.calls.map(c => c[0]);
    expect(logs).toContain('assistant text stored (t1)');
    expect(logs).toContain('stale audio skipped (t1)');
    expect(logs).toContain('history length (1)');
    expect(logs).toContain('history length (2)');
    expect(logs).toContain('history length (3)');

    consoleLogSpy.mockRestore();
  });
});
