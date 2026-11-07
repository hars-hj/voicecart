import {
  normalizeText,
  isTeluguLetter,
  isLatinLetter,
  classifyLanguage,
  classifyReplyLanguage
} from '../util/telugu';

/**
 * Classifies user message language (Section 8):
 * - telugu_ratio = Telugu letters / (Telugu + Latin letters)
 * - 'te' if ratio >= 0.35
 * - 'en' if ratio <= 0.05
 * - 'mixed' otherwise
 * - Optional STT second signal: if STT language hint is 'te' / 'tel' and text has only Roman letters, set to 'te'.
 */
export function classifyUserLanguage(
  text: string,
  sttLanguageHint?: string
): 'te' | 'en' | 'mixed' {
  if (!text) return 'en';

  const baseClassification = classifyLanguage(text);

  // If text is Roman letters only but STT specifically detected Telugu speech
  if (baseClassification === 'en' && sttLanguageHint) {
    const hint = sttLanguageHint.toLowerCase();
    if (hint === 'te' || hint === 'tel' || hint.startsWith('te-')) {
      return 'te';
    }
  }

  return baseClassification;
}

/**
 * Classifies a sentence for TTS voice selection:
 * - ratio >= 0.30 -> 'te', else 'en'
 */
export function classifySentenceLanguage(sentence: string): 'te' | 'en' {
  if (!sentence) return 'en';
  const rep = classifyReplyLanguage(sentence);
  return rep === 'te' || rep === 'mixed' ? 'te' : 'en';
}
