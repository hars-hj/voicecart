import { describe, it, expect } from 'vitest';
import {
  convertTeluguDigits,
  normalizeText,
  classifyLanguage,
  classifyReplyLanguage,
  getCharNgrams,
  computeNgramSimilarity,
  stripTeluguInflection,
  detectRomanizedTeluguLeak,
} from '../../src/util/telugu';

describe('Telugu utility functions', () => {
  it('handles Unicode normalization, ZWJ/ZWNJ removal, and Latin lowercasing', () => {
    // NFC normalization
    const rawNfd = 'సోనా మసూరి'.normalize('NFD');
    expect(normalizeText(rawNfd)).toBe('సోనా మసూరి');

    // ZWJ (U+200D) and ZWNJ (U+200C) removal
    const withZwj = 'కంది\u200dపప్పు\u200c';
    expect(normalizeText(withZwj)).toBe('కందిపప్పు');

    // Latin lowercase handling
    const mixedCase = 'Sunflower Oil 1 L POUCH';
    expect(normalizeText(mixedCase)).toBe('sunflower oil 1 l pouch');

    // Whitespace collapse and strip
    const messySpace = '   రెండు    కిలోల   పంచదార    ';
    expect(normalizeText(messySpace)).toBe('రెండు కిలోల పంచదార');
  });

  it('converts Telugu numerals to standard ASCII digits', () => {
    const teluguDigits = '౦౧౨౩౪౫౬౭౮౯';
    expect(convertTeluguDigits(teluguDigits)).toBe('0123456789');
    expect(convertTeluguDigits('మొత్తం ౨౭౨ రూపాయలు')).toBe('మొత్తం 272 రూపాయలు');
  });

  it('classifies input language by Telugu vs Latin letter ratios', () => {
    // Pure Telugu
    expect(classifyLanguage('ఒక కిలో కందిపప్పు, అర కిలో పెసరపప్పు ఇవ్వండి.')).toBe('te');

    // Pure English
    expect(classifyLanguage('Add one kilo of toor dal and sugar.')).toBe('en');

    // Mixed
    const mixedMsg = 'రెండు packets పాలు, ఒక tin సన్ఫ్లవర్ ఆయిల్ వేయండి.';
    expect(['te', 'mixed']).toContain(classifyLanguage(mixedMsg));

    // Romanized Telugu
    expect(classifyLanguage('naaku okka kilo kandipappu, ara kilo bellam kavali.')).toBe('en');

    // Digits only
    expect(classifyLanguage('12345 67890 ౦౧౨౩')).toBe('en');

    // Telugu with numbers
    expect(classifyLanguage('2 కిలోల పంచదార')).toBe('te');

    // Empty input
    expect(classifyLanguage('')).toBe('en');
  });

  it('computes character n-grams and Sorensen-Dice similarity', () => {
    const s1 = 'కందిపప్పు';
    const s2 = 'కందిపప్పే';
    const sim = computeNgramSimilarity(s1, s2);
    expect(sim).toBeGreaterThan(0.5);

    expect(computeNgramSimilarity('hello', 'hello')).toBe(1.0);
    expect(computeNgramSimilarity('', 'hello')).toBe(0.0);
  });

  it('strips Telugu inflectional suffixes', () => {
    const forms1 = stripTeluguInflection('కందిపప్పే');
    expect(forms1).toContain('కందిపప్పు');

    const forms2 = stripTeluguInflection('బియ్యాన్ని');
    expect(forms2).toContain('బియ్యం');
  });

  it('detects Romanized Telugu leaks', () => {
    const textWithLeak = 'Sure, naku okka packet milk is added.';
    const leaks = detectRomanizedTeluguLeak(textWithLeak);
    expect(leaks).toContain('naku');

    const cleanText = 'Sure, I have added one packet of milk to your cart.';
    expect(detectRomanizedTeluguLeak(cleanText)).toHaveLength(0);
  });
});
