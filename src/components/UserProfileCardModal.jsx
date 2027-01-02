import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import Modal from './Modal';
import SafeAvatar from './SafeAvatar';
import ContributorBadge from './ContributorBadge';
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  buildSafeRoutePath,
  maskNim,
  normalizeEmail,
  onPortalEvent,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from '../utils/portalUtils';
import {
  buildContributorMap,
  getContributorProgress,
  isModeratorEmail,
} from '../utils/contributorUtils';
import {
  ArrowBigUp,
  Award,
  BadgeCheck,
  CheckCircle2,
  Edit3,
  EyeOff,
  Hash,
  Lock,
  MessageSquare,
  MessagesSquare,
  ShieldCheck,
  Sparkles,
  User,
} from 'lucide-react';

const STATS_MEMORY_TTL_MS = 60 * 1000;
const MAX_FALLBACK_THREADS = 200;
const MAX_FALLBACK_COMMENTS = 1000;
const EMPTY_MAP = Object.freeze({});
const EMPTY_LIST = Object.freeze([]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const STATS_CACHE = {
  viewerKey: '',
  fetchedAt: 0,
  scoreMap: null,
  pengurusByName: {},
  rolesByEmail: {},
};

function resetStatsCache(nextViewerKey = '') {
  STATS_CACHE.viewerKey = nextViewerKey;
  STATS_CACHE.fetchedAt = 0;
  STATS_CACHE.scoreMap = null;
  STATS_CACHE.pengurusByName = {};
  STATS_CACHE.rolesByEmail = {};
}

function getOwnValue(obj, key) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (!key || FORBIDDEN_KEYS.has(key)) return null;
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : null;
}

function getInitials(name) {
  const clean = sanitizePlainText(name || '', { maxLen: 60, preserveNewlines: false });
  if (!clean) return 'SI';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase() || 'SI';
}

function mapRoleLabel(roleCode) {
  const clean = String(roleCode || '').trim().toLowerCase();
  if (clean === 'admin' || clean === 'superadmin') return 'Admin Kelas';
  if (clean === 'sekretaris') return 'Sekretaris';
  if (clean === 'bendahara') return 'Bendahara';
  if (clean === 'panitia') return 'Panitia';
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : '';
}

