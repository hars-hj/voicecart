import { memo, useState } from 'react';
import { X } from 'lucide-react';
import { Header } from './components/Header';
import { VoiceRail } from './components/VoiceRail';
import { CartPanel } from './components/CartPanel';
import { DiscoveryStage } from './components/DiscoveryStage';
import { DebugStrip } from './components/ShellPanels';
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

const ToastBanner = memo(function ToastBanner() {
  const toastNotice = useVoiceCartStore((s) => s.toastNotice);
  const clearToast = useVoiceCartStore((s) => s.clearToast);

  if (!toastNotice) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-stone bg-ink px-4 py-2.5 text-xs font-medium text-white shadow-sm"
    >
      <span>{toastNotice}</span>
      <button
        type="button"
        onClick={clearToast}
        aria-label="Dismiss notification"
        className="rounded p-0.5 text-white/75 hover:text-white focus-visible:outline-2 focus-visible:outline-white"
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

      <DebugStrip />
      <ToastBanner />
    </div>
  );
}
