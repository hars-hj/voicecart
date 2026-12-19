import { memo, useState, type FormEvent } from 'react';
import {
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Volume2,
  X
} from 'lucide-react';
import { useVoiceCartStore } from './store/useVoiceCartStore';
import type { AgentPhase, WsStatus } from './types/protocol';

const WS_STATUS_STYLES: Record<WsStatus, string> = {
  connected: 'bg-[#e6f2ed] text-[#0f6b4e] border-[#b7dccf]',
  connecting: 'bg-[#fbf3e1] text-[#9a6300] border-[#e7cfa0]',
  disconnected: 'bg-[#faeae7] text-[#b83b28] border-[#e9b8b0]'
};

const PHASE_STYLES: Record<AgentPhase, string> = {
  idle: 'bg-[#f1f3f1] text-[#4e5e57] border-[#d8e0dc]',
  calibrating: 'bg-[#fbf3e1] text-[#9a6300] border-[#e7cfa0]',
  listening: 'bg-[#e6f2ed] text-[#0f6b4e] border-[#b7dccf]',
  thinking: 'bg-[#fbf3e1] text-[#9a6300] border-[#e7cfa0]',
  speaking: 'bg-[#0f6b4e] text-white border-[#0f6b4e]',
  interrupted: 'bg-[#faeae7] text-[#b83b28] border-[#e9b8b0]'
};

const PHASE_LABELS: Record<AgentPhase, string> = {
  idle: 'Idle',
  calibrating: 'Calibrating mic',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  interrupted: 'Interrupted'
};

function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  })}`;
}

const HeaderBar = memo(function HeaderBar() {
  const wsStatus = useVoiceCartStore((s) => s.wsStatus);
  const storageMode = useVoiceCartStore((s) => s.storageMode);
  const agentPhase = useVoiceCartStore((s) => s.agentPhase);
  const isStarted = useVoiceCartStore((s) => s.isStarted);
  const isMuted = useVoiceCartStore((s) => s.isMuted);
  const startSession = useVoiceCartStore((s) => s.startSession);
  const toggleMute = useVoiceCartStore((s) => s.toggleMute);
  const resetSession = useVoiceCartStore((s) => s.resetSession);

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#d8e0dc] bg-white px-4 py-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-base font-semibold tracking-tight text-[#14211c]">
          VoiceCart
        </h1>
        <span className="text-sm text-[#4e5e57]">Phase 1 check</span>
        <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
          <span
            className={`rounded-full border px-2.5 py-0.5 ${WS_STATUS_STYLES[wsStatus]}`}
          >
            Socket: {wsStatus}
          </span>
          <span className="rounded-full border border-[#d8e0dc] bg-[#f6f7f5] px-2.5 py-0.5 text-[#14211c]">
            Storage: {storageMode}
          </span>
          <span
            className={`rounded-full border px-2.5 py-0.5 ${PHASE_STYLES[agentPhase]}`}
          >
            {PHASE_LABELS[agentPhase]}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {isStarted ? (
          <button
            type="button"
            onClick={toggleMute}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f6b4e] ${
              isMuted
                ? 'border-[#b83b28] bg-[#faeae7] text-[#b83b28]'
                : 'border-[#d8e0dc] bg-white text-[#14211c] hover:bg-[#f6f7f5]'
            }`}
          >
            {isMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            {isMuted ? 'Unmute' : 'Mute'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void startSession()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#0f6b4e] bg-[#0f6b4e] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#0c563f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f6b4e]"
          >
            <Mic className="h-4 w-4" />
            Start voice
          </button>
        )}

        <button
          type="button"
          onClick={() => void resetSession()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#d8e0dc] bg-white px-3 py-1.5 text-sm font-medium text-[#14211c] hover:bg-[#f6f7f5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f6b4e]"
        >
          <RotateCcw className="h-4 w-4" />
          Reset session
        </button>
      </div>
    </header>
  );
});

