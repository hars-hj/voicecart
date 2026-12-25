import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import { useVoiceCartStore } from '../store/useVoiceCartStore';
import {
  enrichLastShown,
  formatCategoryLabel,
  toDisplayProduct
} from '../utils/productDisplay';
import { ProductCard } from './ProductCard';

type DiscoveryTab = 'search' | 'recommended' | 'browse';

const EMPTY_PROMPTS = [
  'Show me sweets',
  'Find cheapest atta',
  'Compare milk options'
] as const;

const DEPARTMENT_OPTIONS = [
  'all',
  'groceries',
  'personal_care',
  'household',
  'electronics',
  'gifts'
] as const;

type DepartmentFilter = (typeof DEPARTMENT_OPTIONS)[number];

export const DiscoveryStage = memo(function DiscoveryStage() {
  const lastSearch = useVoiceCartStore((s) => s.shoppingState.last_search);
  const lastRecommendations = useVoiceCartStore((s) => s.shoppingState.last_recommendations);
  const catalogById = useVoiceCartStore((s) => s.catalogById);
  const sendText = useVoiceCartStore((s) => s.sendText);

  const [activeTab, setActiveTab] = useState<DiscoveryTab>('search');
  const [department, setDepartment] = useState<DepartmentFilter>('all');

  const prevSearchRef = useRef(lastSearch);
  const prevRecsRef = useRef(lastRecommendations);

  // Auto-focus Search Results when a fresh non-empty search arrives (or Recommended if only recs updated).
  useEffect(() => {
    const searchChanged = prevSearchRef.current !== lastSearch;
    const recsChanged = prevRecsRef.current !== lastRecommendations;
    prevSearchRef.current = lastSearch;
    prevRecsRef.current = lastRecommendations;

    if (searchChanged && Array.isArray(lastSearch) && lastSearch.length > 0) {
      setActiveTab('search');
    } else if (
      recsChanged &&
      Array.isArray(lastRecommendations) &&
      lastRecommendations.length > 0 &&
      (!Array.isArray(lastSearch) || lastSearch.length === 0)
    ) {
      setActiveTab('recommended');
    }
  }, [lastSearch, lastRecommendations]);

  const searchItems = useMemo(
    () => enrichLastShown(Array.isArray(lastSearch) ? lastSearch : [], catalogById),
    [lastSearch, catalogById]
  );

  const recommendedItems = useMemo(
    () =>
      enrichLastShown(
        Array.isArray(lastRecommendations) ? lastRecommendations : [],
        catalogById
      ),
    [lastRecommendations, catalogById]
  );

  const catalogList = useMemo(() => {
    if (activeTab !== 'browse') return [];
    const all = Object.values(catalogById);
    const filtered =
      department === 'all' ? all : all.filter((item) => item.category === department);
    return [...filtered]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((item) => toDisplayProduct(item));
  }, [activeTab, catalogById, department]);

  const catalogCount = useMemo(() => Object.keys(catalogById).length, [catalogById]);

  const visibleItems =
    activeTab === 'search'
      ? searchItems
      : activeTab === 'recommended'
        ? recommendedItems
        : catalogList;

  const resultLabel =
    activeTab === 'search'
      ? `Search Results · ${visibleItems.length} ${
          visibleItems.length === 1 ? 'item' : 'items'
        }`
      : activeTab === 'recommended'
        ? `Recommended for You · ${visibleItems.length} ${
            visibleItems.length === 1 ? 'item' : 'items'
          }`
        : `${
            department === 'all' ? 'All Products' : formatCategoryLabel(department)
          } · ${visibleItems.length} ${visibleItems.length === 1 ? 'item' : 'items'}`;

  const handleSelectDepartment = (dept: DepartmentFilter) => {
    setDepartment(dept);
    setActiveTab('browse');
  };

  return (
    <main
      aria-label="Product discovery stage"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-alabaster"
    >
      {/* Edge-to-edge header aligned cleanly with Conversation and Shopping Cart headers */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-stone bg-alabaster px-4 py-3">
        <h2 className="text-sm font-semibold text-ink">Market shelf</h2>
        <span className="tabular-nums text-xs font-medium text-ink-muted">
          {resultLabel}
        </span>
      </div>

      {/* Filter pill tabs + optional department chips */}
      <div className="shrink-0 space-y-2 border-b border-stone/80 bg-alabaster px-4 py-2.5">
        <div
          role="tablist"
          aria-label="Discovery views"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'search'}
            onClick={() => setActiveTab('search')}
            className={`tabular-nums inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical ${
              activeTab === 'search'
                ? 'border-botanical bg-botanical text-white'
                : 'border-stone bg-surface text-ink-muted hover:text-ink'
            }`}
          >
            <Search className="h-3 w-3" aria-hidden="true" />
            Search Results ({searchItems.length})
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'recommended'}
            onClick={() => setActiveTab('recommended')}
            className={`tabular-nums inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical ${
              activeTab === 'recommended'
                ? 'border-botanical bg-botanical text-white'
                : 'border-stone bg-surface text-ink-muted hover:text-ink'
            }`}
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            Recommended for You ({recommendedItems.length})
          </button>
        </div>

        {/* Department pills for optional featured catalog browsing */}
        {catalogCount > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {DEPARTMENT_OPTIONS.map((dept) => {
              const selected = activeTab === 'browse' && department === dept;
              return (
                <button
                  key={dept}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleSelectDepartment(dept)}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical ${
                    selected
                      ? 'border-botanical-border bg-botanical-soft text-botanical'
                      : 'border-stone/80 bg-soft/60 text-ink-muted hover:bg-surface hover:text-ink'
                  }`}
                >
                  {dept === 'all' ? 'All departments' : formatCategoryLabel(dept)}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Scrollable product grid or inviting empty state */}
      <div className="vc-scroll flex-1 min-h-0 overflow-y-auto p-4">
        {visibleItems.length > 0 ? (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
            {visibleItems.map((product) => (
              <ProductCard
                key={`${activeTab}-${product.rank ?? 'b'}-${product.product_id}`}
                product={product}
              />
            ))}
          </div>
        ) : (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center px-4 py-10 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-stone bg-surface text-botanical">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <h3 className="text-base font-semibold text-ink">
              {activeTab === 'recommended'
                ? 'No pairings suggested yet'
                : 'Ask for anything on the shelf'}
            </h3>
            <p className="mt-1.5 max-w-[38ch] text-sm leading-relaxed text-ink-muted">
              {activeTab === 'recommended'
                ? 'Add or ask about an item and complementary suggestions will appear here.'
                : 'Speak to search groceries, compare packs, or tap a department above to browse.'}
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              {EMPTY_PROMPTS.map((phrase) => (
                <button
                  key={phrase}
                  type="button"
                  onClick={() => void sendText(phrase)}
                  className="rounded-full border border-stone bg-surface px-3.5 py-2 text-xs font-medium text-ink transition-colors hover:border-botanical-border hover:bg-botanical-soft hover:text-botanical focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
                >
                  “{phrase}”
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
});
