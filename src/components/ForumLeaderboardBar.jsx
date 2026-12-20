import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Filter,
  HelpCircle,
  Trophy,
  UserRound,
  X,
} from 'lucide-react';
import SafeAvatar from './SafeAvatar';
import ContributorBadge from './ContributorBadge';
import UserProfileCardModal from './UserProfileCardModal';
import HoverMiniProfile from './HoverMiniProfile';
import {
  normalizeEmail,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from '../utils/portalUtils';
import {
  SCORE_MIN_LENGTHS,
  SCORE_WEIGHTS,
  getContributorProgress,
  isModeratorEmail,
  triggerMicroCelebration,
} from '../utils/contributorUtils';
import { getInitials } from '../utils/forumHelpers';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function canUseFinePointerTilt() {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  return Boolean(window.matchMedia?.('(hover: hover) and (pointer: fine)').matches);
}

const LeaderboardCountUp = memo(function LeaderboardCountUp({ value = 0, suffix = 'p' }) {
  const target = Math.max(0, Math.floor(Number(value) || 0));
  const [displayVal, setDisplayVal] = useState(target);
  const hostRef = useRef(null);
  const hasAnimatedRef = useRef(false);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof window === 'undefined') {
      setDisplayVal(target);
      return undefined;
    }

    const prefersReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced || hasAnimatedRef.current || target === 0) {
      setDisplayVal(target);
      return undefined;
    }

    let rafId = null;
    const runCountUp = () => {
      if (hasAnimatedRef.current) return;
      hasAnimatedRef.current = true;
      const durationMs = 520;
      const startTs = performance.now();

      const step = (now) => {
        const progress = Math.min(1, (now - startTs) / durationMs);
        const eased = 1 - Math.pow(1 - progress, 3);
        setDisplayVal(Math.round(eased * target));
        if (progress < 1) {
          rafId = window.requestAnimationFrame(step);
        }
      };

      setDisplayVal(0);
      rafId = window.requestAnimationFrame(step);
    };

    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            runCountUp();
            observer.disconnect();
          }
        },
        { threshold: 0.2 }
      );
      observer.observe(el);
      return () => {
        observer.disconnect();
        if (rafId !== null) window.cancelAnimationFrame(rafId);
      };
    }

    runCountUp();
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [target]);

  return (
    <span ref={hostRef} className="tabular-nums">
      {displayVal}
      {suffix}
    </span>
  );
});

