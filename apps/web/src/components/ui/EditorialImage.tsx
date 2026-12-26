import { useState } from 'react';

interface EditorialImageProps {
  src?: string;
  alt: string;
  category?: string;
  fallbackTone?: string;
  className?: string;
}

/**
 * Displays event artwork when provided, or renders a refined typographic
 * Stagecraft Playbill poster with a subtle architectural drafting grid.
 */
export function EditorialImage({
  src,
  alt,
  category,
  className = '',
}: EditorialImageProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`relative flex flex-col justify-between overflow-hidden select-none p-5 sm:p-8 text-[var(--sc-ink-primary)] ${className}`}
        style={{
          backgroundImage: [
            'linear-gradient(145deg, #fbf8f2 0%, #f1eadc 58%, #e8dfd0 100%)',
            'linear-gradient(to right, rgba(20, 20, 19, 0.045) 1px, transparent 1px)',
            'linear-gradient(to bottom, rgba(20, 20, 19, 0.045) 1px, transparent 1px)',
          ].join(', '),
          backgroundSize: '100% 100%, 32px 32px, 32px 32px',
        }}
      >
        {/* Inner architectural frame */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-3 sm:inset-4 border border-[var(--sc-ink-primary)]/15"
        />

        {/* Subtle corner accent line */}
        <div className="relative z-10 flex items-center justify-between gap-3">
          <span className="text-[10px] font-mono uppercase tracking-[0.2em] text-[var(--sc-accent)]">
            {category || 'Stagecraft Playbill'}
          </span>
          <span className="text-[10px] font-mono uppercase tracking-[0.18em] text-[var(--sc-ink-muted)]">
            Live Edition
          </span>
        </div>

        <div className="relative z-10 my-auto py-4">
          <div className="w-8 h-[2px] bg-[var(--sc-accent)] mb-3.5" aria-hidden="true" />
          <span className="block font-editorial text-2xl sm:text-3xl lg:text-4xl leading-[1.06] tracking-tight text-[var(--sc-ink-primary)] line-clamp-3 max-w-md">
            {alt}
          </span>
        </div>

        <div className="relative z-10 flex items-center justify-between gap-2 pt-3 border-t border-[var(--sc-ink-primary)]/12 text-[10px] font-mono uppercase tracking-[0.18em] text-[var(--sc-ink-secondary)]">
          <span>Stagecraft</span>
          <span>Reserved Seating</span>
        </div>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`object-cover ${className}`}
    />
  );
}
