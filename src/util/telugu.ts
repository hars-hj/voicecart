const TELUGU_DIGITS = ['౦', '౧', '౨', '౩', '౪', '౫', '౬', '౭', '౮', '౯'];
const TELUGU_DIGIT_MAP: Record<string, string> = {};
for (let i = 0; i < 10; i++) {
  TELUGU_DIGIT_MAP[TELUGU_DIGITS[i]] = String(i);
}

export const ROMANIZED_TELUGU_TOKENS = [
  'naaku', 'naku', 'kavali', 'kavalsina', 'cheyyandi', 'cheyandi',
  'undi', 'ledu', 'pappu', 'biyyam', 'nune', 'paalu', 'perugu',
  'nayyi', 'bellam', 'uppu', 'panchadara'
];

export const ROMANIZED_LEAK_REGEX = new RegExp(
  '\\b(' + ROMANIZED_TELUGU_TOKENS.join('|') + ')\\b',
  'i'
);

const TELUGU_SUFFIXES = ['ే', 'ని', 'ను', 'లో', 'తో', 'కి', 'కు', 'లు', 'ల'];

/**
 * Converts Telugu numerals (౦-౯) to standard ASCII digits (0-9).
 */
export function convertTeluguDigits(text: string): string {
  if (!text) return '';
  return text.replace(/[౦-౯]/g, (ch) => TELUGU_DIGIT_MAP[ch] || ch);
}

/**
 * Normalizes text:
 * 1. Unicode NFC normalization.
 * 2. Remove zero-width joiner (U+200D).
 * 3. Remove zero-width non-joiner (U+200C).
 * 4. Lowercase Latin characters.
 * 5. Collapse repeated whitespace.
 * 6. Strip leading and trailing whitespace.
 */
