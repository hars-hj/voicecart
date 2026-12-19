import { memo, useState } from 'react';
import { X } from 'lucide-react';
import { Header } from './components/Header';
import { VoiceRail } from './components/VoiceRail';
import { CartPanel } from './components/CartPanel';
import { DiscoveryStage } from './components/DiscoveryStage';
import { DebugDrawer } from './components/drawers/DebugDrawer';
import { OrdersDrawer } from './components/drawers/OrdersDrawer';
import { PreferencesDrawer } from './components/drawers/PreferencesDrawer';
import { useVoiceCartStore } from './store/useVoiceCartStore';

type MobileTab = 'voice' | 'browse' | 'cart';

const MobileTabBar = memo(function MobileTabBar({
  activeTab,
  onSelect
}: {
  activeTab: MobileTab;
  onSelect: (tab: MobileTab) => void;
}) {
  const itemCount = useVoiceCartStore((s) =>
    s.cartLines.reduce((sum, line) => sum + line.qty, 0)
  );
  const displayCount = Number.isInteger(itemCount) ? itemCount : Number(itemCount.toFixed(2));

  return (
    <nav
      aria-label="Workspace tabs"
      className="grid shrink-0 grid-cols-3 border-b border-stone bg-surface lg:hidden"
    >
      <button
        type="button"
        onClick={() => onSelect('voice')}
        aria-current={activeTab === 'voice' ? 'page' : undefined}
        className={`py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-botanical ${
          activeTab === 'voice'
            ? 'border-b-2 border-botanical text-botanical'
            : 'border-b-2 border-transparent text-ink-muted hover:text-ink'
        }`}
      >
        Voice
      </button>
      <button
        type="button"
        onClick={() => onSelect('browse')}
        aria-current={activeTab === 'browse' ? 'page' : undefined}
        className={`py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-botanical ${
          activeTab === 'browse'
            ? 'border-b-2 border-botanical text-botanical'
            : 'border-b-2 border-transparent text-ink-muted hover:text-ink'
        }`}
      >
        Browse
      </button>
      <button
        type="button"
        onClick={() => onSelect('cart')}
        aria-current={activeTab === 'cart' ? 'page' : undefined}
        className={`tabular-nums py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-botanical ${
          activeTab === 'cart'
            ? 'border-b-2 border-botanical text-botanical'
            : 'border-b-2 border-transparent text-ink-muted hover:text-ink'
        }`}
      >
        Cart ({displayCount})
      </button>
    </nav>
  );
});

const TOAST_TONE_CLASSES = {
  default: 'border-stone bg-ink text-white',
  success: 'border-botanical bg-botanical text-white',
  warning: 'border-amber-border bg-[#fef3c7] text-[#78350f]',
  error: 'border-danger-border bg-[#fee2e2] text-[#991b1b]'
} as const;

const ToastBanner = memo(function ToastBanner() {
  const toastNotice = useVoiceCartStore((s) => s.toastNotice);
  const clearToast = useVoiceCartStore((s) => s.clearToast);

  if (!toastNotice) return null;
  const tone = toastNotice.tone ?? 'default';
  const isLightTone = tone === 'warning' || tone === 'error';

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live="polite"
      className={`fixed bottom-5 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-md ${TOAST_TONE_CLASSES[tone]}`}
    >
      <span className="min-w-0">{toastNotice.message}</span>
      {toastNotice.action ? (
        <button
          type="button"
          onClick={toastNotice.action.onClick}
          className={`shrink-0 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${
            isLightTone
              ? 'border-current/30 bg-white text-current hover:bg-white/80 focus-visible:outline-current'
              : 'border-white/30 bg-white/15 text-white hover:bg-white/25 focus-visible:outline-white'
          }`}
        >
          {toastNotice.action.label}
        </button>
      ) : null}
      <button
        type="button"
        onClick={clearToast}
        aria-label="Dismiss notification"
        className={`shrink-0 rounded p-0.5 focus-visible:outline-2 ${
          isLightTone
            ? 'text-current/70 hover:text-current focus-visible:outline-current'
            : 'text-white/75 hover:text-white focus-visible:outline-white'
        }`}
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
});

export default function App() {
  const [mobileTab, setMobileTab] = useState<MobileTab>('voice');

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-alabaster text-ink lg:h-screen">
      <Header />
      <MobileTabBar activeTab={mobileTab} onSelect={setMobileTab} />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:grid lg:grid-cols-[minmax(280px,28%)_minmax(0,44%)_minmax(280px,28%)]">
        <div
          className={`${
            mobileTab === 'voice' ? 'flex' : 'hidden'
          } min-h-0 flex-1 flex-col overflow-hidden lg:flex`}
        >
          <VoiceRail />
        </div>

        <div
          className={`${
            mobileTab === 'browse' ? 'flex' : 'hidden'
          } min-h-0 flex-1 flex-col overflow-hidden lg:flex`}
        >
          <DiscoveryStage />
        </div>

        <div
          className={`${
            mobileTab === 'cart' ? 'flex' : 'hidden'
          } min-h-0 flex-1 flex-col overflow-hidden lg:flex`}
        >
          <CartPanel />
        </div>
      </div>

      <OrdersDrawer />
      <PreferencesDrawer />
      <DebugDrawer />
      <ToastBanner />
    </div>
  );
}