const UserProfileCardModal = memo(function UserProfileCardModal({
  isOpen = false,
  onClose,
  profile = null,
  scoreMap = null,
  currentUserEmail,
  isCurrentUserAdmin,
  isGuest: isGuestProp,
  onNavigateProfil,
}) {
  const portalCtx = usePortalData();
  const isGuest =
    typeof isGuestProp === 'boolean'
      ? isGuestProp
      : !portalCtx?.isAuthenticated;
  const viewerEmail = normalizeEmail(currentUserEmail ?? portalCtx?.userEmail ?? '');
  const viewerIsAdmin = Boolean(
    typeof isCurrentUserAdmin === 'boolean' ? isCurrentUserAdmin : portalCtx?.isAdmin
  );
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);
  const mahasiswaMap = portalCtx?.mahasiswaMap || EMPTY_MAP;
  const mahasiswaList = portalCtx?.mahasiswaList || EMPTY_LIST;

  const [fetchedStats, setFetchedStats] = useState(null);
  const [fetchedRoleLabel, setFetchedRoleLabel] = useState('');
  const [loadingStats, setLoadingStats] = useState(false);

  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Reset cache memori modul saat akun berubah atau logout untuk mencegah residu lintas-sesi
  useEffect(() => {
    const targetViewerKey = isGuest ? '' : viewerEmail;
    if (STATS_CACHE.viewerKey !== targetViewerKey || isGuest) {
      resetStatsCache(targetViewerKey);
      setFetchedStats(null);
      setFetchedRoleLabel('');
    }
  }, [isGuest, viewerEmail]);

  // Invalidasi cache memori secara real-time saat forum, role, atau profil berubah
  useEffect(() => {
    const invalidate = () => {
      resetStatsCache(isGuest ? '' : viewerEmail);
      setFetchedStats(null);
      setFetchedRoleLabel('');
    };

    const unsubForum = onPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, invalidate);
    const unsubRoles = onPortalEvent(PORTAL_EVENTS.ROLES_UPDATED, invalidate);
    const unsubAnggota = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, invalidate);
    const unsubProfile = onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, invalidate);

    return () => {
      unsubForum();
      unsubRoles();
      unsubAnggota();
      unsubProfile();
    };
  }, [isGuest, viewerEmail]);

  // Resolusi identitas target secara aman dari prop + PortalContext (mendukung userId, email, NIM, dan nama)
  const resolvedProfile = useMemo(() => {
    if (!profile || typeof profile !== 'object') return null;

    const isAnonymous = Boolean(profile.isAnonymous || profile.is_anonymous);
    const rawUserId = sanitizePlainText(String(profile.userId || profile.user_id || ''), {
      maxLen: 64,
      preserveNewlines: false,
    });
    const rawEmail = normalizeEmail(profile.email || profile.author_email || '');
    const rawNim = sanitizePlainText(String(profile.nim || ''), {
      maxLen: 32,
      preserveNewlines: false,
    });

    // Cocokkan dengan direktori PortalContext untuk melengkapi nama, avatar, NIM, nickname
    let mhsRecord = null;
    if (rawUserId && Array.isArray(mahasiswaList)) {
      mhsRecord =
        mahasiswaList.find((m) => String(m?.userId || '').trim() === rawUserId) || null;
    }
    if (!mhsRecord && rawEmail) {
      mhsRecord = getOwnValue(mahasiswaMap, rawEmail);
    } else if (!mhsRecord && rawNim && Array.isArray(mahasiswaList)) {
      mhsRecord =
        mahasiswaList.find(
          (m) => String(m?.nim || '').trim().toLowerCase() === rawNim.toLowerCase()
        ) || null;
    } else if (
      !mhsRecord &&
      !isAnonymous &&
      (profile.nama || profile.name) &&
      Array.isArray(mahasiswaList)
    ) {
      const targetName = String(profile.nama || profile.name).trim().toLowerCase();
      mhsRecord =
        mahasiswaList.find(
          (m) =>
            String(m?.nama || '').trim().toLowerCase() === targetName ||
            String(m?.nickname || '').trim().toLowerCase() === targetName ||
            String(m?.username || '').trim().toLowerCase() === targetName
        ) || null;
    }

    const email = rawEmail || normalizeEmail(mhsRecord?.email || '');
    const isSelf = Boolean(viewerEmail && email && viewerEmail === email);
    const isTargetMod = Boolean(
      !isAnonymous && (profile.isAdmin || profile.isMod || isModeratorEmail(email))
    );

    const fullName =
      sanitizePlainText(
        mhsRecord?.nama || profile.nama || profile.name || profile.displayName || '',
        { maxLen: 120, preserveNewlines: false }
      ) || (isTargetMod ? `Admin ${PORTAL_IDENTITY.classSuffix}` : 'Anggota Kelas');

    const nickname = sanitizePlainText(
      mhsRecord?.nickname || mhsRecord?.username || profile.nickname || profile.username || '',
      { maxLen: 40, preserveNewlines: false }
    );

    const displayName = nickname || fullName;
    const rawResolvedNim = sanitizePlainText(String(mhsRecord?.nim || rawNim || ''), {
      maxLen: 32,
      preserveNewlines: false,
    });
    const isExternalNim = rawResolvedNim.toUpperCase().startsWith('EXT-');
    const nim = isExternalNim ? '' : isGuest ? maskNim(rawResolvedNim) : rawResolvedNim;
    const avatarUrl = sanitizeAvatarUrl(
      mhsRecord?.avatar_url || profile.avatar_url || profile.avatarUrl || ''
    );
    const explicitRole = sanitizePlainText(profile.jabatan || profile.role || '', {
      maxLen: 60,
      preserveNewlines: false,
    });

    return {
      isAnonymous,
      userId: rawUserId || (typeof mhsRecord?.userId === 'string' ? mhsRecord.userId : ''),
      email,
      isSelf,
      isTargetMod,
      fullName,
      nickname,
      displayName,
      nim,
      avatarUrl,
      explicitRole,
      hasVerifiedAccount: Boolean(mhsRecord?.userId || rawUserId || email || isTargetMod),
      inlineStats: profile.stats && typeof profile.stats === 'object' ? profile.stats : null,
    };
  }, [profile, mahasiswaMap, mahasiswaList, viewerEmail, isGuest]);

  const isAnonymousBlocked = Boolean(resolvedProfile?.isAnonymous && !viewerIsAdmin);

  // Bersihkan statistik sementara saat target profil berganti agar tidak sempat berkedip data lama
  useEffect(() => {
    setFetchedStats(null);
    setFetchedRoleLabel('');
  }, [resolvedProfile?.email, resolvedProfile?.fullName, resolvedProfile?.isAnonymous]);

  // Lookup statistik langsung dari prop scoreMap (nol kueri tambahan saat dibuka dari Forum)
  const directStats = useMemo(() => {
    if (!resolvedProfile || isAnonymousBlocked) return null;
    if (resolvedProfile.inlineStats) return resolvedProfile.inlineStats;
    if (!scoreMap || typeof scoreMap !== 'object' || Array.isArray(scoreMap)) return null;

    if (resolvedProfile.email) {
      const byEmail = getOwnValue(scoreMap, resolvedProfile.email);
      if (byEmail) return byEmail;
    }

    const nameKey = resolvedProfile.fullName.toLowerCase();
    return nameKey ? getOwnValue(scoreMap, nameKey) : null;
  }, [resolvedProfile, isAnonymousBlocked, scoreMap]);

  // Fallback kueri ringan (khusus user login & non-anonim) bila modal dibuka dari luar Forum (mis. Anggota.jsx)
  useEffect(() => {
    if (!isOpen || !resolvedProfile || isAnonymousBlocked || isGuest) {
      setLoadingStats(false);
      return undefined;
    }

    const needStats = !directStats;
    const needRole = !resolvedProfile.explicitRole && !resolvedProfile.isTargetMod;

    if (!needStats && !needRole) {
      setLoadingStats(false);
      return undefined;
    }

    const expectedViewerKey = viewerEmail;
    if (STATS_CACHE.viewerKey !== expectedViewerKey) {
      resetStatsCache(expectedViewerKey);
    }

    const resolveFromCache = () => {
      if (needStats && STATS_CACHE.scoreMap) {
        const entry =
          (resolvedProfile.email && getOwnValue(STATS_CACHE.scoreMap, resolvedProfile.email)) ||
          getOwnValue(STATS_CACHE.scoreMap, resolvedProfile.fullName.toLowerCase()) ||
          null;
        setFetchedStats(
          entry || { points: 0, threadsCount: 0, repliesCount: 0, solvedCount: 0, likesCount: 0 }
        );
      }
      if (needRole) {
        const byPengurus =
          getOwnValue(STATS_CACHE.pengurusByName, resolvedProfile.fullName.toLowerCase()) || '';
        const byRole =
          (resolvedProfile.email && getOwnValue(STATS_CACHE.rolesByEmail, resolvedProfile.email)) ||
          '';
        setFetchedRoleLabel(byPengurus || byRole || '');
      }
    };

    const cacheFresh =
      STATS_CACHE.viewerKey === expectedViewerKey &&
      STATS_CACHE.scoreMap !== null &&
      Date.now() - STATS_CACHE.fetchedAt < STATS_MEMORY_TTL_MS;
    if (cacheFresh) {
      resolveFromCache();
      setLoadingStats(false);
      return undefined;
    }

    if (!isSupabaseConfigured) {
      setLoadingStats(false);
      return undefined;
    }

    let cancelled = false;
    setLoadingStats(true);

    Promise.allSettled([
      needStats
        ? supabase
            .from('forum_threads')
            .select(
              'id, author_email, author_name, konten, upvotes, solution_comment_id, is_anonymous'
            )
            .order('created_at', { ascending: false })
            .limit(MAX_FALLBACK_THREADS)
        : Promise.resolve({ data: null }),
      needStats
        ? supabase
            .from('forum_comments')
            .select(
              'id, thread_id, author_email, author_name, konten, is_solution, agrees, is_anonymous'
            )
            .order('created_at', { ascending: false })
            .limit(MAX_FALLBACK_COMMENTS)
        : Promise.resolve({ data: null }),
      needRole
        ? supabase.from('pengaturan').select('data').eq('id', 'pengurus_kelas').maybeSingle()
        : Promise.resolve({ data: null }),
      needRole
        ? supabase.from('user_roles').select('user_email, role')
        : Promise.resolve({ data: null }),
    ])
      .then(([threadsRes, commentsRes, pengurusRes, rolesRes]) => {
        if (cancelled || !isMountedRef.current) return;

        STATS_CACHE.viewerKey = expectedViewerKey;

        if (needStats) {
          const threads =
            threadsRes.status === 'fulfilled' && Array.isArray(threadsRes.value?.data)
              ? threadsRes.value.data
              : [];
          const comments =
            commentsRes.status === 'fulfilled' && Array.isArray(commentsRes.value?.data)
              ? commentsRes.value.data
              : [];
          const { scoreMap: builtMap } = buildContributorMap(threads, comments, mahasiswaMap);
          STATS_CACHE.scoreMap = builtMap;
        }

        if (needRole) {
          const nextPengurus = {};
          const rawPengurus =
            pengurusRes.status === 'fulfilled' ? pengurusRes.value?.data?.data?.items : null;
          if (Array.isArray(rawPengurus)) {
            rawPengurus.forEach((item) => {
              const nm = String(item?.nama || '').trim().toLowerCase();
              const jb = sanitizePlainText(item?.jabatan || '', {
                maxLen: 60,
                preserveNewlines: false,
              });
              if (nm && !FORBIDDEN_KEYS.has(nm) && jb) {
                nextPengurus[nm] = jb;
              }
            });
          }
          STATS_CACHE.pengurusByName = nextPengurus;

          const nextRoles = {};
          const rawRoles =
            rolesRes.status === 'fulfilled' && Array.isArray(rolesRes.value?.data)
              ? rolesRes.value.data
              : [];
          rawRoles.forEach((r) => {
            const em = normalizeEmail(r?.user_email || '');
            const lbl = mapRoleLabel(r?.role);
            if (em && !FORBIDDEN_KEYS.has(em) && lbl && !getOwnValue(nextRoles, em)) {
              nextRoles[em] = lbl;
            }
          });
          STATS_CACHE.rolesByEmail = nextRoles;
        }

        STATS_CACHE.fetchedAt = Date.now();
        resolveFromCache();
      })
      .finally(() => {
        if (!cancelled && isMountedRef.current) {
          setLoadingStats(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, resolvedProfile, isAnonymousBlocked, isGuest, viewerEmail, directStats, mahasiswaMap]);

  const effectiveStats = useMemo(() => {
    const src = directStats || fetchedStats || {};
    return {
      points: Math.max(0, Math.floor(Number(src.points ?? src.score) || 0)),
      threadsCount: Math.max(0, Math.floor(Number(src.threadsCount) || 0)),
      repliesCount: Math.max(0, Math.floor(Number(src.repliesCount) || 0)),
      solvedCount: Math.max(0, Math.floor(Number(src.solvedCount) || 0)),
      likesCount: Math.max(0, Math.floor(Number(src.likesCount) || 0)),
    };
  }, [directStats, fetchedStats]);

  const progress = useMemo(
    () => getContributorProgress(effectiveStats.points),
    [effectiveStats.points]
  );

  const roleDisplayLabel = useMemo(() => {
    if (!resolvedProfile) return '';
    if (resolvedProfile.isTargetMod) return 'Admin / Mod Kelas';
    return resolvedProfile.explicitRole || fetchedRoleLabel || `Anggota ${kodeKelas}`;
  }, [resolvedProfile, fetchedRoleLabel, kodeKelas]);

  const handleGoEditProfil = useCallback(() => {
    onClose?.();
    if (typeof onNavigateProfil === 'function') {
      onNavigateProfil();
    } else if (typeof portalCtx?.navigateToRoute === 'function') {
      portalCtx.navigateToRoute('profil');
    } else if (typeof window !== 'undefined') {
      const profilPath = buildSafeRoutePath('profil');
      try {
        window.history.pushState({ route: 'profil' }, '', profilPath);
        window.dispatchEvent(new PopStateEvent('popstate', { state: { route: 'profil' } }));
      } catch {
        window.location.assign(profilPath);
      }
    }
  }, [onClose, onNavigateProfil, portalCtx]);

  if (!isOpen || !resolvedProfile) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isAnonymousBlocked ? 'Mahasiswa Anonim' : 'Profil Anggota'}
      icon={
        isAnonymousBlocked ? (
          <EyeOff className="w-4 h-4" />
        ) : (
          <User className="w-4 h-4" />
        )
      }
      size="sm"
      zIndexClass="z-[70]"
      mobileSheet
    >
      {isAnonymousBlocked ? (
        <div className="py-4 text-center space-y-3">
          <div className="w-16 h-16 clay-icon bg-[var(--bg-muted)] border border-[var(--border-strong)] text-[var(--text-secondary)] flex items-center justify-center mx-auto">
            <EyeOff className="w-7 h-7" />
          </div>
          <div className="space-y-1">
            <h4 className="text-base font-extrabold text-[var(--text-primary)]">
              Mahasiswa Anonim
            </h4>
            <p className="text-xs text-[var(--text-secondary)] max-w-xs mx-auto leading-relaxed">
              Identitas penulis disembunyikan untuk menjaga privasi.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Kartu Identitas Utama Solid (Statis & Ringan) */}
          <div className="hero-pattern hero-glow-border rounded-2xl p-4 sm:p-5 text-white overflow-hidden">
            <div className="relative z-10 flex items-center gap-3.5">
              <SafeAvatar
                src={resolvedProfile.avatarUrl}
                alt={resolvedProfile.displayName}
                previewName={resolvedProfile.fullName}
                enablePreview
                isAnonymous={isAnonymousBlocked}
                className="w-16 h-16 rounded-full object-cover border-2 border-[#38BDF8] bg-[#0F172A] shrink-0"
                fallback={
                  <span className="w-16 h-16 rounded-full bg-[#162033] text-[#38BDF8] border-2 border-[#38BDF8] text-lg font-extrabold inline-flex items-center justify-center shrink-0">
                    {getInitials(resolvedProfile.displayName)}
                  </span>
                }
              />

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h4 className="text-base font-extrabold text-white truncate">
                    {resolvedProfile.fullName}
                  </h4>
                  {resolvedProfile.isSelf && (
                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#2563EB] text-white border border-[#60A5FA] shrink-0">
                      Ini Anda
                    </span>
                  )}
                  {resolvedProfile.isAnonymous && viewerIsAdmin && (
                    <span className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
                      <ShieldCheck className="w-2.5 h-2.5" />
                      <span>Mode Anonim</span>
                    </span>
                  )}
                </div>

                {resolvedProfile.nickname &&
                  resolvedProfile.nickname.toLowerCase() !==
                    resolvedProfile.fullName.toLowerCase() && (
                    <p className="text-xs font-bold text-[#38BDF8] truncate">
                      @{resolvedProfile.nickname}
                    </p>
                  )}

                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-bold px-2 py-0.5 rounded-md bg-[#16223A] border border-[#334C78] text-[#E0F2FE]">
                    <Sparkles className="w-2.5 h-2.5 text-[#38BDF8]" />
                    <span>{roleDisplayLabel}</span>
                  </span>

                  {resolvedProfile.nim && (
                    <span className="inline-flex items-center gap-1 text-[10.5px] font-mono font-bold px-2 py-0.5 rounded-md bg-[#1B1F44] border border-[#373E85] text-[#E0E7FF] tabular-nums">
                      <Hash className="w-2.5 h-2.5 text-[#A5B4FC]" />
                      <span>{resolvedProfile.nim}</span>
                    </span>
                  )}

                  {resolvedProfile.hasVerifiedAccount && (
                    <span
                      title="Akun terverifikasi"
                      className="inline-flex items-center gap-0.5 text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-[#0B2A24] text-[#34D399] border border-[#145343]"
                    >
                      <BadgeCheck className="w-3 h-3" />
                      <span>Aktif</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Progres Level & Statistik Forum */}
          {isGuest ? (
            <div className="surface-subcard p-4 rounded-xl flex items-center gap-3 text-xs text-[var(--text-secondary)]">
              <span className="w-9 h-9 rounded-xl badge-warning flex items-center justify-center shrink-0">
                <Lock className="w-4 h-4" />
              </span>
              <p className="leading-relaxed">
                Masuk untuk melihat lencana level dan statistik kontribusi forum.
              </p>
            </div>
          ) : loadingStats ? (
            <div className="space-y-3" aria-hidden="true">
              <div className="h-16 rounded-xl skeleton-shimmer" />
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-16 rounded-xl skeleton-shimmer" />
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Lencana Tier & Progres Bar Inset Solid */}
              <div className="surface-subcard p-3.5 rounded-xl space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <ContributorBadge
                    points={effectiveStats.points}
                    email={resolvedProfile.email}
                    isMod={resolvedProfile.isTargetMod}
                    size="sm"
                  />
                  <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums">
                    {resolvedProfile.isTargetMod ? 'Moderator' : `${effectiveStats.points} Poin`}
                  </span>
                </div>

                {!resolvedProfile.isTargetMod && (
                  <>
                    <div
                      role="progressbar"
                      aria-valuenow={progress.progressPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`Progres level ${progress.tier.level} dari 8`}
                      className="w-full neu-track rounded-full h-2"
                    >
                      <div
                        className={`progress-shimmer bg-gradient-to-r ${progress.tier.barClass} h-2 rounded-full transition-all duration-300 ${
                          progress.progressPct > 0 ? 'glow-progress-tip' : ''
                        }`}
                        style={{ width: `${progress.progressPct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)] tabular-nums">
                      <span className="font-bold">Level {progress.tier.level}/8</span>
                      <span>
                        {progress.nextTier
                          ? `+${progress.remainingPoints}p ke ${progress.nextTier.label}`
                          : 'Level maksimal'}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* Grid Statistik Ringkas (tabular-nums) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="surface-subcard p-3 rounded-xl text-center space-y-1">
                  <div className="w-7 h-7 rounded-lg badge-info flex items-center justify-center mx-auto">
                    <MessagesSquare className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-base font-black text-[var(--text-primary)] tabular-nums leading-none">
                    {effectiveStats.threadsCount}
                  </p>
                  <p className="text-[10.5px] font-bold text-[var(--text-muted)]">Diskusi</p>
                </div>

                <div className="surface-subcard p-3 rounded-xl text-center space-y-1">
                  <div className="w-7 h-7 rounded-lg badge-indigo flex items-center justify-center mx-auto">
                    <MessageSquare className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-base font-black text-[var(--text-primary)] tabular-nums leading-none">
                    {effectiveStats.repliesCount}
                  </p>
                  <p className="text-[10.5px] font-bold text-[var(--text-muted)]">Komentar</p>
                </div>

                <div className="surface-subcard p-3 rounded-xl text-center space-y-1">
                  <div className="w-7 h-7 rounded-lg badge-success flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-base font-black text-[var(--text-primary)] tabular-nums leading-none">
                    {effectiveStats.solvedCount}
                  </p>
                  <p className="text-[10.5px] font-bold text-[var(--text-muted)]">Solusi</p>
                </div>

                <div className="surface-subcard p-3 rounded-xl text-center space-y-1">
                  <div className="w-7 h-7 rounded-lg badge-royal flex items-center justify-center mx-auto">
                    <ArrowBigUp className="w-4 h-4" />
                  </div>
                  <p className="text-base font-black text-[var(--text-primary)] tabular-nums leading-none">
                    {effectiveStats.likesCount}
                  </p>
                  <p className="text-[10.5px] font-bold text-[var(--text-muted)]">Dukungan</p>
                </div>
              </div>

              {!resolvedProfile.isTargetMod && effectiveStats.points > 0 && (
                <div className="flex items-center justify-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                  <Award className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                  <span className="tabular-nums">Total kontribusi: {effectiveStats.points} poin</span>
                </div>
              )}
            </div>
          )}

          {/* 1 Primary CTA Khusus Profil Milik Sendiri */}
          {resolvedProfile.isSelf && (
            <div className="pt-1">
              <button
                type="button"
                onClick={handleGoEditProfil}
                className="btn-primary tactile-btn min-h-[42px] w-full py-2.5 text-xs font-extrabold"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Profil</span>
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
});

export default UserProfileCardModal;