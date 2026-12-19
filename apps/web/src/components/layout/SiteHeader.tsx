import { Link, NavLink } from 'react-router-dom';
import { Compass, MapPin } from 'lucide-react';

interface SiteHeaderProps {
  activeCity?: string;
}

export function SiteHeader({ activeCity }: SiteHeaderProps) {
  return (
    <header className="sticky top-0 z-30 bg-[var(--sc-bg-canvas)]/95 backdrop-blur-sm border-b border-[var(--sc-border-hairline)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        <Link
          to="/"
          className="flex items-baseline gap-2.5 group focus-visible:outline-none"
        >
          <span className="font-editorial text-2xl sm:text-[28px] tracking-tight text-[var(--sc-ink-primary)]">
            Stagecraft
          </span>
          <span className="hidden sm:inline-block text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-secondary)] border-l border-[var(--sc-border-hairline)] pl-2.5">
            Live Playbill
          </span>
        </Link>

        <nav aria-label="Primary navigation" className="flex items-center gap-5 sm:gap-7 text-sm">
          <NavLink
            to="/"
            className={({ isActive }) =>
              `inline-flex items-center gap-1.5 transition-colors ${
                isActive
                  ? 'text-[var(--sc-ink-primary)] font-semibold'
                  : 'text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]'
              }`
            }
          >
            <Compass className="w-4 h-4" strokeWidth={1.75} />
            <span>Programme</span>
          </NavLink>

          {activeCity && (
            <span className="hidden md:inline-flex items-center gap-1 text-xs font-mono text-[var(--sc-ink-secondary)] bg-[var(--sc-bg-subtle)] px-2.5 py-1 rounded-[var(--sc-radius-xs)]">
              <MapPin className="w-3.5 h-3.5 text-[var(--sc-accent)]" />
              {activeCity}
            </span>
          )}

          <span className="text-[11px] font-mono uppercase tracking-wider px-2 py-0.5 border border-[var(--sc-border-hairline)] text-[var(--sc-ink-secondary)] rounded-[var(--sc-radius-xs)]">
            INR ₹
          </span>
        </nav>
      </div>
    </header>
  );
}
