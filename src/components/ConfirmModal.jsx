import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { sanitizePlainText } from '../utils/portalUtils';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

const VALID_MANAGER_ROLES = new Set([
  'admin',
  'superadmin',
  'sekretaris',
  'bendahara',
  'panitia',
  'pengurus_kelas',
  'panitia_event',
]);

function hasValidManagerRole(userRoles) {
  if (!Array.isArray(userRoles) || userRoles.length === 0) return false;
  return userRoles.some((entry) => {
    const rawRole = typeof entry === 'string' ? entry : entry?.role;
    const normalized = String(rawRole || '').trim().toLowerCase();
    return VALID_MANAGER_ROLES.has(normalized);
  });
}

function inferActionMeta(message = '', explicitVariant, explicitConfirmText) {
  const lower = String(message || '').toLowerCase();

  let variant = explicitVariant;
  if (!variant) {
    if (/(hapus|cabut|delete|unlink|permanen|tolak|blokir|keluarkan)/.test(lower)) {
      variant = 'danger';
    } else if (/(reset|keluar|logout|batal|ubah|ganti|arsip|tarik)/.test(lower)) {
      variant = 'warning';
    } else {
      variant = 'default';
    }
  }

  let confirmText = explicitConfirmText
    ? sanitizePlainText(explicitConfirmText, { maxLen: 40 })
    : '';
  if (!confirmText) {
    if (lower.includes('cabut')) confirmText = 'Cabut Akses';
    else if (lower.includes('unlink')) confirmText = 'Putuskan Akun';
    else if (lower.includes('reset')) confirmText = 'Reset';
    else if (lower.includes('hapus') || lower.includes('delete')) confirmText = 'Hapus';
    else if (lower.includes('keluar') || lower.includes('logout')) confirmText = 'Keluar';
    else confirmText = 'Lanjutkan';
  }

  return { variant, confirmText };
}

