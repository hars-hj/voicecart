import { memo, useEffect, useRef, useState, type FormEvent } from 'react';
import { Keyboard, Mic, MicOff, Send, X } from 'lucide-react';
import { useVoiceCartStore } from '../store/useVoiceCartStore';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'BUTTON' || tag === 'A') return true;
  return target.isContentEditable;
}

export const VoiceDock = memo(function VoiceDock() {
  const isStarted = useVoiceCartStore((s) => s.isStarted);
  const inputMode = useVoiceCartStore((s) => s.inputMode);
  const isMuted = useVoiceCartStore((s) => s.isMuted);
  const isHoldPressed = useVoiceCartStore((s) => s.isHoldPressed);
  const agentPhase = useVoiceCartStore((s) => s.agentPhase);
  const startSession = useVoiceCartStore((s) => s.startSession);
  const setInputMode = useVoiceCartStore((s) => s.setInputMode);
  const toggleMute = useVoiceCartStore((s) => s.toggleMute);
  const startHoldToTalk = useVoiceCartStore((s) => s.startHoldToTalk);
  const stopHoldToTalk = useVoiceCartStore((s) => s.stopHoldToTalk);
  const sendText = useVoiceCartStore((s) => s.sendText);

  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const isHoldingSpaceRef = useRef(false);

  useEffect(() => {
    if (keyboardOpen) {
      inputRef.current?.focus();
    }
  }, [keyboardOpen]);

  // Global Spacebar hold-to-talk when in Hold mode and keyboard fallback is closed.
  useEffect(() => {
    if (!isStarted || inputMode !== 'hold' || keyboardOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      event.preventDefault();
      isHoldingSpaceRef.current = true;
      startHoldToTalk();
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      if (!isHoldingSpaceRef.current) return;
      event.preventDefault();
      isHoldingSpaceRef.current = false;
      stopHoldToTalk();
    };

    const handleWindowBlur = () => {
      if (isHoldingSpaceRef.current) {
        isHoldingSpaceRef.current = false;
        stopHoldToTalk();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
      if (isHoldingSpaceRef.current) {
        isHoldingSpaceRef.current = false;
        stopHoldToTalk();
      }
    };
  }, [isStarted, inputMode, keyboardOpen, startHoldToTalk, stopHoldToTalk]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    setDraft('');
    setKeyboardOpen(false);
    void sendText(trimmed);
  };

  const closeKeyboard = () => {
    setKeyboardOpen(false);
    setDraft('');
  };

  const keyboardForm = (
    <form onSubmit={handleSubmit} className="flex w-full items-center gap-2">
      <input
        ref={inputRef}
        id="voice-dock-text-input"
        name="message"
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            closeKeyboard();
          }
        }}
        placeholder="Type a message..."
        aria-label="Message input"
        className="min-w-0 flex-1 rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-botanical focus:bg-surface focus:outline-none"
      />
      <button
        type="submit"
        disabled={!draft.trim()}
        aria-label="Send message"
        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-botanical text-white transition-colors hover:bg-botanical-hover disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
      >
        <Send className="h-4 w-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={closeKeyboard}
        aria-label="Close keyboard input"
        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-stone bg-surface text-ink-muted transition-colors hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </form>
  );

  if (!isStarted) {
    return (
      <div className="shrink-0 border-t border-stone bg-surface px-4 py-3.5">
        {keyboardOpen ? (
          keyboardForm
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void startSession()}
              disabled={agentPhase === 'calibrating'}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-botanical px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-botanical-hover disabled:cursor-wait disabled:opacity-75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
            >
              <Mic className="h-4 w-4" aria-hidden="true" />
              {agentPhase === 'calibrating'
                ? 'Calibrating mic...'
                : 'Start Voice Assistant'}
            </button>

            <button
              type="button"
              onClick={() => setKeyboardOpen(true)}
              aria-label="Type message instead"
              title="Type instead"
              className="inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-xl border border-stone bg-soft text-ink-muted transition-colors hover:bg-stone/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
            >
              <Keyboard className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="shrink-0 space-y-2.5 border-t border-stone bg-surface px-4 py-3">
      {/* Mode switcher */}
      <div
        role="group"
        aria-label="Voice input mode"
        className="grid grid-cols-2 rounded-full border border-stone bg-soft p-0.5"
      >
        <button
          type="button"
          onClick={() => setInputMode('live')}
          aria-pressed={inputMode === 'live'}
          className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical ${
            inputMode === 'live'
              ? 'bg-surface text-ink shadow-sm ring-1 ring-stone'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          Live Voice
        </button>
        <button
          type="button"
          onClick={() => setInputMode('hold')}
          aria-pressed={inputMode === 'hold'}
          className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical ${
            inputMode === 'hold'
              ? 'bg-surface text-ink shadow-sm ring-1 ring-stone'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          Hold to Talk
        </button>
      </div>

      {/* Primary voice control OR collapsible keyboard fallback */}
      {keyboardOpen ? (
        keyboardForm
      ) : (
        <div className="flex items-center gap-2">
          {inputMode === 'live' ? (
            <button
              type="button"
              onClick={toggleMute}
              aria-pressed={isMuted}
              className={`inline-flex flex-1 items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical ${
                isMuted
                  ? 'border-danger-border bg-danger-soft text-danger hover:bg-[#fee2e2]'
                  : 'border-botanical bg-botanical text-white hover:bg-botanical-hover'
              }`}
            >
              {isMuted ? (
                <>
                  <MicOff className="h-4 w-4" aria-hidden="true" />
                  Mic muted (unmute)
                </>
              ) : (
                <>
                  <span className="relative inline-flex h-2.5 w-2.5 items-center justify-center" aria-hidden="true">
                    <span className="absolute inline-flex h-full w-full rounded-full bg-white/80 vc-pulse-ring" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-white" />
                  </span>
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  Listening (mute)
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              disabled={isMuted}
              onPointerDown={() => {
                if (!isMuted) startHoldToTalk();
              }}
              onPointerUp={() => stopHoldToTalk()}
              onPointerCancel={() => {
                if (isHoldPressed) stopHoldToTalk();
              }}
              onPointerLeave={() => {
                if (isHoldPressed) stopHoldToTalk();
              }}
              onKeyDown={(e) => {
                if ((e.code === 'Space' || e.key === 'Enter') && !e.repeat) {
                  e.preventDefault();
                  startHoldToTalk();
                }
              }}
              onKeyUp={(e) => {
                if (e.code === 'Space' || e.key === 'Enter') {
                  e.preventDefault();
                  stopHoldToTalk();
                }
              }}
              className={`inline-flex flex-1 select-none items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical ${
                isHoldPressed
                  ? 'border-amber bg-amber text-white'
                  : 'border-botanical bg-botanical-soft text-botanical hover:bg-[#dcfce7]'
              }`}
            >
              <Mic className="h-4 w-4" aria-hidden="true" />
              <span>{isHoldPressed ? 'Release to Send' : 'Hold to Speak'}</span>
              {!isHoldPressed ? (
                <span className="hidden text-xs font-medium text-botanical/80 sm:inline">
                  (Space)
                </span>
              ) : null}
            </button>
          )}

          <button
            type="button"
            onClick={() => setKeyboardOpen(true)}
            aria-label="Type message instead"
            title="Type instead"
            className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl border border-stone bg-soft text-ink-muted transition-colors hover:bg-stone/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
          >
            <Keyboard className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
});
