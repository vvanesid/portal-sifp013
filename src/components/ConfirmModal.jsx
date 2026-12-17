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

  let variant = explicitVariant ? String(explicitVariant).trim().toLowerCase() : '';
  if (variant === 'sukses') variant = 'success';

  if (!variant) {
    if (/(hapus|cabut|delete|unlink|permanen|tolak|blokir|keluarkan)/.test(lower)) {
      variant = 'danger';
    } else if (/(reset|keluar|logout|batal|ubah|ganti|arsip|tarik)/.test(lower)) {
      variant = 'warning';
    } else if (/(simpan|hadir|selesai|setuju|terima|verifikasi|aktifkan)/.test(lower)) {
      variant = 'success';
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
    else if (lower.includes('simpan')) confirmText = 'Simpan';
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
        title: customTitle || (hasManagerRole ? 'Hapus Permanen?' : 'Konfirmasi Hapus'),
        accentLine: 'from-[#E11D48] via-[#F43F5E] to-[#FB7185]',
        iconWrapCls: 'badge-danger',
        icon: <AlertTriangle className="w-5 h-5" />,
        confirmBtnCls: 'btn-danger',
        impactBoxCls: 'badge-danger',
      };
    }

    if (variant === 'warning') {
      return {
        title: customTitle || 'Konfirmasi Ubah',
        accentLine: 'from-[#D97706] via-[#F59E0B] to-[#FBBF24]',
        iconWrapCls: 'badge-warning',
        icon: <HelpCircle className="w-5 h-5" />,
        confirmBtnCls: 'btn-warning',
        impactBoxCls: 'badge-warning',
      };
    }

    if (variant === 'success') {
      return {
        title: customTitle || 'Konfirmasi Simpan',
        accentLine: 'from-[#059669] via-[#10B981] to-[#34D399]',
        iconWrapCls: 'badge-success',
        icon: <CheckCircle2 className="w-5 h-5" />,
        confirmBtnCls: 'btn-success',
        impactBoxCls: 'badge-success',
      };
    }

    return {
      title: customTitle || 'Konfirmasi Aksi',
      accentLine: 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]',
      iconWrapCls: 'badge-royal',
      icon: <CheckCircle2 className="w-5 h-5" />,
      confirmBtnCls: 'btn-primary',
      impactBoxCls: 'badge-royal',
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
        label: 'Admin',
        cls: 'badge-danger',
        icon: <ShieldAlert className="w-3 h-3" />,
      }
    : hasManagerRole
    ? {
        label: 'Pengurus',
        cls: 'badge-indigo',
        icon: <ShieldCheck className="w-3 h-3" />,
      }
    : {
        label: 'Akun',
        cls: 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]',
        icon: <UserCheck className="w-3 h-3" />,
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
      className="fixed inset-0 z-[10050] flex items-center justify-center p-4 bg-[#090E17]/65 backdrop-blur-xs animate-fade-in"
      onMouseDown={handleBackdropMouseDown}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass-strong relative w-full max-w-md rounded-2xl overflow-hidden animate-card-enter focus:outline-none"
      >
        {/* Garis Aksen Semantik */}
        <div
          aria-hidden="true"
          className={`h-[2.5px] w-full bg-gradient-to-r ${theme.accentLine}`}
        />

        {/* Header Minimalis */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${theme.iconWrapCls}`}
            >
              {theme.icon}
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3
                  id={titleId}
                  className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] leading-snug"
                >
                  {theme.title}
                </h3>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${roleBadge.cls}`}
                >
                  {roleBadge.icon}
                  <span>{roleBadge.label}</span>
                </span>
              </div>
              <p
                id={descId}
                className="text-xs sm:text-[13px] font-medium text-[var(--text-secondary)] leading-relaxed whitespace-pre-line"
              >
                {safeMessage}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={() => onCloseRef.current?.()}
            title="Tutup (Esc)"
            aria-label="Tutup dialog"
            className="w-8 h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body (Hanya tampil jika ada detail tambahan) */}
        {(safeTargetLabel || resolvedImpactNote || actionError || requireKeyword || requireAck) && (
          <div className="px-5 py-4 space-y-3">
            {safeTargetLabel && (
              <div className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] block">
                  Target
                </span>
                <span className="font-extrabold text-[var(--text-primary)] break-words">
                  {safeTargetLabel}
                </span>
              </div>
            )}

            {resolvedImpactNote && (
              <div
                className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold leading-relaxed ${theme.impactBoxCls}`}
              >
                {resolvedImpactNote}
              </div>
            )}

            {actionError && (
              <div
                role="alert"
                className="px-3.5 py-2 rounded-xl badge-danger text-xs font-bold"
              >
                {actionError}
              </div>
            )}

            {requireKeyword && (
              <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-rose-500/35 space-y-2">
                <label
                  htmlFor={keywordInputId}
                  className="block text-xs font-bold text-[var(--text-primary)]"
                >
                  Ketik{' '}
                  <span className="px-1.5 py-0.5 rounded badge-danger font-black">
                    {requireKeyword}
                  </span>{' '}
                  untuk lanjut:
                </label>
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
                  className="w-full px-3 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs font-extrabold uppercase tracking-wider text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-rose-500/40 focus:border-[#E11D48] dark:focus:border-[#FB7185] transition-colors duration-200"
                />
              </div>
            )}

            {requireAck && !requireKeyword && (
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent-royal-border)] transition-colors duration-200 cursor-pointer select-none">
                <input
                  ref={ackCheckboxRef}
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(e) => {
                    setActionError('');
                    setAcknowledged(e.target.checked);
                  }}
                  disabled={submitting}
                  className="mt-0.5 w-4 h-4 rounded accent-[var(--accent-royal)] focus:ring-2 focus:ring-[var(--accent-royal)] cursor-pointer"
                />
                <span className="text-xs font-semibold text-[var(--text-secondary)] leading-snug">
                  Paham, lanjutkan permanen.
                </span>
              </label>
            )}
          </div>
        )}

        {/* Footer Tombol Semantik */}
        <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={submitting}
            onClick={() => onCloseRef.current?.()}
            className="btn-ghost px-4 py-2 text-xs"
          >
            <span>{safeCancelText}</span>
            <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-semibold text-[var(--text-muted)]">
              Esc
            </kbd>
          </button>

          <button
            ref={confirmBtnRef}
            type="button"
            disabled={submitting || !isActionUnlocked}
            onClick={handleConfirmClick}
            className={`px-4 py-2 text-xs font-extrabold ${theme.confirmBtnCls}`}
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