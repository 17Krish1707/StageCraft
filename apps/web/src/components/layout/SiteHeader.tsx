import { useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Compass, LayoutDashboard, LogOut, MapPin, Ticket, User } from 'lucide-react';
import { useAuth } from '../../features/auth/AuthContext';
import { isOrganizerRole } from '../../features/organizer/organizerUtils';

interface SiteHeaderProps {
  activeCity?: string;
}

export function SiteHeader({ activeCity }: SiteHeaderProps) {
  const { user, isAuthenticated, isLoading, logout } = useAuth();
  const location = useLocation();
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
    } finally {
      setLoggingOut(false);
    }
  };

  const authLinkState =
    location.pathname === '/login' || location.pathname === '/register'
      ? location.state
      : { from: `${location.pathname}${location.search}` };

  const focusRing =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sc-accent)] focus-visible:ring-offset-2 rounded-[var(--sc-radius-xs)]';

  return (
    <header className="sticky top-0 z-40 bg-[var(--sc-bg-canvas)] border-b border-[var(--sc-border-hairline)] print:hidden">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        <Link
          to="/"
          className={`flex items-baseline gap-2.5 group ${focusRing}`}
        >
          <span className="font-editorial text-2xl sm:text-[28px] tracking-tight text-[var(--sc-ink-primary)]">
            Stagecraft
          </span>
          <span className="hidden sm:inline-block text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-secondary)] border-l border-[var(--sc-border-hairline)] pl-2.5">
            Live Playbill
          </span>
        </Link>

        <nav aria-label="Primary navigation" className="flex items-center gap-4 sm:gap-6 text-sm">
          <NavLink
            to="/"
            className={({ isActive }) =>
              `hidden sm:inline-flex items-center gap-1.5 transition-colors ${focusRing} ${
                isActive
                  ? 'text-[var(--sc-ink-primary)] font-semibold'
                  : 'text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]'
              }`
            }
          >
            <Compass className="w-4 h-4" strokeWidth={1.75} />
            <span>Programme</span>
          </NavLink>

          {isAuthenticated && user?.role === 'CUSTOMER' && (
            <NavLink
              to="/account/bookings"
              className={({ isActive }) =>
                `hidden sm:inline-flex items-center gap-1.5 transition-colors ${focusRing} ${
                  isActive
                    ? 'text-[var(--sc-ink-primary)] font-semibold'
                    : 'text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]'
                }`
              }
            >
              <Ticket className="w-4 h-4" strokeWidth={1.75} />
              <span>My Bookings</span>
            </NavLink>
          )}

          {isAuthenticated && isOrganizerRole(user?.role) && (
            <NavLink
              to="/organizer"
              className={({ isActive }) =>
                `hidden sm:inline-flex items-center gap-1.5 transition-colors ${focusRing} ${
                  isActive
                    ? 'text-[var(--sc-ink-primary)] font-semibold'
                    : 'text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]'
                }`
              }
            >
              <LayoutDashboard className="w-4 h-4" strokeWidth={1.75} />
              <span>Organizer</span>
            </NavLink>
          )}

          {activeCity && (
            <span className="hidden md:inline-flex items-center gap-1 text-xs font-mono text-[var(--sc-ink-secondary)] bg-[var(--sc-bg-subtle)] px-2.5 py-1 rounded-[var(--sc-radius-xs)]">
              <MapPin className="w-3.5 h-3.5 text-[var(--sc-accent)]" />
              {activeCity}
            </span>
          )}

          <span className="hidden lg:inline-block text-[11px] font-mono uppercase tracking-wider px-2 py-0.5 border border-[var(--sc-border-hairline)] text-[var(--sc-ink-secondary)] rounded-[var(--sc-radius-xs)]">
            INR ₹
          </span>

          {isLoading ? (
            <span className="w-20 h-4 bg-[var(--sc-bg-subtle)] animate-pulse" aria-hidden="true" />
          ) : isAuthenticated && user ? (
            <div className="flex items-center gap-3 pl-2 sm:border-l border-[var(--sc-border-hairline)]">
              <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-mono text-[var(--sc-ink-primary)]">
                <User className="w-3.5 h-3.5 text-[var(--sc-accent)]" />
                <span>{user.name}</span>
              </span>
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className={`inline-flex items-center gap-1 text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] hover:text-[var(--sc-accent)] cursor-pointer disabled:opacity-50 ${focusRing}`}
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{loggingOut ? 'Signing out…' : 'Sign out'}</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3 pl-2 sm:border-l border-[var(--sc-border-hairline)]">
              <Link
                to="/login"
                state={authLinkState}
                className={`text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)] ${focusRing}`}
              >
                Sign in
              </Link>
              <Link
                to="/register"
                state={authLinkState}
                className={`hidden sm:inline-block text-xs font-mono uppercase tracking-wider px-2.5 py-1 border border-[var(--sc-ink-primary)] text-[var(--sc-ink-primary)] hover:bg-[var(--sc-ink-primary)] hover:text-[var(--sc-bg-paper)] transition-colors ${focusRing}`}
              >
                Register
              </Link>
            </div>
          )}
        </nav>
      </div>

      {/* Compact Mobile Navigation Strip */}
      <nav
        aria-label="Mobile navigation"
        className="sm:hidden border-t border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]"
      >
        <div className="px-4 h-10 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-4 min-w-0">
            <NavLink
              to="/"
              className={({ isActive }) =>
                `inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${focusRing} ${
                  isActive
                    ? 'text-[var(--sc-ink-primary)] font-semibold'
                    : 'text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]'
                }`
              }
            >
              <Compass className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Programme</span>
            </NavLink>

            {isAuthenticated && user?.role === 'CUSTOMER' && (
              <NavLink
                to="/account/bookings"
                className={({ isActive }) =>
                  `inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${focusRing} ${
                    isActive
                      ? 'text-[var(--sc-ink-primary)] font-semibold'
                      : 'text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]'
                  }`
                }
              >
                <Ticket className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>My Bookings</span>
              </NavLink>
            )}

            {isAuthenticated && isOrganizerRole(user?.role) && (
              <NavLink
                to="/organizer"
                className={({ isActive }) =>
                  `inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${focusRing} ${
                    isActive
                      ? 'text-[var(--sc-ink-primary)] font-semibold'
                      : 'text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]'
                  }`
                }
              >
                <LayoutDashboard className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>Organizer</span>
              </NavLink>
            )}
          </div>

          {activeCity && (
            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--sc-ink-secondary)] shrink-0">
              <MapPin className="w-3 h-3 text-[var(--sc-accent)]" />
              <span className="truncate max-w-[96px]">{activeCity}</span>
            </span>
          )}
        </div>
      </nav>
    </header>
  );
}
