import { memo } from 'react';
import { useVoiceCartStore } from '../../store/useVoiceCartStore';
import { DrawerShell } from './DrawerShell';

export const DebugDrawer = memo(function DebugDrawer() {
  const activeDrawer = useVoiceCartStore((s) => s.activeDrawer);
  const closeDrawer = useVoiceCartStore((s) => s.closeDrawer);
  const wsStatus = useVoiceCartStore((s) => s.wsStatus);
  const storageMode = useVoiceCartStore((s) => s.storageMode);
  const sessionId = useVoiceCartStore((s) => s.sessionId);
  const captureMode = useVoiceCartStore((s) => s.captureMode);
  const agentPhase = useVoiceCartStore((s) => s.agentPhase);
  const lastMetrics = useVoiceCartStore((s) => s.lastMetrics);
  const eventLog = useVoiceCartStore((s) => s.eventLog);
  const clearEventLog = useVoiceCartStore((s) => s.clearEventLog);

  return (
    <DrawerShell
      open={activeDrawer === 'debug'}
      title="Debug & Latency"
      subtitle="Live WebSocket events and turn timing"
      onClose={closeDrawer}
      footer={
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <span className="tabular-nums">{eventLog.length}/50 events</span>
          {eventLog.length > 0 ? (
            <button
              type="button"
              onClick={clearEventLog}
              className="font-medium text-ink hover:text-botanical focus-visible:outline-2 focus-visible:outline-botanical"
            >
              Clear log
            </button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-5">
        <dl className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="rounded-lg border border-stone bg-alabaster p-2.5">
            <dt className="text-ink-muted">WebSocket</dt>
            <dd className="mt-0.5 font-semibold text-ink">{wsStatus}</dd>
          </div>
          <div className="rounded-lg border border-stone bg-alabaster p-2.5">
            <dt className="text-ink-muted">Storage</dt>
            <dd className="mt-0.5 font-semibold text-ink">{storageMode}</dd>
          </div>
          <div className="rounded-lg border border-stone bg-alabaster p-2.5">
            <dt className="text-ink-muted">Agent phase</dt>
            <dd className="mt-0.5 font-semibold text-ink">{agentPhase}</dd>
          </div>
          <div className="rounded-lg border border-stone bg-alabaster p-2.5">
            <dt className="text-ink-muted">Capture</dt>
            <dd className="mt-0.5 font-semibold text-ink">
              {captureMode === 'none' ? 'inactive' : captureMode}
            </dd>
          </div>
          <div className="col-span-2 rounded-lg border border-stone bg-alabaster p-2.5">
            <dt className="text-ink-muted">Session ID</dt>
            <dd className="tabular-nums mt-0.5 break-all font-medium text-ink">
              {sessionId || 'None'}
            </dd>
          </div>
        </dl>

        <section aria-label="Latest turn metrics" className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">Latest turn latency</h3>
          {lastMetrics ? (
            <dl className="grid grid-cols-3 gap-2 text-xs">
              <div className="rounded-lg border border-stone bg-soft p-2.5">
                <dt className="text-ink-muted">STT</dt>
                <dd className="tabular-nums mt-0.5 text-sm font-bold text-ink">
                  {lastMetrics.stt_ms} ms
                </dd>
              </div>
              <div className="rounded-lg border border-stone bg-soft p-2.5">
                <dt className="text-ink-muted">TTS first</dt>
                <dd className="tabular-nums mt-0.5 text-sm font-bold text-ink">
                  {lastMetrics.tts_first_ms} ms
                </dd>
              </div>
              <div className="rounded-lg border border-stone bg-soft p-2.5">
                <dt className="text-ink-muted">Total</dt>
                <dd className="tabular-nums mt-0.5 text-sm font-bold text-ink">
                  {lastMetrics.total_ms} ms
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-xs text-ink-muted">No completed turns recorded yet.</p>
          )}
        </section>

        <section aria-label="Recent WebSocket events" className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">Recent events</h3>
          {eventLog.length === 0 ? (
            <p className="text-xs text-ink-muted">No /ws or audio events recorded yet.</p>
          ) : (
            <ul className="divide-y divide-stone rounded-lg border border-stone bg-alabaster px-3 text-xs">
              {eventLog.map((entry) => (
                <li key={entry.id} className="flex items-baseline gap-2 py-1.5">
                  <span className="tabular-nums shrink-0 text-[11px] text-ink-muted">
                    {entry.ts}
                  </span>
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
                  <span className="min-w-0 truncate text-ink-muted">{entry.summary}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </DrawerShell>
  );
});
