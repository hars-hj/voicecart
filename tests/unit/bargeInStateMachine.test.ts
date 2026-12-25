import http from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, afterEach } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../../src/server';
import { attachWebSocketServer, AttachedWebSocketServer } from '../../src/api/ws';
import { LLMAdapter, ChatMessage, LLMStreamEvent, LLMAdapterOptions } from '../../src/adapters/llm/types';
import { STTAdapter, STTResult } from '../../src/adapters/stt/types';
import { MockTTSAdapter } from '../../src/adapters/tts/mock';
import { TOOL_DEFINITIONS } from '../../src/tools/registry';
import { defaultCatalog, Catalog } from '../../src/tools/catalog';
import { createInitialState } from '../../src/core/state';
import { ShoppingState } from '../../src/types';

function collectMessages(ws: WebSocket): any[] {
  const msgs: any[] = [];
  ws.on('message', (raw) => {
    msgs.push(JSON.parse(raw.toString('utf8')));
  });
  return msgs;
}

function waitForMessage(
  ws: WebSocket,
  predicate: (msg: any) => boolean,
  timeoutMs = 5000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString('utf8'));
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('3-Phase Barge-In State Machine (/ws)', () => {
  const cleanupFns: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanupFns.length > 0) {
      const fn = cleanupFns.pop()!;
      await fn();
    }
  });

  async function startTestWsServer(opts: {
    llmAdapter: LLMAdapter;
    sttAdapter?: STTAdapter;
    catalog?: Catalog;
    sessionStore?: any;
  }) {
    const app = createApp();
    const server = http.createServer(app);
    const attached: AttachedWebSocketServer = attachWebSocketServer(server, {
      catalog: opts.catalog || defaultCatalog,
      sessionStore: opts.sessionStore ?? null,
      llmAdapterOverride: opts.llmAdapter,
      sttAdapterOverride: opts.sttAdapter,
      ttsAdapterOverride: new MockTTSAdapter()
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    const baseUrl = `ws://127.0.0.1:${addr.port}`;

    cleanupFns.push(async () => {
      await attached.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    return { baseUrl };
  }

  it('Scenario 1 (Phase A): aborts Turn 1 during read-only search, discards cloned last_search, and coalesces Turn 1 + Turn 2', async () => {
    const recordedCalls: Array<{ messages: ChatMessage[] }> = [];
    let turn1SecondCallStarted: () => void;
    const turn1SecondCallPromise = new Promise<void>((r) => {
      turn1SecondCallStarted = r;
    });

    let callCount = 0;
    const llmAdapter: LLMAdapter = {
      name: 'mock-phase-a',
      modelId: 'mock',
      async *generateStream(
        _sys: string,
        messages: ChatMessage[],
        _tools: any[],
        options?: LLMAdapterOptions
      ): AsyncIterable<LLMStreamEvent> {
        callCount++;
        recordedCalls.push({ messages: JSON.parse(JSON.stringify(messages)) });

        if (callCount === 1) {
          // Turn 1 first call: invoke read-only batch_search_products
          yield {
            type: 'tool_call',
            tool_call_id: 'tc_search_1',
            tool_name: 'batch_search_products',
            tool_args: { items: [{ query: 'milk' }, { query: 'bread' }] }
          };
          yield { type: 'done' };
          return;
        }

        if (callCount === 2) {
          // Turn 1 second call (slow, waiting to be aborted in Phase A)
          turn1SecondCallStarted!();
          await delay(250);
          if (options?.signal?.aborted) {
            throw new Error('Aborted');
          }
          yield { type: 'text_delta', text: 'Stale Turn 1 reply' };
          yield { type: 'done' };
          return;
        }

        // Coalesced Turn 2 call
        yield { type: 'text_delta', text: 'Coalesced reply for both requests.' };
        yield { type: 'done' };
      }
    };

    const { baseUrl } = await startTestWsServer({ llmAdapter });
    const ws = new WebSocket(`${baseUrl}/ws`);
    const allMsgs = collectMessages(ws);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    // Start Turn 1
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'turn-a1',
        text: 'Add milk and bread',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );

    // Wait until Turn 1 is in its post-search LLM call (still Phase A!)
    await turn1SecondCallPromise;

    // Barge in with Turn 2
    const turn2Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'turn-a2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'turn-a2',
        text: 'Actually, remove bread',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );

    const doneMsg = await turn2Done;
    expect(doneMsg.data.assistant_text).toBe('Coalesced reply for both requests.');

    // Turn 1 should NOT have emitted state or done
    const turn1Events = allMsgs.filter((m) => m.turn_id === 'turn-a1').map((m) => m.type);
    expect(turn1Events).not.toContain('state');
    expect(turn1Events).not.toContain('done');

    // Coalesced LLM call (call 3) should contain merged Turn 1 + Turn 2 text and empty last_search
    const coalescedUserMsg = recordedCalls[2].messages.find((m) => m.role === 'user')?.content || '';
    expect(coalescedUserMsg).toContain('Add milk and bread');
    expect(coalescedUserMsg).toContain('[User added before reply]: Actually, remove bread');
    expect(coalescedUserMsg).toContain('"last_search":[]');

    ws.close();
  });

  it('Scenario 2a (Phase B - stateless): commits batch_add_to_cart atomically, emits state, suppresses Turn 1 speech, and runs Turn 2 on committed state', async () => {
    const recordedCalls: Array<{ messages: ChatMessage[] }> = [];
    let mutatingCallStarted: () => void;
    const mutatingCallPromise = new Promise<void>((r) => {
      mutatingCallStarted = r;
    });

    // Pick valid catalog products: find 2 in-stock and 1 out-of-stock product from defaultCatalog
    const allProds = defaultCatalog.getAll();
    const inStock = allProds.filter((p) => p.in_stock).slice(0, 2);
    const outOfStock = allProds.find((p) => !p.in_stock) || allProds[allProds.length - 1];
    expect(inStock.length).toBe(2);

    // Wrap catalog.getById to introduce a small async delay? batchAddToCart is sync,
    // so Turn 2 arrives during the post-tool LLM call (still Phase B pre-speech!)
    let callCount = 0;
    const llmAdapter: LLMAdapter = {
      name: 'mock-phase-b',
      modelId: 'mock',
      async *generateStream(
        _sys: string,
        messages: ChatMessage[],
        _tools: any[],
        options?: LLMAdapterOptions
      ): AsyncIterable<LLMStreamEvent> {
        callCount++;
        recordedCalls.push({ messages: JSON.parse(JSON.stringify(messages)) });

        if (callCount === 1) {
          yield {
            type: 'tool_call',
            tool_call_id: 'tc_batch_add',
            tool_name: 'batch_add_to_cart',
            tool_args: {
              items: [
                { product_id: inStock[0].id, quantity: 1 },
                { product_id: inStock[1].id, quantity: 1 },
                { product_id: outOfStock.id, quantity: 1 }
              ]
            }
          };
          yield { type: 'done' };
          return;
        }

        if (callCount === 2) {
          // Turn 1 post-mutation LLM call (Phase B pre-speech)
          mutatingCallStarted!();
          await delay(250);
          if (options?.signal?.aborted) {
            throw new Error('Aborted');
          }
          yield { type: 'text_delta', text: 'Turn 1 should be suppressed.' };
          yield { type: 'done' };
          return;
        }

        if (callCount === 3) {
          // Turn 2 removes inStock[1]
          yield {
            type: 'tool_call',
            tool_call_id: 'tc_remove',
            tool_name: 'remove_from_cart',
            tool_args: { product_id: inStock[1].id }
          };
          yield { type: 'done' };
          return;
        }

        yield { type: 'text_delta', text: `Removed ${inStock[1].name}.` };
        yield { type: 'done' };
      }
    };

    const { baseUrl } = await startTestWsServer({ llmAdapter });
    const ws = new WebSocket(`${baseUrl}/ws`);
    const allMsgs = collectMessages(ws);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'turn-b1',
        text: `Add ${inStock[0].name}, ${inStock[1].name}, and ${outOfStock.name}`,
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );

    await mutatingCallPromise;

    // Turn 2 arrives with STALE client state (empty cart) while Turn 1 is in Phase B
    const turn2Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'turn-b2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'turn-b2',
        text: `Actually, remove ${inStock[1].name}`,
        no_audio_reply: true,
        state: { cart: {} },
        messages: []
      })
    );

    const doneMsg = await turn2Done;
    expect(doneMsg.data.assistant_text).toBe(`Removed ${inStock[1].name}.`);

    // Turn 1 emitted committed state, but NO sentence and NO done
    const turn1State = allMsgs.find((m) => m.type === 'state' && m.turn_id === 'turn-b1');
    expect(turn1State).toBeDefined();
    expect(turn1State.data.state.cart[inStock[0].id]).toBe(1);
    expect(turn1State.data.state.cart[inStock[1].id]).toBe(1);
    expect(allMsgs.some((m) => m.type === 'sentence' && m.turn_id === 'turn-b1')).toBe(false);
    expect(allMsgs.some((m) => m.type === 'done' && m.turn_id === 'turn-b1')).toBe(false);

    // Turn 2's LLM saw Turn 1's committed cart + [Interrupted before speaking] + tool trace
    const turn2Msgs = recordedCalls[2].messages;
    const assistantMarker = turn2Msgs.find((m) => m.role === 'assistant')?.content || '';
    expect(assistantMarker).toContain('[Interrupted before speaking]');
    if (!outOfStock.in_stock) {
      expect(assistantMarker).toContain('OUT_OF_STOCK');
    }

    // Turn 2 final state has inStock[0] and NOT inStock[1]
    const turn2State = allMsgs.find((m) => m.type === 'state' && m.turn_id === 'turn-b2');
    expect(turn2State.data.state.cart[inStock[0].id]).toBe(1);
    expect(turn2State.data.state.cart[inStock[1].id]).toBeUndefined();

    ws.close();
  });

  it('Scenario 2b (Phase B - postgres): persists Turn 1 mutation via sessionStore and reloads for Turn 2', async () => {
    const allProds = defaultCatalog.getAll();
    const itemA = allProds.find((p) => p.in_stock)!;

    let storedState: ShoppingState = createInitialState();
    let storedMessages: Array<{ role: 'user' | 'assistant'; text: string }> = [];

    const mockSessionStore = {
      getOrCreateSession: async () => ({
        sessionId: 'pg-sess-1',
        userId: null,
        user: null,
        state: storedState,
        messages: storedMessages
      }),
      withSessionLock: async (_id: string, fn: () => Promise<any>) => fn(),
      loadSession: async () => ({
        sessionId: 'pg-sess-1',
        userId: null,
        user: null,
        state: JSON.parse(JSON.stringify(storedState)),
        messages: JSON.parse(JSON.stringify(storedMessages))
      }),
      saveTurnOutcome: async (params: {
        state: ShoppingState;
        userText?: string;
        assistantText?: string;
      }) => {
        storedState = JSON.parse(JSON.stringify(params.state));
        if (params.userText) storedMessages.push({ role: 'user', text: params.userText });
        if (params.assistantText) storedMessages.push({ role: 'assistant', text: params.assistantText });
      },
      updateTruncatedAssistantMessage: async (_id: string, text: string) => {
        for (let i = storedMessages.length - 1; i >= 0; i--) {
          if (storedMessages[i].role === 'assistant') {
            storedMessages[i].text = text;
            break;
          }
        }
      }
    };

    let postMutationReached: () => void;
    const postMutationPromise = new Promise<void>((r) => {
      postMutationReached = r;
    });

    let callCount = 0;
    const llmAdapter: LLMAdapter = {
      name: 'mock-pg-phase-b',
      modelId: 'mock',
      async *generateStream(_sys, _msgs, _tools, options): AsyncIterable<LLMStreamEvent> {
        callCount++;
        if (callCount === 1) {
          yield {
            type: 'tool_call',
            tool_call_id: 'tc_add',
            tool_name: 'add_to_cart',
            tool_args: { product_id: itemA.id, quantity: 1 }
          };
          yield { type: 'done' };
          return;
        }
        if (callCount === 2) {
          postMutationReached!();
          await delay(250);
          if (options?.signal?.aborted) throw new Error('Aborted');
          yield { type: 'text_delta', text: 'Should not speak' };
          yield { type: 'done' };
          return;
        }
        yield { type: 'text_delta', text: 'Got it, anything else?' };
        yield { type: 'done' };
      }
    };

    const { baseUrl } = await startTestWsServer({
      llmAdapter,
      sessionStore: mockSessionStore
    });
    const ws = new WebSocket(`${baseUrl}/ws`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'pg-t1',
        text: `Add ${itemA.name}`,
        no_audio_reply: true
      })
    );

    await postMutationPromise;

    const t2Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'pg-t2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'pg-t2',
        text: 'What is in my cart?',
        no_audio_reply: true
      })
    );

    await t2Done;
    expect(storedState.cart[itemA.id]).toBe(1);
    expect(storedMessages.some((m) => m.text.includes('[Interrupted before speaking]'))).toBe(true);

    ws.close();
  });

  it('Scenario 3 (Phase C): cuts audio & truncates Turn 1 assistant history to heard_text + "... [interrupted]"', async () => {
    const recordedCalls: Array<{ messages: ChatMessage[] }> = [];
    let callCount = 0;
    const llmAdapter: LLMAdapter = {
      name: 'mock-phase-c',
      modelId: 'mock',
      async *generateStream(_sys, messages): AsyncIterable<LLMStreamEvent> {
        callCount++;
        recordedCalls.push({ messages: JSON.parse(JSON.stringify(messages)) });
        if (callCount === 1) {
          yield {
            type: 'text_delta',
            text: 'First sentence. Second sentence. Third sentence.'
          };
          yield { type: 'done' };
          return;
        }
        yield { type: 'text_delta', text: 'Okay, switching to tea.' };
        yield { type: 'done' };
      }
    };

    const { baseUrl } = await startTestWsServer({ llmAdapter });
    const ws = new WebSocket(`${baseUrl}/ws`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const t1Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'turn-c1');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'turn-c1',
        text: 'Tell me about coffee',
        no_audio_reply: false,
        state: {},
        messages: []
      })
    );
    await t1Done;

    // Server is now in PHASE_C_SPEAKING (awaiting playback_done). User barges in!
    const t2Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'turn-c2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'turn-c2',
        text: 'Actually I want tea',
        no_audio_reply: true,
        interrupted: { heard_sentences: 1, total_sentences: 3 },
        heard_text: 'First sentence.',
        state: {},
        messages: []
      })
    );
    await t2Done;

    const turn2AssistantMsg = recordedCalls[1].messages.find((m) => m.role === 'assistant')?.content;
    expect(turn2AssistantMsg).toBe('First sentence. ... [interrupted]');

    ws.close();
  });

  it('Scenario 4 (Empty STT / Noise Misfire): empty transcript does NOT abort Turn 1', async () => {
    let turn1Started: () => void;
    const turn1StartedPromise = new Promise<void>((r) => {
      turn1Started = r;
    });

    const llmAdapter: LLMAdapter = {
      name: 'mock-noise',
      modelId: 'mock',
      async *generateStream(_sys, _msgs, _tools, options): AsyncIterable<LLMStreamEvent> {
        turn1Started!();
        await delay(150);
        if (options?.signal?.aborted) {
          throw new Error('Should not be aborted!');
        }
        yield { type: 'text_delta', text: 'Turn 1 completed normally.' };
        yield { type: 'done' };
      }
    };

    const emptySttAdapter: STTAdapter = {
      name: 'mock-empty-stt',
      async transcribe(): Promise<STTResult> {
        return { text: '   ', duration_ms: 5 };
      }
    };

    const { baseUrl } = await startTestWsServer({ llmAdapter, sttAdapter: emptySttAdapter });
    const ws = new WebSocket(`${baseUrl}/ws`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const t1Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'turn-n1');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'turn-n1',
        text: 'Show me rice',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );

    await turn1StartedPromise;

    const t2Err = waitForMessage(ws, (m) => m.type === 'error' && m.turn_id === 'turn-n2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'turn-n2',
        audio_b64: Buffer.from('fake-wav-noise').toString('base64'),
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );

    const errMsg = await t2Err;
    expect(errMsg.data.code).toBe('empty_transcript');

    const doneMsg = await t1Done;
    expect(doneMsg.data.assistant_text).toBe('Turn 1 completed normally.');

    ws.close();
  });

  it('Scenario 5 (Stale turn_id filtering): late chunks from aborted Turn 1 are never emitted', async () => {
    let t1CallStarted: () => void;
    const t1CallPromise = new Promise<void>((r) => {
      t1CallStarted = r;
    });

    let callCount = 0;
    const llmAdapter: LLMAdapter = {
      name: 'mock-stale',
      modelId: 'mock',
      async *generateStream(): AsyncIterable<LLMStreamEvent> {
        callCount++;
        if (callCount === 1) {
          t1CallStarted!();
          await delay(120);
          // Even if adapter ignores signal and yields late text, SessionTurnManager drops it
          yield { type: 'text_delta', text: 'Late stale text from Turn 1' };
          yield { type: 'done' };
          return;
        }
        yield { type: 'text_delta', text: 'Fresh Turn 2 text' };
        yield { type: 'done' };
      }
    };

    const { baseUrl } = await startTestWsServer({ llmAdapter });
    const ws = new WebSocket(`${baseUrl}/ws`);
    const allMsgs = collectMessages(ws);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'stale-1',
        text: 'First request',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );

    await t1CallPromise;

    const t2Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'stale-2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'stale-2',
        text: 'Second request',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );

    const doneMsg = await t2Done;
    expect(doneMsg.data.assistant_text).toBe('Fresh Turn 2 text');

    const stale1Msgs = allMsgs.filter(
      (m) => m.turn_id === 'stale-1' && ['sentence', 'reply', 'done', 'state'].includes(m.type)
    );
    expect(stale1Msgs.length).toBe(0);

    ws.close();
  });

  it('Scenario 6 (Phase A single coalesce): emits clean combined transcript with coalesced=true and replaces_turn_id', async () => {
    let t1Started!: () => void;
    const t1StartedPromise = new Promise<void>((r) => {
      t1Started = r;
    });
    const recordedUserPrompts: string[] = [];
    let callCount = 0;

    const llmAdapter: LLMAdapter = {
      name: 'mock-coalesce-single',
      modelId: 'mock',
      async *generateStream(_sys: string, messages: ChatMessage[]): AsyncIterable<LLMStreamEvent> {
        callCount++;
        const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
        recordedUserPrompts.push(lastUser);
        if (callCount === 1) {
          t1Started();
          await delay(250);
        }
        yield { type: 'text_delta', text: 'Cheapest per kg option is Tomatoes at 30 rupees.' };
        yield { type: 'done' };
      }
    };

    const { baseUrl } = await startTestWsServer({ llmAdapter });
    const ws = new WebSocket(`${baseUrl}/ws`);
    const allMsgs = collectMessages(ws);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'coa-t1',
        text: 'give me the cheapest option',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );
    await t1StartedPromise;

    const t2Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'coa-t2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'coa-t2',
        text: 'per kg',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );
    await t2Done;

    const t2Transcript = allMsgs.find((m) => m.type === 'transcript' && m.turn_id === 'coa-t2');
    expect(t2Transcript).toBeDefined();
    expect(t2Transcript.data.text).toBe('give me the cheapest option — per kg');
    expect(t2Transcript.data.text).not.toContain('[User added before reply]');
    expect(t2Transcript.data.coalesced).toBe(true);
    expect(t2Transcript.data.replaces_turn_id).toBe('coa-t1');

    // LLM still receives both fragments for reasoning
    const lastPrompt = recordedUserPrompts[recordedUserPrompts.length - 1];
    expect(lastPrompt).toContain('give me the cheapest option');
    expect(lastPrompt).toContain('per kg');

    ws.close();
  });

  it('Scenario 7 (Phase A chained coalesce): accumulates 3 fragments cleanly without dropping Turn 1', async () => {
    let t1Started!: () => void;
    let t2Started!: () => void;
    const t1StartedPromise = new Promise<void>((r) => {
      t1Started = r;
    });
    const t2StartedPromise = new Promise<void>((r) => {
      t2Started = r;
    });

    const recordedUserPrompts: string[] = [];
    let callCount = 0;

    const llmAdapter: LLMAdapter = {
      name: 'mock-coalesce-chain',
      modelId: 'mock',
      async *generateStream(_sys: string, messages: ChatMessage[]): AsyncIterable<LLMStreamEvent> {
        callCount++;
        const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
        recordedUserPrompts.push(lastUser);
        if (callCount === 1) {
          t1Started();
          await delay(300);
        } else if (callCount === 2) {
          t2Started();
          await delay(300);
        }
        yield { type: 'text_delta', text: 'Here are options under 100 rupees per kg.' };
        yield { type: 'done' };
      }
    };

    const { baseUrl } = await startTestWsServer({ llmAdapter });
    const ws = new WebSocket(`${baseUrl}/ws`);
    const allMsgs = collectMessages(ws);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'chain-t1',
        text: 'give me the cheapest option',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );
    await t1StartedPromise;

    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'chain-t2',
        text: 'per kg',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );
    await t2StartedPromise;

    const t3Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'chain-t3');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'chain-t3',
        text: 'under 100 rupees',
        no_audio_reply: true,
        state: {},
        messages: []
      })
    );
    await t3Done;

    const t3Transcript = allMsgs.find((m) => m.type === 'transcript' && m.turn_id === 'chain-t3');
    expect(t3Transcript).toBeDefined();
    expect(t3Transcript.data.text).toBe(
      'give me the cheapest option — per kg — under 100 rupees'
    );
    expect(t3Transcript.data.coalesced).toBe(true);
    expect(t3Transcript.data.replaces_turn_id).toBe('chain-t2');

    const lastPrompt = recordedUserPrompts[recordedUserPrompts.length - 1];
    expect(lastPrompt).toContain('give me the cheapest option');
    expect(lastPrompt).toContain('per kg');
    expect(lastPrompt).toContain('under 100 rupees');

    ws.close();
  });

  it('Scenario 8 (Phase B & C isolation): does NOT coalesce or set replaces_turn_id outside Phase A', async () => {
    let t1AfterMutate!: () => void;
    const t1AfterMutatePromise = new Promise<void>((r) => {
      t1AfterMutate = r;
    });
    let callCount = 0;

    const llmAdapter: LLMAdapter = {
      name: 'mock-phase-bc-iso',
      modelId: 'mock',
      async *generateStream(): AsyncIterable<LLMStreamEvent> {
        callCount++;
        if (callCount === 1) {
          yield {
            type: 'tool_call',
            tool_call_id: 'tc_add_iso',
            tool_name: 'add_to_cart',
            tool_args: { product_id: 'P001', quantity: 1, unit: 'pack', confirm_over_budget: false }
          };
          yield { type: 'done' };
          return;
        }
        if (callCount === 2) {
          t1AfterMutate();
          await delay(200);
          yield { type: 'text_delta', text: 'Added rice to your cart.' };
          yield { type: 'done' };
          return;
        }
        // Phase B Turn 2 and Phase C Turn 2
        yield { type: 'text_delta', text: 'Follow-up reply.' };
        yield { type: 'done' };
      }
    };

    const { baseUrl } = await startTestWsServer({ llmAdapter });
    const ws = new WebSocket(`${baseUrl}/ws`);
    const allMsgs = collectMessages(ws);
    await waitForMessage(ws, (m) => m.type === 'session_sync');

    // Phase B: Turn 1 mutates cart, then Turn 2 barges in before speech starts
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'iso-b1',
        text: 'Add rice',
        no_audio_reply: false,
        state: {},
        messages: []
      })
    );
    await t1AfterMutatePromise;

    const b2Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'iso-b2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'iso-b2',
        text: 'Also check milk',
        no_audio_reply: false,
        state: {},
        messages: []
      })
    );
    await b2Done;

    const b2Transcript = allMsgs.find((m) => m.type === 'transcript' && m.turn_id === 'iso-b2');
    expect(b2Transcript).toBeDefined();
    expect(b2Transcript.data.text).toBe('Also check milk');
    expect(b2Transcript.data.coalesced).toBeUndefined();
    expect(b2Transcript.data.replaces_turn_id).toBeUndefined();

    // Now Turn iso-b2 is in PHASE_C_SPEAKING (no playback_done sent yet). Send Phase C barge-in Turn c2.
    const c2Done = waitForMessage(ws, (m) => m.type === 'done' && m.turn_id === 'iso-c2');
    ws.send(
      JSON.stringify({
        type: 'turn_start',
        turn_id: 'iso-c2',
        text: 'Show my cart',
        no_audio_reply: true,
        interrupted: { heard_sentences: 1, total_sentences: 1 },
        heard_text: 'Follow-up reply.',
        state: {},
        messages: []
      })
    );
    await c2Done;

    const c2Transcript = allMsgs.find((m) => m.type === 'transcript' && m.turn_id === 'iso-c2');
    expect(c2Transcript).toBeDefined();
    expect(c2Transcript.data.text).toBe('Show my cart');
    expect(c2Transcript.data.coalesced).toBeUndefined();
    expect(c2Transcript.data.replaces_turn_id).toBeUndefined();

    ws.close();
  });
});
