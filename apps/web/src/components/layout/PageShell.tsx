import type { ReactNode } from 'react';
import { SiteHeader } from './SiteHeader';
import { SiteFooter } from './SiteFooter';

interface PageShellProps {
  activeCity?: string;
  children: ReactNode;
}

export function PageShell({ activeCity, children }: PageShellProps) {
  return (
    <div className="min-h-screen flex flex-col bg-[var(--sc-bg-canvas)] text-[var(--sc-ink-primary)]">
      <SiteHeader activeCity={activeCity} />
      <main className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
