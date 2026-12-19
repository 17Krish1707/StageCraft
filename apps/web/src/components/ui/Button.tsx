import type { ButtonHTMLAttributes, ReactNode } from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'accent';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--sc-bg-ink)] text-[var(--sc-ink-inverse)] border border-[var(--sc-bg-ink)] hover:bg-[#2a2a28]',
  accent:
    'bg-[var(--sc-accent)] text-white border border-[var(--sc-accent)] hover:bg-[var(--sc-accent-hover)]',
  secondary:
    'bg-[var(--sc-bg-paper)] text-[var(--sc-ink-primary)] border border-[var(--sc-border-hairline)] hover:border-[var(--sc-border-strong)]',
  ghost:
    'bg-transparent text-[var(--sc-ink-secondary)] border border-transparent hover:text-[var(--sc-ink-primary)] hover:bg-[var(--sc-bg-subtle)]',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 text-xs tracking-wide',
  md: 'px-4 py-2.5 text-sm',
  lg: 'px-6 py-3.5 text-sm tracking-wide',
};

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  disabled,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      disabled={disabled}
      className={[
        'inline-flex items-center justify-center gap-2 font-medium rounded-[var(--sc-radius-sm)]',
        'transition-colors duration-150 cursor-pointer',
        'disabled:opacity-45 disabled:cursor-not-allowed',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      ].join(' ')}
      {...props}
    >
      {children}
    </button>
  );
}