function ForumLeaderboardBar({
  userEmail,
  isAdmin = false,
  isMod = false,
  scoreMap = {},
  ranking = [],
  onSelectAuthor,
  onOpenProfile,
  selectedAuthor = '',
  embedded = false,
  variant = 'sidebar',
  maxItems,
}) {
  const [showPointInfo, setShowPointInfo] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [localProfile, setLocalProfile] = useState(null);

  const myTierCardRef = useRef(null);
  const prevTierRef = useRef({ key: '', hasEntry: false, level: 0 });

  const isCollapsible = variant === 'collapsible';
  const isSidebar = variant === 'sidebar';
  const myKey = useMemo(() => normalizeEmail(userEmail), [userEmail]);
  const isGuest = !myKey;
  const isModerator = Boolean(!isGuest && (isAdmin || isMod || isModeratorEmail(myKey)));
  const showMyTier = Boolean(myKey && !isModerator);

  const effectiveLimit = useMemo(() => {
    if (Number.isFinite(Number(maxItems)) && Number(maxItems) > 0) {
      return Math.min(10, Math.floor(Number(maxItems)));
    }
    return isSidebar ? 5 : 3;
  }, [maxItems, isSidebar]);

  const topContributors = useMemo(() => {
    if (isGuest || !Array.isArray(ranking)) return [];
    return ranking
      .filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          !Array.isArray(item) &&
          (item.publicActivityCount === undefined || Number(item.publicActivityCount) > 0)
      )
      .slice(0, effectiveLimit);
  }, [isGuest, ranking, effectiveLimit]);

  const showTopContributors = topContributors.length > 0;

  useEffect(() => {
    if (!showPointInfo) return undefined;
    const handleKeyDown = (e) => {
      if (
        e.key === 'Escape' &&
        !document.querySelector('[data-confirm-modal="true"], [data-portal-modal="true"]')
      ) {
        setShowPointInfo(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showPointInfo]);

  const safeScoreMap =
    scoreMap && typeof scoreMap === 'object' && !Array.isArray(scoreMap) ? scoreMap : {};

  const myEntry =
    myKey &&
    !FORBIDDEN_KEYS.has(myKey) &&
    Object.prototype.hasOwnProperty.call(safeScoreMap, myKey)
      ? safeScoreMap[myKey]
      : null;

  const myPoints = Math.max(0, Math.floor(Number(myEntry?.points) || 0));
  const myProgress = useMemo(() => getContributorProgress(myPoints), [myPoints]);

  // Selebrasi mikro hanya saat tier pengguna aktif benar-benar naik setelah baseline terisi
  useEffect(() => {
    if (!showMyTier || !myKey) {
      prevTierRef.current = { key: myKey, hasEntry: false, level: 0 };
      return;
    }

    const hasEntry = Boolean(myEntry);
    const currentLevel = myProgress.tier.level;
    const prev = prevTierRef.current;

    if (prev.key === myKey && prev.hasEntry && hasEntry && currentLevel > prev.level) {
      triggerMicroCelebration(myTierCardRef.current);
    }

    prevTierRef.current = {
      key: myKey,
      hasEntry,
      level: currentLevel,
    };
  }, [showMyTier, myKey, myEntry, myProgress.tier.level]);

  const handleTiltMove = useCallback((e) => {
    if (!canUseFinePointerTilt()) return;
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    const rotY = (px - 0.5) * 7;
    const rotX = (0.5 - py) * 7;
    el.style.transform = `perspective(700px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) translateY(-1px)`;
    el.style.setProperty('--glare-x', `${Math.round(px * 100)}%`);
    el.style.setProperty('--glare-y', `${Math.round(py * 100)}%`);
  }, []);

  const handleTiltLeave = useCallback((e) => {
    e.currentTarget.style.transform = '';
  }, []);

  const handleOpenContributorProfile = useCallback(
    (payload) => {
      if (!payload) return;
      if (typeof onOpenProfile === 'function') {
        onOpenProfile(payload);
      } else {
        setLocalProfile(payload);
      }
    },
    [onOpenProfile]
  );

  const handleCloseLocalProfile = useCallback(() => {
    setLocalProfile(null);
  }, []);

  // Blokir total pada Mode Tamu atau saat belum ada data
  if (isGuest || (!showMyTier && !showTopContributors)) {
    return null;
  }

  const pointInfoPanel = showPointInfo && (
    <div className="surface-sub p-3 rounded-xl space-y-2 text-[11px] animate-fade-in">
      <div className="flex items-center justify-between gap-2">
        <span className="font-extrabold text-[var(--text-primary)]">Bobot Poin</span>
        <button
          type="button"
          onClick={() => setShowPointInfo(false)}
          aria-label="Tutup bobot poin"
          className="w-8 h-8 rounded-full bg-[var(--surface-1)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <ul className="space-y-1 text-[var(--text-secondary)]">
        <li className="flex items-center justify-between gap-2">
          <span>Post baru (min. {SCORE_MIN_LENGTHS.THREAD} kar)</span>
          <b className="text-[var(--accent-royal)] tabular-nums">+{SCORE_WEIGHTS.THREAD}p</b>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span>Balasan (min. {SCORE_MIN_LENGTHS.REPLY} kar)</span>
          <b className="text-[var(--accent-royal)] tabular-nums">+{SCORE_WEIGHTS.REPLY}p</b>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span>Dukungan unik</span>
          <b className="text-[var(--accent-royal)] tabular-nums">+{SCORE_WEIGHTS.UPVOTE}p</b>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span>Jawaban Terpilih</span>
          <b className="text-[var(--status-success-text)] tabular-nums">
            +{SCORE_WEIGHTS.SOLUTION}p
          </b>
        </li>
      </ul>
      <p className="pt-1.5 border-t border-[var(--border-widget)] text-[10px] text-[var(--text-muted)]">
        Kontribusi anonim tetap dihitung tanpa membuka identitas.
      </p>
    </div>
  );

  const myProgressCard = showMyTier && (
    <div
      ref={myTierCardRef}
      onMouseMove={handleTiltMove}
      onMouseLeave={handleTiltLeave}
      className="tilt-3d-card surface-sub p-3 rounded-xl space-y-2 overflow-hidden"
    >
      <span aria-hidden="true" className="tilt-3d-glare" />

      <div className="relative z-10 flex items-center justify-between gap-2">
        <ContributorBadge points={myPoints} email={myKey} compact />
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums">
            <LeaderboardCountUp value={myPoints} />
          </span>
          <button
            type="button"
            aria-expanded={showPointInfo}
            aria-label="Info bobot poin"
            onClick={() => setShowPointInfo((prev) => !prev)}
            title="Bobot poin"
            className="w-8 h-8 rounded-full bg-[var(--surface-1)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Subtle Neumorphic Inset Track + Flowing Shimmer Sheen */}
      <div
        role="progressbar"
        aria-valuenow={myProgress.progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`Progres level ${myProgress.tier.level} dari 8`}
        className="relative z-10 w-full neu-track rounded-full h-2"
      >
        <div
          className={`progress-shimmer bg-gradient-to-r ${myProgress.tier.barClass} h-2 rounded-full transition-all duration-500`}
          style={{ width: `${myProgress.progressPct}%` }}
        />
      </div>

      <div className="relative z-10 flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
        <span className="font-semibold tabular-nums">Level {myProgress.tier.level}/8</span>
        <span className="truncate font-medium tabular-nums">
          {myProgress.nextTier
            ? `+${myProgress.remainingPoints}p ke ${myProgress.nextTier.label}`
            : 'Level maksimal'}
        </span>
      </div>
    </div>
  );

  const contributorsList = showTopContributors && (
    <div className="hover-dim-list space-y-1.5">
      {topContributors.map((item, idx) => {
        const itemKey = String(item.key || item.email || `top-${idx}`);
        const cleanEmailFilter = item.email ? normalizeEmail(item.email) : '';
        const filterValue = cleanEmailFilter || itemKey;
        const safeName =
          sanitizePlainText(item.name || 'Mahasiswa', {
            maxLen: 120,
            preserveNewlines: false,
          }) || 'Mahasiswa';
        const safeAvatar = sanitizeAvatarUrl(item.avatarUrl || '') || null;
        const itemPoints = Math.max(0, Math.floor(Number(item.points) || 0));
        const itemProgress = getContributorProgress(itemPoints);
        const isMe = Boolean(
          myKey &&
            ((cleanEmailFilter && cleanEmailFilter === myKey) ||
              itemKey === myKey ||
              itemKey === `email:${myKey}`)
        );
        const isSelected =
          Boolean(selectedAuthor) &&
          (selectedAuthor === itemKey ||
            (cleanEmailFilter && selectedAuthor === cleanEmailFilter));
        const tierLabel = item.tier?.label || itemProgress.tier.label;

        const profilePayload = {
          email: cleanEmailFilter || '',
          nama: safeName,
          name: safeName,
          avatar_url: safeAvatar || '',
          isAnonymous: false,
          stats: item,
        };

        const rankCls =
          idx === 0
            ? 'medal-gold'
            : idx === 1
            ? 'medal-silver'
            : idx === 2
            ? 'medal-bronze'
            : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-widget)]';

        const rowStateCls = isSelected
          ? 'bg-[var(--accent-royal-soft)] border-[var(--accent-royal)] border-l-[3px] border-l-[var(--accent-royal)]'
          : isMe
          ? 'bg-[var(--accent-royal-soft)] border-[var(--accent-royal-border)] border-l-[3px] border-l-[var(--accent-royal)]'
          : 'surface-sub hover:border-[var(--accent-royal-border)]';

        return (
          <div key={itemKey} className="hover-dim-item transition-opacity duration-200">
            <div
              role="button"
              tabIndex={0}
              onMouseMove={handleTiltMove}
              onMouseLeave={handleTiltLeave}
              aria-label={`Lihat profil ${safeName}${isMe ? ' (Anda)' : ''}, ${tierLabel}, ${itemPoints} poin`}
              onClick={() => handleOpenContributorProfile(profilePayload)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleOpenContributorProfile(profilePayload);
                }
              }}
              className={`group tilt-3d-card w-full px-2.5 py-2 rounded-xl border text-left overflow-hidden active:scale-[0.98] cursor-pointer flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] ${rowStateCls}`}
            >
              <span aria-hidden="true" className="tilt-3d-glare" />

              <span
                aria-label={`Peringkat ${idx + 1}`}
                className={`relative z-10 w-5 h-5 rounded-md text-[10px] font-black inline-flex items-center justify-center shrink-0 tabular-nums ${rankCls}`}
              >
                {idx + 1}
              </span>

              <HoverMiniProfile
                displayName={safeName}
                avatarUrl={safeAvatar || ''}
                points={itemPoints}
                threadsCount={item.threadsCount || 0}
                repliesCount={item.repliesCount || 0}
                solvedCount={item.solvedCount || 0}
                rank={idx + 1}
                email={cleanEmailFilter}
                isAnonymous={false}
                isAdminViewer={isAdmin}
                className="relative z-10 flex-1 min-w-0 gap-2"
              >
                <SafeAvatar
                  src={safeAvatar}
                  alt={safeName}
                  className="w-7 h-7 rounded-full object-cover border border-[var(--border-solid)] shrink-0 bg-[var(--surface-1)]"
                  fallback={
                    <span className="w-7 h-7 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-[10px] font-extrabold inline-flex items-center justify-center shrink-0">
                      {getInitials(safeName)}
                    </span>
                  }
                />

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1 min-w-0">
                    <p
                      className={`text-xs font-extrabold truncate leading-tight transition-colors duration-200 ${
                        isSelected || isMe
                          ? 'text-[var(--accent-royal)]'
                          : 'text-[var(--text-primary)] group-hover:text-[var(--accent-royal)]'
                      }`}
                    >
                      {safeName}
                    </p>
                    {isMe && (
                      <span className="badge-royal text-[9px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0">
                        Anda
                      </span>
                    )}
                  </div>
                  <p className="text-[10.5px] text-[var(--text-muted)] truncate mt-0.5 tabular-nums">
                    {tierLabel} ·{' '}
                    <b className="text-[var(--accent-royal)]">
                      <LeaderboardCountUp value={itemPoints} />
                    </b>
                  </p>
                </div>
              </HoverMiniProfile>

              <div className="relative z-10 flex items-center gap-1 shrink-0">
                {typeof onSelectAuthor === 'function' && (
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={
                      isSelected
                        ? `Hapus filter diskusi ${safeName}`
                        : `Filter diskusi oleh ${safeName}`
                    }
                    title={isSelected ? 'Hapus filter' : `Filter diskusi ${safeName}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectAuthor(isSelected ? '' : filterValue);
                    }}
                    className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 transition-colors duration-200 active:scale-95 cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)]'
                        : 'bg-[var(--surface-1)] hover:bg-[var(--accent-royal-soft)] text-[var(--text-muted)] hover:text-[var(--accent-royal)] border-[var(--border-widget)]'
                    }`}
                  >
                    {isSelected ? (
                      <X className="w-3 h-3" />
                    ) : (
                      <Filter className="w-3 h-3" />
                    )}
                  </button>
                )}

                <button
                  type="button"
                  aria-label={`Buka kartu profil ${safeName}`}
                  title={`Profil ${safeName}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleOpenContributorProfile(profilePayload);
                  }}
                  className="w-7 h-7 rounded-lg bg-[var(--surface-1)] hover:bg-[var(--accent-royal-soft)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
                >
                  {typeof onSelectAuthor === 'function' ? (
                    <UserRound className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  const builtInProfileModal = !onOpenProfile && (
    <UserProfileCardModal
      isOpen={Boolean(localProfile)}
      onClose={handleCloseLocalProfile}
      profile={localProfile}
      scoreMap={safeScoreMap}
      currentUserEmail={myKey}
      isCurrentUserAdmin={isAdmin}
      isGuest={isGuest}
    />
  );

  if (isCollapsible) {
    return (
      <>
        <section className="surface-widget rounded-2xl overflow-hidden">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left bg-transparent hover:bg-[var(--surface-sub)] transition-colors duration-200 cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Trophy className="w-4 h-4 text-[var(--status-warning-text)] shrink-0" />
              {showMyTier ? (
                <div className="flex items-center gap-1.5 min-w-0">
                  <ContributorBadge points={myPoints} email={myKey} compact />
                  <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums">
                    <LeaderboardCountUp value={myPoints} />
                  </span>
                </div>
              ) : (
                <span className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                  Klasemen
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {selectedAuthor && (
                <span className="badge-royal text-[10px] font-bold px-2 py-0.5 rounded-full">
                  Difilter
                </span>
              )}
              <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                {expanded ? 'Tutup' : 'Poin'}
              </span>
              <ChevronDown
                className={`w-4 h-4 text-[var(--text-muted)] transition-transform duration-200 ${
                  expanded ? 'rotate-180' : ''
                }`}
              />
            </div>
          </button>

          {expanded && (
            <div className="px-3.5 pb-3.5 pt-2 border-t border-[var(--border-widget)] space-y-2.5 animate-fade-in">
              {myProgressCard}
              {pointInfoPanel}

              {showTopContributors && (
                <div
                  className={`space-y-2 ${
                    showMyTier ? 'pt-2.5 border-t border-[var(--border-widget)]' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                      Teratas
                    </span>
                    <div className="flex items-center gap-1.5">
                      {!showMyTier && (
                        <button
                          type="button"
                          aria-expanded={showPointInfo}
                          aria-label="Info bobot poin"
                          onClick={() => setShowPointInfo((prev) => !prev)}
                          className="w-8 h-8 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-200 cursor-pointer"
                        >
                          <HelpCircle className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {selectedAuthor && (
                        <button
                          type="button"
                          onClick={() => onSelectAuthor?.('')}
                          className="badge-danger text-[10px] font-bold px-2 py-1 rounded-full inline-flex items-center gap-0.5 transition-colors duration-200 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                          <span>Reset</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {contributorsList}
                </div>
              )}
            </div>
          )}
        </section>
        {builtInProfileModal}
      </>
    );
  }

  const body = (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg badge-warning flex items-center justify-center shrink-0">
            <Trophy className="w-3.5 h-3.5" />
          </div>
          <h3 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
            Klasemen
          </h3>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {selectedAuthor && (
            <button
              type="button"
              onClick={() => onSelectAuthor?.('')}
              className="badge-danger text-[10px] font-bold px-2 py-1 rounded-full inline-flex items-center gap-0.5 transition-colors duration-200 cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Reset</span>
            </button>
          )}
          {!showMyTier && (
            <button
              type="button"
              aria-expanded={showPointInfo}
              aria-label="Info bobot poin"
              onClick={() => setShowPointInfo((prev) => !prev)}
              title="Bobot poin"
              className="w-8 h-8 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
            >
              <HelpCircle className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {myProgressCard}
      {pointInfoPanel}

      {showTopContributors && (
        <div className={showMyTier ? 'pt-3 border-t border-[var(--border-widget)]' : ''}>
          {contributorsList}
        </div>
      )}
    </div>
  );

  if (embedded) {
    return (
      <>
        <div>{body}</div>
        {builtInProfileModal}
      </>
    );
  }

  return (
    <>
      <section className="surface-widget rounded-2xl p-4 animate-fade-in">{body}</section>
      {builtInProfileModal}
    </>
  );
}

export default memo(ForumLeaderboardBar);