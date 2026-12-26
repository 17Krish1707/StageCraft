import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { BarChart3, Building2, CalendarDays, LayoutDashboard } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';

interface OrganizerLayoutProps {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}

const NAV_ITEMS = [
  { to: '/organizer', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/organizer/events', label: 'Events', icon: CalendarDays, end: false },
  { to: '/organizer/venues', label: 'Venues', icon: Building2, end: false },
  { to: '/organizer/analytics', label: 'Analytics', icon: BarChart3, end: false },
];

export function OrganizerLayout({
  eyebrow = 'Production Console',
  title,
  subtitle,
  actions,
  children,
}: OrganizerLayoutProps) {
  return (
    <PageShell>
      <section className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 sm:pt-10 pb-0 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[var(--sc-accent)]">
                {eyebrow}
              </p>
              <h1 className="font-editorial text-4xl sm:text-5xl leading-[1.06] text-[var(--sc-ink-primary)]">
                {title}
              </h1>
              {subtitle && (
                <p className="text-sm text-[var(--sc-ink-secondary)] max-w-2xl">
                  {subtitle}
                </p>
              )}
            </div>
            {actions && <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>}
          </div>

          <nav
            aria-label="Organizer console navigation"
            className="grid grid-cols-4 sm:flex sm:items-center sm:gap-2 -mb-px"
          >
            {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `inline-flex flex-col sm:flex-row items-center justify-center sm:justify-start gap-1 sm:gap-2 px-1.5 sm:px-3.5 py-2.5 sm:py-3 text-[11px] sm:text-xs font-mono uppercase tracking-[0.06em] sm:tracking-[0.12em] whitespace-nowrap border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sc-accent)] focus-visible:ring-inset ${
                    isActive
                      ? 'border-[var(--sc-accent)] text-[var(--sc-ink-primary)] font-semibold'
                      : 'border-transparent text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]'
                  }`
                }
              >
                <Icon className="w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0" strokeWidth={1.75} />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>
        </div>
      </section>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
        {children}
      </div>
    </PageShell>
  );
}
