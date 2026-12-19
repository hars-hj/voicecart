import { memo, useState } from 'react';
import {
  AlertTriangle,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Trash2
} from 'lucide-react';
import { cartActions } from '../services/cartActions';
import { useVoiceCartStore } from '../store/useVoiceCartStore';
import type { CartLine, CatalogProduct, PendingOrder } from '../types/protocol';
import { formatInr, formatQuantity } from '../utils/productDisplay';
import { CategoryFallbackIcon } from './ProductCard';

const BudgetProgressBar = memo(function BudgetProgressBar() {
  const budget = useVoiceCartStore((s) => s.shoppingState.budget);
  const cartTotal = useVoiceCartStore((s) => s.cartTotal);

  if (budget === null) {
    return (
      <div className="shrink-0 border-b border-stone bg-alabaster px-4 py-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="tabular-nums font-medium text-ink">
            Spent: {formatInr(cartTotal)}
          </span>
          <span className="text-ink-muted">Budget: Uncapped</span>
        </div>
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone" />
      </div>
    );
  }

  const ratio = budget > 0 ? cartTotal / budget : 0;
  const pct = Math.min(100, Math.max(0, ratio * 100));
  const isOver = cartTotal > budget;
  const isNearLimit = !isOver && ratio >= 0.85;

  const barColor = isOver
    ? 'bg-danger'
    : isNearLimit
      ? 'bg-amber'
      : 'bg-botanical';

  const statusTone = isOver
    ? 'text-danger'
    : isNearLimit
      ? 'text-[#92400e]'
      : 'text-ink-muted';

  return (
    <div className="shrink-0 border-b border-stone bg-alabaster px-4 py-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="tabular-nums font-semibold text-ink">
          Spent: {formatInr(cartTotal)}
        </span>
        <span className={`tabular-nums font-medium ${statusTone}`}>
          Budget: {formatInr(budget)}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Budget usage"
        aria-valuemin={0}
        aria-valuemax={budget}
        aria-valuenow={Math.round(cartTotal * 100) / 100}
        className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-stone"
      >
        <div
          className={`h-full rounded-full transition-[width,background-color] duration-300 ${barColor}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {isOver ? (
        <p className="mt-1 text-[11px] font-medium text-danger">
          Over budget limit
        </p>
      ) : isNearLimit ? (
        <p className="mt-1 text-[11px] font-medium text-[#92400e]">
          Approaching budget limit
        </p>
      ) : null}
    </div>
  );
});

const CartLineRow = memo(function CartLineRow({
  line,
  meta
}: {
  line: CartLine;
  meta?: CatalogProduct;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imageUrl = meta?.image_url?.trim() || null;
  const showImage = Boolean(imageUrl && failedSrc !== imageUrl);
  const displayName =
    line.name && line.name !== line.product_id
      ? line.name
      : meta?.name || line.name || line.product_id;
  const isFractional = Boolean(meta?.fractional);
  const step = isFractional ? 0.5 : 1;

  const handleDecrement = () => {
    const nextQty = Math.round((line.qty - step) * 100) / 100;
    if (nextQty <= 0) {
      cartActions.removeItem({ product_id: line.product_id, name: displayName });
    } else {
      cartActions.updateQuantity({ product_id: line.product_id, name: displayName }, nextQty);
    }
  };

  const handleIncrement = () => {
    const nextQty = Math.round((line.qty + step) * 100) / 100;
    cartActions.updateQuantity({ product_id: line.product_id, name: displayName }, nextQty);
  };

  return (
    <li className="py-3">
      <div className="flex items-start gap-2.5">
        {/* Thumbnail / fallback */}
        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-stone/80 bg-[#f3f4f6]">
          {showImage ? (
            <img
              src={imageUrl!}
              alt={displayName}
              loading="lazy"
              decoding="async"
              onError={() => setFailedSrc(imageUrl)}
              className="h-full w-full object-contain p-1"
            />
          ) : (
            <CategoryFallbackIcon
              category={meta?.category}
              className="h-5 w-5 text-[#9ca3af]"
            />
          )}
        </div>

        {/* Details & controls */}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 truncate text-sm font-medium leading-snug text-ink">
              {displayName}
            </p>
            <span className="tabular-nums shrink-0 text-sm font-semibold text-ink">
              {formatInr(line.line_total)}
            </span>
          </div>

          <p className="tabular-nums mt-0.5 text-xs text-ink-muted">
            {formatInr(line.unit_price)} each
          </p>

          <div className="mt-2 flex items-center justify-between gap-2">
            <div
              role="group"
              aria-label={`Quantity for ${displayName}`}
              className="inline-flex items-center rounded-lg border border-stone bg-alabaster"
            >
              <button
                type="button"
                aria-label={`Decrease ${displayName}`}
                onClick={handleDecrement}
                className="inline-flex h-7 w-7 items-center justify-center rounded-l-lg text-ink-muted transition-colors hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-botanical"
              >
                <Minus className="h-3 w-3" aria-hidden="true" />
              </button>
              <span className="tabular-nums min-w-[2rem] px-1 text-center text-xs font-semibold text-ink">
                {formatQuantity(line.qty)}
              </span>
              <button
                type="button"
                aria-label={`Increase ${displayName}`}
                onClick={handleIncrement}
                className="inline-flex h-7 w-7 items-center justify-center rounded-r-lg text-ink-muted transition-colors hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-botanical"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              aria-label={`Remove ${displayName}`}
              onClick={() =>
                cartActions.removeItem({ product_id: line.product_id, name: displayName })
              }
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-2 focus-visible:outline-danger"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </li>
  );
});

const PendingOrderCard = memo(function PendingOrderCard({
  pendingOrder
}: {
  pendingOrder: PendingOrder;
}) {
  const priceChanges = Array.isArray(pendingOrder.price_changes)
    ? pendingOrder.price_changes
    : [];

  return (
    <div
      role="region"
      aria-label="Pending order confirmation"
      className="mx-4 mb-3 shrink-0 rounded-xl border border-amber-border bg-amber-soft p-3.5 text-xs text-[#78350f]"
    >
      <div className="flex items-start gap-2">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-[#92400e]">Confirm your order</p>
          <p className="tabular-nums mt-0.5 leading-relaxed">
            Locked total: <span className="font-semibold">{formatInr(pendingOrder.cart_total)}</span>
            {typeof pendingOrder.items_count === 'number'
              ? ` across ${pendingOrder.items_count} ${
                  pendingOrder.items_count === 1 ? 'line item' : 'line items'
                }`
              : ''}
          </p>
          <p className="tabular-nums mt-0.5 text-[11px] text-[#92400e]/80">
            Ref: {pendingOrder.confirmation_id}
          </p>
        </div>
      </div>

      {priceChanges.length > 0 ? (
        <div className="mt-2.5 rounded-lg border border-amber/30 bg-white/75 p-2 text-[11px] text-[#92400e]">
          <p className="flex items-center gap-1 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Price update noticed
          </p>
          <ul className="mt-1 space-y-0.5">
            {priceChanges.map((change, idx) => (
              <li
                key={change.product_id || `${change.name}-${idx}`}
                className="tabular-nums"
              >
                {change.name || change.product_id}:{' '}
                {typeof change.old_unit_price === 'number'
                  ? formatInr(change.old_unit_price)
                  : '?'}{' '}
                to{' '}
                {typeof change.new_unit_price === 'number'
                  ? formatInr(change.new_unit_price)
                  : '?'}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="mt-2.5 text-[11px] font-medium text-[#92400e]">
        Say “Yes, place the order” or tap Confirm
      </p>
    </div>
  );
});

export const CartPanel = memo(function CartPanel() {
  const cartLines = useVoiceCartStore((s) => s.cartLines);
  const cartTotal = useVoiceCartStore((s) => s.cartTotal);
  const pendingOrder = useVoiceCartStore((s) => s.shoppingState.pending_order);
  const catalogById = useVoiceCartStore((s) => s.catalogById);

  const itemCount = cartLines.reduce((sum, line) => sum + line.qty, 0);
  const displayCount = formatQuantity(itemCount);
  const hasItems = cartLines.length > 0;

  return (
    <aside
      aria-label="Shopping cart and budget panel"
      className="flex h-full min-h-0 flex-col bg-surface lg:border-l lg:border-stone"
    >
      {/* Header aligned flush with Conversation and Market shelf */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-stone px-4 py-3">
        <h2 className="tabular-nums truncate text-sm font-semibold text-ink">
          Shopping Cart ({displayCount} {itemCount === 1 ? 'item' : 'items'})
        </h2>
        {hasItems ? (
          <button
            type="button"
            onClick={() => cartActions.clearCart()}
            className="shrink-0 text-xs font-medium text-ink-muted transition-colors hover:text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger"
          >
            Clear
          </button>
        ) : null}
      </div>

      {/* Live Budget Progress Bar */}
      <BudgetProgressBar />

      {/* Scrollable itemized cart lines */}
      <div className="vc-scroll flex-1 min-h-0 overflow-y-auto px-4">
        {!hasItems ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center py-8 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-soft text-ink-muted">
              <ShoppingBag className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-sm font-semibold text-ink">Your cart is empty</p>
            <p className="mt-1 max-w-[26ch] text-xs leading-relaxed text-ink-muted">
              Say “Add 2 kg onions and 1 L milk” to fill your basket.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-stone/80">
            {cartLines.map((line) => (
              <CartLineRow
                key={line.product_id}
                line={line}
                meta={catalogById[line.product_id]}
              />
            ))}
          </ul>
        )}
      </div>

      {/* Pending Order Confirmation Card */}
      {pendingOrder ? <PendingOrderCard pendingOrder={pendingOrder} /> : null}

      {/* Sticky footer */}
      <div className="shrink-0 space-y-2.5 border-t border-stone bg-alabaster px-4 py-3.5">
        <div className="space-y-1 text-xs">
          <div className="flex items-center justify-between text-ink-muted">
            <span>Subtotal</span>
            <span className="tabular-nums font-medium text-ink">
              {formatInr(cartTotal)}
            </span>
          </div>
          <div className="flex items-baseline justify-between pt-1">
            <span className="text-sm font-semibold text-ink">Total</span>
            <span className="tabular-nums text-lg font-bold text-ink">
              {formatInr(pendingOrder ? pendingOrder.cart_total : cartTotal)}
            </span>
          </div>
        </div>

        <button
          type="button"
          disabled={!hasItems}
          onClick={() =>
            pendingOrder
              ? cartActions.confirmOrder()
              : cartActions.proceedToCheckout()
          }
          className={`tabular-nums inline-flex w-full items-center justify-center rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors disabled:cursor-not-allowed disabled:bg-stone disabled:text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical ${
            pendingOrder
              ? 'bg-[#b45309] hover:bg-[#92400e]'
              : 'bg-botanical hover:bg-botanical-hover'
          }`}
        >
          {pendingOrder
            ? 'Confirm & Place Order'
            : `Proceed to Checkout · ${formatInr(cartTotal)}`}
        </button>

        <p className="text-center text-[11px] text-ink-muted">
          {pendingOrder
            ? "Say 'Yes, place the order' to complete"
            : "Say 'Checkout' or tap to place order"}
        </p>
      </div>
    </aside>
  );
});