export function normalizeText(text: string): string {
  if (!text) return '';
  let s = text.normalize('NFC');
  s = s.replace(/[\u200c\u200d]/g, '');
  s = s.toLowerCase();
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/**
 * Checks if a character is a Telugu letter or vowel sign (ignoring digits/punctuation).
 */
export function isTeluguLetter(char: string): boolean {
  const code = char.charCodeAt(0);
  // Telugu block: 0x0C00 - 0x0C7F
  // Exclude digits 0x0C66 - 0x0C6F and fractions/punctuation 0x0C78 - 0x0C7F
  if (code >= 0x0C01 && code <= 0x0C65) {
    // Vowels, consonants, dependent vowel signs, virama
    return true;
  }
  return false;
}

/**
 * Checks if a character is an ASCII Latin alphabet letter.
 */
export function isLatinLetter(char: string): boolean {
  return /^[a-zA-Z]$/.test(char);
}

/**
 * Classifies text as 'te', 'en', or 'mixed':
 * - Count Telugu letters and Latin letters.
 * - telugu_ratio = telugu_letters / (telugu_letters + latin_letters)
 * - 'te' if ratio >= 0.35
 * - 'en' if ratio <= 0.05
 * - 'mixed' otherwise.
 */
export function classifyLanguage(text: string): 'te' | 'en' | 'mixed' {
  if (!text) return 'en';
  const normalized = normalizeText(text);
  let teluguCount = 0;
  let latinCount = 0;

  for (const ch of normalized) {
    if (isTeluguLetter(ch)) {
      teluguCount++;
    } else if (isLatinLetter(ch)) {
      latinCount++;
    }
  }

  const totalLetters = teluguCount + latinCount;
  if (totalLetters === 0 || teluguCount === 0) {
    return 'en';
  }

  const ratio = teluguCount / totalLetters;
  if (ratio >= 0.35) {
    return 'te';
  } else if (ratio <= 0.05) {
    return 'en';
  } else {
    return 'mixed';
  }
}

/**
 * Reply language classification:
 * - 'te' if ratio >= 0.30
 * - 'en' if ratio <= 0.05
 * - 'mixed' otherwise.
 */
export function classifyReplyLanguage(text: string): 'te' | 'en' | 'mixed' {
  if (!text) return 'en';
  const normalized = normalizeText(text);
  let teluguCount = 0;
  let latinCount = 0;

  for (const ch of normalized) {
    if (isTeluguLetter(ch)) {
      teluguCount++;
    } else if (isLatinLetter(ch)) {
      latinCount++;
    }
  }

  const totalLetters = teluguCount + latinCount;
  if (totalLetters === 0 || teluguCount === 0) {
    return 'en';
  }

  const ratio = teluguCount / totalLetters;
  if (ratio >= 0.30) {
    return 'te';
  } else if (ratio <= 0.05) {
    return 'en';
  } else {
    return 'mixed';
  }
}

/**
 * Computes exact Telugu-script and Roman-letter ratios for a given text.
 */
export function computeScriptLetterRatios(text: string): {
  teluguRatio: number;
  romanRatio: number;
  teluguLetters: number;
  romanLetters: number;
} {
  if (!text) {
    return { teluguRatio: 0, romanRatio: 0, teluguLetters: 0, romanLetters: 0 };
  }
  const normalized = normalizeText(text);
  let teluguLetters = 0;
  let romanLetters = 0;

  for (const ch of normalized) {
    if (isTeluguLetter(ch)) {
      teluguLetters++;
    } else if (isLatinLetter(ch)) {
      romanLetters++;
    }
  }

  const totalLetters = teluguLetters + romanLetters;
  const teluguRatio = totalLetters > 0 ? Number((teluguLetters / totalLetters).toFixed(4)) : 0;
  const romanRatio = totalLetters > 0 ? Number((romanLetters / totalLetters).toFixed(4)) : 0;

  return { teluguRatio, romanRatio, teluguLetters, romanLetters };
}

/**
 * Extracts character n-grams from a string with whitespace removed.
 */
export function getCharNgrams(s: string, n: number): Set<string> {
  const clean = s.replace(/\s+/g, '');
  if (clean.length < n) {
    return new Set(clean ? [clean] : []);
  }
  const ngrams = new Set<string>();
  for (let i = 0; i <= clean.length - n; i++) {
    ngrams.add(clean.slice(i, i + n));
  }
  return ngrams;
}

/**
 * Computes combined 2-gram and 3-gram Sorensen-Dice similarity between two strings.
 */
export function computeNgramSimilarity(s1: string, s2: string): number {
  if (!s1 || !s2) return 0.0;
  if (s1 === s2) return 1.0;

  // 2-grams
  const g2_1 = getCharNgrams(s1, 2);
  const g2_2 = getCharNgrams(s2, 2);
  let match2 = 0;
  for (const g of g2_1) {
    if (g2_2.has(g)) match2++;
  }
  const total2 = g2_1.size + g2_2.size;
  const sim2 = total2 > 0 ? (2.0 * match2) / total2 : 0.0;

  // 3-grams
  const g3_1 = getCharNgrams(s1, 3);
  const g3_2 = getCharNgrams(s2, 3);
  let match3 = 0;
  for (const g of g3_1) {
    if (g3_2.has(g)) match3++;
  }
  const total3 = g3_1.size + g3_2.size;
  const sim3 = total3 > 0 ? (2.0 * match3) / total3 : 0.0;

  return 0.5 * sim2 + 0.5 * sim3;
}

/**
 * Generates possible base forms of an inflected Telugu word by removing common case endings.
 */
export function stripTeluguInflection(word: string): string[] {
  const forms: string[] = [word];
  if (word.length < 3) {
    return forms;
  }

  // Special handling for accusative ending 'ాన్ని' / 'న్ని' -> 'ం' (e.g. బియ్యాన్ని -> బియ్యం, బెల్లాన్ని -> బెల్లం)
  if (word.endsWith('ాన్ని')) {
    forms.push(word.replace(/ాన్ని$/, 'ం'));
  } else if (word.endsWith('న్ని')) {
    forms.push(word.slice(0, -'న్ని'.length) + 'ం');
  }

  for (const suf of TELUGU_SUFFIXES) {
    if (word.endsWith(suf) && word.length - suf.length >= 2) {
      const base = word.slice(0, -suf.length);
      forms.push(base);
      // In Telugu: కందిపప్పు ends with ు. When emphatic ే attaches: ు replaced with ే -> కందిపప్పే.
      // So recovering base replaces ే with ు!
      if (suf === 'ే') {
        forms.push(base + 'ు');
      }
    }
  }

  // Deduplicate preserving order
  return Array.from(new Set(forms));
}

/**
 * Finds Romanized Telugu tokens that leaked into the reply.
 */
export function detectRomanizedTeluguLeak(replyText: string): string[] {
  if (!replyText) return [];
  const matches = replyText.match(ROMANIZED_LEAK_REGEX);
  if (!matches) return [];
  return matches.map((m) => m.toLowerCase());
}
