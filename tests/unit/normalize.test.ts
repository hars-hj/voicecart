import { describe, it, expect } from 'vitest';
import { normalizeForTTS } from '../../src/speech/normalize';

describe('TTS Text Normalizer unit tests', () => {
  it('converts English rupee expressions per Appendix B', () => {
    // Appendix B: Your total is ₹272.50. -> Your total is 272.50 rupees.
    const input1 = 'Your total is ₹272.50.';
    expect(normalizeForTTS(input1)).toBe('Your total is 272.50 rupees.');

    // Whole amount
    const input2 = 'The price is ₹140.';
    expect(normalizeForTTS(input2)).toBe('The price is 140 rupees.');

    // Singular 1 rupee
    const input3 = 'Cost is ₹1.';
    expect(normalizeForTTS(input3)).toBe('Cost is 1 rupee.');
  });

  it('strips markdown formatting and emojis per Appendix B', () => {
    // Appendix B: **Rice** 5 kg 😊 -> Rice 5 kg
    const input1 = '**Rice** 5 kg 😊';
    expect(normalizeForTTS(input1)).toBe('Rice 5 kg');

    const input2 = '# Heading with `code` and _italic_ 🛒';
    expect(normalizeForTTS(input2)).toBe('Heading with code and italic');

    const input3 = '- Item 1\n- Item 2';
    expect(normalizeForTTS(input3)).toBe('Item 1\nItem 2');
  });

  it('preserves decimals, numbers with commas, digits, and units unchanged', () => {
    // Appendix B: 2.5 kg, 1,200 rupees. stays unchanged
    const input = '2.5 kg, 1,200 rupees.';
    expect(normalizeForTTS(input)).toBe('2.5 kg, 1,200 rupees.');
  });

  it('removes stray tool call tags', () => {
    const input = '<tool_call>search_products</tool_call>Sure, looking up items.';
    expect(normalizeForTTS(input)).toBe('Sure, looking up items.');
  });
});
