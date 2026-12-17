export interface TTSChunk {
  displayText: string;
  ttsText: string;
}

const KNOWN_ABBREVIATIONS = new Set([
  'kg',
  'g',
  'l',
  'ml',
  'approx',
  'e.g',
  'i.e',
  'no',
  'rs',
  'dr',
  'mr',
  'mrs',
  'ms'
]);

const EMOJI_REGEX =
  /[\u{1F300}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F680}-\u{1F6FF}\u{1F170}-\u{1F251}]/gu;
const MARKDOWN_REGEX = /[*_#`~>]/g;
const BULLET_REGEX = /^[\s]*[-•*]\s+/gm;
const TOOL_LEAK_REGEX =
  /<(?:tool_call|function_call)[^>]*>[\s\S]*?<\/(?:tool_call|function_call)>|<\/?(?:tool_call|function_call)[^>]*>|default_api:[a-z_]+/gi;

/**
 * Normalizes a sentence chunk for natural spoken TTS while keeping raw display text separate.
 */
export function normalizeChunkForTTS(text: string): string {
  if (!text) return '';

  let s = text.normalize('NFC');

  // 1. Strip stray tool tags and markdown formatting
  s = s.replace(TOOL_LEAK_REGEX, '');
  s = s.replace(BULLET_REGEX, '');
  s = s.replace(MARKDOWN_REGEX, '');
  s = s.replace(EMOJI_REGEX, '');

  // 2. Normalize currency: ₹1,697 / Rs. 146 -> 1697 rupees / 146 rupees
  s = s.replace(/₹\s*(\d[\d,]*(?:\.\d+)?)/g, (_m, num: string) => {
    const clean = num.replace(/,/g, '');
    return clean === '1' ? '1 rupee' : `${clean} rupees`;
  });
  s = s.replace(/₹/g, ' rupees ');

  s = s.replace(/\bRs\.?\s*(\d[\d,]*(?:\.\d+)?)/gi, (_m, num: string) => {
    const clean = num.replace(/,/g, '');
    return clean === '1' ? '1 rupee' : `${clean} rupees`;
  });

  // 3. Expand common grocery units
  s = s.replace(/\b(\d+(?:\.\d+)?)\s*kg\b/gi, (_m, n: string) =>
    n === '1' ? '1 kilogram' : `${n} kilograms`
  );
  s = s.replace(/\b(\d+(?:\.\d+)?)\s*ml\b/gi, (_m, n: string) =>
    n === '1' ? '1 millilitre' : `${n} millilitres`
  );
  s = s.replace(/\b(\d+(?:\.\d+)?)\s*g\b/gi, (_m, n: string) =>
    n === '1' ? '1 gram' : `${n} grams`
  );
  s = s.replace(/\b(\d+(?:\.\d+)?)\s*l\b/gi, (_m, n: string) =>
    n === '1' ? '1 litre' : `${n} litres`
  );

  // 4. Collapse whitespace
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

export class StreamingTTSChunker {
  private buffer = '';
  private readonly softClauseMinChars: number;

  constructor(options: { softClauseMinChars?: number } = {}) {
    this.softClauseMinChars = options.softClauseMinChars ?? 100;
  }

  public reset(): void {
    this.buffer = '';
  }

  public push(delta: string): TTSChunk[] {
    if (!delta) return [];
    this.buffer += delta;
    return this.extractChunks();
  }

  public flushRemaining(): TTSChunk[] {
    const raw = this.buffer.replace(/\s+/g, ' ').trim();
    this.buffer = '';
    if (!raw) return [];
    const ttsText = normalizeChunkForTTS(raw);
    if (!ttsText) return [];
    return [{ displayText: raw, ttsText }];
  }

  private extractChunks(): TTSChunk[] {
    const out: TTSChunk[] = [];

    while (true) {
      const splitIdx = this.findSafeSplitIndex();
      if (splitIdx === -1) break;

      const raw = this.buffer.slice(0, splitIdx).replace(/\s+/g, ' ').trim();
      this.buffer = this.buffer.slice(splitIdx).replace(/^\s+/, '');

      if (raw) {
        const ttsText = normalizeChunkForTTS(raw);
        if (ttsText) {
          out.push({ displayText: raw, ttsText });
        }
      }
    }

    return out;
  }

  private findSafeSplitIndex(): number {
    const s = this.buffer;
    const len = s.length;

    for (let i = 0; i < len; i++) {
      const ch = s[i];

      if (ch === '\n') {
        return i + 1;
      }

      if (ch === '?' || ch === '!') {
        // Wait if at very end of buffer for potential '?!' or '...'
        if (i + 1 >= len) continue;
        if (s[i + 1] === '?' || s[i + 1] === '!') continue;
        if (/\s/.test(s[i + 1])) {
          return i + 1;
        }
      }

      if (ch === '.') {
        // Need at least 1 char after '.' to disambiguate decimals (1.5), ellipsis (...), or abbreviations
        if (i + 1 >= len) continue;

        const prev = i > 0 ? s[i - 1] : '';
        const next = s[i + 1];

        // Ellipsis: '...'
        if (prev === '.' || next === '.') continue;

        // Decimal: digit '.' digit (e.g. 1.5, 0.5)
        if (/\d/.test(prev) && /\d/.test(next)) continue;

        // Only split if followed by whitespace
        if (!/\s/.test(next)) continue;

        // Check known abbreviations before '.' (e.g. Rs., Dr., Mr., No., e.g.)
        const beforeDot = s.slice(0, i);
        const wordMatch = beforeDot.match(/([A-Za-z.]+)$/);
        if (wordMatch) {
          const token = wordMatch[1].toLowerCase().replace(/^\.+/, '');
          if (KNOWN_ABBREVIATIONS.has(token)) {
            continue;
          }
        }

        return i + 1;
      }
    }

    // Optional soft clause flush on ',' or ';' after softClauseMinChars
    if (len >= this.softClauseMinChars) {
      for (let i = this.softClauseMinChars; i < len - 1; i++) {
        const ch = s[i];
        if ((ch === ',' || ch === ';') && /\s/.test(s[i + 1])) {
          return i + 1;
        }
      }
    }

    return -1;
  }
}
