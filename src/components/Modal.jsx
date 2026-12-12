import { useEffect, useId, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from 'lucide-react';
import { sanitizePlainText } from '../utils/portalUtils';

const SIZE_CLASSES = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  full: 'max-w-6xl',
};

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function getPayloadTheme(type) {
  const normalized = String(type || 'info').toLowerCase();
  if (normalized === 'sukses' || normalized === 'success') {
    return {
      defaultTitle: 'Berhasil',
      borderAccent: 'border-emerald-400',
      iconWrap: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300',
      Icon: CheckCircle2,
    };
  }
  if (normalized === 'error' || normalized === 'danger') {
    return {
      defaultTitle: 'Gagal',
      borderAccent: 'border-rose-500',
      iconWrap: 'bg-rose-500/15 border-rose-400/40 text-rose-300',
      Icon: AlertCircle,
    };
  }
  if (normalized === 'warning' || normalized === 'peringatan') {
    return {
      defaultTitle: 'Perhatian',
      borderAccent: 'border-amber-400',
      iconWrap: 'bg-amber-500/15 border-amber-400/40 text-amber-300',
      Icon: AlertTriangle,
    };
  }
  return {
    defaultTitle: 'Informasi',
    borderAccent: 'border-[#38BDF8]',
    iconWrap: 'bg-[#38BDF8]/15 border-[#38BDF8]/40 text-[#7DD3FC]',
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
  footer = null,
  closeOnBackdrop = true,
  closeOnEsc = true,
  hideCloseButton = false,
  bodyClassName = '',
  children,
}) {
  const titleId = useId();
  const descId = useId();
  const backdropRef = useRef(null);
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);
  const pointerDownOnBackdropRef = useRef(false);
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
      // Abaikan jika ada ConfirmModal aktif di atas modal ini
      if (document.querySelector('[data-confirm-modal="true"]')) return;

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

  const headerBorderClass = payloadTheme?.borderAccent || 'border-[#38BDF8]';
  const iconWrapClass =
    payloadTheme?.iconWrap || 'bg-[#38BDF8]/15 border-[#38BDF8]/40 text-[#7DD3FC]';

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
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:opacity-95 text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold transition active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] cursor-pointer"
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
    if (document.querySelector('[data-confirm-modal="true"]')) return;
    onCloseRef.current?.();
  };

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
      className="fixed inset-0 z-[10000] flex items-center justify-center p-3 sm:p-4 bg-[#060A14]/80 backdrop-blur-xs animate-fade-in"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={`surface-sheen w-full ${maxWidthClass} max-h-[90vh] max-h-[92dvh] flex flex-col rounded-2xl bg-white border border-[#D3E1F0] shadow-2xl overflow-hidden animate-card-enter focus:outline-none`}
      >
        {/* Header Obsidian & Cyber Blue */}
        {(safeTitle || !resolvedHideCloseButton) && (
          <div
            className={`bg-gradient-to-r from-[#0A1326] to-[#111E38] hero-pattern px-4 sm:px-5 py-3.5 border-b-2 ${headerBorderClass} flex items-center justify-between gap-3 shrink-0`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {resolvedIcon && (
                <div className={`p-2 rounded-xl border shrink-0 ${iconWrapClass}`}>
                  {resolvedIcon}
                </div>
              )}

              <div className="min-w-0">
                {safeBadge && (
                  <span className="inline-block mb-0.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-[#38BDF8]/20 text-[#7DD3FC] border border-[#38BDF8]/40">
                    {safeBadge}
                  </span>
                )}
                {safeTitle && (
                  <h3
                    id={titleId}
                    className="text-sm sm:text-base font-extrabold text-white truncate leading-snug"
                  >
                    {safeTitle}
                  </h3>
                )}
                {safeSubtitle && (
                  <p id={descId} className="text-[11px] text-[#94A3B8] truncate mt-0.5">
                    {safeSubtitle}
                  </p>
                )}
              </div>
            </div>

            {!resolvedHideCloseButton && (
              <button
                type="button"
                onClick={() => onCloseRef.current?.()}
                title="Tutup (Esc)"
                aria-label="Tutup dialog"
                className="p-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] transition cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}

        {/* Body */}
        <div
          className={`flex-1 overflow-y-auto overscroll-contain bg-[#F3F7FC] p-4 sm:p-5 ${resolvedBodyClassName}`}
        >
          {children !== undefined && children !== null ? (
            children
          ) : payloadObj?.content !== undefined && payloadObj?.content !== null ? (
            payloadObj.content
          ) : safePayloadMessage ? (
            <p
              id={safeSubtitle ? undefined : descId}
              className="text-xs sm:text-sm font-semibold text-[#0B1324] leading-relaxed whitespace-pre-line break-words"
            >
              {safePayloadMessage}
            </p>
          ) : null}
        </div>

        {/* Footer */}
        {resolvedFooter && (
          <div className="px-4 sm:px-5 py-3 bg-white border-t border-[#D3E1F0] flex items-center justify-end gap-2 shrink-0">
            {resolvedFooter}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}