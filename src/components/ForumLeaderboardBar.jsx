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

  const isFullWidth = !showMyTier;

  const content = (
    <div className="space-y-3">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        {showMyTier && (
          <div className="flex-1 liquid-glass-subtle rounded-xl p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <div className="flex items-center gap-2">
                <span
                  className={`text-[11px] font-extrabold px-2.5 py-0.5 rounded-full border inline-flex items-center gap-1 ${myBadge.cls}`}
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{myBadge.title}</span>
                </span>
                <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums">
                  {myPoints} poin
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

              <span className="text-[11px] text-[var(--text-secondary)] font-medium tabular-nums">
                {myBadge.nextTarget
                  ? `+${Math.max(0, myBadge.nextTarget - myPoints)}p menuju level berikutnya`
                  : 'Level maksimal'}
              </span>
            </div>

            <div className="w-full bg-[var(--bg-muted)] rounded-full h-1.5 overflow-hidden">
              <div
                className="bg-gradient-to-r from-[#0284C7] via-[#0EA5E9] to-[#38BDF8] h-1.5 rounded-full transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {showTopContributors && (
          <div className={isFullWidth ? 'w-full' : 'lg:w-[390px] shrink-0'}>
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--text-secondary)] inline-flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
                  <span>Kontributor Teraktif</span>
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

              {selectedAuthor && (
                <button
                  type="button"
                  onClick={() => onSelectAuthor?.('')}
                  className="badge-danger hover:opacity-90 text-[10.5px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-0.5 transition cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              )}
            </div>

            <div
              className={
                isFullWidth
                  ? 'grid grid-cols-1 sm:grid-cols-3 gap-2.5'
                  : 'grid grid-cols-3 gap-2'
              }
            >
              {topContributors.map((item, idx) => {
                const itemKey = String(item.key || item.email || `top-${idx}`);
                const safeName =
                  sanitizePlainText(item.name || 'Mahasiswa', { maxLen: 120 }) || 'Mahasiswa';
                const safeAvatar = sanitizeAvatarUrl(item.avatarUrl || '') || null;
                const itemPoints = Math.max(0, Number(item.points) || 0);
                const isSelected = selectedAuthor === itemKey;
                const tier = getContributorBadge(itemPoints, item.email);
                const rankBadgeCls =
                  idx === 0
                    ? 'bg-[#0EA5E9] text-white dark:bg-[#38BDF8] dark:text-[#060A14]'
                    : idx === 1
                    ? 'badge-info'
                    : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-subtle)]';

                if (isFullWidth) {
                  return (
                    <button
                      key={itemKey}
                      type="button"
                      aria-pressed={isSelected}
                      title={`Filter: ${safeName} (${tier.title})`}
                      onClick={() => onSelectAuthor?.(isSelected ? '' : itemKey)}
                      className={`liquid-glass-subtle p-2.5 sm:p-3 rounded-xl text-left transition-all active:scale-[0.98] cursor-pointer flex items-center gap-3 ${
                        isSelected
                          ? 'ring-1 ring-[#38BDF8] border-[#38BDF8] bg-sky-500/10'
                          : 'hover:border-[#38BDF8]/65'
                      }`}
                    >
                      <div className="relative shrink-0">
                        <SafeAvatar
                          src={safeAvatar}
                          alt={safeName}
                          className="w-10 h-10 rounded-full object-cover border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                          fallback={
                            <span className="w-10 h-10 rounded-full bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/35 text-sm font-extrabold inline-flex items-center justify-center">
                              {getInitials(safeName)}
                            </span>
                          }
                        />
                        <span
                          className={`absolute -top-1.5 -left-1.5 text-[10px] font-black px-1.5 py-0.5 rounded-md shadow-2xs ${rankBadgeCls}`}
                        >
                          #{idx + 1}
                        </span>
                      </div>

                      <div className="flex-1 min-w-0">
                        <p className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                          {safeName}
                        </p>
                        <p className="text-[11px] font-semibold text-[var(--text-muted)] truncate mt-0.5">
                          {tier.title}
                        </p>
                      </div>

                      <span className="badge-info text-xs font-extrabold px-2.5 py-1 rounded-lg shrink-0 tabular-nums">
                        {itemPoints}p
                      </span>
                    </button>
                  );
                }

                return (
                  <button
                    key={itemKey}
                    type="button"
                    aria-pressed={isSelected}
                    title={`Filter: ${safeName} (${tier.title})`}
                    onClick={() => onSelectAuthor?.(isSelected ? '' : itemKey)}
                    className={`liquid-glass-subtle p-2.5 rounded-xl text-left transition-all active:scale-[0.98] cursor-pointer ${
                      isSelected
                        ? 'ring-1 ring-[#38BDF8] border-[#38BDF8] bg-sky-500/10'
                        : 'hover:border-[#38BDF8]/65'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <span className={`text-[10px] font-black px-1.5 py-0.2 rounded-md ${rankBadgeCls}`}>
                        #{idx + 1}
                      </span>
                      <span className="text-[11px] font-extrabold text-[#0284C7] dark:text-[#7DD3FC] tabular-nums">
                        {itemPoints}p
                      </span>
                    </div>

                    <div className="flex items-center gap-2 min-w-0">
                      <SafeAvatar
                        src={safeAvatar}
                        alt={safeName}
                        className="w-7 h-7 rounded-full object-cover border border-[var(--border-subtle)] shrink-0 bg-[var(--bg-surface)]"
                        fallback={
                          <span className="w-7 h-7 rounded-full bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/35 text-[10px] font-extrabold inline-flex items-center justify-center shrink-0">
                            {getInitials(safeName)}
                          </span>
                        }
                      />
                      <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                        {safeName}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {showPointInfo && (
        <div className="badge-info px-3.5 py-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2 text-[11px] animate-fade-in">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-extrabold">Poin:</span>
            <span>
              <b className="text-[var(--text-primary)]">+15p</b> Topik
            </span>
            <span>
              <b className="text-[var(--text-primary)]">+10p</b> Solusi
            </span>
            <span>
              <b className="text-[var(--text-primary)]">+5p</b> Balasan
            </span>
            <span>
              <b className="text-[var(--text-primary)]">+2p</b> Menyala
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
    return <div className="pt-1">{content}</div>;
  }

  return (
    <div className="liquid-glass rounded-2xl p-4 sm:p-5">
      {content}
    </div>
  );
}

export default memo(ForumLeaderboardBar);