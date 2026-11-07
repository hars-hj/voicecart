import { describe, it, expect } from 'vitest';
import { classifyUserLanguage, classifySentenceLanguage } from '../../src/core/language';

describe('Language Classifier unit tests', () => {
  it('classifies pure Telugu input as te', () => {
    expect(classifyUserLanguage('ఒక కిలో కందిపప్పు, అర కిలో పెసరపప్పు ఇవ్వండి.')).toBe('te');
  });

  it('classifies pure English input as en', () => {
    expect(classifyUserLanguage('Add one kilo of toor dal and sugar.')).toBe('en');
  });

  it('classifies mixed input', () => {
    const mixed = 'రెండు packets పాలు, ఒక tin సన్ఫ్లవర్ ఆయిల్ వేయండి.';
    expect(['te', 'mixed']).toContain(classifyUserLanguage(mixed));
  });

  it('classifies Romanized Telugu as en by default, or te if STT hint is provided', () => {
    const romanized = 'naaku okka kilo kandipappu kavali';
    expect(classifyUserLanguage(romanized)).toBe('en');
    expect(classifyUserLanguage(romanized, 'te')).toBe('te');
    expect(classifyUserLanguage(romanized, 'te-IN')).toBe('te');
  });

  it('handles digits, punctuation, and empty input', () => {
    expect(classifyUserLanguage('')).toBe('en');
    expect(classifyUserLanguage('12345 67890 ౦౧౨౩')).toBe('en');
    expect(classifyUserLanguage('... ??? !!! ---')).toBe('en');
  });

  it('classifies sentence language for TTS', () => {
    expect(classifySentenceLanguage('మీ కార్ట్ లో కందిపప్పు వేశాను.')).toBe('te');
    expect(classifySentenceLanguage('I have added toor dal to your cart.')).toBe('en');
  });
});
