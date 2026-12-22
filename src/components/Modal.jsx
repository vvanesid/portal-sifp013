import { useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from 'lucide-react';
import { sanitizePlainText } from '../utils/portalUtils';

const HAPTIC_PREF_KEY = 'sifp013_haptic_enabled';
const SWIPE_DISMISS_THRESHOLD_PX = 84;

const SIZE_CLASSES = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  full: 'max-w-6xl',
};

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function triggerSafeHaptic(duration = 10) {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (typeof navigator.vibrate !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  try {
    const saved = window.localStorage.getItem(HAPTIC_PREF_KEY);
    if (saved === 'false') return;
    navigator.vibrate(duration);
  } catch {
    // Abaikan jika browser membatasi akses vibrate/storage
  }
}

function getPayloadTheme(type) {
  const normalized = String(type || 'info').toLowerCase();
  if (normalized === 'sukses' || normalized === 'success') {
    return {
      defaultTitle: 'Berhasil',
      accentLine: 'from-[#059669] via-[#10B981] to-[#34D399]',
      iconWrap: 'badge-success',
      btnClass: 'btn-success',
      Icon: CheckCircle2,
    };
  }
  if (normalized === 'error' || normalized === 'danger') {
    return {
      defaultTitle: 'Gagal',
      accentLine: 'from-[#E11D48] via-[#F43F5E] to-[#FB7185]',
      iconWrap: 'badge-danger',
      btnClass: 'btn-danger',
      Icon: AlertCircle,
    };
  }
  if (normalized === 'warning' || normalized === 'peringatan') {
    return {
      defaultTitle: 'Perhatian',
      accentLine: 'from-[#D97706] via-[#F59E0B] to-[#FBBF24]',
      iconWrap: 'badge-warning',
      btnClass: 'btn-warning',
      Icon: AlertTriangle,
    };
  }
  return {
    defaultTitle: 'Info',
    accentLine: 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]',
    iconWrap: 'badge-info',
    btnClass: 'btn-primary tactile-btn',
    Icon: Info,
  };
}

