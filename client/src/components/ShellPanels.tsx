import { memo } from 'react';
import { ShoppingBag, Sparkles, X } from 'lucide-react';
import { useVoiceCartStore } from '../store/useVoiceCartStore';

function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  })}`;
}

export const DiscoveryShell = memo(function DiscoveryShell() {
  const lastSearchCount = useVoiceCartStore((s) =>
    Array.isArray(s.shoppingState.last_search) ? s.shoppingState.last_search.length : 0
  );
  const lastRecCount = useVoiceCartStore((s) =>
    Array.isArray(s.shoppingState.last_recommendations)
      ? s.shoppingState.last_recommendations.length
      : 0
  );

  return (
    <main
      aria-label="Product discovery stage"
      className="vc-scroll flex h-full min-h-0 flex-col overflow-y-auto bg-alabaster px-5 py-5"
    >
      <div className="flex items-start justify-between gap-4 border-b border-stone pb-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-ink">
            Market shelf
          </h2>
          <p className="mt-0.5 text-sm text-ink-muted">
            Ask for groceries, compare packs, or browse pairings.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2 text-xs font-medium">
          <span className="tabular-nums rounded-full border border-stone bg-surface px-2.5 py-1 text-ink">
            {lastSearchCount} {lastSearchCount === 1 ? 'result' : 'results'}
          </span>
          {lastRecCount > 0 ? (
            <span className="tabular-nums rounded-full border border-botanical-border bg-botanical-soft px-2.5 py-1 text-botanical">
              {lastRecCount} paired
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-1 flex-col items-center justify-center py-12 text-center">
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-stone bg-surface text-botanical">
          <Sparkles className="h-5 w-5" aria-hidden="true" />
        </div>
        <h3 className="text-base font-semibold text-ink">
          Product cards arrive in Phase 3
        </h3>
        <p className="mt-1.5 max-w-[40ch] text-sm leading-relaxed text-ink-muted">
          {lastSearchCount > 0
            ? `Your last search returned ${lastSearchCount} catalog ${
                lastSearchCount === 1 ? 'item' : 'items'
              }${lastRecCount > 0 ? ` and ${lastRecCount} paired suggestions` : ''}. Rich cards will render here next.`
            : 'Speak or type a request like “What sweets do you have?” to surface matching items here.'}
        </p>
      </div>
    </main>
  );
});

export const CartShell = memo(function CartShell() {
  const cartLines = useVoiceCartStore((s) => s.cartLines);
  const cartTotal = useVoiceCartStore((s) => s.cartTotal);
  const budget = useVoiceCartStore((s) => s.shoppingState.budget);
  const pendingOrder = useVoiceCartStore((s) => s.shoppingState.pending_order);

  const itemCount = cartLines.reduce((sum, line) => sum + line.qty, 0);
  const displayCount = Number.isInteger(itemCount) ? itemCount : Number(itemCount.toFixed(2));
  const remaining = budget !== null ? budget - cartTotal : null;

  return (
    <aside
      aria-label="Cart and budget panel"
      className="flex h-full min-h-0 flex-col bg-surface lg:border-l lg:border-stone"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-stone px-4 py-3">
        <h2 className="text-sm font-semibold text-ink">Your cart</h2>
        <span className="tabular-nums rounded-full border border-stone bg-soft px-2.5 py-0.5 text-xs font-medium text-ink">
          {displayCount} {displayCount === 1 ? 'item' : 'items'}
        </span>
      </div>

      <div className="vc-scroll flex-1 min-h-0 overflow-y-auto px-4 py-4">
        {pendingOrder ? (
          <div className="mb-3 rounded-xl border border-amber-border bg-amber-soft px-3.5 py-2.5 text-xs leading-relaxed text-[#92400e]">
            <p className="font-semibold">Awaiting order confirmation</p>
            <p className="tabular-nums mt-0.5">
              {pendingOrder.confirmation_id} for {formatInr(pendingOrder.cart_total)}
            </p>
          </div>
        ) : null}

        {cartLines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center py-8 text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-2xl bg-soft text-ink-muted">
              <ShoppingBag className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium text-ink">Your cart is empty</p>
            <p className="mt-1 max-w-[26ch] text-xs leading-relaxed text-ink-muted">
              Ask to add groceries and they will show up here.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-stone">
            {cartLines.map((line) => (
              <li
                key={line.product_id}
                className="flex items-start justify-between gap-3 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{line.name}</p>
                  <p className="tabular-nums text-xs text-ink-muted">Qty {line.qty}</p>
                </div>
                <span className="tabular-nums shrink-0 font-medium text-ink">
                  {formatInr(line.line_total)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="shrink-0 space-y-2 border-t border-stone bg-alabaster px-4 py-3.5">
        <div className="flex items-center justify-between text-sm">
          <span className="text-ink-muted">Budget</span>
          <span className="tabular-nums font-medium text-ink">
            {budget !== null ? formatInr(budget) : 'Not set'}
          </span>
        </div>

        {remaining !== null ? (
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-muted">Remaining</span>
            <span
              className={`tabular-nums font-medium ${
                remaining < 0 ? 'text-danger' : 'text-botanical'
              }`}
            >
              {remaining < 0
                ? `${formatInr(Math.abs(remaining))} over budget`
                : `${formatInr(remaining)} left`}
            </span>
          </div>
        ) : null}

        <div className="flex items-baseline justify-between border-t border-stone pt-2.5">
          <span className="text-sm font-semibold text-ink">Total</span>
          <span className="tabular-nums text-lg font-bold text-ink">
            {formatInr(cartTotal)}
          </span>
        </div>
        <p className="text-[11px] text-ink-muted">
          Interactive quantity and checkout controls arrive in Phase 3.
        </p>
      </div>
    </aside>
  );
});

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
