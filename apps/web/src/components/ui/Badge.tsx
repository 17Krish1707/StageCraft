import type { ReactNode } from 'react';

type BadgeTone = 'neutral' | 'accent' | 'subtle' | 'outline';

interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--sc-bg-subtle)] text-[var(--sc-ink-primary)] border border-transparent',
  accent: 'bg-[var(--sc-accent-soft)] text-[var(--sc-accent)] border border-[#f2c4bc]',
  subtle: 'bg-transparent text-[var(--sc-ink-secondary)] border border-[var(--sc-border-hairline)]',
  outline: 'bg-[var(--sc-bg-paper)] text-[var(--sc-ink-primary)] border border-[var(--sc-border-strong)]',
};

export function Badge({ tone = 'neutral', children, className = '' }: BadgeProps) {
  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-[0.08em] rounded-[var(--sc-radius-xs)]',
        TONE_CLASSES[tone],
        className,
      ].join(' ')}
    >
      {children}
    </span>
  );
}
