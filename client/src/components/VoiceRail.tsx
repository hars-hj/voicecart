import { memo, useEffect, useRef } from 'react';
import { Mic, Volume2, X } from 'lucide-react';
import { useVoiceCartStore } from '../store/useVoiceCartStore';
import { formatUserMessageDisplay } from '../utils/transcriptDisplay';
import { VoiceDock } from './VoiceDock';

const EXAMPLE_PROMPTS = [
  'What sweets do you have?',
  'Add 2 kg onions and 1 L milk',
  'Set a budget of ₹500'
] as const;

function formatTimestamp(iso?: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

const StatusBanners = memo(function StatusBanners() {
  const lastError = useVoiceCartStore((s) => s.lastError);
  const autoplayBlocked = useVoiceCartStore((s) => s.autoplayBlocked);
  const dismissError = useVoiceCartStore((s) => s.dismissError);
  const resumeAudioAfterBlock = useVoiceCartStore((s) => s.resumeAudioAfterBlock);

  if (!lastError && !autoplayBlocked) return null;

  return (
    <div className="shrink-0 space-y-2 border-b border-stone bg-alabaster px-3 py-2.5">
      {autoplayBlocked ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-border bg-amber-soft px-3 py-2 text-xs text-[#92400e]">
          <span className="flex items-center gap-2">
            <Volume2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Audio playback blocked. Enable audio to hear replies.</span>
          </span>
          <button
            type="button"
            onClick={resumeAudioAfterBlock}
            className="shrink-0 rounded-md border border-amber bg-surface px-2.5 py-1 text-xs font-semibold text-[#92400e] hover:bg-amber-soft focus-visible:outline-2 focus-visible:outline-amber"
          >
            Enable audio
          </button>
        </div>
      ) : null}

      {lastError ? (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger">
          <span className="leading-relaxed">{lastError}</span>
          <button
            type="button"
            onClick={dismissError}
            aria-label="Dismiss error"
            className="shrink-0 rounded p-0.5 text-danger hover:bg-[#fee2e2] focus-visible:outline-2 focus-visible:outline-danger"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
});

const EmptyPromptState = memo(function EmptyPromptState() {
  const sendText = useVoiceCartStore((s) => s.sendText);

  return (
    <div className="flex h-full flex-col justify-center gap-4 px-1 py-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-ink">Ready when you are</h2>
        <p className="max-w-[34ch] text-sm leading-relaxed text-ink-muted">
          Ask about groceries, set a budget, or tap an example phrase to try it out.
        </p>
      </div>

      <div className="flex flex-col items-start gap-2">
        {EXAMPLE_PROMPTS.map((phrase) => (
          <button
            key={phrase}
            type="button"
            onClick={() => void sendText(phrase)}
            className="rounded-full border border-stone bg-alabaster px-3.5 py-2 text-left text-sm font-medium text-ink transition-colors hover:border-botanical-border hover:bg-botanical-soft hover:text-botanical focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
          >
            “{phrase}”
          </button>
        ))}
      </div>
    </div>
  );
});

function parseUiContextNote(text: string): string | null {
  const match = text.match(/^\[User [^\]]+ via UI:\s*(.+)\]$/);
  if (!match) return null;
  const note = match[1].trim();
  return note ? note.charAt(0).toUpperCase() + note.slice(1) : null;
}

const TranscriptFeed = memo(function TranscriptFeed() {
  const messages = useVoiceCartStore((s) => s.messages);
  const partialTranscript = useVoiceCartStore((s) => s.partialTranscript);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = endRef.current;
    if (!el) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'end' });
  }, [messages.length, partialTranscript]);

  return (
    <div
      role="log"
      aria-live="polite"
      aria-label="Conversation transcript"
      className="vc-scroll flex-1 min-h-0 overflow-y-auto px-4 py-4"
    >
      {messages.length === 0 && !partialTranscript ? (
        <EmptyPromptState />
      ) : (
        <div className="space-y-3">
          {messages.map((msg, idx) => {
            const uiNote = msg.role === 'user' ? parseUiContextNote(msg.text) : null;
            if (uiNote) {
              return (
                <div
                  key={msg.turn_id ? `${msg.turn_id}-ui-${idx}` : `ui-${idx}`}
                  className="flex justify-center px-2"
                >
                  <span className="rounded-full border border-stone bg-soft px-3 py-1 text-center text-[11px] font-medium text-ink-muted">
                    {uiNote}
                  </span>
                </div>
              );
            }

            const isUser = msg.role === 'user';
            const timeLabel = formatTimestamp(msg.ts);
            const messageKey = msg.turnId || msg.turn_id;
            const displayText = isUser ? formatUserMessageDisplay(msg.text) : msg.text;
            return (
              <div
                key={messageKey ? `${messageKey}-${msg.role}-${idx}` : `${msg.role}-${idx}`}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl border px-3.5 py-2.5 text-sm leading-relaxed ${
                    isUser
                      ? 'rounded-br-sm border-botanical-border bg-botanical-soft text-ink'
                      : 'rounded-bl-sm border-stone bg-soft text-ink'
                  }`}
                >
                  <p className="whitespace-pre-wrap break-words">{displayText}</p>
                </div>
                {timeLabel ? (
                  <span className="tabular-nums mt-1 px-1 text-[11px] text-ink-muted">
                    {isUser ? 'You' : 'Assistant'} {timeLabel}
                  </span>
                ) : (
                  <span className="mt-1 px-1 text-[11px] text-ink-muted">
                    {isUser ? 'You' : 'Assistant'}
                  </span>
                )}
              </div>
            );
          })}

          {partialTranscript ? (
            <div className="flex flex-col items-end">
              <div className="max-w-[88%] rounded-2xl rounded-br-sm border border-dashed border-botanical/40 bg-botanical-soft/60 px-3.5 py-2 text-sm italic leading-relaxed text-ink-muted">
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium not-italic text-botanical">
                  <Mic className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>Listening</span>
                  <span className="h-1.5 w-1.5 rounded-full bg-botanical vc-caption-dot" aria-hidden="true" />
                </div>
                <p className="whitespace-pre-wrap break-words">{partialTranscript}</p>
              </div>
            </div>
          ) : null}

          <div ref={endRef} />
        </div>
      )}
    </div>
  );
});

export const VoiceRail = memo(function VoiceRail() {
  return (
    <aside
      aria-label="Voice and transcript rail"
      className="flex h-full min-h-0 flex-col bg-surface lg:border-r lg:border-stone"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-stone px-4 py-3">
        <h2 className="text-sm font-semibold text-ink">Conversation</h2>
        <span className="text-xs text-ink-muted">Live transcript</span>
      </div>
      <StatusBanners />
      <TranscriptFeed />
      <VoiceDock />
    </aside>
  );
});
