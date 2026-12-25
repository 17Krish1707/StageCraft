import { Link } from 'react-router-dom';

export function SiteFooter() {
  return (
    <footer className="border-t border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] mt-20 print:hidden">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 grid grid-cols-1 md:grid-cols-3 gap-8">
        <div>
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">Stagecraft</p>
          <p className="mt-2 text-sm text-[var(--sc-ink-secondary)] max-w-xs leading-relaxed">
            An editorial live-performance ticketing platform built around architectural seat maps and deterministic concurrency.
          </p>
        </div>

        <div className="text-sm space-y-2">
          <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
            Programme
          </p>
          <ul className="space-y-1.5 text-[var(--sc-ink-secondary)]">
            <li>
              <Link to="/" className="hover:text-[var(--sc-ink-primary)]">
                All Performances
              </Link>
            </li>
            <li>
              <Link to="/events/tansen-in-blue-midnight-ragas" className="hover:text-[var(--sc-ink-primary)]">
                Featured: Tansen in Blue
              </Link>
            </li>
            <li>
              <Link
                to="/events/tansen-in-blue-midnight-ragas/shows/show_01/seats"
                className="hover:text-[var(--sc-ink-primary)]"
              >
                Interactive Seat Map Prototype
              </Link>
            </li>
          </ul>
        </div>

        <div className="text-sm space-y-2">
          <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
            Milestone 1 Status
          </p>
          <p className="text-[var(--sc-ink-secondary)] leading-relaxed">
            Frontend foundation with typed mock data. Backend holds, PostgreSQL row locking, Redis, and Socket.IO arrive in Milestones 2–4.
          </p>
        </div>
      </div>

      <div className="border-t border-[var(--sc-border-hairline)] py-4 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto flex flex-col sm:flex-row justify-between items-center gap-2 text-xs font-mono text-[var(--sc-ink-muted)]">
        <span>© 2026 Stagecraft</span>
        <span>All prices in Indian Rupees (INR ₹)</span>
      </div>
    </footer>
  );
}
