import { memo, useEffect, useMemo, useState } from 'react';
import { HelpCircle, Sparkles, Trophy, X } from 'lucide-react';
import SafeAvatar from './SafeAvatar';
import {
  normalizeEmail,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from '../utils/portalUtils';
import { getContributorBadge, getInitials } from '../utils/forumHelpers';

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
}) {
  const [showPointInfo, setShowPointInfo] = useState(false);

  const isModerator = Boolean(isAdmin || isMod);
  const myKey = useMemo(() => normalizeEmail(userEmail), [userEmail]);
  const showMyTier = Boolean(myKey && !isModerator);

  const topContributors = useMemo(() => {
    if (!Array.isArray(ranking)) return [];
    return ranking
      .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
      .slice(0, 3);
  }, [ranking]);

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

  if (!showMyTier && !showTopContributors) {
    return null;
  }

  const safeScoreMap =
    scoreMap && typeof scoreMap === 'object' && !Array.isArray(scoreMap) ? scoreMap : {};
  const myEntry =
    myKey &&
    !FORBIDDEN_KEYS.has(myKey) &&
    Object.prototype.hasOwnProperty.call(safeScoreMap, myKey)
      ? safeScoreMap[myKey]
      : null;

  const myPoints = Math.max(0, Number(myEntry?.points) || 0);
  const myBadge = getContributorBadge(myPoints, myKey, isModerator);

  const progressPct = myBadge.nextTarget
    ? Math.min(100, Math.round((myPoints / myBadge.nextTarget) * 100))
    : 100;

  const content = (
    <div className="space-y-2">
      <div className="flex flex-col gap-2">
        {/* Baris Tier Pribadi (Kompak) */}
        {showMyTier && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-subtle)]/80 border border-[var(--border-subtle)]">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`text-[10.5px] font-extrabold px-2 py-0.5 rounded-full border inline-flex items-center gap-1 shrink-0 ${myBadge.cls}`}
              >
                <Sparkles className="w-2.5 h-2.5" />
                <span>{myBadge.title}</span>
              </span>
              <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums shrink-0">
                {myPoints}p
              </span>
              <div
                aria-hidden="true"
                className="hidden sm:block w-24 bg-[var(--bg-muted)] rounded-full h-1.5 overflow-hidden"
              >
                <div
                  className="bg-gradient-to-r from-[#0284C7] via-[#0EA5E9] to-[#38BDF8] h-1.5 rounded-full transition-all duration-500"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[var(--text-muted)] font-medium tabular-nums">
                {myBadge.nextTarget
                  ? `+${Math.max(0, myBadge.nextTarget - myPoints)}p lagi`
                  : 'Maksimal'}
              </span>
              <button
                type="button"
                aria-expanded={showPointInfo}
                aria-label="Info poin forum"
                onClick={() => setShowPointInfo((prev) => !prev)}
                title="Info poin forum"
                className="text-[var(--text-muted)] hover:text-[#0EA5E9] dark:hover:text-[#38BDF8] transition-colors cursor-pointer"
              >
                <HelpCircle className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Strip Kontributor Teraktif (Horizontal Pill) */}
        {showTopContributors && (
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5 no-scrollbar">
            <div className="inline-flex items-center gap-1.5 shrink-0 pr-1">
              <Trophy className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
              <span className="text-[11px] font-extrabold text-[var(--text-secondary)]">
                Top
              </span>
              {!showMyTier && (
                <button
                  type="button"
                  aria-expanded={showPointInfo}
                  aria-label="Info poin kontributor"
                  onClick={() => setShowPointInfo((prev) => !prev)}
                  title="Info poin kontributor"
                  className="text-[var(--text-muted)] hover:text-[#0EA5E9] dark:hover:text-[#38BDF8] transition-colors cursor-pointer"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {topContributors.map((item, idx) => {
              const itemKey = String(item.key || item.email || `top-${idx}`);
              const safeName =
                sanitizePlainText(item.name || 'Mahasiswa', {
                  maxLen: 120,
                  preserveNewlines: false,
                }) || 'Mahasiswa';
              const safeAvatar = sanitizeAvatarUrl(item.avatarUrl || '') || null;
              const itemPoints = Math.max(0, Number(item.points) || 0);
              const isSelected = selectedAuthor === itemKey;
              const tier = getContributorBadge(itemPoints, item.email);
              const rankCls =
                idx === 0
                  ? 'bg-[#0EA5E9] text-white dark:bg-[#38BDF8] dark:text-[#060A14]'
                  : idx === 1
                  ? 'badge-info'
                  : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-subtle)]';

              return (
                <button
                  key={itemKey}
                  type="button"
                  aria-pressed={isSelected}
                  title={`Filter: ${safeName} (${tier.title})`}
                  onClick={() => onSelectAuthor?.(isSelected ? '' : itemKey)}
                  className={`inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full border text-left transition active:scale-[0.98] cursor-pointer shrink-0 ${
                    isSelected
                      ? 'bg-sky-500/15 border-[#38BDF8] ring-1 ring-[#38BDF8]/50'
                      : 'bg-[var(--bg-surface)]/80 border-[var(--border-subtle)] hover:border-[#38BDF8]/65'
                  }`}
                >
                  <span
                    className={`text-[9.5px] font-black px-1.5 py-0.2 rounded-full tabular-nums ${rankCls}`}
                  >
                    #{idx + 1}
                  </span>
                  <SafeAvatar
                    src={safeAvatar}
                    alt={safeName}
                    className="w-5 h-5 rounded-full object-cover border border-[var(--border-subtle)] shrink-0 bg-[var(--bg-surface)]"
                    fallback={
                      <span className="w-5 h-5 rounded-full bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/35 text-[9px] font-extrabold inline-flex items-center justify-center shrink-0">
                        {getInitials(safeName)}
                      </span>
                    }
                  />
                  <span className="text-[11.5px] font-bold text-[var(--text-primary)] max-w-[110px] truncate">
                    {safeName}
                  </span>
                  <span className="text-[10.5px] font-extrabold text-[#0284C7] dark:text-[#7DD3FC] tabular-nums">
                    {itemPoints}p
                  </span>
                </button>
              );
            })}

            {selectedAuthor && (
              <button
                type="button"
                onClick={() => onSelectAuthor?.('')}
                className="badge-danger hover:opacity-90 text-[10.5px] font-bold px-2 py-1 rounded-full inline-flex items-center gap-0.5 transition cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
        )}
      </div>

      {showPointInfo && (
        <div className="badge-info px-3 py-2 rounded-xl flex flex-wrap items-center justify-between gap-2 text-[11px] animate-fade-in">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-extrabold">Poin:</span>
            <span>
              <b className="text-[var(--text-primary)]">+15p</b> Diskusi
            </span>
            <span>
              <b className="text-[var(--text-primary)]">+10p</b> Solusi
            </span>
            <span>
              <b className="text-[var(--text-primary)]">+5p</b> Balasan
            </span>
            <span>
              <b className="text-[var(--text-primary)]">+2p</b> Upvote
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowPointInfo(false)}
            className="text-[11px] font-extrabold hover:underline cursor-pointer ml-auto"
          >
            Tutup
          </button>
        </div>
      )}
    </div>
  );

  if (embedded) {
    return <div>{content}</div>;
  }

  return <div className="liquid-glass rounded-2xl p-3.5 sm:p-4">{content}</div>;
}

export default memo(ForumLeaderboardBar);