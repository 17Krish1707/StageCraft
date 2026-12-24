import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowLeft, LogIn } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Button } from '../../components/ui/Button';
import { ApiClientError } from '../../lib/api';
import { useAuth } from './AuthContext';
import { getSafeReturnPath } from './safeReturnPath';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginPage() {
  const { login, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = getSafeReturnPath(location.state);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (isAuthenticated && !submitting) {
    return (
      <PageShell>
        <div className="max-w-md mx-auto px-4 py-20 text-center space-y-5">
          <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
            Session Active
          </p>
          <h1 className="font-editorial text-4xl text-[var(--sc-ink-primary)]">
            You are already signed in
          </h1>
          <Button variant="primary" onClick={() => navigate(returnTo, { replace: true })}>
            Continue to Stagecraft
          </Button>
        </div>
      </PageShell>
    );
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);

    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalizedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (password.length === 0) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      await login({ email: normalizedEmail, password });
      navigate(returnTo, { replace: true });
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Unable to sign in right now. Please try again.');
      }
      setSubmitting(false);
    }
  };

  return (
    <PageShell>
      <div className="max-w-md mx-auto px-4 sm:px-6 py-12 sm:py-16">
        <Link
          to={returnTo}
          className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)] mb-8"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back</span>
        </Link>

        <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-7 sm:p-9 space-y-6">
          <div className="space-y-2 border-b border-[var(--sc-border-hairline)] pb-5">
            <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[var(--sc-accent)]">
              Box Office Account
            </p>
            <h1 className="font-editorial text-4xl tracking-tight text-[var(--sc-ink-primary)]">
              Sign in
            </h1>
            <p className="text-sm text-[var(--sc-ink-secondary)] leading-relaxed">
              Access your holds and bookings. Browsing performances never requires an account.
            </p>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="p-3.5 border border-[var(--sc-accent)]/40 bg-[var(--sc-accent)]/5 text-sm text-[var(--sc-ink-primary)] flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <div className="space-y-1.5">
              <label
                htmlFor="login-email"
                className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
              >
                Email
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={submitting}
                placeholder="you@example.com"
                className="w-full px-3.5 py-2.5 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] text-[var(--sc-ink-primary)] focus:outline-none focus:border-[var(--sc-ink-primary)] disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="login-password"
                className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
              >
                Password
              </label>
              <input
                id="login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                placeholder="Your password"
                className="w-full px-3.5 py-2.5 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] text-[var(--sc-ink-primary)] focus:outline-none focus:border-[var(--sc-ink-primary)] disabled:opacity-60"
              />
            </div>

            <Button
              type="submit"
              variant="accent"
              size="lg"
              disabled={submitting}
              className="w-full"
            >
              <LogIn className="w-4 h-4" />
              <span>{submitting ? 'Signing in…' : 'Sign in'}</span>
            </Button>
          </form>

          <p className="text-sm text-[var(--sc-ink-secondary)] text-center pt-2 border-t border-[var(--sc-border-hairline)]">
            New to Stagecraft?{' '}
            <Link
              to="/register"
              state={{ from: returnTo }}
              className="font-semibold text-[var(--sc-ink-primary)] underline underline-offset-4 hover:text-[var(--sc-accent)]"
            >
              Create a customer account
            </Link>
          </p>
        </div>
      </div>
    </PageShell>
  );
}
