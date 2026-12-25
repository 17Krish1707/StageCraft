import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Button } from '../../components/ui/Button';
import { useAuth } from './AuthContext';
import { isOrganizerRole } from '../organizer/organizerUtils';

/**
 * Guards organizer routes so only authenticated ORGANIZER or ADMIN users may enter.
 * Unauthenticated users redirect to /login; authenticated CUSTOMER users see a
 * clear 403-style screen without destroying their customer session.
 */
export function RequireOrganizerAuth({ children }: { children: ReactNode }) {
  const { user, isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <p className="font-mono text-xs uppercase tracking-widest text-[var(--sc-ink-muted)]">
          Checking session…
        </p>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={{ from: returnTo }} />;
  }

  if (!isOrganizerRole(user.role)) {
    return (
      <PageShell>
        <div className="max-w-lg mx-auto px-4 py-20 text-center space-y-5">
          <ShieldAlert className="w-8 h-8 text-[var(--sc-accent)] mx-auto" />
          <div className="space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[var(--sc-accent)]">
              Access Restricted
            </p>
            <h1 className="font-editorial text-4xl text-[var(--sc-ink-primary)]">
              Organizer account required
            </h1>
            <p className="text-sm text-[var(--sc-ink-secondary)] leading-relaxed">
              Your current session ({user.role}) does not have permission to access the
              Stagecraft Production Console.
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-2">
            <Link to="/">
              <Button variant="primary">Return to Programme</Button>
            </Link>
            <Link to="/account/bookings">
              <Button variant="secondary">My Bookings</Button>
            </Link>
          </div>
        </div>
      </PageShell>
    );
  }

  return <>{children}</>;
}
