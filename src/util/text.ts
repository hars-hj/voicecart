/**
 * Normalizes text:
 * 1. Unicode NFC normalization.
 * 2. Lowercase Latin characters.
 * 3. Collapse repeated whitespace.
 * 4. Strip leading and trailing whitespace.
 */
export function normalizeText(text: string): string {
  if (!text) return '';
  let s = text.normalize('NFC');
  s = s.toLowerCase();
  s = s.replace(/\s+/g, ' ').trim();
  return s;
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
