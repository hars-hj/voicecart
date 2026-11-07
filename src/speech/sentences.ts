/**
 * Sentence splitter for speech synthesis (Section 14.2).
 * Splits text into natural sentence chunks for streaming TTS, protecting decimals and abbreviations.
 */

const KNOWN_ABBREVIATIONS = [
  'kg', 'g', 'l', 'ml', 'approx', 'e.g', 'i.e', 'no', 'rs', 'dr', 'mr', 'mrs', 'ms'
];

/**
 * Splits text into spoken sentences:
 * - Splits on '.', '?', '!', and '।'
 * - Protects decimals (e.g. 2.5 kg)
 * - Protects common abbreviations (e.g. kg.)
 * - Merges fragments shorter than 3 words with neighboring sentence
 * - Splits sentences longer than ~200 characters at natural comma boundaries
 */
export function splitSentences(text: string): string[] {
  if (!text) return [];

  let s = text.trim();
  if (!s) return [];

  // 1. Protect decimals: e.g. 2.5 -> 2<DOT_TOKEN>5
  s = s.replace(/(\d+)\.(\d+)/g, '$1\u200B$2');

  // 2. Protect abbreviations: e.g. kg. -> kg<DOT_TOKEN>
  for (const abbr of KNOWN_ABBREVIATIONS) {
    const reg = new RegExp(`\\b(${abbr})\\.(\\s+|$)`, 'gi');
    s = s.replace(reg, '$1\u200B$2');
  }

  // 3. Split on sentence boundaries: . ? ! ।
  const parts = s.split(/([.?!।]+(?:\s+|$))/).filter(Boolean);

  const rawSentences: string[] = [];
  let current = '';

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    current += part;
    if (/[.?!।]+/.test(part) || i === parts.length - 1) {
      const restored = current.replace(/\u200B/g, '.').trim();
      if (restored) {
        rawSentences.push(restored);
      }
      current = '';
    }
  }

  if (rawSentences.length === 0 && s.trim()) {
    rawSentences.push(s.replace(/\u200B/g, '.').trim());
  }

  // 4. Merge short fragments (< 3 words) with neighbor (preceding if exists, else next)
  const merged: string[] = [];
  for (let i = 0; i < rawSentences.length; i++) {
    const sentence = rawSentences[i];
    const words = sentence.split(/\s+/).filter(Boolean);
    if (words.length < 3) {
      if (merged.length > 0) {
        merged[merged.length - 1] += ' ' + sentence;
      } else if (i + 1 < rawSentences.length) {
        rawSentences[i + 1] = sentence + ' ' + rawSentences[i + 1];
      } else {
        merged.push(sentence);
      }
    } else {
      merged.push(sentence);
    }
  }

  // 5. Cap maximum sentence length (~200 characters) by splitting at commas if longer
  const finalSentences: string[] = [];
  for (const sentence of merged) {
    if (sentence.length <= 200) {
      finalSentences.push(sentence);
      continue;
    }

    // Split at comma nearest to middle or 150-200 chars
    const commaParts = sentence.split(/,\s+/);
    let buf = '';
    for (let j = 0; j < commaParts.length; j++) {
      const cp = commaParts[j];
      if (!buf) {
        buf = cp;
      } else if ((buf + ', ' + cp).length <= 200) {
        buf += ', ' + cp;
      } else {
        finalSentences.push(buf + ',');
        buf = cp;
      }
    }
    if (buf) {
      finalSentences.push(buf);
    }
  }

  return finalSentences.length > 0 ? finalSentences : [text.trim()];
}