export default function ConfirmModal({
  isOpen,
  message,
  onConfirm,
  onClose,
  isAdmin = false,
  userRoles = [],
  options = {},
}) {
  const titleId = useId();
  const descId = useId();
  const keywordInputId = useId();

  const [submitting, setSubmitting] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [keywordInput, setKeywordInput] = useState('');
  const [actionError, setActionError] = useState('');

  const dialogRef = useRef(null);
  const confirmBtnRef = useRef(null);
  const ackCheckboxRef = useRef(null);
  const keywordInputRef = useRef(null);
  const previousFocusRef = useRef(null);
  const mouseDownOnBackdropRef = useRef(false);
  const submittingRef = useRef(false);
  const isMountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const hasManagerRole = useMemo(
    () => Boolean(isAdmin || hasValidManagerRole(userRoles)),
    [isAdmin, userRoles]
  );

  const safeMessage = useMemo(
    () => sanitizePlainText(message || '', { maxLen: 400, multiline: true }),
    [message]
  );

  const safeTargetLabel = useMemo(
    () =>
      options.targetLabel
        ? sanitizePlainText(options.targetLabel, { maxLen: 140 })
        : '',
    [options.targetLabel]
  );

  const safeCancelText = useMemo(
    () =>
      options.cancelText
        ? sanitizePlainText(options.cancelText, { maxLen: 32 }) || 'Batal'
        : 'Batal',
    [options.cancelText]
  );

  const { variant, confirmText } = useMemo(
    () => inferActionMeta(safeMessage, options.variant, options.confirmText),
    [safeMessage, options.variant, options.confirmText]
  );

  const requireKeyword = useMemo(() => {
    if (!options.confirmKeyword) return '';
    return sanitizePlainText(options.confirmKeyword, { maxLen: 40 }).toUpperCase();
  }, [options.confirmKeyword]);

  const requireAck =
    options.requireAck !== undefined
      ? Boolean(options.requireAck)
      : (hasManagerRole || Boolean(options.confirmKeyword)) &&
        variant === 'danger' &&
        !requireKeyword;

  const isActionUnlocked = useMemo(() => {
    if (requireKeyword) {
      return keywordInput.trim().toUpperCase() === requireKeyword;
    }
    if (requireAck) {
      return acknowledged;
    }
    return true;
  }, [requireKeyword, keywordInput, requireAck, acknowledged]);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;

    submittingRef.current = false;
    setSubmitting(false);
    setAcknowledged(false);
    setKeywordInput('');
    setActionError('');

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const timer = window.setTimeout(() => {
      if (requireKeyword) {
        keywordInputRef.current?.focus();
      } else if (requireAck) {
        ackCheckboxRef.current?.focus();
      } else {
        confirmBtnRef.current?.focus();
      }
    }, 35);

    return () => {
      window.clearTimeout(timer);
      if (
        previousFocusRef.current &&
        document.contains(previousFocusRef.current) &&
        typeof previousFocusRef.current.focus === 'function'
      ) {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, safeMessage, requireKeyword, requireAck]);

  // Lock scroll & tangkap Escape di fase capture agar tidak bocor ke modal di bawahnya
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!submittingRef.current) {
          onCloseRef.current?.();
        }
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

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      const hasUnderlyingModal = Boolean(
        document.querySelector('[data-portal-modal="true"]')
      );
      if (!hasUnderlyingModal) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      }
    };
  }, [isOpen]);

  const theme = useMemo(() => {
    const customTitle = options.title
      ? sanitizePlainText(options.title, { maxLen: 80 })
      : '';

    if (variant === 'danger') {
      return {
        title:
          customTitle ||
          (hasManagerRole ? 'Konfirmasi Aksi Kritis' : 'Konfirmasi Hapus'),
        headerCls:
          'bg-gradient-to-r from-[#0A1326] to-[#111E38] hero-pattern border-b-2 border-rose-500 text-white',
        iconWrapCls: 'bg-rose-500/15 border-rose-400/40 text-rose-300',
        icon: <AlertTriangle className="w-5 h-5" />,
        confirmBtnCls:
          'bg-rose-600 hover:bg-rose-700 text-white border border-rose-500 shadow-sm',
        impactBoxCls: 'bg-rose-50 border-rose-200 text-rose-900',
      };
    }

    if (variant === 'warning') {
      return {
        title: customTitle || 'Konfirmasi Perubahan',
        headerCls:
          'bg-gradient-to-r from-[#0A1326] to-[#111E38] hero-pattern border-b-2 border-amber-400 text-white',
        iconWrapCls: 'bg-amber-500/15 border-amber-400/40 text-amber-300',
        icon: <HelpCircle className="w-5 h-5" />,
        confirmBtnCls:
          'bg-amber-500 hover:bg-amber-600 text-[#060A14] border border-amber-300/60 shadow-sm',
        impactBoxCls: 'bg-amber-50 border-amber-200 text-amber-900',
      };
    }

    return {
      title: customTitle || 'Konfirmasi Aksi',
      headerCls:
        'bg-gradient-to-r from-[#0A1326] to-[#111E38] hero-pattern border-b-2 border-[#38BDF8] text-white',
      iconWrapCls: 'bg-[#38BDF8]/15 border-[#38BDF8]/40 text-[#7DD3FC]',
      icon: <CheckCircle2 className="w-5 h-5" />,
      confirmBtnCls:
        'bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:opacity-95 text-[#7DD3FC] border border-[#38BDF8]/45 shadow-sm',
      impactBoxCls: 'bg-[#F0F9FF] border-[#BAE6FD] text-[#0369A1]',
    };
  }, [variant, options.title, hasManagerRole]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleConfirmClick = async () => {
    if (submittingRef.current || submitting || !isActionUnlocked) return;
    submittingRef.current = true;
    setSubmitting(true);
    setActionError('');

    try {
      if (typeof onConfirm === 'function') {
        await onConfirm();
      }
      onCloseRef.current?.();
    } catch {
      if (isMountedRef.current) {
        setActionError('Aksi gagal dijalankan. Coba lagi.');
      }
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleBackdropMouseDown = (e) => {
    mouseDownOnBackdropRef.current = e.target === e.currentTarget;
  };

  const handleBackdropClick = (e) => {
    const startedOnBackdrop = mouseDownOnBackdropRef.current;
    mouseDownOnBackdropRef.current = false;
    if (!startedOnBackdrop || e.target !== e.currentTarget || submittingRef.current) return;
    onCloseRef.current?.();
  };

  const roleBadge = isAdmin
    ? {
        label: 'ADMIN OVERRIDE',
        cls: 'bg-rose-600 text-white border-rose-400/50',
        icon: <ShieldAlert className="w-3 h-3" />,
      }
    : hasManagerRole
    ? {
        label: 'AKSES PENGURUS',
        cls: 'bg-[#0EA5E9]/20 text-[#7DD3FC] border-[#38BDF8]/45',
        icon: <ShieldCheck className="w-3 h-3 text-[#38BDF8]" />,
      }
    : {
        label: 'KONFIRMASI AKUN',
        cls: 'bg-white/10 text-[#E2E8F0] border-white/20',
        icon: <UserCheck className="w-3 h-3 text-[#7DD3FC]" />,
      };

  const defaultImpactText = hasManagerRole
    ? 'Perubahan langsung berlaku untuk seluruh kelas.'
    : null;

  const resolvedImpactNote =
    options.impactNote !== undefined
      ? options.impactNote
        ? sanitizePlainText(options.impactNote, { maxLen: 220, multiline: true })
        : null
      : defaultImpactText;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      data-confirm-modal="true"
      className="fixed inset-0 z-[10050] flex items-center justify-center p-4 bg-[#060A14]/80 backdrop-blur-xs animate-fade-in"
      onMouseDown={handleBackdropMouseDown}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="surface-sheen w-full max-w-md rounded-2xl bg-white border border-[#D3E1F0] shadow-2xl overflow-hidden animate-card-enter focus:outline-none"
      >
        {/* Header Modal */}
        <div className={`px-5 py-4 flex items-start justify-between gap-3 ${theme.headerCls}`}>
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`p-2.5 rounded-xl border shrink-0 mt-0.5 ${theme.iconWrapCls}`}
            >
              {theme.icon}
            </div>
            <div className="min-w-0 space-y-1">
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold tracking-wide border ${roleBadge.cls}`}
              >
                {roleBadge.icon}
                <span>{roleBadge.label}</span>
              </span>
              <h3
                id={titleId}
                className="text-sm sm:text-base font-extrabold text-white leading-snug"
              >
                {theme.title}
              </h3>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={() => onCloseRef.current?.()}
            title="Tutup (Esc)"
            aria-label="Tutup dialog"
            className="p-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] transition disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body Modal */}
        <div className="p-5 bg-[#F3F7FC] space-y-4">
          <p
            id={descId}
            className="text-xs sm:text-sm font-semibold text-[#0B1324] leading-relaxed whitespace-pre-line"
          >
            {safeMessage}
          </p>

          {safeTargetLabel && (
            <div className="px-3.5 py-2.5 rounded-xl bg-white border border-[#D3E1F0] text-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B] block">
                Target
              </span>
              <span className="font-extrabold text-[#0B1324] break-words">
                {safeTargetLabel}
              </span>
            </div>
          )}

          {resolvedImpactNote && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-[11px] font-semibold leading-relaxed ${theme.impactBoxCls}`}
            >
              {resolvedImpactNote}
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="px-3.5 py-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold"
            >
              {actionError}
            </div>
          )}

          {requireKeyword && (
            <div className="p-3.5 rounded-xl bg-white border border-rose-200 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={keywordInputId}
                  className="block text-[11px] font-bold text-[#0B1324]"
                >
                  Ketik{' '}
                  <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-black">
                    {requireKeyword}
                  </span>{' '}
                  untuk lanjut:
                </label>
                <span className="text-[10px] font-semibold text-[#64748B] hidden sm:inline">
                  Enter konfirmasi
                </span>
              </div>
              <input
                ref={keywordInputRef}
                id={keywordInputId}
                type="text"
                maxLength={40}
                autoComplete="off"
                spellCheck={false}
                value={keywordInput}
                onChange={(e) => {
                  setActionError('');
                  setKeywordInput(sanitizePlainText(e.target.value, { maxLen: 40 }));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isActionUnlocked && !submitting) {
                    e.preventDefault();
                    handleConfirmClick();
                  }
                }}
                disabled={submitting}
                placeholder={requireKeyword}
                className="w-full px-3 py-2 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-xs font-extrabold uppercase tracking-wider text-[#0B1324] focus:bg-white focus:outline-none focus:ring-2 focus:ring-rose-400/50 focus:border-rose-500"
              />
            </div>
          )}

          {requireAck && !requireKeyword && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-white border border-[#D3E1F0] hover:border-[#38BDF8] transition cursor-pointer select-none">
              <input
                ref={ackCheckboxRef}
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => {
                  setActionError('');
                  setAcknowledged(e.target.checked);
                }}
                disabled={submitting}
                className="mt-0.5 w-4 h-4 rounded accent-[#0284C7] focus:ring-2 focus:ring-[#38BDF8] cursor-pointer"
              />
              <span className="text-[11px] font-bold text-[#334155] leading-snug">
                Saya paham aksi ini bersifat permanen.
              </span>
            </label>
          )}
        </div>

        {/* Footer Tombol */}
        <div className="px-5 py-3.5 bg-white border-t border-[#D3E1F0] flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={submitting}
            onClick={() => onCloseRef.current?.()}
            className="px-4 py-2 rounded-xl bg-[#E8F0F8] hover:bg-[#D3E1F0] text-[#0B1324] border border-[#B8CCE0] text-xs font-bold inline-flex items-center gap-1.5 transition active:scale-[0.98] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] cursor-pointer"
          >
            <span>{safeCancelText}</span>
            <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-white/80 border border-[#B8CCE0] text-[10px] font-semibold text-[#64748B]">
              Esc
            </kbd>
          </button>

          <button
            ref={confirmBtnRef}
            type="button"
            disabled={submitting || !isActionUnlocked}
            onClick={handleConfirmClick}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 transition active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] cursor-pointer ${theme.confirmBtnCls}`}
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{submitting ? 'Memproses...' : confirmText}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}