export default function Modal({
  modal = null,
  isOpen,
  onClose,
  title = '',
  subtitle = '',
  badge = '',
  icon = null,
  size = 'md',
  zIndexClass = 'z-50',
  footer = null,
  closeOnBackdrop = true,
  closeOnEsc = true,
  hideCloseButton = false,
  mobileSheet = false,
  bodyClassName = '',
  children,
}) {
  const titleId = useId();
  const descId = useId();
  const backdropRef = useRef(null);
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);
  const pointerDownOnBackdropRef = useRef(false);
  const swipeStateRef = useRef({ active: false, startY: 0, startX: 0, deltaY: 0 });
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Normalisasi payload global (dipanggil via <Modal modal={infoModal} onClose={closeModal} /> di App.jsx)
  const payloadObj = useMemo(() => {
    if (!modal) return null;
    if (typeof modal === 'string') {
      return { message: modal, type: 'info' };
    }
    if (typeof modal === 'object' && !Array.isArray(modal)) {
      return modal;
    }
    return null;
  }, [modal]);

  const resolvedIsOpen = useMemo(() => {
    if (typeof isOpen === 'boolean') return isOpen;
    if (payloadObj) return payloadObj.isOpen !== false;
    return false;
  }, [isOpen, payloadObj]);

  const payloadTheme = useMemo(
    () => (payloadObj ? getPayloadTheme(payloadObj.type) : null),
    [payloadObj]
  );

  const resolvedTitle = title || payloadObj?.title || payloadTheme?.defaultTitle || '';
  const resolvedSubtitle = subtitle || payloadObj?.subtitle || '';
  const resolvedBadge = badge || payloadObj?.badge || '';
  const resolvedSize = payloadObj?.size || size || 'md';
  const resolvedZIndexClass = payloadObj?.zIndexClass || zIndexClass || 'z-50';
  const resolvedCloseOnBackdrop =
    payloadObj?.closeOnBackdrop !== undefined
      ? Boolean(payloadObj.closeOnBackdrop)
      : closeOnBackdrop;
  const resolvedCloseOnEsc =
    payloadObj?.closeOnEsc !== undefined ? Boolean(payloadObj.closeOnEsc) : closeOnEsc;
  const resolvedHideCloseButton =
    payloadObj?.hideCloseButton !== undefined
      ? Boolean(payloadObj.hideCloseButton)
      : hideCloseButton;
  const resolvedMobileSheet =
    payloadObj?.mobileSheet !== undefined
      ? Boolean(payloadObj.mobileSheet)
      : Boolean(mobileSheet);
  const resolvedBodyClassName = bodyClassName || payloadObj?.bodyClassName || '';
  const rawPayloadMessage = payloadObj?.message;
  const rawPayloadCloseText = payloadObj?.closeText;

  const safeTitle = useMemo(
    () => sanitizePlainText(resolvedTitle, { maxLen: 110, preserveNewlines: false }),
    [resolvedTitle]
  );
  const safeSubtitle = useMemo(
    () =>
      resolvedSubtitle
        ? sanitizePlainText(resolvedSubtitle, { maxLen: 160, preserveNewlines: false })
        : '',
    [resolvedSubtitle]
  );
  const safeBadge = useMemo(
    () =>
      resolvedBadge
        ? sanitizePlainText(resolvedBadge, { maxLen: 36, preserveNewlines: false })
        : '',
    [resolvedBadge]
  );
  const safePayloadMessage = useMemo(
    () =>
      rawPayloadMessage
        ? sanitizePlainText(rawPayloadMessage, { maxLen: 2000, preserveNewlines: true })
        : '',
    [rawPayloadMessage]
  );
  const safeCloseText = useMemo(
    () =>
      rawPayloadCloseText
        ? sanitizePlainText(rawPayloadCloseText, { maxLen: 32, preserveNewlines: false }) ||
          'Tutup'
        : 'Tutup',
    [rawPayloadCloseText]
  );

  const maxWidthClass = SIZE_CLASSES[resolvedSize] || SIZE_CLASSES.md;

  // Gestur swipe-down halus untuk menutup Bottom Sheet mobile (tanpa useState di touchmove)
  const handleSheetTouchStart = useCallback(
    (e) => {
      if (!resolvedMobileSheet || !resolvedCloseOnBackdrop) return;
      if (typeof window !== 'undefined' && window.innerWidth >= 768) return;
      if (e.touches.length !== 1) return;
      swipeStateRef.current = {
        active: true,
        startY: e.touches[0].clientY,
        startX: e.touches[0].clientX,
        deltaY: 0,
      };
      if (dialogRef.current) {
        dialogRef.current.style.transition = 'none';
      }
    },
    [resolvedMobileSheet, resolvedCloseOnBackdrop]
  );

  const handleSheetTouchMove = useCallback((e) => {
    const st = swipeStateRef.current;
    if (!st.active || e.touches.length !== 1) return;

    const dy = e.touches[0].clientY - st.startY;
    const dx = Math.abs(e.touches[0].clientX - st.startX);

    if (dy <= 0 || dx > dy * 1.2) {
      st.deltaY = 0;
      if (dialogRef.current) {
        dialogRef.current.style.transform = 'translate3d(0, 0, 0)';
      }
      return;
    }

    st.deltaY = dy;
    if (dialogRef.current) {
      dialogRef.current.style.transform = `translate3d(0, ${Math.min(240, dy)}px, 0)`;
    }
  }, []);

  const handleSheetTouchEnd = useCallback(() => {
    const st = swipeStateRef.current;
    if (!st.active) return;
    const finalDy = st.deltaY;
    st.active = false;
    st.deltaY = 0;

    if (dialogRef.current) {
      dialogRef.current.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      dialogRef.current.style.transform = 'translate3d(0, 0, 0)';
    }

    if (finalDy >= SWIPE_DISMISS_THRESHOLD_PX) {
      triggerSafeHaptic(10);
      onCloseRef.current?.();
    }
  }, []);

  useEffect(() => {
    if (!resolvedIsOpen || typeof document === 'undefined') return undefined;

    const currentBackdrop = backdropRef.current;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      if (!dialogRef.current) return;
      const autoFocused = dialogRef.current.querySelector('[data-autofocus="true"]');
      if (autoFocused instanceof HTMLElement) {
        autoFocused.focus();
        return;
      }
      const firstFocusable = dialogRef.current.querySelector(FOCUSABLE_SELECTOR);
      if (firstFocusable instanceof HTMLElement) {
        firstFocusable.focus();
      } else {
        dialogRef.current.focus();
      }
    }, 30);

    const handleKeyDown = (e) => {
      // Abaikan jika ada ConfirmModal atau Avatar Lightbox aktif di atas modal ini
      if (
        document.querySelector('[data-confirm-modal="true"], [data-avatar-lightbox="true"]')
      ) {
        return;
      }

      // Pastikan hanya modal teratas yang merespons keyboard
      const portalModals = document.querySelectorAll('[data-portal-modal="true"]');
      const topModal = portalModals[portalModals.length - 1];
      if (currentBackdrop && topModal && topModal !== currentBackdrop) return;

      if (e.key === 'Escape' && resolvedCloseOnEsc) {
        e.preventDefault();
        onCloseRef.current?.();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll(FOCUSABLE_SELECTOR);
        if (focusables.length === 0) return;

        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);

      // Kembalikan scroll secara deterministik hanya jika tidak ada modal lain yang masih aktif
      const otherActiveModals = Array.from(
        document.querySelectorAll('[data-portal-modal="true"], [data-confirm-modal="true"]')
      ).filter((el) => el !== currentBackdrop);

      if (otherActiveModals.length === 0) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      }

      if (
        previousFocusRef.current &&
        document.contains(previousFocusRef.current) &&
        typeof previousFocusRef.current.focus === 'function'
      ) {
        previousFocusRef.current.focus();
      }
    };
  }, [resolvedIsOpen, resolvedCloseOnEsc]);

  if (!resolvedIsOpen || typeof document === 'undefined') return null;

  const PayloadIcon = payloadTheme?.Icon || null;
  const resolvedIcon =
    icon ||
    payloadObj?.icon ||
    (PayloadIcon ? <PayloadIcon className="w-4 h-4" /> : null);

  const accentLineClass =
    payloadTheme?.accentLine || 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]';
  const iconWrapClass = payloadTheme?.iconWrap || 'badge-info';
  const defaultBtnClass = payloadTheme?.btnClass || 'btn-primary tactile-btn';

  const resolvedFooter =
    footer !== null && footer !== undefined
      ? footer
      : payloadObj?.footer !== undefined
      ? payloadObj.footer
      : payloadObj
      ? (
          <button
            type="button"
            onClick={() => onCloseRef.current?.()}
            className={`${defaultBtnClass} min-h-[42px] px-4 py-2 text-xs`}
          >
            {safeCloseText}
          </button>
        )
      : null;

  const handleBackdropPointerDown = (e) => {
    pointerDownOnBackdropRef.current = e.target === e.currentTarget;
  };

  const handleBackdropClick = (e) => {
    const startedOnBackdrop = pointerDownOnBackdropRef.current;
    pointerDownOnBackdropRef.current = false;
    if (!resolvedCloseOnBackdrop || !startedOnBackdrop || e.target !== e.currentTarget) return;
    if (document.querySelector('[data-confirm-modal="true"], [data-avatar-lightbox="true"]')) {
      return;
    }
    onCloseRef.current?.();
  };

  const backdropLayoutClass = resolvedMobileSheet
    ? 'items-end md:items-center p-0 md:p-5'
    : 'items-center p-3.5 sm:p-5';

  const dialogShapeClass = resolvedMobileSheet
    ? 'rounded-t-3xl md:rounded-2xl max-h-[88dvh] md:max-h-[90vh] pb-safe md:pb-0 animate-sheet-up md:animate-card-enter border-b-0 md:border-b'
    : 'rounded-2xl max-h-[90vh] max-h-[92dvh] animate-card-enter';

  return createPortal(
    <div
      ref={backdropRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={safeTitle ? titleId : undefined}
      aria-describedby={safeSubtitle || safePayloadMessage ? descId : undefined}
      data-portal-modal="true"
      onPointerDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
      className={`fixed inset-0 ${resolvedZIndexClass} flex justify-center portal-modal-backdrop animate-fade-in ${backdropLayoutClass}`}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={`surface-overlay relative w-full ${maxWidthClass} flex flex-col overflow-hidden overscroll-contain focus:outline-none ${dialogShapeClass}`}
      >
        {/* Garis Aksen Semantik */}
        <div
          aria-hidden="true"
          className={`h-[2.5px] w-full bg-gradient-to-r ${accentLineClass} shrink-0`}
        />

        {/* Area Swipe-Down Grabber & Header (Mobile Bottom Sheet) */}
        <div
          onTouchStart={handleSheetTouchStart}
          onTouchMove={handleSheetTouchMove}
          onTouchEnd={handleSheetTouchEnd}
          onTouchCancel={handleSheetTouchEnd}
          className="shrink-0"
        >
          {resolvedMobileSheet && (
            <div aria-hidden="true" className="md:hidden pt-2.5 pb-0.5 flex justify-center">
              <span className="w-10 h-1 rounded-full bg-[var(--border-strong)]" />
            </div>
          )}

          {(safeTitle || !resolvedHideCloseButton) && (
            <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[var(--border-solid)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {resolvedIcon && (
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${iconWrapClass}`}
                  >
                    {resolvedIcon}
                  </div>
                )}

                <div className="min-w-0">
                  {safeBadge && (
                    <span className="inline-block mb-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider badge-indigo">
                      {safeBadge}
                    </span>
                  )}
                  {safeTitle && (
                    <h3
                      id={titleId}
                      className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] truncate leading-snug"
                    >
                      {safeTitle}
                    </h3>
                  )}
                  {safeSubtitle && (
                    <p
                      id={descId}
                      className="text-xs text-[var(--text-muted)] truncate mt-0.5"
                    >
                      {safeSubtitle}
                    </p>
                  )}
                </div>
              </div>

              {!resolvedHideCloseButton && (
                <button
                  type="button"
                  onClick={() => onCloseRef.current?.()}
                  title="Tutup"
                  aria-label="Tutup dialog"
                  className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Body */}
        <div
          className={`flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5 py-4 sm:py-5 text-[var(--text-primary)] ${resolvedBodyClassName}`}
        >
          {children !== undefined && children !== null ? (
            children
          ) : payloadObj?.content !== undefined && payloadObj?.content !== null ? (
            payloadObj.content
          ) : safePayloadMessage ? (
            <p
              id={safeSubtitle ? undefined : descId}
              className="text-xs sm:text-sm font-medium text-[var(--text-secondary)] leading-relaxed whitespace-pre-line break-words"
            >
              {safePayloadMessage}
            </p>
          ) : null}
        </div>

        {/* Footer Solid */}
        {resolvedFooter && (
          <div className="px-4 sm:px-5 py-3.5 border-t border-[var(--border-solid)] bg-[var(--surface-sub)] flex items-center justify-end gap-2 shrink-0">
            {resolvedFooter}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}