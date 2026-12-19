import { memo, useState } from 'react';
import {
  Cpu,
  Gift,
  Plus,
  ShoppingBasket,
  Sparkles,
  SprayCan,
  Star,
  Wheat
} from 'lucide-react';
import { cartActions } from '../services/cartActions';
import { useVoiceCartStore } from '../store/useVoiceCartStore';
import type { DietType, DisplayProduct } from '../types/protocol';
import { formatCategoryLabel, formatInr } from '../utils/productDisplay';

export function CategoryFallbackIcon({
  category,
  className = 'h-10 w-10 text-stone-strong'
}: {
  category?: string;
  className?: string;
}) {
  switch (category) {
    case 'groceries':
      return <Wheat className={className} aria-hidden="true" />;
    case 'personal_care':
      return <Sparkles className={className} aria-hidden="true" />;
    case 'household':
      return <SprayCan className={className} aria-hidden="true" />;
    case 'electronics':
      return <Cpu className={className} aria-hidden="true" />;
    case 'gifts':
      return <Gift className={className} aria-hidden="true" />;
    default:
      return <ShoppingBasket className={className} aria-hidden="true" />;
  }
}

function DietIndicator({ diet }: { diet: DietType }) {
  if (diet !== 'veg' && diet !== 'non_veg') return null;
  const isVeg = diet === 'veg';
  return (
    <span
      title={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
      aria-label={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
      className={`inline-flex h-4 w-4 items-center justify-center rounded-[3px] border bg-white ${
        isVeg ? 'border-[#15803d]' : 'border-[#92400e]'
      }`}
    >
      {isVeg ? (
        <span className="h-2 w-2 rounded-full bg-[#15803d]" />
      ) : (
        <svg
          viewBox="0 0 10 10"
          className="h-2.5 w-2.5 fill-[#92400e]"
          aria-hidden="true"
        >
          <polygon points="5,1.2 9,8.5 1,8.5" />
        </svg>
      )}
    </span>
  );
}

export const ProductCard = memo(function ProductCard({
  product
}: {
  product: DisplayProduct;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const isBusy = useVoiceCartStore((s) => Boolean(s.busyActionKeys[`add:${product.product_id}`]));
  const showImage = Boolean(product.image_url && failedSrc !== product.image_url);

  return (
    <article
      className={`flex flex-col overflow-hidden rounded-xl border border-stone bg-surface transition-colors ${
        product.in_stock ? 'hover:border-stone-strong' : 'opacity-85'
      }`}
    >
      {/* 4:3 image frame on soft neutral tint so packaged goods are never cropped */}
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#f3f4f6]">
        {showImage ? (
          <img
            src={product.image_url!}
            alt={product.name}
            loading="lazy"
            decoding="async"
            onError={() => setFailedSrc(product.image_url)}
            className={`h-full w-full object-contain p-3 ${
              product.in_stock ? '' : 'opacity-50 grayscale'
            }`}
          />
        ) : (
          <div
            className={`flex h-full w-full flex-col items-center justify-center gap-1.5 ${
              product.in_stock ? 'text-[#9ca3af]' : 'text-[#b5b8be] opacity-65'
            }`}
          >
            <CategoryFallbackIcon category={product.category} className="h-9 w-9" />
            <span className="text-[11px] font-medium text-[#78716c]">
              {formatCategoryLabel(product.category)}
            </span>
          </div>
        )}

        {/* Top-left voice rank badge */}
        {product.rank !== undefined ? (
          <span
            aria-label={`Rank ${product.rank}`}
            className="tabular-nums absolute top-2 left-2 inline-flex items-center rounded-md bg-ink px-1.5 py-0.5 text-[11px] font-semibold text-white"
          >
            #{product.rank}
          </span>
        ) : null}

        {/* Top-right Indian veg / non-veg indicator */}
        {product.diet === 'veg' || product.diet === 'non_veg' ? (
          <div className="absolute top-2 right-2">
            <DietIndicator diet={product.diet} />
          </div>
        ) : null}

        {/* Out-of-stock overlay pill */}
        {!product.in_stock ? (
          <div className="absolute inset-x-0 bottom-2 flex justify-center px-2">
            <span className="rounded-full border border-stone-strong bg-white/95 px-2.5 py-0.5 text-[11px] font-semibold text-ink-muted">
              Out of Stock
            </span>
          </div>
        ) : null}
      </div>

      {/* Metadata stack */}
      <div className="flex flex-1 flex-col p-3">
        <div className="min-h-[1rem]">
          {product.brand ? (
            <p className="truncate text-[11px] font-medium text-ink-muted">
              {product.brand}
            </p>
          ) : null}
        </div>

        <h3 className="mt-0.5 line-clamp-2 min-h-[2.5rem] text-sm font-semibold leading-snug text-ink">
          {product.name}
        </h3>

        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-ink-muted">
          <span className="truncate">{product.pack}</span>
          {product.rating !== null ? (
            <span
              aria-label={`Rated ${product.rating} out of 5`}
              className="tabular-nums inline-flex shrink-0 items-center gap-0.5 font-medium text-ink"
            >
              <Star
                className="h-3.5 w-3.5 fill-[#d97706] text-[#d97706]"
                aria-hidden="true"
              />
              {product.rating.toFixed(1)}
            </span>
          ) : null}
        </div>

        {/* Price & + Add footer */}
        <div className="mt-auto flex items-center justify-between gap-2 border-t border-stone/70 pt-2.5">
          <span className="tabular-nums text-base font-bold text-ink">
            {formatInr(product.price_inr)}
          </span>

          <button
            type="button"
            disabled={!product.in_stock || isBusy}
            onClick={() =>
              void cartActions.addProduct({
                product_id: product.product_id,
                name: product.name,
                fractional: product.fractional
              })
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-botanical px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-botanical-hover disabled:cursor-not-allowed disabled:bg-stone disabled:text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            {isBusy ? 'Adding...' : 'Add'}
          </button>
        </div>
      </div>
    </article>
  );
});
