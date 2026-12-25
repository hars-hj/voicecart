// client/src/utils/transcriptDisplay.ts
// Pure display formatter for persisted or live coalesced user transcripts.

const COALESCE_MARKER_REGEX = /\r?\n\[User added before reply\]:\s*/g;

/**
 * Replaces internal Phase A coalesce markers (`\n[User added before reply]: `) with
 * a clean em-dash separator for UI display without mutating stored LLM history.
 */
export function formatUserMessageDisplay(text: string): string {
  if (!text || !text.includes('[User added before reply]:')) {
    return text;
  }
  return text.replace(COALESCE_MARKER_REGEX, ' — ').trim();
}
