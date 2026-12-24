import { Navigate, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from './AuthContext';

/**
 * Guards customer-only booking routes while preserving the user's intended
 * destination in router state so login/register returns them seamlessly.
 */
export function RequireCustomerAuth({ children }: { children: ReactNode }) {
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

  if (!isAuthenticated || user?.role !== 'CUSTOMER') {
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={{ from: returnTo }} />;
  }

  return <>{children}</>;
}