const StatusBanners = memo(function StatusBanners() {
  const lastError = useVoiceCartStore((s) => s.lastError);
  const autoplayBlocked = useVoiceCartStore((s) => s.autoplayBlocked);
  const dismissError = useVoiceCartStore((s) => s.dismissError);
  const resumeAudioAfterBlock = useVoiceCartStore((s) => s.resumeAudioAfterBlock);

  if (!lastError && !autoplayBlocked) return null;

  return (
    <div className="space-y-2">
      {autoplayBlocked ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-[#e7cfa0] bg-[#fbf3e1] px-3 py-2 text-sm text-[#6b4500]">
          <span className="flex items-center gap-2">
            <Volume2 className="h-4 w-4 shrink-0" />
            Browser blocked audio playback. Enable audio to hear spoken replies.
          </span>
          <button
            type="button"
            onClick={resumeAudioAfterBlock}
            className="shrink-0 rounded border border-[#9a6300] bg-white px-2.5 py-1 text-xs font-medium text-[#6b4500] hover:bg-[#fbf3e1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a6300]"
          >
            Enable audio
          </button>
        </div>
      ) : null}

      {lastError ? (
        <div className="flex items-start justify-between gap-3 rounded-md border border-[#e9b8b0] bg-[#faeae7] px-3 py-2 text-sm text-[#7f2618]">
          <span>{lastError}</span>
          <button
            type="button"
            onClick={dismissError}
            aria-label="Dismiss notice"
            className="shrink-0 rounded p-0.5 text-[#7f2618] hover:bg-[#f3d7d2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#b83b28]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}
    </div>
  );
});

const ControlsBar = memo(function ControlsBar() {
  const inputMode = useVoiceCartStore((s) => s.inputMode);
  const isHoldPressed = useVoiceCartStore((s) => s.isHoldPressed);
  const isStarted = useVoiceCartStore((s) => s.isStarted);
  const captureMode = useVoiceCartStore((s) => s.captureMode);
  const setInputMode = useVoiceCartStore((s) => s.setInputMode);
  const startHoldToTalk = useVoiceCartStore((s) => s.startHoldToTalk);
  const stopHoldToTalk = useVoiceCartStore((s) => s.stopHoldToTalk);
  const sendText = useVoiceCartStore((s) => s.sendText);

  const [draft, setDraft] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    setDraft('');
    void sendText(trimmed);
  };

  return (
    <section
      aria-label="Voice and text controls"
      className="flex flex-col gap-3 rounded-lg border border-[#d8e0dc] bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="group"
          aria-label="Voice input mode"
          className="inline-flex rounded-md border border-[#d8e0dc] bg-[#f6f7f5] p-0.5"
        >
          <button
            type="button"
            onClick={() => setInputMode('live')}
            aria-pressed={inputMode === 'live'}
            className={`rounded px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f6b4e] ${
              inputMode === 'live'
                ? 'bg-white text-[#14211c] ring-1 ring-[#d8e0dc]'
                : 'text-[#4e5e57] hover:text-[#14211c]'
            }`}
          >
            Live voice
          </button>
          <button
            type="button"
            onClick={() => setInputMode('hold')}
            aria-pressed={inputMode === 'hold'}
            className={`rounded px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f6b4e] ${
              inputMode === 'hold'
                ? 'bg-white text-[#14211c] ring-1 ring-[#d8e0dc]'
                : 'text-[#4e5e57] hover:text-[#14211c]'
            }`}
          >
            Hold to talk
          </button>
        </div>

        <button
          type="button"
          onPointerDown={() => startHoldToTalk()}
          onPointerUp={() => stopHoldToTalk()}
          onPointerLeave={() => {
            if (isHoldPressed) stopHoldToTalk();
          }}
          onPointerCancel={() => {
            if (isHoldPressed) stopHoldToTalk();
          }}
          onKeyDown={(e) => {
            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
              e.preventDefault();
              startHoldToTalk();
            }
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              stopHoldToTalk();
            }
          }}
          className={`inline-flex select-none items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f6b4e] ${
            isHoldPressed
              ? 'border-[#b83b28] bg-[#b83b28] text-white'
              : isStarted
                ? 'border-[#0f6b4e] bg-[#e6f2ed] text-[#0f6b4e] hover:bg-[#d7ebe3]'
                : 'border-[#d8e0dc] bg-[#f6f7f5] text-[#4e5e57]'
          }`}
        >
          <Mic className="h-4 w-4" />
          {isHoldPressed ? 'Release to send' : 'Hold to speak'}
        </button>

        {captureMode !== 'none' ? (
          <span className="text-xs text-[#4e5e57]">
            Capture: {captureMode === 'worklet' ? 'AudioWorklet 16kHz' : 'ScriptProcessor 16kHz'}
          </span>
        ) : null}
      </div>

      <form onSubmit={handleSubmit} className="flex flex-1 items-center gap-2 sm:max-w-sm">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Type a message (e.g. add milk)"
          aria-label="Test message"
          className="w-full rounded-md border border-[#d8e0dc] bg-[#f6f7f5] px-3 py-1.5 text-sm text-[#14211c] placeholder:text-[#6c7b75] focus:border-[#0f6b4e] focus:bg-white focus:outline-none"
        />
        <button
          type="submit"
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#14211c] bg-[#14211c] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#24372f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f6b4e]"
        >
          <Send className="h-3.5 w-3.5" />
          Send
        </button>
      </form>
    </section>
  );
});

