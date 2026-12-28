import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  EyeOff,
  MessageSquare,
  MessagesSquare,
  ShieldCheck,
} from 'lucide-react';
import SafeAvatar from './SafeAvatar';
import { sanitizeAvatarUrl, sanitizePlainText } from '../utils/portalUtils';
import { getContributorProgress, isModeratorEmail } from '../utils/contributorUtils';
import { getInitials } from '../utils/forumHelpers';

const HOVER_DELAY_MS = 300;
const CARD_WIDTH = 248;
const CARD_EST_HEIGHT = 152;

function canUseFinePointer() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.matchMedia?.('(hover: hover) and (pointer: fine)').matches);
}

/**
 * Kartu Mini-Profil saat Hover (~300ms, Desktop Pointer Only, React Portal z-[60]).
 * - Membatalkan timer otomatis saat mouse leave, scroll, atau click.
 * - Wajib menyamarkan identitas is_anonymous = true bagi non-admin & tidak pernah menampilkan email/PII.
 */
const HoverMiniProfile = memo(function HoverMiniProfile({
  children,
  displayName = 'Mahasiswa',
  avatarUrl = '',
  points = 0,
  threadsCount = 0,
  repliesCount = 0,
  solvedCount = 0,
  rank = null,
  email = '',
  isAnonymous = false,
  isAdminViewer = false,
  isActiveMember = true,
  className = '',
}) {
  const hostRef = useRef(null);
  const timerRef = useRef(null);
  const [coords, setCoords] = useState(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hideCard = useCallback(() => {
    clearTimer();
    setCoords(null);
  }, [clearTimer]);

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  // Tutup otomatis saat pengguna menggulir halaman atau menekan Escape
  useEffect(() => {
    if (!coords) return undefined;
    const handleScrollOrResize = () => hideCard();
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') hideCard();
    };
    window.addEventListener('scroll', handleScrollOrResize, { passive: true, capture: true });
    window.addEventListener('resize', handleScrollOrResize, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, { capture: true });
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [coords, hideCard]);

  const handleMouseEnter = useCallback(() => {
    if (!canUseFinePointer()) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      const el = hostRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) return;

      const vw = window.innerWidth;
      const spaceAbove = rect.top;
      const placeAbove = spaceAbove >= CARD_EST_HEIGHT + 16;

      const idealLeft = rect.left + rect.width / 2 - CARD_WIDTH / 2;
      const clampedLeft = Math.max(12, Math.min(idealLeft, vw - CARD_WIDTH - 12));
      const top = placeAbove ? rect.top - 10 : rect.bottom + 10;

      setCoords({
        left: Math.round(clampedLeft),
        top: Math.round(top),
        placeAbove,
      });
    }, HOVER_DELAY_MS);
  }, [clearTimer]);

  const isMaskedAnon = Boolean(isAnonymous && !isAdminViewer);
  const safePoints = Math.max(0, Math.floor(Number(points) || 0));
  const progress = useMemo(() => getContributorProgress(safePoints), [safePoints]);
  const isMod = !isAnonymous && Boolean(email && isModeratorEmail(email));

  const safeName = useMemo(() => {
    if (isMaskedAnon) return 'Mahasiswa Anonim';
    return (
      sanitizePlainText(displayName || 'Mahasiswa', {
        maxLen: 60,
        preserveNewlines: false,
      }) || 'Mahasiswa'
    );
  }, [isMaskedAnon, displayName]);

  const safeAvatar = useMemo(
    () => (isMaskedAnon ? '' : sanitizeAvatarUrl(avatarUrl || '')),
    [isMaskedAnon, avatarUrl]
  );

  return (
    <span
      ref={hostRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={hideCard}
      onMouseDown={hideCard}
      className={`inline-flex items-center ${className}`}
    >
      {children}

      {coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            style={{
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              width: `${CARD_WIDTH}px`,
              transform: coords.placeAbove ? 'translate3d(0, -100%, 0)' : 'translate3d(0, 0, 0)',
            }}
            className="pointer-events-none fixed z-[60]"
          >
            <div
              role="tooltip"
              className={`surface-overlay rounded-2xl p-3 menu-origin-tc ${
                coords.placeAbove ? 'origin-bottom' : 'origin-top'
              }`}
            >
              {isMaskedAnon ? (
                <div className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0">
                    <EyeOff className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                      Mahasiswa Anonim
                    </p>
                    <p className="text-[10.5px] text-[var(--text-muted)]">
                      Identitas dilindungi privasi
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2.5 pb-2.5 border-b border-[var(--border-widget)]">
                    <div className="relative shrink-0">
                      <SafeAvatar
                        src={safeAvatar}
                        alt={safeName}
                        className="w-9 h-9 rounded-full object-cover border border-[var(--accent-cyan-border)] bg-[var(--surface-sub)]"
                        fallback={
                          <span className="w-9 h-9 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-xs font-extrabold inline-flex items-center justify-center">
                            {getInitials(safeName)}
                          </span>
                        }
                      />
                      {isActiveMember && (
                        <span
                          aria-hidden="true"
                          className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#10B981] ring-2 ring-[var(--surface-1)]"
                        />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 min-w-0">
                        <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                          {safeName}
                        </p>
                        {isMod && (
                          <ShieldCheck className="w-3.5 h-3.5 text-[var(--status-danger-text)] shrink-0" />
                        )}
                      </div>
                      <p className="text-[10.5px] font-bold text-[var(--accent-royal)] tabular-nums truncate">
                        {rank ? `#${rank} · ` : ''}
                        {isMod ? 'Mod Kelas' : `Lv.${progress.tier.level} ${progress.tier.label}`} ·{' '}
                        {safePoints}p
                      </p>
                    </div>
                  </div>

                  <div className="pt-2.5 grid grid-cols-3 gap-1.5 text-center">
                    <div className="rounded-lg bg-[var(--surface-sub)] border border-[var(--border-widget)] py-1.5 px-1">
                      <MessagesSquare className="w-3 h-3 mx-auto text-[var(--accent-cyan)] mb-0.5" />
                      <p className="text-xs font-black text-[var(--text-primary)] tabular-nums leading-none">
                        {Math.max(0, Number(threadsCount) || 0)}
                      </p>
                      <p className="text-[9px] text-[var(--text-muted)] mt-0.5">Diskusi</p>
                    </div>
                    <div className="rounded-lg bg-[var(--surface-sub)] border border-[var(--border-widget)] py-1.5 px-1">
                      <MessageSquare className="w-3 h-3 mx-auto text-[var(--accent-indigo)] mb-0.5" />
                      <p className="text-xs font-black text-[var(--text-primary)] tabular-nums leading-none">
                        {Math.max(0, Number(repliesCount) || 0)}
                      </p>
                      <p className="text-[9px] text-[var(--text-muted)] mt-0.5">Balasan</p>
                    </div>
                    <div className="rounded-lg bg-[var(--surface-sub)] border border-[var(--border-widget)] py-1.5 px-1">
                      <CheckCircle2 className="w-3 h-3 mx-auto text-[var(--status-success-text)] mb-0.5" />
                      <p className="text-xs font-black text-[var(--text-primary)] tabular-nums leading-none">
                        {Math.max(0, Number(solvedCount) || 0)}
                      </p>
                      <p className="text-[9px] text-[var(--text-muted)] mt-0.5">Solusi</p>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body
        )}
    </span>
  );
});

export default HoverMiniProfile;