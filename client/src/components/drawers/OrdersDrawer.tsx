import { memo, useEffect, useState } from 'react';
import { Package, RefreshCw, RotateCcw } from 'lucide-react';
import { cartActions } from '../../services/cartActions';
import { useVoiceCartStore } from '../../store/useVoiceCartStore';
import { formatInr, formatQuantity } from '../../utils/productDisplay';
import { DrawerShell } from './DrawerShell';

function formatOrderDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

export const OrdersDrawer = memo(function OrdersDrawer() {
  const activeDrawer = useVoiceCartStore((s) => s.activeDrawer);
  const closeDrawer = useVoiceCartStore((s) => s.closeDrawer);
  const orders = useVoiceCartStore((s) => s.orders);
  const localOrders = useVoiceCartStore((s) => s.localOrders);
  const storageMode = useVoiceCartStore((s) => s.storageMode);
  const refreshOrders = useVoiceCartStore((s) => s.refreshOrders);
  const busyActionKeys = useVoiceCartStore((s) => s.busyActionKeys);

  const open = activeDrawer === 'orders';
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    void refreshOrders().finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [open, refreshOrders]);

  const combinedOrders =
    storageMode === 'postgres'
      ? orders
      : [
          ...localOrders,
          ...orders.filter((ord) => !localOrders.some((local) => local.id === ord.id))
        ];

  return (
    <DrawerShell
      open={open}
      title="Orders"
      subtitle={
        storageMode === 'postgres'
          ? 'Saved order history for your session'
          : 'Orders placed during this session'
      }
      onClose={closeDrawer}
      footer={
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <span className="tabular-nums">
            {combinedOrders.length} {combinedOrders.length === 1 ? 'order' : 'orders'}
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setLoading(true);
              void refreshOrders().finally(() => setLoading(false));
            }}
            className="inline-flex items-center gap-1.5 font-medium text-ink transition-colors hover:text-botanical disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-botanical"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      }
    >
      {loading && combinedOrders.length === 0 ? (
        <p className="py-8 text-center text-sm text-ink-muted">Loading orders...</p>
      ) : combinedOrders.length === 0 ? (
        <div className="flex h-full min-h-[220px] flex-col items-center justify-center py-10 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-soft text-ink-muted">
            <Package className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-ink">No orders placed yet</p>
          <p className="mt-1 max-w-[28ch] text-xs leading-relaxed text-ink-muted">
            Once you confirm and place an order, its receipt will show up here.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {combinedOrders.map((order) => (
            <li
              key={order.id}
              className="rounded-xl border border-stone bg-alabaster p-3.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="tabular-nums truncate text-xs font-semibold text-ink">
                    {order.id}
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-muted">
                    {formatOrderDate(order.created_at)}
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-botanical-border bg-botanical-soft px-2 py-0.5 text-[11px] font-semibold capitalize text-botanical">
                  {order.status || 'placed'}
                </span>
              </div>

              {order.items.length > 0 ? (
                <ul className="mt-2.5 divide-y divide-stone/70 border-t border-stone/70 pt-2 text-xs">
                  {order.items.map((item, idx) => (
                    <li
                      key={`${order.id}-${item.product_id}-${idx}`}
                      className="flex items-center justify-between gap-2 py-1"
                    >
                      <span className="min-w-0 truncate text-ink">
                        {item.product_name} × {formatQuantity(item.quantity)}
                      </span>
                      {typeof item.unit_price_inr === 'number' ? (
                        <span className="tabular-nums shrink-0 text-ink-muted">
                          {formatInr(item.unit_price_inr)}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-stone pt-2.5 text-sm">
                <div>
                  <span className="text-xs text-ink-muted">Total</span>{' '}
                  <span className="tabular-nums font-bold text-ink">
                    {formatInr(order.total_inr)}
                  </span>
                </div>

                {order.items.length > 0 ? (
                  <button
                    type="button"
                    disabled={Boolean(busyActionKeys[`reorder:${order.id}`])}
                    onClick={() =>
                      void cartActions.reorder(
                        order.id,
                        order.items.map((item) => ({
                          product_id: item.product_id,
                          quantity: item.quantity
                        }))
                      )
                    }
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-botanical px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-botanical-hover disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    {busyActionKeys[`reorder:${order.id}`] ? 'Reordering...' : 'Reorder'}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </DrawerShell>
  );
});
