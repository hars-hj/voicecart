import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import { turnRouter, setTestAdapterOverride } from '../../src/api/turn';
import { MockLLMAdapter } from '../../src/adapters/llm/mock';

function createMockRes() {
  const emitter = new EventEmitter();
  const res: any = Object.assign(emitter, {
    statusCode: 200,
    headers: {} as Record<string, string>,
    chunks: [] as string[],
    headersSent: false,
    headersFlushed: false,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      this.emit('finish');
      return this;
    },
    writeHead(code: number, headers: Record<string, string>) {
      this.statusCode = code;
      this.headers = { ...this.headers, ...headers };
      return this;
    },
    flushHeaders() {
      this.headersFlushed = true;
    },
    write(chunk: string) {
      this.chunks.push(chunk);
      this.emit('data', chunk);
      return true;
    },
    end(chunk?: string) {
      if (chunk) this.chunks.push(chunk);
      this.emit('finish');
      this.emit('close');
      return this;
    }
  });
  return res;
}

function parseSSEEvents(chunks: string[]): Array<{ event: string; data: any }> {
  const fullText = chunks.join('');
  const events: Array<{ event: string; data: any }> = [];
  const blocks = fullText.split('\n\n');

  for (const block of blocks) {
    const lines = block.split('\n');
    let eventName = '';
    let dataStr = '';

    for (const line of lines) {
      if (line.startsWith('event: ')) {
        eventName = line.slice(7).trim();
      } else if (line.startsWith('data: ')) {
        dataStr = line.slice(6).trim();
      }
    }

    if (eventName && dataStr) {
      try {
        events.push({ event: eventName, data: JSON.parse(dataStr) });
      } catch (e) {
        events.push({ event: eventName, data: dataStr });
      }
    }
  }

  return events;
}

