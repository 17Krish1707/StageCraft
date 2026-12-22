import { useState } from 'react';
import { Ticket } from 'lucide-react';

interface EditorialImageProps {
  src?: string;
  alt: string;
  fallbackTone?: string;
  className?: string;
}

export function EditorialImage({
  src,
  alt,
  fallbackTone = '#25211D',
  className = '',
}: EditorialImageProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        style={{ backgroundColor: fallbackTone }}
        className={`flex flex-col items-center justify-center text-[#FAF8F5]/80 p-6 ${className}`}
      >
        <Ticket className="w-8 h-8 mb-2 opacity-70" strokeWidth={1.5} />
        <span className="font-editorial text-lg text-center max-w-xs">{alt}</span>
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
