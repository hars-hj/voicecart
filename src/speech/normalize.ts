/**
 * Text normalizer for Text-to-Speech (TTS) synthesis.
 * Applied exclusively to the copy sent to TTS (Section 14.1 & Appendix B).
 */

const EMOJI_REGEX = /[\u{1F300}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F680}-\u{1F6FF}\u{1F170}-\u{1F251}]/gu;

const MARKDOWN_REGEX = /[*_#`~>]/g;
const BULLET_REGEX = /^[\s]*[-•*]\s+/gm;
const TOOL_LEAK_REGEX = /<(?:tool_call|function_call)[^>]*>[\s\S]*?<\/(?:tool_call|function_call)>|<\/?(?:tool_call|function_call)[^>]*>|default_api:[a-z_]+/gi;

/**
 * Normalizes text for TTS synthesis according to Section 14.1 and Appendix B:
 * - Converts currency symbol ₹ to words ("రూపాయలు" / "రూపాయి" for Telugu, "rupees" / "rupee" for English)
 * - Strips markdown formatting and emojis
 * - Strips any residual tool call syntax tags
 * - Preserves decimals (2.5), numbers with commas (10,000), digits, and units (kg, litre)
 * - Normalizes Unicode (NFC) and collapses whitespace
 */
export function normalizeForTTS(text: string, language: 'te' | 'en' = 'en'): string {
  if (!text) return '';

  let s = text.normalize('NFC');

  // 1. Remove stray tool call tags
  s = s.replace(TOOL_LEAK_REGEX, '');

  // 2. Remove list bullets at start of lines
  s = s.replace(BULLET_REGEX, '');

  // 3. Remove markdown syntax characters
  s = s.replace(MARKDOWN_REGEX, '');

  // 4. Remove emojis
  s = s.replace(EMOJI_REGEX, '');

  // 5. Currency replacement
  if (language === 'te') {
    // Singular: ₹1 or ₹ 1 -> 1 రూపాయి
    s = s.replace(/₹\s*1(?!\d|\.\d+)/g, '1 రూపాయి');
    // General: ₹<amount> -> <amount> రూపాయలు
    s = s.replace(/₹\s*(\d+(?:[.,]\d+)?)/g, '$1 రూపాయలు');
    // Bare rupee symbol
    s = s.replace(/₹/g, ' రూపాయలు ');
  } else {
    // Singular: ₹1 or ₹ 1 -> 1 rupee
    s = s.replace(/₹\s*1(?!\d|\.\d+)/g, '1 rupee');
    // General: ₹<amount> -> <amount> rupees
    s = s.replace(/₹\s*(\d+(?:[.,]\d+)?)/g, '$1 rupees');
    // Bare rupee symbol
    s = s.replace(/₹/g, ' rupees ');
  }

  // 6. Collapse whitespace and trim
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\n\s*\n/g, '\n').trim();

  return s;
}
