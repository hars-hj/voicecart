import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { createLinkedAbortSignal, abortableDelay, isAbortError } from '../../src/util/abort';
import { runToolLoop } from '../../src/core/llmLoop';
import { processTurn } from '../../src/core/orchestrator';
import { createInitialState } from '../../src/core/state';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';
import { MockSTTAdapter } from '../../src/adapters/stt/mock';
import { MockTTSAdapter, createDummyWavBuffer } from '../../src/adapters/tts/mock';
import { turnRouter, setTestAdapterOverride, setTestTtsAdapterOverride } from '../../src/api/turn';

describe('AbortSignal propagation', () => {
  afterEach(() => {
    setTestAdapterOverride(null);
    setTestTtsAdapterOverride(null);
  });

  it('distinguishes caller abort from timeout and cleans up listeners', async () => {
    const caller = new AbortController();
    const linked = createLinkedAbortSignal(caller.signal, 5000);

    expect(linked.signal.aborted).toBe(false);
    expect(linked.didTimeout()).toBe(false);

    caller.abort(new Error('Client disconnected'));
    expect(linked.signal.aborted).toBe(true);
    expect(linked.didTimeout()).toBe(false);
    linked.cleanup();

    await expect(abortableDelay(500, caller.signal)).rejects.toSatisfy((err: unknown) =>
      isAbortError(err)
    );
  });

  it('aborts runToolLoop between tool iterations without running subsequent steps', async () => {
    const controller = new AbortController();
    const mockLlm = new MockLLMAdapter();
    let callCount = 0;

    mockLlm.setHandler(() => {
      callCount++;
      // Abort right after first tool call is emitted
      controller.abort(new Error('Aborted during tool loop'));
      return [
        { type: 'tool_call', tool_call_id: 'c1', tool_name: 'view_cart', tool_args: {} },
        { type: 'done' }
      ];
    });

    const state = createInitialState();
    await expect(
      runToolLoop('Static system', [{ role: 'user', content: 'check cart' }], state, mockLlm, {
        signal: controller.signal
      })
    ).rejects.toSatisfy((err: unknown) => isAbortError(err));

    expect(callCount).toBe(1);
  });

  it('aborts processTurn cleanly during STT/LLM and skips TTS synthesis and server_error emission', async () => {
    const controller = new AbortController();
    const mockStt = new MockSTTAdapter();
    const mockLlm = new MockLLMAdapter();
    const mockTts = new MockTTSAdapter();

    let ttsCalled = false;
    let errorEmitted = false;

    mockStt.setCustomHandler(async () => {
      controller.abort(new Error('User disconnected after STT'));
      return { text: 'Show me milk', language_code: 'en-IN', duration_ms: 5 };
    });

    mockTts.setCustomHandler(() => {
      ttsCalled = true;
      return createDummyWavBuffer().toString('base64');
    });

    const result = await processTurn(
      {
        turn_id: 'abort_turn_1',
        audioBuffer: createDummyWavBuffer(),
        state: createInitialState()
      },
      {
        onError: () => {
          errorEmitted = true;
        }
      },
      {
        signal: controller.signal,
        sttAdapterOverride: mockStt,
        llmAdapterOverride: mockLlm,
        ttsAdapterOverride: mockTts
      }
    );

    expect(result.replyText).toBe('');
    expect(ttsCalled).toBe(false);
    expect(errorEmitted).toBe(false);
  });

  it('propagates res close from POST /api/turn to abort in-flight LLM stream and skip TTS', async () => {
    const mockLlm = new MockLLMAdapter();
    const mockTts = new MockTTSAdapter();
    let sawAbortedSignal = false;
    let ttsCalled = false;

    const req: any = new EventEmitter();
    req.method = 'POST';
    req.url = '/api/turn';
    req.headers = {};
    req.body = {
      turn_id: 'turn_disconnect_test',
      text: 'Show me basmati rice'
    };

    const resEmitter = new EventEmitter();
    const res: any = Object.assign(resEmitter, {
      statusCode: 200,
      headers: {} as Record<string, string>,
      chunks: [] as string[],
      writableEnded: false,
      writeHead(code: number, headers: Record<string, string>) {
        this.statusCode = code;
        this.headers = headers;
        return this;
      },
      flushHeaders() {},
      write(chunk: string) {
        this.chunks.push(chunk);
        return true;
      },
      end() {
        this.writableEnded = true;
        resEmitter.emit('finish');
        resEmitter.emit('close');
        return this;
      }
    });

    mockLlm.setHandler(async function* (_sys, _msgs, _tools, opts) {
      yield { type: 'text_delta', text: 'Checking rice ' };
      // Simulate client closing SSE connection mid-stream
      res.emit('close');
      await new Promise((r) => setTimeout(r, 10));
      if (opts?.signal?.aborted) {
        sawAbortedSignal = true;
      }
      yield { type: 'text_delta', text: 'options for you.' };
      yield { type: 'done' };
    });

    mockTts.setCustomHandler(() => {
      ttsCalled = true;
      return createDummyWavBuffer().toString('base64');
    });

    setTestAdapterOverride(mockLlm);
    setTestTtsAdapterOverride(mockTts);

    const route = turnRouter.stack.find((s: any) => s.route && s.route.path === '/api/turn');
    expect(route).toBeDefined();
    if (!route?.route) throw new Error('Route /api/turn not found');
    await route.route.stack[route.route.stack.length - 1].handle(req, res, () => {});

    expect(sawAbortedSignal).toBe(true);
    expect(ttsCalled).toBe(false);
  });
});
