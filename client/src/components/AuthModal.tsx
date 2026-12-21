import { memo, useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { voiceController } from '../services/voiceController';

type AuthTab = 'login' | 'register';

export const AuthModal = memo(function AuthModal({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<AuthTab>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const switchTab = (next: AuthTab) => {
    setTab(next);
    setError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    const trimmedName = name.trim();

    if (tab === 'register' && !trimmedName) {
      setError('Enter your name to create an account.');
      return;
    }
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    if (tab === 'register' && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (tab === 'login' && !password) {
      setError('Enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      const result =
        tab === 'login'
          ? await voiceController.login(trimmedEmail, password)
          : await voiceController.register(trimmedName, trimmedEmail, password);

      if (!result.ok) {
        setError(result.error || 'Could not complete sign in. Check your details and try again.');
        return;
      }

      setName('');
      setEmail('');
      setPassword('');
      setError(null);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        aria-hidden="true"
        onClick={() => {
          if (!submitting) onClose();
        }}
        className="absolute inset-0 bg-[#1c1917]/30 backdrop-blur-[1px]"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        className="relative z-10 w-full max-w-sm rounded-2xl border border-stone bg-surface p-5 shadow-lg"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="auth-modal-title" className="text-base font-semibold text-ink">
              Your account
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Save your budget, preferences, and order history across visits.
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-stone bg-surface text-ink-muted transition-colors hover:bg-soft hover:text-ink disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="Account mode"
          className="mt-4 grid grid-cols-2 rounded-xl border border-stone bg-alabaster p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'login'}
            onClick={() => switchTab('login')}
            className={`rounded-lg py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-botanical ${
              tab === 'login'
                ? 'bg-surface text-ink shadow-sm'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'register'}
            onClick={() => switchTab('register')}
            className={`rounded-lg py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-botanical ${
              tab === 'register'
                ? 'bg-surface text-ink shadow-sm'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3" noValidate>
          {tab === 'register' ? (
            <div className="space-y-1">
              <label htmlFor="auth-name" className="block text-xs font-medium text-ink">
                Name
              </label>
              <input
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ananya Rao"
                className="w-full rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-botanical focus:bg-surface focus:outline-none"
              />
            </div>
          ) : null}

          <div className="space-y-1">
            <label htmlFor="auth-email" className="block text-xs font-medium text-ink">
              Email
            </label>
            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              autoFocus={tab === 'login'}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-botanical focus:bg-surface focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="auth-password" className="block text-xs font-medium text-ink">
              Password
            </label>
            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={tab === 'register' ? 'At least 8 characters' : 'Enter password'}
              className="w-full rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-botanical focus:bg-surface focus:outline-none"
            />
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs font-medium text-danger"
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-botanical px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-botanical-hover disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
          >
            {submitting
              ? tab === 'login'
                ? 'Signing in...'
                : 'Creating account...'
              : tab === 'login'
                ? 'Sign in'
                : 'Create account'}
          </button>
        </form>
      </section>
    </div>
  );
});
