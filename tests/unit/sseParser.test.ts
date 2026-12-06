import { describe, it, expect } from 'vitest';
// @ts-ignore -- untyped browser JS module
import { parseSSEBuffer } from '../../static/js/api.js';

describe('SSE Buffer Parser (static/js/api.js)', () => {
  it('parses a single complete SSE event block', () => {
    const raw = 'event: state\ndata: {"cart_total":150}\n\n';
    const { events, remaining } = parseSSEBuffer(raw);

    expect(remaining).toBe('');
    expect(events.length).toBe(1);
    expect(events[0].event).toBe('state');
    expect(events[0].data).toEqual({ cart_total: 150 });
  });

  it('parses multiple events in a single chunk', () => {
    const raw =
      'event: status\ndata: {"phase":"thinking"}\n\n' +
      'event: tool\ndata: {"name":"search_products","ok":true}\n\n' +
      'event: sentence\ndata: {"index":0,"text":"Hello!"}\n\n';

    const { events, remaining } = parseSSEBuffer(raw);
    expect(remaining).toBe('');
    expect(events.length).toBe(3);
    expect(events[0].event).toBe('status');
    expect(events[1].event).toBe('tool');
    expect(events[2].event).toBe('sentence');
  });

  it('preserves incomplete trailing event data in remaining', () => {
    const chunk1 = 'event: transcript\ndata: {"text":"1 kg rice"}\n\nevent: sentence\ndata: {"in';
    const res1 = parseSSEBuffer(chunk1);

    expect(res1.events.length).toBe(1);
    expect(res1.events[0].event).toBe('transcript');
    expect(res1.remaining).toBe('event: sentence\ndata: {"in');

    const chunk2 = res1.remaining + 'dex":0,"text":"Added."}\n\n';
    const res2 = parseSSEBuffer(chunk2);

    expect(res2.events.length).toBe(1);
    expect(res2.events[0].event).toBe('sentence');
    expect(res2.events[0].data.text).toBe('Added.');
    expect(res2.remaining).toBe('');
  });

  it('ignores heartbeat comments (: ping)', () => {
    const raw = ': ping\n\n: heartbeat\n\nevent: done\ndata: {"assistant_text":"Done."}\n\n';
    const { events, remaining } = parseSSEBuffer(raw);

    expect(remaining).toBe('');
    expect(events.length).toBe(1);
    expect(events[0].event).toBe('done');
    expect(events[0].data.assistant_text).toBe('Done.');
  });

  it('defaults event name to "message" if event: line is omitted', () => {
    const raw = 'data: {"msg":"test"}\n\n';
    const { events, remaining } = parseSSEBuffer(raw);

    expect(remaining).toBe('');
    expect(events.length).toBe(1);
    expect(events[0].event).toBe('message');
    expect(events[0].data).toEqual({ msg: 'test' });
  });
});
