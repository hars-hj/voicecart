import { memo, useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

export const DrawerShell = memo(function DrawerShell({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 bg-[#1c1917]/30 backdrop-blur-[1px]"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="vc-drawer-in relative z-10 flex h-full w-full max-w-md flex-col border-l border-stone bg-surface shadow-lg"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-stone px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-ink">{title}</h2>
            {subtitle ? (
              <p className="mt-0.5 text-xs text-ink-muted">{subtitle}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-stone bg-surface text-ink-muted transition-colors hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="vc-scroll flex-1 min-h-0 overflow-y-auto px-5 py-4">
          {children}
        </div>

        {footer ? (
          <div className="shrink-0 border-t border-stone bg-alabaster px-5 py-3">
            {footer}
          </div>
        ) : null}
      </section>
    </div>
  );
});
