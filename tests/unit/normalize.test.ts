import { describe, it, expect } from 'vitest';
import { normalizeForTTS } from '../../src/speech/normalize';

describe('TTS Text Normalizer unit tests', () => {
  it('converts Telugu rupee expressions per Appendix B', () => {
    // Appendix B: మొత్తం ₹272.50 అయింది. -> మొత్తం 272.50 రూపాయలు అయింది.
    const input1 = 'మొత్తం ₹272.50 అయింది.';
    expect(normalizeForTTS(input1, 'te')).toBe('మొత్తం 272.50 రూపాయలు అయింది.');

    // Whole amount
    const input2 = 'మీ కార్ట్ మొత్తం ₹500.';
    expect(normalizeForTTS(input2, 'te')).toBe('మీ కార్ట్ మొత్తం 500 రూపాయలు.');

    // Singular 1 rupee
    const input3 = 'ధర ₹1 మాత్రమే.';
    expect(normalizeForTTS(input3, 'te')).toBe('ధర 1 రూపాయి మాత్రమే.');
  });

  it('converts English rupee expressions per Appendix B', () => {
    // Appendix B: Your total is ₹272.50. -> Your total is 272.50 rupees.
    const input1 = 'Your total is ₹272.50.';
    expect(normalizeForTTS(input1, 'en')).toBe('Your total is 272.50 rupees.');

    // Whole amount
    const input2 = 'The price is ₹140.';
    expect(normalizeForTTS(input2, 'en')).toBe('The price is 140 rupees.');

    // Singular 1 rupee
    const input3 = 'Cost is ₹1.';
    expect(normalizeForTTS(input3, 'en')).toBe('Cost is 1 rupee.');
  });

  it('strips markdown formatting and emojis per Appendix B', () => {
    // Appendix B: **Rice** 5 kg 😊 -> Rice 5 kg
    const input1 = '**Rice** 5 kg 😊';
    expect(normalizeForTTS(input1, 'en')).toBe('Rice 5 kg');

    const input2 = '# Heading with `code` and _italic_ 🛒';
    expect(normalizeForTTS(input2, 'en')).toBe('Heading with code and italic');

    const input3 = '- Item 1\n- Item 2';
    expect(normalizeForTTS(input3, 'en')).toBe('Item 1\nItem 2');
  });

  it('preserves decimals, numbers with commas, digits, and units unchanged', () => {
    // Appendix B: 2.5 kg, 1,200 rupees. stays unchanged
    const input = '2.5 kg, 1,200 rupees.';
    expect(normalizeForTTS(input, 'en')).toBe('2.5 kg, 1,200 rupees.');

    const teluguInput = '2.5 kg బంగాళాదుంపలు, 1,200 రూపాయలు.';
    expect(normalizeForTTS(teluguInput, 'te')).toBe('2.5 kg బంగాళాదుంపలు, 1,200 రూపాయలు.');
  });

  it('removes stray tool call tags', () => {
    const input = '<tool_call>search_products</tool_call>Sure, looking up items.';
    expect(normalizeForTTS(input, 'en')).toBe('Sure, looking up items.');
  });
});