describe('Turn Endpoint & SSE Stream unit tests', () => {
  let mockAdapter: MockLLMAdapter;

  beforeEach(() => {
    mockAdapter = new MockLLMAdapter();
    setTestAdapterOverride(mockAdapter);
  });

  afterEach(() => {
    setTestAdapterOverride(null);
  });

  it('streams turn events in exact order: transcript -> status -> tool -> state -> sentence -> done', async () => {
    // Model calls add_to_cart then speaks
    mockAdapter.scriptResponse(undefined, [
      { name: 'add_to_cart', args: { product_id: 'P020', quantity: 1 } }
    ]);
    mockAdapter.scriptResponse('Added whole wheat atta to your cart.');

    const req: any = new EventEmitter();
    req.method = 'POST';
    req.url = '/api/turn';
    req.headers = {};
    req.body = {
      turn_id: 'turn_test_1',
      text: 'Add one packet whole wheat atta',
      no_audio_reply: true
    };

    const res = createMockRes();

    // Call router stack handler directly
    const route = turnRouter.stack.find((s: any) => s.route && s.route.path === '/api/turn');
    expect(route).toBeDefined();

    // Execute route handler (multer is skipped by passing parsed body directly)
    await route.route.stack[route.route.stack.length - 1].handle(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('text/event-stream');
    expect(res.headers['X-Accel-Buffering']).toBe('no');

    const events = parseSSEEvents(res.chunks);
    const eventNames = events.map((e) => e.event);

    expect(eventNames).toContain('transcript');
    expect(eventNames).toContain('status');
    expect(eventNames).toContain('tool');
    expect(eventNames).toContain('state');
    expect(eventNames).toContain('sentence');
    expect(eventNames).toContain('done');

    // Strict order check: state event MUST precede sentence event!
    const stateIdx = eventNames.indexOf('state');
    const sentenceIdx = eventNames.indexOf('sentence');
    expect(stateIdx).toBeGreaterThan(-1);
    expect(sentenceIdx).toBeGreaterThan(-1);
    expect(stateIdx).toBeLessThan(sentenceIdx);

    // Verify transcript data
    const transcriptEv = events.find((e) => e.event === 'transcript')!;
    expect(transcriptEv.data.turn_id).toBe('turn_test_1');
    expect(transcriptEv.data).not.toHaveProperty('user_language');

    // Verify state data
    const stateEv = events.find((e) => e.event === 'state')!;
    expect(stateEv.data.cart_total).toBe(260);
    expect(stateEv.data.cart_lines).toHaveLength(1);
    expect(stateEv.data.cart_lines[0].product_id).toBe('P020');

    // Verify sentence data
    const sentenceEv = events.find((e) => e.event === 'sentence')!;
    expect(sentenceEv.data.text).toBe('Added whole wheat atta to your cart.');
    expect(sentenceEv.data.language).toBe('en');
  });

  it('carries conversation state across multiple turns', async () => {
    // Turn 1: Add Atta P020 (260)
    mockAdapter.scriptResponse(undefined, [
      { name: 'add_to_cart', args: { product_id: 'P020', quantity: 1 } }
    ]);
    mockAdapter.scriptResponse('Added atta.');

    const req1: any = new EventEmitter();
    req1.body = {
      turn_id: 'turn_1',
      text: 'Add atta',
      no_audio_reply: true,
      state: {}
    };
    const res1 = createMockRes();
    const route = turnRouter.stack.find((s: any) => s.route && s.route.path === '/api/turn')!;
    await route.route.stack[route.route.stack.length - 1].handle(req1, res1);

    const events1 = parseSSEEvents(res1.chunks);
    const state1 = events1.find((e) => e.event === 'state')!.data.state;
    expect(state1.cart['P020']).toBe(1);

    // Turn 2: Pass state1 back, add Salt P019 (22)
    mockAdapter.scriptResponse(undefined, [
      { name: 'add_to_cart', args: { product_id: 'P019', quantity: 1 } }
    ]);
    mockAdapter.scriptResponse('Added salt.');

    const req2: any = new EventEmitter();
    req2.body = {
      turn_id: 'turn_2',
      text: 'Add salt',
      no_audio_reply: true,
      state: state1
    };
    const res2 = createMockRes();
    await route.route.stack[route.route.stack.length - 1].handle(req2, res2);

    const events2 = parseSSEEvents(res2.chunks);
    const stateEv2 = events2.find((e) => e.event === 'state')!;
    expect(stateEv2.data.cart_lines).toHaveLength(2);
    expect(stateEv2.data.cart_total).toBe(282); // 260 + 22
  });

  it('supports the order confirmation flow and emits order_event', async () => {
    const route = turnRouter.stack.find((s: any) => s.route && s.route.path === '/api/turn')!;

    // Turn 1: Cart has Salt (22). User requests confirmation.
    mockAdapter.scriptResponse(undefined, [
      { name: 'request_order_confirmation', args: {} }
    ]);
    mockAdapter.scriptResponse('Your order total is 22 rupees. Should I place the order?');

    const req1: any = new EventEmitter();
    req1.body = {
      turn_id: 'turn_conf_1',
      text: 'Please confirm my order',
      no_audio_reply: true,
      state: {
        cart: { P019: 1 },
        turn_index: 1
      }
    };
    const res1 = createMockRes();
    await route.route.stack[route.route.stack.length - 1].handle(req1, res1);

    const events1 = parseSSEEvents(res1.chunks);
    const state1 = events1.find((e) => e.event === 'state')!.data.state;
    expect(state1.pending_order).not.toBeNull();
    expect(state1.pending_order.cart_total).toBe(22);
    expect(state1.pending_order.confirmation_id).toBeDefined();

    // Turn 2: Customer confirms in a subsequent turn. Model calls place_order with confirmation_id.
    mockAdapter.scriptResponse(undefined, [
      { name: 'place_order', args: { confirmation_id: state1.pending_order.confirmation_id } }
    ]);
    mockAdapter.scriptResponse('Your order has been placed successfully.');

    const req2: any = new EventEmitter();
    req2.body = {
      turn_id: 'turn_conf_2',
      text: 'Yes, place the order',
      no_audio_reply: true,
      state: state1
    };
    const res2 = createMockRes();
    await route.route.stack[route.route.stack.length - 1].handle(req2, res2);

    const events2 = parseSSEEvents(res2.chunks);
    const stateEv2 = events2.find((e) => e.event === 'state')!;

    // Order placed!
    expect(stateEv2.data.state.order_placed).toBe(true);
    expect(stateEv2.data.state.order_total).toBe(22);
    expect(stateEv2.data.cart_total).toBe(0);
    expect(stateEv2.data.order_event).toBeDefined();
    expect(stateEv2.data.order_event.total).toBe(22);
  });
});
