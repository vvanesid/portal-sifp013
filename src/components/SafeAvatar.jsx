import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Circle, Square, X } from 'lucide-react';
import { sanitizeAvatarUrl, sanitizePlainText } from '../utils/portalUtils';

const LIGHTBOX_FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  className = 'w-9 h-9 rounded-full border border-[var(--border-solid)]',
  fallback = null,
  allowBlob = true,
  enablePreview = false,
  previewName = '',
  isAnonymous = false,
}) {
  const safeSrc = useMemo(
    () => (isAnonymous ? '' : sanitizeAvatarUrl(src, { allowBlob })),
    [src, allowBlob, isAnonymous]
  );
  const safeAlt = useMemo(
    () =>
      sanitizePlainText(alt || 'Avatar', {
        maxLen: 80,
        preserveNewlines: false,
      }) || 'Avatar',
    [alt]
  );
  const safePreviewName = useMemo(
    () =>
      sanitizePlainText(previewName || safeAlt, {
        maxLen: 100,
        preserveNewlines: false,
      }) || safeAlt,
    [previewName, safeAlt]
  );
  const initials = useMemo(() => extractInitials(safeAlt), [safeAlt]);

  const triggerRef = useRef(null);
  const imgRef = useRef(null);
  const backdropRef = useRef(null);
  const dialogRef = useRef(null);
  const closeBtnRef = useRef(null);
  const pointerDownOnBackdropRef = useRef(false);

  const [hasError, setHasError] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewShape, setPreviewShape] = useState('square'); // 'square' | 'circle'

  useEffect(() => {
    setHasError(false);
    const imgEl = imgRef.current;
    if (safeSrc && imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
      setIsLoaded(true);
    } else {
      setIsLoaded(false);
    }
  }, [safeSrc]);

  // Tutup lightbox otomatis bila sumber foto hilang, error, atau berubah anonim
  useEffect(() => {
    if (!safeSrc || hasError || isAnonymous) {
      setPreviewOpen(false);
    }
  }, [safeSrc, hasError, isAnonymous]);

  const closePreview = useCallback(({ returnFocus = true } = {}) => {
    setPreviewOpen(false);
    if (returnFocus) {
      window.requestAnimationFrame(() => {
        if (triggerRef.current && document.contains(triggerRef.current)) {
          triggerRef.current.focus();
        }
      });
    }
  }, []);

  // Kunci scroll, focus trap Tab/Shift+Tab, & tangani Escape pada fase capture
  useEffect(() => {
    if (!previewOpen || typeof document === 'undefined') return undefined;

    const currentBackdrop = backdropRef.current;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 20);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePreview({ returnFocus: true });
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll(LIGHTBOX_FOCUSABLE_SELECTOR);
        if (focusables.length === 0) return;

        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          e.stopPropagation();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          e.stopPropagation();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown, true);
      const otherActiveModals = Array.from(
        document.querySelectorAll('[data-portal-modal="true"], [data-confirm-modal="true"]')
      ).filter((el) => el !== currentBackdrop);

      if (otherActiveModals.length === 0) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      }
    };
  }, [previewOpen, closePreview]);

  const canOpenPreview = Boolean(enablePreview && safeSrc && !hasError && !isAnonymous && isLoaded);

  const handleOpenPreview = useCallback(
    (e) => {
      if (!canOpenPreview) return;
      e.stopPropagation();
      setPreviewOpen(true);
    },
    [canOpenPreview]
  );

  const handleAvatarKeyDown = useCallback(
    (e) => {
      if (!canOpenPreview) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        setPreviewOpen(true);
      }
    },
    [canOpenPreview]
  );

  if (!safeSrc || hasError) {
    if (fallback) return fallback;
    return (
      <span
        role="img"
        aria-label={safeAlt}
        className={`aspect-square shrink-0 inline-flex items-center justify-center bg-[#0A1326] text-[#7DD3FC] font-extrabold text-xs select-none ${className}`}
      >
        {initials}
      </span>
    );
  }

  const lightboxNode =
    previewOpen &&
    typeof document !== 'undefined' &&
    createPortal(
      <div
        ref={backdropRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Foto profil ${safePreviewName}`}
        data-portal-modal="true"
        data-avatar-lightbox="true"
        onPointerDown={(e) => {
          pointerDownOnBackdropRef.current = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          e.stopPropagation();
          const startedOnBackdrop = pointerDownOnBackdropRef.current;
          pointerDownOnBackdropRef.current = false;
          if (startedOnBackdrop && e.target === e.currentTarget) {
            closePreview({ returnFocus: true });
          }
        }}
        className="fixed inset-0 z-[70] portal-modal-backdrop flex items-center justify-center p-4 animate-fade-in"
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          className="surface-overlay glow-rim-modal w-full max-w-md rounded-2xl overflow-hidden animate-card-enter focus:outline-none"
        >
          {/* Garis Aksen Atas */}
          <div
            aria-hidden="true"
            className="h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
          />

          {/* Header Solid */}
          <div className="px-4 py-3 border-b border-[var(--border-solid)] flex items-center justify-between gap-3">
            <h3 className="text-sm font-extrabold text-[var(--text-primary)] truncate">
              {safePreviewName}
            </h3>

            <div className="flex items-center gap-2 shrink-0">
              <div className="segmented-control p-0.5" role="group" aria-label="Bentuk bingkai foto">
                <button
                  type="button"
                  aria-pressed={previewShape === 'square'}
                  onClick={() => setPreviewShape('square')}
                  title="Bingkai kotak"
                  aria-label="Bingkai kotak"
                  className={`px-2 py-1 rounded-md text-[10.5px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer ${
                    previewShape === 'square'
                      ? 'bg-[var(--accent-royal)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Square className="w-3 h-3" />
                  <span>Kotak</span>
                </button>
                <button
                  type="button"
                  aria-pressed={previewShape === 'circle'}
                  onClick={() => setPreviewShape('circle')}
                  title="Bingkai bulat"
                  aria-label="Bingkai bulat"
                  className={`px-2 py-1 rounded-md text-[10.5px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer ${
                    previewShape === 'circle'
                      ? 'bg-[var(--accent-royal)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Circle className="w-3 h-3" />
                  <span>Bulat</span>
                </button>
              </div>

              <button
                ref={closeBtnRef}
                type="button"
                onClick={() => closePreview({ returnFocus: true })}
                aria-label="Tutup pratinjau foto"
                title="Tutup"
                className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Kontainer Gambar Resolusi Penuh */}
          <div className="p-5 bg-[var(--surface-sub)] flex items-center justify-center">
            <div
              className={`w-full max-w-[340px] aspect-square overflow-hidden bg-[#0F172A] border border-[var(--border-strong)] transition-[border-radius] duration-150 ${
                previewShape === 'circle' ? 'rounded-full' : 'rounded-2xl'
              }`}
            >
              <img
                src={safeSrc}
                alt={safePreviewName}
                decoding="async"
                draggable={false}
                referrerPolicy="no-referrer"
                onError={() => {
                  setHasError(true);
                  closePreview({ returnFocus: false });
                }}
                className="block h-full w-full object-cover object-center"
              />
            </div>
          </div>
        </div>
      </div>,
      document.body
    );

  return (
    <>
      <span
        ref={triggerRef}
        role={canOpenPreview ? 'button' : undefined}
        tabIndex={canOpenPreview ? 0 : undefined}
        onClick={canOpenPreview ? handleOpenPreview : undefined}
        onKeyDown={canOpenPreview ? handleAvatarKeyDown : undefined}
        title={canOpenPreview ? `Lihat foto ${safePreviewName}` : undefined}
        aria-label={canOpenPreview ? `Lihat foto profil ${safePreviewName}` : undefined}
        className={`relative aspect-square shrink-0 inline-flex items-center justify-center overflow-hidden bg-[#0A1326] text-[#7DD3FC] font-extrabold text-xs select-none ${
          canOpenPreview
            ? 'cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]'
            : ''
        } ${className}`}
      >
        {!isLoaded && (
          <span aria-hidden="true" className="pointer-events-none select-none">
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
          className={`absolute inset-0 block h-full w-full object-cover object-center transition-opacity duration-200 ${
            isLoaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </span>
      {lightboxNode}
    </>
  );
});

export default SafeAvatar;