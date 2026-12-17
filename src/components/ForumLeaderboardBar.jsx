import { memo, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  HelpCircle,
  Trophy,
  X,
} from 'lucide-react';
import SafeAvatar from './SafeAvatar';
import ContributorBadge from './ContributorBadge';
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
} from '../utils/contributorUtils';
import { getInitials } from '../utils/forumHelpers';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function ForumLeaderboardBar({
  userEmail,
  isAdmin = false,
  isMod = false,
  scoreMap = {},
  ranking = [],
  onSelectAuthor,
  selectedAuthor = '',
  embedded = false,
  variant = 'sidebar',
  maxItems,
}) {
  const [showPointInfo, setShowPointInfo] = useState(false);
  const [expanded, setExpanded] = useState(false);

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

  // Blokir total pada Mode Tamu atau saat belum ada data
  if (isGuest || (!showMyTier && !showTopContributors)) {
    return null;
  }

  const pointInfoPanel = showPointInfo && (
    <div className="surface-subcard p-3 rounded-xl space-y-1.5 text-[11px] animate-fade-in">
      <div className="flex items-center justify-between gap-2">
        <span className="font-extrabold text-[var(--text-primary)]">Bobot Poin Kontributor</span>
        <button
          type="button"
          onClick={() => setShowPointInfo(false)}
          aria-label="Tutup info poin"
          className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <ul className="space-y-1 text-[var(--text-secondary)]">
        <li className="flex items-center justify-between gap-2">
          <span>Thread baru (min. {SCORE_MIN_LENGTHS.THREAD} kar)</span>
          <b className="text-[var(--accent-royal)] tabular-nums">+{SCORE_WEIGHTS.THREAD}p</b>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span>Balasan thread lain (min. {SCORE_MIN_LENGTHS.REPLY} kar)</span>
          <b className="text-[var(--accent-royal)] tabular-nums">+{SCORE_WEIGHTS.REPLY}p</b>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span>Upvote / Setuju unik user lain</span>
          <b className="text-[var(--accent-royal)] tabular-nums">+{SCORE_WEIGHTS.UPVOTE}p</b>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span>Jawaban Terpilih</span>
          <b className="text-[#059669] dark:text-[#34D399] tabular-nums">
            +{SCORE_WEIGHTS.SOLUTION}p
          </b>
        </li>
      </ul>
      <p className="pt-1 border-t border-[var(--border-subtle)] text-[10px] text-[var(--text-muted)]">
        Kontribusi anonim tetap menambah poin pribadimu tanpa membuka identitas.
      </p>
    </div>
  );

  const myProgressCard = showMyTier && (
    <div className="surface-subcard p-3 rounded-xl space-y-2">
      <div className="flex items-center justify-between gap-2">
        <ContributorBadge points={myPoints} email={myKey} compact />
        <div className="flex items-center gap-1">
          <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums">
            {myPoints}p
          </span>
          <button
            type="button"
            aria-expanded={showPointInfo}
            aria-label="Info bobot poin"
            onClick={() => setShowPointInfo((prev) => !prev)}
            title="Info bobot poin"
            className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--accent-royal)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="w-full bg-[var(--bg-muted)] rounded-full h-1.5 overflow-hidden">
        <div
          className={`bg-gradient-to-r ${myProgress.tier.barClass} h-1.5 rounded-full transition-all duration-500`}
          style={{ width: `${myProgress.progressPct}%` }}
        />
      </div>

      <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
        <span className="font-semibold">Level {myProgress.tier.level}/8</span>
        <span className="truncate font-medium tabular-nums">
          {myProgress.nextTier
            ? `+${myProgress.remainingPoints}p ke ${myProgress.nextTier.label}`
            : 'Level maksimal'}
        </span>
      </div>
    </div>
  );

  const contributorsList = showTopContributors && (
    <div className="space-y-1.5">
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
        const isSelected =
          Boolean(selectedAuthor) &&
          (selectedAuthor === itemKey ||
            (cleanEmailFilter && selectedAuthor === cleanEmailFilter));
        const tierLabel = item.tier?.label || getContributorProgress(itemPoints).tier.label;

        const rankCls =
          idx === 0
            ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
            : idx === 1
            ? 'badge-info'
            : idx === 2
            ? 'badge-warning'
            : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-subtle)]';

        return (
          <button
            key={itemKey}
            type="button"
            aria-pressed={isSelected}
            title={`Filter diskusi ${safeName} (${tierLabel} • ${itemPoints}p)`}
            onClick={() => onSelectAuthor?.(isSelected ? '' : filterValue)}
            className={`group w-full px-2.5 py-2 rounded-xl border text-left transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98] cursor-pointer flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] ${
              isSelected
                ? 'bg-[var(--accent-royal-soft)] border-[var(--accent-royal-border)] ring-1 ring-[var(--accent-royal-border)]'
                : 'surface-subcard hover:border-[var(--accent-royal-border)]'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-md text-[10px] font-black inline-flex items-center justify-center shrink-0 tabular-nums ${rankCls}`}
            >
              {idx + 1}
            </span>

            <SafeAvatar
              src={safeAvatar}
              alt={safeName}
              className="w-7 h-7 rounded-full object-cover border border-[var(--border-subtle)] shrink-0 bg-[var(--bg-surface)]"
              fallback={
                <span className="w-7 h-7 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/35 text-[10px] font-extrabold inline-flex items-center justify-center shrink-0">
                  {getInitials(safeName)}
                </span>
              }
            />

            <div className="flex-1 min-w-0">
              <p
                className={`text-xs font-extrabold truncate leading-tight transition-colors duration-200 ${
                  isSelected
                    ? 'text-[var(--accent-royal)]'
                    : 'text-[var(--text-primary)] group-hover:text-[var(--accent-royal)]'
                }`}
              >
                {safeName}
              </p>
              <p className="text-[10.5px] text-[var(--text-muted)] truncate mt-0.5 tabular-nums">
                {tierLabel} · <b className="text-[var(--accent-royal)]">{itemPoints}p</b>
              </p>
            </div>

            <ChevronRight
              className={`w-3.5 h-3.5 shrink-0 transition-all duration-200 ${
                isSelected
                  ? 'text-[var(--accent-royal)] translate-x-0.5'
                  : 'text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5'
              }`}
            />
          </button>
        );
      })}
    </div>
  );

  if (isCollapsible) {
    return (
      <section className="surface-card rounded-2xl overflow-hidden">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-subtle)] transition-colors duration-200 cursor-pointer"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Trophy className="w-4 h-4 text-[#D97706] dark:text-[#FBBF24] shrink-0" />
            {showMyTier ? (
              <div className="flex items-center gap-1.5 min-w-0">
                <ContributorBadge points={myPoints} email={myKey} compact />
                <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums">
                  {myPoints}p
                </span>
              </div>
            ) : (
              <span className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                Klasemen Kontributor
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
          <div className="px-3.5 pb-3.5 pt-2 border-t border-[var(--border-subtle)] space-y-2.5 animate-fade-in">
            {myProgressCard}
            {pointInfoPanel}

            {showTopContributors && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                    Top Kontributor
                  </span>
                  <div className="flex items-center gap-1.5">
                    {!showMyTier && (
                      <button
                        type="button"
                        aria-expanded={showPointInfo}
                        aria-label="Info bobot poin"
                        onClick={() => setShowPointInfo((prev) => !prev)}
                        className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--accent-royal)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-200 cursor-pointer"
                      >
                        <HelpCircle className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {selectedAuthor && (
                      <button
                        type="button"
                        onClick={() => onSelectAuthor?.('')}
                        className="badge-danger hover:opacity-90 text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-0.5 transition-colors duration-200 cursor-pointer"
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
            Klasemen Kontributor
          </h3>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {selectedAuthor && (
            <button
              type="button"
              onClick={() => onSelectAuthor?.('')}
              className="badge-danger hover:opacity-90 text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-0.5 transition-colors duration-200 cursor-pointer"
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
              title="Info bobot poin"
              className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--accent-royal)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
            >
              <HelpCircle className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {myProgressCard}
      {pointInfoPanel}
      {contributorsList}
    </div>
  );

  if (embedded) {
    return <div>{body}</div>;
  }

  return <section className="surface-card rounded-2xl p-4 animate-fade-in">{body}</section>;
}

export default memo(ForumLeaderboardBar);