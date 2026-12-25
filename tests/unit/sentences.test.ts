import { describe, it, expect } from 'vitest';
import { splitSentences } from '../../src/speech/sentences';

describe('Sentence Splitter unit tests', () => {
  it('protects decimals from splitting', () => {
    // 2.5 kg must not be split at the decimal point
    const input = 'We have 2.5 kg of potatoes. Total is 100 rupees.';
    const parts = splitSentences(input);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe('We have 2.5 kg of potatoes.');
    expect(parts[1]).toBe('Total is 100 rupees.');
  });

  it('protects abbreviations and numbers with commas', () => {
    const input = 'Order approx. 1,200 rupees of groceries. Confirmation is pending.';
    const parts = splitSentences(input);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe('Order approx. 1,200 rupees of groceries.');
    expect(parts[1]).toBe('Confirmation is pending.');
  });

  it('splits on various punctuation marks when sentences have at least 3 words', () => {
    const input = 'Hello! Welcome to the grocery store. What would you like today? I added one kilo rice.';
    const parts = splitSentences(input);
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe('Hello! Welcome to the grocery store.');
    expect(parts[1]).toBe('What would you like today?');
    expect(parts[2]).toBe('I added one kilo rice.');
  });

  it('merges short fragments of fewer than 3 words with neighbor', () => {
    // 'Thank you.' is 2 words, should be merged with previous sentence
    const input = 'Your order is confirmed now. Thank you.';
    const parts = splitSentences(input);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toBe('Your order is confirmed now. Thank you.');
  });

  it('splits excessively long sentences at commas', () => {
    const long = 'This is a very long sentence that goes on and on with lots of details about many different grocery items that you ordered, including fresh organic apples and delicious ripe bananas, along with premium tea powder and milk packets to ensure your household needs are completely met.';
    const parts = splitSentences(long);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(200);
    }
  });

  it('handles empty and whitespace-only text', () => {
    expect(splitSentences('')).toEqual([]);
    expect(splitSentences('   ')).toEqual([]);
  });
});