const MessageFeed = memo(function MessageFeed() {
  const messages = useVoiceCartStore((s) => s.messages);
  const partialTranscript = useVoiceCartStore((s) => s.partialTranscript);

  return (
    <section
      aria-label="Live transcript and replies"
      className="flex min-h-[340px] flex-col rounded-lg border border-[#d8e0dc] bg-white"
    >
      <div className="flex items-center justify-between border-b border-[#d8e0dc] px-4 py-2.5">
        <h2 className="text-sm font-semibold text-[#14211c]">Live feed</h2>
        <span className="tabular-nums text-xs text-[#4e5e57]">
          {messages.length} {messages.length === 1 ? 'message' : 'messages'}
        </span>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {messages.length === 0 && !partialTranscript ? (
          <p className="text-sm text-[#4e5e57]">
            Start voice to stream microphone audio over /ws, or send a typed message above.
          </p>
        ) : (
          messages.map((msg, idx) => (
            <div
              key={msg.turn_id ? `${msg.turn_id}-${msg.role}-${idx}` : `${msg.role}-${idx}`}
              className={`max-w-[85%] rounded-md border px-3 py-2 text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'ml-auto border-[#b7dccf] bg-[#e6f2ed] text-[#14211c]'
                  : 'mr-auto border-[#d8e0dc] bg-[#f6f7f5] text-[#14211c]'
              }`}
            >
              <div className="mb-0.5 text-xs font-medium text-[#4e5e57]">
                {msg.role === 'user' ? 'You' : 'Assistant'}
              </div>
              <p className="whitespace-pre-wrap break-words">{msg.text}</p>
            </div>
          ))
        )}

        {partialTranscript ? (
          <div className="ml-auto max-w-[85%] rounded-md border border-dashed border-[#8cbcab] bg-[#f6faf8] px-3 py-2 text-sm text-[#4e5e57]">
            <div className="mb-0.5 text-xs font-medium text-[#0f6b4e]">Live caption</div>
            <p className="whitespace-pre-wrap break-words">{partialTranscript}</p>
          </div>
        ) : null}
      </div>
    </section>
  );
});

