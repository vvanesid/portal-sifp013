import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { sanitizeAvatarUrl, sanitizePlainText } from '../utils/portalUtils';

function extractInitials(label) {
  const clean = sanitizePlainText(label || '', {
    maxLen: 48,
    preserveNewlines: false,
  });
  if (!clean) return 'SI';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase() || 'SI';
}

const SafeAvatar = memo(function SafeAvatar({
  src,
  alt = 'Avatar',
  className = 'w-9 h-9 rounded-full object-cover border border-[var(--border-subtle)]',
  fallback = null,
  allowBlob = true,
}) {
  const safeSrc = useMemo(
    () => sanitizeAvatarUrl(src, { allowBlob }),
    [src, allowBlob]
  );
  const safeAlt = useMemo(
    () =>
      sanitizePlainText(alt || 'Avatar', {
        maxLen: 80,
        preserveNewlines: false,
      }) || 'Avatar',
    [alt]
  );
  const initials = useMemo(() => extractInitials(safeAlt), [safeAlt]);

  const imgRef = useRef(null);
  const [hasError, setHasError] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    setHasError(false);
    const imgEl = imgRef.current;
    if (safeSrc && imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
      setIsLoaded(true);
    } else {
      setIsLoaded(false);
    }
  }, [safeSrc]);

  if (!safeSrc || hasError) {
    if (fallback) return fallback;
    return (
      <span
        role="img"
        aria-label={safeAlt}
        className={`inline-flex items-center justify-center bg-[#0A1326] text-[#7DD3FC] font-extrabold text-xs select-none ${className}`}
      >
        {initials}
      </span>
    );
  }

  return (
    <span
      className={`relative inline-flex items-center justify-center overflow-hidden bg-[#0A1326] text-[#7DD3FC] font-extrabold text-xs select-none ${className}`}
    >
      {!isLoaded && (
        <span aria-hidden="true" className="pointer-events-none select-none opacity-85">
          {initials}
        </span>
      )}
      <img
        ref={imgRef}
        src={safeSrc}
        alt={safeAlt}
        loading="lazy"
        decoding="async"
        draggable={false}
        referrerPolicy="no-referrer"
        onLoad={(e) => {
          if (e.currentTarget.naturalWidth > 0) {
            setIsLoaded(true);
          } else {
            setHasError(true);
          }
        }}
        onError={() => setHasError(true)}
        className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-200 ${
          isLoaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </span>
  );
});

export default SafeAvatar;