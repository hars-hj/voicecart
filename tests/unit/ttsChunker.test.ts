import { describe, it, expect } from 'vitest';
import { StreamingTTSChunker, normalizeChunkForTTS } from '../../src/voice/ttsChunker';

describe('StreamingTTSChunker & normalizeChunkForTTS', () => {
  it('protects decimals, abbreviations, and ellipsis across incremental deltas', () => {
    const chunker = new StreamingTTSChunker();

    // Feed character-by-character / small chunks
    const deltas = [
      'I added **1.',
      '5 kg** of rice ',
      'for Rs. ',
      '146 and 0.',
      '5 l milk... ',
      'Dr. Rao ',
      'also ordered No. ',
      '2! Would you ',
      'like anything else?'
    ];

    const emitted: Array<{ displayText: string; ttsText: string }> = [];
    for (const d of deltas) {
      emitted.push(...chunker.push(d));
    }
    emitted.push(...chunker.flushRemaining());

    expect(emitted.length).toBe(2);
    expect(emitted[0].displayText).toBe(
      'I added **1.5 kg** of rice for Rs. 146 and 0.5 l milk... Dr. Rao also ordered No. 2!'
    );
    expect(emitted[0].ttsText).toBe(
      'I added 1.5 kilograms of rice for 146 rupees and 0.5 litres milk... Dr. Rao also ordered No. 2!'
    );
    expect(emitted[1].displayText).toBe('Would you like anything else?');
    expect(emitted[1].ttsText).toBe('Would you like anything else?');
  });

  it('normalizes ₹1,697, 500 ml, and strips markdown while keeping displayText intact', () => {
    const chunker = new StreamingTTSChunker();
    const chunks = [
      ...chunker.push('Your `total` is **₹1,697** for 500 ml oil.\n'),
      ...chunker.flushRemaining()
    ];

    expect(chunks.length).toBe(1);
    expect(chunks[0].displayText).toBe('Your `total` is **₹1,697** for 500 ml oil.');
    expect(chunks[0].ttsText).toBe('Your total is 1697 rupees for 500 millilitres oil.');
  });

  it('performs soft clause flush on comma/semicolon after ~100 chars', () => {
    const chunker = new StreamingTTSChunker({ softClauseMinChars: 90 });
    const longText =
      'I have added basmati rice, toor dal, sunflower oil, organic jaggery, and fresh cow milk to your cart, and your remaining budget is two hundred rupees.';

    const emitted = [...chunker.push(longText), ...chunker.flushRemaining()];
    expect(emitted.length).toBe(2);
    expect(emitted[0].displayText.endsWith(',')).toBe(true);
    expect(emitted[1].displayText).toBe('and your remaining budget is two hundred rupees.');
  });

  it('normalizeChunkForTTS handles singular and plural currency/units cleanly', () => {
    expect(normalizeChunkForTTS('₹1 and Rs. 250 for 1 kg and 250 g')).toBe(
      '1 rupee and 250 rupees for 1 kilogram and 250 grams'
    );
  });
});