const StateSummary = memo(function StateSummary() {
  const shoppingState = useVoiceCartStore((s) => s.shoppingState);
  const cartLines = useVoiceCartStore((s) => s.cartLines);
  const cartTotal = useVoiceCartStore((s) => s.cartTotal);
  const lastMetrics = useVoiceCartStore((s) => s.lastMetrics);
  const sessionId = useVoiceCartStore((s) => s.sessionId);

  const itemCount = cartLines.reduce((sum, line) => sum + line.qty, 0);
  const budget = shoppingState.budget;
  const remaining = budget !== null ? budget - cartTotal : null;
  const lastSearchCount = Array.isArray(shoppingState.last_search)
    ? shoppingState.last_search.length
    : 0;

  return (
    <section
      aria-label="Shopping state summary"
      className="rounded-lg border border-[#d8e0dc] bg-white"
    >
      <div className="flex items-center justify-between border-b border-[#d8e0dc] px-4 py-2.5">
        <h2 className="text-sm font-semibold text-[#14211c]">State summary</h2>
        {sessionId ? (
          <span className="tabular-nums text-xs text-[#4e5e57]" title={sessionId}>
            Session {sessionId.slice(0, 8)}
          </span>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 gap-px bg-[#d8e0dc]">
        <div className="bg-white px-4 py-3">
          <dt className="text-xs text-[#4e5e57]">Cart items</dt>
          <dd className="tabular-nums mt-0.5 text-lg font-semibold text-[#14211c]">
            {Number.isInteger(itemCount) ? itemCount : itemCount.toFixed(2)}
          </dd>
        </div>
        <div className="bg-white px-4 py-3">
          <dt className="text-xs text-[#4e5e57]">Cart total</dt>
          <dd className="tabular-nums mt-0.5 text-lg font-semibold text-[#14211c]">
            {formatInr(cartTotal)}
          </dd>
        </div>
        <div className="bg-white px-4 py-3">
          <dt className="text-xs text-[#4e5e57]">Budget</dt>
          <dd className="tabular-nums mt-0.5 text-lg font-semibold text-[#14211c]">
            {budget !== null ? formatInr(budget) : 'Not set'}
          </dd>
          {remaining !== null ? (
            <p
              className={`tabular-nums text-xs ${
                remaining < 0 ? 'text-[#b83b28]' : 'text-[#4e5e57]'
              }`}
            >
              {remaining < 0
                ? `${formatInr(Math.abs(remaining))} over`
                : `${formatInr(remaining)} left`}
            </p>
          ) : null}
        </div>
        <div className="bg-white px-4 py-3">
          <dt className="text-xs text-[#4e5e57]">Last search</dt>
          <dd className="tabular-nums mt-0.5 text-lg font-semibold text-[#14211c]">
            {lastSearchCount}
          </dd>
        </div>
      </dl>

      {shoppingState.pending_order ? (
        <div className="border-t border-[#d8e0dc] bg-[#fbf3e1] px-4 py-2 text-xs text-[#6b4500]">
          Pending order confirmation ({shoppingState.pending_order.confirmation_id}) for{' '}
          <span className="tabular-nums font-medium">
            {formatInr(shoppingState.pending_order.cart_total)}
          </span>
        </div>
      ) : null}

      {cartLines.length > 0 ? (
        <div className="border-t border-[#d8e0dc] px-4 py-2.5">
          <ul className="space-y-1 text-xs text-[#14211c]">
            {cartLines.map((line) => (
              <li key={line.product_id} className="flex items-center justify-between gap-2">
                <span className="truncate">
                  {line.name} × {line.qty}
                </span>
                <span className="tabular-nums shrink-0 text-[#4e5e57]">
                  {formatInr(line.line_total)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {lastMetrics ? (
        <div className="border-t border-[#d8e0dc] bg-[#f6f7f5] px-4 py-2 text-xs text-[#4e5e57]">
          <span className="tabular-nums">
            STT {lastMetrics.stt_ms} ms | TTS first {lastMetrics.tts_first_ms} ms | Total{' '}
            {lastMetrics.total_ms} ms
          </span>
        </div>
      ) : null}
    </section>
  );
});

const EventLogPanel = memo(function EventLogPanel() {
  const eventLog = useVoiceCartStore((s) => s.eventLog);
  const clearEventLog = useVoiceCartStore((s) => s.clearEventLog);

  return (
    <section
      aria-label="Socket and runtime events"
      className="rounded-lg border border-[#d8e0dc] bg-white"
    >
      <div className="flex items-center justify-between border-b border-[#d8e0dc] px-4 py-2">
        <h2 className="text-sm font-semibold text-[#14211c]">Event log</h2>
        <div className="flex items-center gap-2">
          <span className="tabular-nums text-xs text-[#4e5e57]">{eventLog.length}/50</span>
          {eventLog.length > 0 ? (
            <button
              type="button"
              onClick={clearEventLog}
              className="text-xs font-medium text-[#4e5e57] hover:text-[#14211c] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f6b4e]"
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>

      <div className="max-h-[220px] overflow-y-auto px-4 py-2">
        {eventLog.length === 0 ? (
          <p className="py-2 text-xs text-[#4e5e57]">No /ws or audio events recorded yet.</p>
        ) : (
          <ul className="divide-y divide-[#eef1ef] text-xs">
            {eventLog.map((entry) => (
              <li key={entry.id} className="flex items-baseline gap-2 py-1">
                <span className="tabular-nums shrink-0 text-[#6c7b75]">{entry.ts}</span>
                <span
                  className={`shrink-0 font-medium ${
                    entry.direction === 'in'
                      ? 'text-[#0f6b4e]'
                      : entry.direction === 'out'
                        ? 'text-[#14211c]'
                        : 'text-[#9a6300]'
                  }`}
                >
                  {entry.direction === 'in' ? 'in' : entry.direction === 'out' ? 'out' : 'sys'}
                </span>
                <span className="shrink-0 font-medium text-[#14211c]">{entry.type}</span>
                <span className="truncate text-[#4e5e57]">{entry.summary}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
});

export default function App() {
  return (
    <div className="min-h-screen bg-[#f6f7f5] text-[#14211c]">
      <HeaderBar />
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-4 sm:px-6">
        <StatusBanners />
        <ControlsBar />
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <MessageFeed />
          <div className="space-y-4">
            <StateSummary />
            <EventLogPanel />
          </div>
        </div>
      </main>
    </div>
  );
}
