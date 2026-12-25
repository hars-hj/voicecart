import { memo, useEffect, useRef, useState } from 'react';
import {
  Bug,
  Check,
  ChevronDown,
  LogOut,
  MicOff,
  MoreVertical,
  Package,
  RotateCcw,
  ShoppingBasket,
  SlidersHorizontal,
  Trash2,
  User,
  WifiOff
} from 'lucide-react';
import { useVoiceCartStore } from '../store/useVoiceCartStore';
import { voiceController } from '../services/voiceController';
import { AuthModal } from './AuthModal';

const VoiceStatusPill = memo(function VoiceStatusPill() {
  const agentPhase = useVoiceCartStore((s) => s.agentPhase);
  const isStarted = useVoiceCartStore((s) => s.isStarted);
  const isMuted = useVoiceCartStore((s) => s.isMuted);
  const inputMode = useVoiceCartStore((s) => s.inputMode);
  const wsStatus = useVoiceCartStore((s) => s.wsStatus);

  let toneClasses = 'border-stone bg-soft text-ink-muted';
  let label = 'Tap Start Voice to begin';
  let indicator = <span className="h-2 w-2 shrink-0 rounded-full bg-stone-strong" aria-hidden="true" />;

  if (agentPhase === 'calibrating') {
    toneClasses = 'border-amber-border bg-amber-soft text-[#92400e]';
    label = 'Calibrating mic...';
    indicator = <span className="h-2 w-2 shrink-0 rounded-full bg-amber vc-caption-dot" aria-hidden="true" />;
  } else if (agentPhase === 'interrupted') {
    toneClasses = 'border-amber-border bg-amber-soft text-[#92400e]';
    label = 'Interrupted';
    indicator = <span className="h-2 w-2 shrink-0 rounded-full bg-amber" aria-hidden="true" />;
  } else if (agentPhase === 'thinking') {
    toneClasses = 'border-amber-border vc-thinking-shimmer text-[#92400e]';
    label = 'Thinking...';
    indicator = <span className="h-2 w-2 shrink-0 rounded-full bg-amber vc-caption-dot" aria-hidden="true" />;
  } else if (agentPhase === 'speaking') {
    toneClasses = 'border-botanical-border bg-botanical-soft text-botanical';
    label = 'Speaking (interrupt anytime)';
    indicator = (
      <span className="inline-flex h-3.5 shrink-0 items-end gap-0.5" aria-hidden="true">
        <span className="w-[3px] h-full rounded-full bg-botanical vc-eq-bar" />
        <span className="w-[3px] h-full rounded-full bg-botanical vc-eq-bar vc-eq-bar-delay-1" />
        <span className="w-[3px] h-full rounded-full bg-botanical vc-eq-bar vc-eq-bar-delay-2" />
      </span>
    );
  } else if (isStarted && isMuted) {
    toneClasses = 'border-danger-border bg-danger-soft text-danger';
    label = 'Mic muted';
    indicator = <MicOff className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />;
  } else if (agentPhase === 'listening' || isStarted) {
    toneClasses = 'border-botanical-border bg-botanical-soft text-botanical';
    label = inputMode === 'hold' ? 'Hold Space to speak' : 'Listening... Speak anytime';
    indicator =
      inputMode === 'hold' ? (
        <span className="h-2 w-2 shrink-0 rounded-full bg-botanical" aria-hidden="true" />
      ) : (
        <span className="relative inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full rounded-full bg-botanical vc-pulse-ring" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-botanical" />
        </span>
      );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-w-0 items-center justify-center gap-2"
    >
      <div
        className={`inline-flex max-w-full items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold shadow-sm transition-colors sm:text-sm ${toneClasses}`}
      >
        {indicator}
        <span className="truncate">{label}</span>
      </div>

      {wsStatus === 'disconnected' ? (
        <span
          title="WebSocket disconnected; using HTTP/SSE fallback"
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-border bg-amber-soft px-2.5 py-1 text-xs font-medium text-[#92400e]"
        >
          <WifiOff className="h-3 w-3" aria-hidden="true" />
          <span className="hidden xl:inline">SSE fallback</span>
        </span>
      ) : wsStatus === 'connecting' ? (
        <span className="hidden shrink-0 rounded-full border border-stone bg-soft px-2.5 py-1 text-xs font-medium text-ink-muted xl:inline-flex">
          Connecting...
        </span>
      ) : null}
    </div>
  );
});

const SettingsMenu = memo(function SettingsMenu() {
  const debugOpen = useVoiceCartStore((s) => s.activeDrawer === 'debug');
  const openDrawer = useVoiceCartStore((s) => s.openDrawer);
  const closeDrawer = useVoiceCartStore((s) => s.closeDrawer);
  const resetSession = useVoiceCartStore((s) => s.resetSession);
  const clearAllData = useVoiceCartStore((s) => s.clearAllData);

  const [open, setOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
        setConfirmClear(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        setConfirmClear(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        aria-label="Settings menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((prev) => !prev);
          setConfirmClear(false);
        }}
        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-stone bg-surface text-ink-muted transition-colors hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
      >
        <MoreVertical className="h-4 w-4" aria-hidden="true" />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="Settings"
          className="absolute right-0 z-40 mt-2 w-56 rounded-xl border border-stone bg-surface p-1.5 shadow-sm"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setConfirmClear(false);
              void resetSession();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-ink transition-colors hover:bg-soft focus-visible:outline-2 focus-visible:outline-botanical"
          >
            <RotateCcw className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            New conversation
          </button>

          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={debugOpen}
            onClick={() => {
              if (debugOpen) {
                closeDrawer();
              } else {
                openDrawer('debug');
              }
              setOpen(false);
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-ink transition-colors hover:bg-soft focus-visible:outline-2 focus-visible:outline-botanical"
          >
            <span className="flex items-center gap-2.5">
              <Bug className="h-4 w-4 text-ink-muted" aria-hidden="true" />
              Debug panel
            </span>
            {debugOpen ? (
              <Check className="h-4 w-4 text-botanical" aria-hidden="true" />
            ) : null}
          </button>

          <div className="my-1 border-t border-stone" />

          {confirmClear ? (
            <div className="space-y-1.5 rounded-lg bg-danger-soft p-2">
              <p className="text-xs font-medium text-danger">
                Clear session and local data?
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    setConfirmClear(false);
                    void clearAllData();
                  }}
                  className="flex-1 rounded-md bg-danger px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#991b1b] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger"
                >
                  Clear data
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-md border border-stone bg-surface px-2.5 py-1 text-xs font-medium text-ink hover:bg-soft focus-visible:outline-2 focus-visible:outline-botanical"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              role="menuitem"
              onClick={() => setConfirmClear(true)}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-danger transition-colors hover:bg-danger-soft focus-visible:outline-2 focus-visible:outline-danger"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Clear data
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
});

const AccountControl = memo(function AccountControl({
  onOpenAuth
}: {
  onOpenAuth: () => void;
}) {
  const storageMode = useVoiceCartStore((s) => s.storageMode);
  const user = useVoiceCartStore((s) => s.user);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  if (storageMode !== 'postgres') {
    return null;
  }

  if (!user) {
    return (
      <button
        type="button"
        onClick={onOpenAuth}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-botanical-border bg-botanical-soft px-2.5 text-sm font-semibold text-botanical transition-colors hover:bg-botanical hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical sm:px-3"
      >
        <User className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="hidden sm:inline">Sign in</span>
      </button>
    );
  }

  const initial = (user.name || user.email || '?').trim().charAt(0).toUpperCase();
  const displayName = user.name?.trim().split(/\s+/)[0] || user.email;

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        aria-label={`Account menu for ${user.name || user.email}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex h-9 max-w-[140px] items-center gap-1.5 rounded-lg border border-stone bg-surface px-2 text-sm font-medium text-ink transition-colors hover:bg-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
      >
        <span
          aria-hidden="true"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-botanical text-xs font-bold text-white"
        >
          {initial}
        </span>
        <span className="hidden truncate sm:inline">{displayName}</span>
        <ChevronDown className="hidden h-3.5 w-3.5 shrink-0 text-ink-muted sm:block" aria-hidden="true" />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="Account"
          className="absolute right-0 z-40 mt-2 w-56 rounded-xl border border-stone bg-surface p-1.5 shadow-sm"
        >
          <div className="px-3 py-2">
            <p className="truncate text-sm font-semibold text-ink">{user.name}</p>
            <p className="truncate text-xs text-ink-muted">{user.email}</p>
          </div>
          <div className="my-1 border-t border-stone" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void voiceController.logout();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-ink transition-colors hover:bg-soft focus-visible:outline-2 focus-visible:outline-botanical"
          >
            <LogOut className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
});

export const Header = memo(function Header() {
  const openDrawer = useVoiceCartStore((s) => s.openDrawer);
  const [authOpen, setAuthOpen] = useState(false);

  return (
    <>
      <header className="shrink-0 border-b border-stone bg-surface px-3 py-2.5 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2 md:grid md:grid-cols-[auto_minmax(0,1fr)_auto] md:gap-4">
          <div className="flex shrink-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-botanical text-white">
              <ShoppingBasket className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 leading-tight">
              <h1 className="text-base font-bold tracking-tight text-ink">VoiceCart</h1>
              <p className="hidden text-xs text-ink-muted sm:block">
                Voice Shopping Assistant
              </p>
            </div>
          </div>

          <div className="order-3 flex w-full justify-center md:order-2 md:w-auto md:min-w-0">
            <VoiceStatusPill />
          </div>

          <nav aria-label="Shopper controls" className="order-2 flex shrink-0 items-center gap-1.5 sm:gap-2 md:order-3">
            <button
              type="button"
              aria-label="Orders"
              onClick={() => openDrawer('orders')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone bg-surface px-2.5 text-sm font-medium text-ink transition-colors hover:bg-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical sm:px-3"
            >
              <Package className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              <span className="hidden md:inline">Orders</span>
            </button>

            <button
              type="button"
              aria-label="Preferences"
              onClick={() => openDrawer('preferences')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-stone bg-surface px-2.5 text-sm font-medium text-ink transition-colors hover:bg-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical sm:px-3"
            >
              <SlidersHorizontal className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              <span className="hidden md:inline">Preferences</span>
            </button>

            <AccountControl onOpenAuth={() => setAuthOpen(true)} />

            <SettingsMenu />
          </nav>
        </div>
      </header>

      <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} />
    </>
  );
});
