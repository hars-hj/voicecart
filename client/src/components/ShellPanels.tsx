import { memo } from 'react';
import { X } from 'lucide-react';
import { useVoiceCartStore } from '../store/useVoiceCartStore';

export const DebugStrip = memo(function DebugStrip() {
  const debugOpen = useVoiceCartStore((s) => s.debugOpen);
  const toggleDebug = useVoiceCartStore((s) => s.toggleDebug);
  const storageMode = useVoiceCartStore((s) => s.storageMode);
  const sessionId = useVoiceCartStore((s) => s.sessionId);
  const captureMode = useVoiceCartStore((s) => s.captureMode);
  const lastMetrics = useVoiceCartStore((s) => s.lastMetrics);
  const eventLog = useVoiceCartStore((s) => s.eventLog);
  const clearEventLog = useVoiceCartStore((s) => s.clearEventLog);

  if (!debugOpen) return null;

  return (
    <section
      aria-label="Debug event log"
      className="shrink-0 border-t border-stone bg-soft"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-ink-muted">
          <span className="font-semibold text-ink">Debug telemetry</span>
          <span>Storage: {storageMode}</span>
          {sessionId ? <span className="tabular-nums">Session {sessionId.slice(0, 8)}</span> : null}
          {captureMode !== 'none' ? <span>Capture: {captureMode}</span> : null}
          {lastMetrics ? (
            <span className="tabular-nums">
              STT {lastMetrics.stt_ms} ms | TTS first {lastMetrics.tts_first_ms} ms | Total{' '}
              {lastMetrics.total_ms} ms
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          <span className="tabular-nums text-ink-muted">{eventLog.length}/50</span>
          {eventLog.length > 0 ? (
            <button
              type="button"
              onClick={clearEventLog}
              className="font-medium text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-botanical"
            >
              Clear log
            </button>
          ) : null}
          <button
            type="button"
            onClick={toggleDebug}
            aria-label="Close debug panel"
            className="rounded p-0.5 text-ink-muted hover:bg-stone/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-botanical"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="vc-scroll max-h-36 overflow-y-auto px-4 py-1.5">
        {eventLog.length === 0 ? (
          <p className="py-1 text-xs text-ink-muted">No /ws or audio events yet.</p>
        ) : (
          <ul className="divide-y divide-stone/60 text-xs">
            {eventLog.map((entry) => (
              <li key={entry.id} className="flex items-baseline gap-2.5 py-1">
                <span className="tabular-nums shrink-0 text-ink-muted">{entry.ts}</span>
                <span
                  className={`shrink-0 font-semibold ${
                    entry.direction === 'in'
                      ? 'text-botanical'
                      : entry.direction === 'out'
                        ? 'text-ink'
                        : 'text-amber'
                  }`}
                >
                  {entry.direction}
                </span>
                <span className="shrink-0 font-medium text-ink">{entry.type}</span>
                <span className="truncate text-ink-muted">{entry.summary}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
});
