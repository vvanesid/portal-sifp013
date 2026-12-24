import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  createDebouncedFn,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  readStorageJson,
  removeStorageKey,
  resolveCanonicalDisplayName,
  sanitizeAvatarUrl,
  sanitizePlainText,
  triggerHaptic,
  withTransientRetry,
  writeStorageJson,
} from '../utils/portalUtils';
import { isModeratorEmail } from '../utils/contributorUtils';
import { buildMentionDirectory } from '../utils/mentionHelper';
import SafeAvatar from './SafeAvatar';
import {
  InlineFormattedSnippet,
  KATEGORI_FORUM,
  formatFullTimestamp,
  formatTimeShort,
  getAttachmentSummaryLabel,
  getInitials,
  getKategoriShortLabel,
  getKategoriStyle,
  normalizeForumCategory,
  parseAttachmentLinks,
} from '../utils/forumHelpers';
import {
  ArrowBigUp,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  EyeOff,
  Flame,
  Lock,
  LogIn,
  MessageSquare,
  Paperclip,
  Pin,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';

const HOT_FORUM_CACHE_KEY = 'sifp013_forum_hot_cache_v3';
const LEGACY_HOT_CACHE_KEY = 'sifp013_forum_hot_cache_v2';
const FULL_FORUM_CACHE_KEY_V3 = 'sifp013_forum_cache_v3';
const FULL_FORUM_CACHE_KEY_V2 = 'sifp013_forum_cache_v2';
const LEGACY_FORUM_CACHE_KEY = 'sifp013_forum_cache_v1';
const SOLUTIONS_STORAGE_KEY = 'sifp013_forum_solutions_v1';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const STRICT_MODE_JOIN_DELAY_MS = 60;
const THREAD_SELECT_COLUMNS =
  'id, author_email, author_name, kategori, semester, matkul, judul, konten, upvotes, is_pinned, is_locked, solution_comment_id, link_lampiran, created_at, is_anonymous, is_mention_only, mentioned_emails';
const EMPTY_MAP = {};

function normalizeEmailArray(rawArr) {
  if (!Array.isArray(rawArr)) return [];
  const unique = new Set();
  for (let i = 0; i < rawArr.length; i += 1) {
    const clean = normalizeEmail(rawArr[i]);
    if (clean) unique.add(clean);
  }
  return Array.from(unique);
}

function sanitizeThreadSnapshot(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined || String(row.id).trim() === '') return null;

  const isAnonymous = Boolean(row.is_anonymous);
  const isMentionOnly = Boolean(row.is_mention_only);

  return {
    id: row.id,
    author_email: normalizeEmail(row.author_email),
    author_name: isAnonymous
      ? 'Mahasiswa Anonim'
      : sanitizePlainText(row.author_name || 'Mahasiswa', {
          maxLen: 120,
          preserveNewlines: false,
        }),
    cached_author_name: isAnonymous
      ? 'Mahasiswa Anonim'
      : sanitizePlainText(row.cached_author_name || '', {
          maxLen: 120,
          preserveNewlines: false,
        }),
    cached_author_avatar: isAnonymous
      ? null
      : sanitizeAvatarUrl(row.cached_author_avatar || '') || null,
    kategori: normalizeForumCategory(row.kategori),
    semester: Number(row.semester) || PORTAL_IDENTITY.activeSemester,
    matkul: sanitizePlainText(row.matkul || '', { maxLen: 100, preserveNewlines: false }),
    judul: sanitizePlainText(row.judul || 'Diskusi Kelas', {
      maxLen: 180,
      preserveNewlines: false,
    }),
    konten: String(row.konten || '').slice(0, 1200),
    upvotes: Array.isArray(row.upvotes) ? row.upvotes : [],
    is_pinned: Boolean(row.is_pinned),
    is_locked: Boolean(row.is_locked),
    is_anonymous: isAnonymous,
    is_mention_only: isMentionOnly,
    mentioned_emails: normalizeEmailArray(row.mentioned_emails),
    solution_comment_id: row.solution_comment_id ? String(row.solution_comment_id) : null,
    link_lampiran: typeof row.link_lampiran === 'string' ? row.link_lampiran.slice(0, 2000) : '',
    created_at: row.created_at || null,
  };
}

function buildCacheableThread(thread) {
  const isAnonymous = Boolean(thread.is_anonymous);
  return {
    id: thread.id,
    author_name: isAnonymous ? 'Mahasiswa Anonim' : thread.author_name,
    cached_author_name: isAnonymous ? 'Mahasiswa Anonim' : thread.cached_author_name,
    cached_author_avatar: isAnonymous ? null : thread.cached_author_avatar,
    kategori: thread.kategori,
    semester: thread.semester,
    matkul: thread.matkul,
    judul: thread.judul,
    konten: thread.konten,
    upvotes: thread.upvotes,
    is_pinned: thread.is_pinned,
    is_locked: thread.is_locked,
    is_anonymous: isAnonymous,
    is_mention_only: Boolean(thread.is_mention_only),
    mentioned_emails: thread.mentioned_emails || [],
    solution_comment_id: thread.solution_comment_id,
    link_lampiran: thread.link_lampiran,
    created_at: thread.created_at,
  };
}

function sanitizeCommentSnapshot(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (
    row.id === null ||
    row.id === undefined ||
    row.thread_id === null ||
    row.thread_id === undefined
  ) {
    return null;
  }
  return {
    id: row.id,
    thread_id: row.thread_id,
  };
}

function readCachedForumSnapshot() {
  const hotRaw = readStorageJson(HOT_FORUM_CACHE_KEY, null);
  const legacyHotRaw = hotRaw ? null : readStorageJson(LEGACY_HOT_CACHE_KEY, null);
  if (legacyHotRaw) {
    removeStorageKey(LEGACY_HOT_CACHE_KEY);
  }

  const activeHot = hotRaw || legacyHotRaw;
  if (activeHot && typeof activeHot === 'object' && Array.isArray(activeHot.threads)) {
    if (!activeHot.cachedAt || Date.now() - Number(activeHot.cachedAt) <= CACHE_TTL_MS) {
      return {
        threads: activeHot.threads.map(sanitizeThreadSnapshot).filter(Boolean),
        comments: Array.isArray(activeHot.comments)
          ? activeHot.comments.map(sanitizeCommentSnapshot).filter(Boolean)
          : [],
      };
    }
  }

  const fullRaw =
    readSecureStorageJson(FULL_FORUM_CACHE_KEY_V3, null) ||
    readSecureStorageJson(FULL_FORUM_CACHE_KEY_V2, null) ||
    readStorageJson(LEGACY_FORUM_CACHE_KEY, null);

  if (fullRaw && typeof fullRaw === 'object' && Array.isArray(fullRaw.threads)) {
    if (!fullRaw.cachedAt || Date.now() - Number(fullRaw.cachedAt) <= CACHE_TTL_MS) {
      const rawComments = Array.isArray(fullRaw.comments)
        ? fullRaw.comments
        : Array.isArray(fullRaw.replies)
        ? fullRaw.replies
        : [];
      return {
        threads: fullRaw.threads.slice(0, 36).map(sanitizeThreadSnapshot).filter(Boolean),
        comments: rawComments.map(sanitizeCommentSnapshot).filter(Boolean),
      };
    }
  }

  return null;
}

function formatSupportLabel(count) {
  return count === 0 ? 'Belum ada dukungan' : `${count} dukungan`;
}

function formatReplyTitle(count) {
  return count === 0 ? 'Belum ada komentar' : `${count} komentar`;
}

function getHotRowAccentClasses({
  thread,
  isSolved,
  isPrivateMention,
  isModPost,
  openCanvas,
}) {
  // Garis aksen hanya mengikuti status utas (bukan sidik penulis) sehingga postingan anonim tetap terlindungi
  let stripeCls = '';
  if (isPrivateMention) {
    stripeCls = 'glow-accent-left glow-stripe-indigo';
  } else if (isModPost || thread.is_pinned) {
    stripeCls = 'glow-accent-left glow-stripe-rose';
  } else if (isSolved) {
    stripeCls = 'glow-accent-left glow-stripe-emerald';
  } else if (normalizeForumCategory(thread.kategori) === 'Berbagi Info') {
    stripeCls = 'glow-accent-left glow-stripe-cyan';
  }

  let tintCls = openCanvas
    ? 'open-canvas-item bg-transparent hover:bg-[var(--surface-sub)]/60 rounded-xl'
    : 'bg-transparent hover:bg-[var(--surface-sub)]';

  if (isPrivateMention) {
    tintCls = openCanvas
      ? 'open-canvas-item forum-card-special-private rounded-xl'
      : 'forum-card-special-private hover:bg-[var(--surface-sub)]';
  } else if (isModPost) {
    tintCls = openCanvas
      ? 'open-canvas-item forum-card-special-mod rounded-xl'
      : 'forum-card-special-mod hover:bg-[var(--surface-sub)]';
  }

  return { stripeCls, tintCls };
}

function ForumHotWidget({
  onOpenThread,
  onQuickPreview,
  onOpenForum,
  onOpenLogin,
  onViewAll,
  viewAllLabel = 'Semua',
  limit = 3,
  variant = 'default',
  openCanvas = false,
  isGuest: isGuestProp,
  externalThreads,
  externalComments,
  externalMahasiswaMap,
}) {
  const portalData = usePortalData();
  const isLoggedIn =
    typeof isGuestProp === 'boolean'
      ? !isGuestProp
      : Boolean(portalData?.isAuthenticated);
  const isAuthChecking = !isLoggedIn && portalData?.authReady === false;
  const myEmail = normalizeEmail(portalData?.userEmail);
  const isAdmin = Boolean(portalData?.isAdmin);

  const hasExternalData = Array.isArray(externalThreads);
  const isSidebar = variant === 'sidebar';
  const useOpenCanvas = Boolean(openCanvas && !isSidebar);
  const widgetTitle = 'Terhangat';
  const headerAction = onViewAll || onOpenForum;

  const mahasiswaMap = useMemo(() => {
    if (!isLoggedIn) return EMPTY_MAP;
    if (
      externalMahasiswaMap &&
      typeof externalMahasiswaMap === 'object' &&
      !Array.isArray(externalMahasiswaMap)
    ) {
      return externalMahasiswaMap;
    }
    return portalData?.mahasiswaMap || EMPTY_MAP;
  }, [isLoggedIn, externalMahasiswaMap, portalData?.mahasiswaMap]);

  const mentionDirectory = useMemo(() => {
    if (!isLoggedIn || Object.keys(mahasiswaMap).length === 0) return null;
    return buildMentionDirectory(mahasiswaMap);
  }, [isLoggedIn, mahasiswaMap]);

  const safeLimit = Math.max(1, Math.min(12, Number(limit) || (isSidebar ? 4 : 3)));

  const initialCache = useMemo(
    () => (!isLoggedIn || hasExternalData ? null : readCachedForumSnapshot()),
    [isLoggedIn, hasExternalData]
  );
  const [threads, setThreads] = useState(() => initialCache?.threads || []);
  const [comments, setComments] = useState(() => initialCache?.comments || []);
  const [selectedKategori, setSelectedKategori] = useState('Semua');
  const [localSolutions, setLocalSolutions] = useState(() => {
    const raw = readStorageJson(SOLUTIONS_STORAGE_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  });
  const [loading, setLoading] = useState(
    () => isLoggedIn && !hasExternalData && !initialCache && isSupabaseConfigured
  );

  const lastFetchRef = useRef(0);
  const fetchSeqRef = useRef(0);
  const isMountedRef = useRef(true);
  const hasThreadsRef = useRef(threads.length > 0);
  const mahasiswaMapRef = useRef(mahasiswaMap);

  useEffect(() => {
    hasThreadsRef.current = threads.length > 0;
  }, [threads.length]);

  useEffect(() => {
    mahasiswaMapRef.current = mahasiswaMap;
  }, [mahasiswaMap]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Bersihkan state & cache forum segera saat Mode Tamu terkonfirmasi
  useEffect(() => {
    if (!isLoggedIn && !isAuthChecking) {
      setThreads([]);
      setComments([]);
      setLoading(false);
      removeStorageKey(HOT_FORUM_CACHE_KEY);
      removeStorageKey(LEGACY_HOT_CACHE_KEY);
    }
  }, [isLoggedIn, isAuthChecking]);

  const fetchHotForumData = useCallback(async () => {
    if (!isLoggedIn || hasExternalData) {
      if (isMountedRef.current) setLoading(false);
      return;
    }
    if (!isSupabaseConfigured) {
      if (isMountedRef.current) setLoading(false);
      return;
    }

    if (!hasThreadsRef.current && isMountedRef.current) {
      setLoading(true);
    }

    const seq = ++fetchSeqRef.current;
    lastFetchRef.current = Date.now();

    try {
      const { data: threadRows, error: threadErr } = await withTransientRetry(() =>
        supabase
          .from('forum_threads')
          .select(THREAD_SELECT_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(36)
      );

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      if (threadErr) {
        setLoading(false);
        return;
      }

      const currentMap = mahasiswaMapRef.current || EMPTY_MAP;
      const nextThreads = (Array.isArray(threadRows) ? threadRows : [])
        .map((row) => {
          const clean = sanitizeThreadSnapshot(row);
          if (!clean) return null;
          if (clean.is_anonymous) {
            return {
              ...clean,
              cached_author_name: 'Mahasiswa Anonim',
              cached_author_avatar: null,
            };
          }
          const mhs = clean.author_email ? currentMap[clean.author_email] : null;
          return {
            ...clean,
            cached_author_name: resolveCanonicalDisplayName(
              mhs
                ? {
                    nickname: mhs.nickname,
                    username: mhs.username,
                    nama: mhs.nama || clean.author_name,
                  }
                : { nama: clean.author_name },
              null,
              '',
              'Mahasiswa',
              { maxLen: 60 }
            ),
            cached_author_avatar: sanitizeAvatarUrl(mhs?.avatar_url || '') || null,
          };
        })
        .filter(Boolean);

      setThreads(nextThreads);

      // Minimalisasi data UU PDP: hanya cache thread publik non-mention-only tanpa author_email
      const cacheableThreads = nextThreads
        .filter((t) => !t.is_mention_only)
        .map(buildCacheableThread);

      if (nextThreads.length === 0) {
        setComments([]);
        writeStorageJson(HOT_FORUM_CACHE_KEY, {
          threads: [],
          comments: [],
          cachedAt: Date.now(),
        });
        setLoading(false);
        return;
      }

      const threadIds = nextThreads.map((t) => t.id);
      const { data: commentRows, error: commentErr } = await withTransientRetry(() =>
        supabase
          .from('forum_comments')
          .select('id, thread_id')
          .in('thread_id', threadIds)
      );

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const nextComments =
        !commentErr && Array.isArray(commentRows)
          ? commentRows.map(sanitizeCommentSnapshot).filter(Boolean)
          : [];

      if (!commentErr) {
        setComments(nextComments);
        writeStorageJson(HOT_FORUM_CACHE_KEY, {
          threads: cacheableThreads,
          comments: nextComments,
          cachedAt: Date.now(),
        });
      }
    } catch {
      // Pertahankan cache terakhir saat koneksi bermasalah
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [isLoggedIn, hasExternalData]);

  useEffect(() => {
    if (!isLoggedIn) return undefined;
    const handleSolutionsStorage = (e) => {
      if (e.key === SOLUTIONS_STORAGE_KEY) {
        const raw = readStorageJson(SOLUTIONS_STORAGE_KEY, {});
        setLocalSolutions(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {});
      }
    };
    window.addEventListener('storage', handleSolutionsStorage);
    return () => window.removeEventListener('storage', handleSolutionsStorage);
  }, [isLoggedIn]);

  useEffect(() => {
    if (!isLoggedIn || hasExternalData) {
      if (!isAuthChecking) setLoading(false);
      return undefined;
    }

    fetchHotForumData();

    const debouncedFetch = createDebouncedFn(fetchHotForumData, 400);

    let cancelled = false;
    let channel = null;

    const setupChannel = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return null;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      return supabase
        .channel(`beranda-forum-hot-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'forum_threads' },
          debouncedFetch
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'forum_comments' },
          debouncedFetch
        )
        .subscribe();
    };

    const joinTimer = window.setTimeout(() => {
      channel = setupChannel();
    }, STRICT_MODE_JOIN_DELAY_MS);

    const unsubForumEvent = onPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, debouncedFetch);
    const unsubProfileEvent = onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, debouncedFetch);
    const unsubAnggotaEvent = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchHotForumData();
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handlePullRefresh = () => {
      void fetchHotForumData();
    };

    const handleStorage = (e) => {
      if (
        e.key === HOT_FORUM_CACHE_KEY ||
        e.key === LEGACY_HOT_CACHE_KEY ||
        e.key === FULL_FORUM_CACHE_KEY_V3 ||
        e.key === FULL_FORUM_CACHE_KEY_V2 ||
        e.key === LEGACY_FORUM_CACHE_KEY
      ) {
        const synced = readCachedForumSnapshot();
        if (synced && isMountedRef.current) {
          setThreads(synced.threads);
          setComments(synced.comments);
          setLoading(false);
        }
      }
    };

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);
    window.addEventListener('storage', handleStorage);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubForumEvent();
      unsubProfileEvent();
      unsubAnggotaEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
      window.removeEventListener('storage', handleStorage);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [isLoggedIn, isAuthChecking, hasExternalData, fetchHotForumData]);

  const activeThreadsSource = useMemo(() => {
    if (!isLoggedIn) return [];
    const base = hasExternalData
      ? externalThreads.map(sanitizeThreadSnapshot).filter(Boolean)
      : threads;

    // Isolasi berlapis di UI untuk postingan is_mention_only
    return base.filter((t) => {
      if (!t.is_mention_only) return true;
      if (isAdmin) return true;
      if (myEmail && t.author_email === myEmail) return true;
      if (myEmail && Array.isArray(t.mentioned_emails) && t.mentioned_emails.includes(myEmail)) {
        return true;
      }
      return false;
    });
  }, [isLoggedIn, hasExternalData, externalThreads, threads, isAdmin, myEmail]);

  const activeCommentsSource = useMemo(() => {
    if (!isLoggedIn) return [];
    if (Array.isArray(externalComments)) return externalComments;
    return comments;
  }, [isLoggedIn, externalComments, comments]);

  const commentCountMap = useMemo(() => {
    const counts = {};
    for (let i = 0; i < activeCommentsSource.length; i += 1) {
      const tid = String(activeCommentsSource[i]?.thread_id ?? '');
      if (tid) {
        counts[tid] = (counts[tid] || 0) + 1;
      }
    }
    return counts;
  }, [activeCommentsSource]);

  const hotThreads = useMemo(() => {
    const now = Date.now();
    const filtered =
      selectedKategori === 'Semua'
        ? activeThreadsSource
        : activeThreadsSource.filter(
            (t) => normalizeForumCategory(t.kategori) === selectedKategori
          );

    return [...filtered]
      .sort((a, b) => {
        if (Boolean(a.is_pinned) !== Boolean(b.is_pinned)) {
          return a.is_pinned ? -1 : 1;
        }

        const timeA = new Date(a.created_at || 0).getTime() || 0;
        const timeB = new Date(b.created_at || 0).getTime() || 0;
        const ageDaysA = Math.max(0, (now - timeA) / 86400000);
        const ageDaysB = Math.max(0, (now - timeB) / 86400000);
        const recencyA = ageDaysA <= 3 ? 6 : ageDaysA <= 7 ? 3 : 0;
        const recencyB = ageDaysB <= 3 ? 6 : ageDaysB <= 7 ? 3 : 0;

        const scoreA =
          (Array.isArray(a.upvotes) ? a.upvotes.length : 0) * 2 +
          (commentCountMap[String(a.id)] || 0) * 3 +
          recencyA;
        const scoreB =
          (Array.isArray(b.upvotes) ? b.upvotes.length : 0) * 2 +
          (commentCountMap[String(b.id)] || 0) * 3 +
          recencyB;

        if (scoreB !== scoreA) return scoreB - scoreA;
        return timeB - timeA;
      })
      .slice(0, safeLimit);
  }, [activeThreadsSource, selectedKategori, commentCountMap, safeLimit]);

  const resolveAuthor = useCallback(
    (thread) => {
      if (thread?.is_anonymous) {
        const isSelf = Boolean(myEmail && thread.author_email === myEmail);
        return {
          name: isSelf ? 'Anonim (Anda)' : 'Mahasiswa Anonim',
          avatarUrl: null,
          isAnonymous: true,
        };
      }
      const email = normalizeEmail(thread?.author_email);
      const mhs = email ? mahasiswaMap[email] : null;
      const canonicalName = resolveCanonicalDisplayName(
        mhs
          ? {
              nickname: mhs.nickname,
              username: mhs.username,
              nama: mhs.nama || thread?.cached_author_name || thread?.author_name,
            }
          : {
              nickname: thread?.cached_author_name,
              nama: thread?.author_name,
            },
        null,
        '',
        'Mahasiswa',
        { maxLen: 60 }
      );
      const rawAvatar = mhs?.avatar_url || thread?.cached_author_avatar || '';

      return {
        name: canonicalName,
        avatarUrl: sanitizeAvatarUrl(rawAvatar) || null,
        isAnonymous: false,
      };
    },
    [mahasiswaMap, myEmail]
  );

  const handleSelectKategori = useCallback((kat) => {
    triggerHaptic(8);
    setSelectedKategori(kat);
  }, []);

  const handleOpenCard = useCallback(
    (thread, replyCount, isSolved) => {
      if (typeof onQuickPreview === 'function') {
        onQuickPreview({
          type: 'thread',
          data: thread,
          replyCount,
          isSolved,
        });
        return;
      }
      if (onOpenThread) {
        onOpenThread(thread.id);
      } else {
        headerAction?.();
      }
    },
    [onQuickPreview, onOpenThread, headerAction]
  );

  const handleGoLogin = useCallback(() => {
    if (onOpenLogin) {
      onOpenLogin();
    } else if (typeof portalData?.navigateToRoute === 'function') {
      portalData.navigateToRoute('login');
    } else {
      headerAction?.();
    }
  }, [onOpenLogin, portalData, headerAction]);

  const skeletonRows = useOpenCanvas ? (
    <div className="space-y-2 pt-1" aria-hidden="true">
      <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
      <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
      <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
    </div>
  ) : (
    <div className="divide-y divide-[var(--border-widget)]" aria-hidden="true">
      {[1, 2, 3].map((idx) => (
        <div
          key={idx}
          className={`${isSidebar ? 'px-3.5 py-2.5' : 'px-4 sm:px-5 py-3'} flex items-start gap-2.5`}
        >
          <div className="w-7 h-7 rounded-full skeleton-shimmer shrink-0" />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="h-3 w-24 rounded skeleton-shimmer" />
            <div className="h-3.5 w-4/5 rounded skeleton-shimmer" />
            <div className="h-3 w-1/2 rounded skeleton-shimmer" />
          </div>
        </div>
      ))}
    </div>
  );

  // Shimmer ringan saat status autentikasi awal belum selesai (hindari flicker terkunci -> terbuka)
  if (isAuthChecking) {
    if (useOpenCanvas) {
      return (
        <section className="open-canvas-collapse-row animate-fade-in" aria-hidden="true">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div className="w-4 h-4 rounded skeleton-shimmer shrink-0" />
            <div className="h-3.5 w-40 rounded skeleton-shimmer" />
          </div>
          <div className="h-3.5 w-14 rounded skeleton-shimmer shrink-0" />
        </section>
      );
    }

    return (
      <section className="surface-widget rounded-2xl overflow-hidden animate-fade-in">
        <div
          className={`${
            isSidebar ? 'px-4 py-3' : 'px-4 sm:px-5 py-3.5'
          } border-b border-[var(--border-widget)] flex items-center justify-between gap-2`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg badge-info flex items-center justify-center shrink-0">
              <Flame className="w-3.5 h-3.5" />
            </div>
            <h3 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] whitespace-nowrap">
              {widgetTitle}
            </h3>
          </div>
        </div>
        {skeletonRows}
      </section>
    );
  }

  // LOCKED STATE UNTUK MODE TAMU (NOL KUERI & NOL CUPLIKAN THREAD)
  if (!isLoggedIn) {
    if (useOpenCanvas) {
      return (
        <section className="open-canvas-collapse-row animate-fade-in">
          <div className="flex items-center gap-2 min-w-0">
            <Lock className="w-4 h-4 text-[var(--accent-royal)] shrink-0" />
            <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
              Forum
            </span>
            <span className="text-xs text-[var(--text-muted)] truncate">
              · Terkunci untuk Mode Tamu
            </span>
          </div>

          <button
            type="button"
            onClick={handleGoLogin}
            className="group inline-flex items-center gap-1 min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-bold text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <span>Masuk</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
          </button>
        </section>
      );
    }

    return (
      <section className="surface-widget rounded-2xl overflow-hidden animate-fade-in">
        <div className="px-4 sm:px-5 py-3 border-b border-[var(--border-widget)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg badge-info flex items-center justify-center shrink-0">
              <Flame className="w-3.5 h-3.5" />
            </div>
            <h3 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] whitespace-nowrap">
              {widgetTitle}
            </h3>
          </div>
          <span className="badge-warning inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
            <Lock className="w-2.5 h-2.5" />
            <span>Anggota</span>
          </span>
        </div>

        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Lock className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
            <span className="text-xs font-semibold text-[var(--text-secondary)] truncate">
              Masuk untuk membuka forum.
            </span>
          </div>
          <button
            type="button"
            onClick={handleGoLogin}
            className="btn-primary tactile-btn min-h-[40px] px-3.5 py-1.5 text-xs rounded-full shrink-0"
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Masuk</span>
          </button>
        </div>
      </section>
    );
  }

  // Adaptive Collapse 1-baris bila mode Open Canvas dan belum ada diskusi sama sekali
  if (useOpenCanvas && !loading && activeThreadsSource.length === 0 && selectedKategori === 'Semua') {
    return (
      <section className="open-canvas-collapse-row animate-fade-in">
        <div className="flex items-center gap-2 min-w-0">
          <Flame className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
            {widgetTitle}
          </span>
          <span className="text-xs text-[var(--text-muted)] truncate">
            · Belum ada diskusi
          </span>
        </div>

        {headerAction && (
          <button
            type="button"
            onClick={headerAction}
            className="group inline-flex items-center gap-1 min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-bold text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <span>Forum</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
          </button>
        )}
      </section>
    );
  }

  const wrapperCls = useOpenCanvas
    ? 'open-canvas-section animate-fade-in'
    : 'surface-widget rounded-2xl overflow-hidden animate-fade-in';

  const headerCls = useOpenCanvas
    ? 'pb-2.5 flex items-center justify-between gap-3 sm:gap-4'
    : `${
        isSidebar ? 'px-4 py-3' : 'px-4 sm:px-5 py-3.5'
      } border-b border-[var(--border-widget)] flex items-center justify-between gap-3 sm:gap-4`;

  return (
    <section className={wrapperCls}>
      {/* Header Kompak dengan jarak aman antara tab kategori dan tautan Forum -> */}
      <div className={headerCls}>
        <div className="flex items-center gap-2 shrink-0">
          {useOpenCanvas ? (
            <Flame className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
          ) : (
            <div className="w-7 h-7 rounded-lg badge-info flex items-center justify-center shrink-0">
              <Flame className="w-3.5 h-3.5" />
            </div>
          )}
          <h3 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] whitespace-nowrap">
            {widgetTitle}
          </h3>
        </div>

        <div className="flex items-center gap-2.5 min-w-0 justify-end">
          {!isSidebar && activeThreadsSource.length > 0 && (
            <div
              className="hidden xl:inline-flex segmented-control max-w-full overflow-x-auto no-scrollbar"
              role="group"
              aria-label="Filter kategori diskusi"
            >
              {KATEGORI_FORUM.map((kat) => {
                const active = selectedKategori === kat;
                return (
                  <button
                    key={kat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectKategori(kat)}
                    className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer ${
                      active
                        ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {getKategoriShortLabel(kat)}
                  </button>
                );
              })}
            </div>
          )}

          {headerAction && (
            <button
              type="button"
              onClick={headerAction}
              className="group inline-flex items-center gap-1 min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-extrabold text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <span>{isSidebar ? viewAllLabel : 'Forum'}</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>
          )}
        </div>
      </div>

      {/* Filter Horizontal 6 Kategori Umum dengan Edge-Fade (< xl, target sentuh >= 40px) */}
      {activeThreadsSource.length > 0 && !isSidebar && (
        <div
          className={`flex xl:hidden scroll-fade-x items-center gap-1.5 overflow-x-auto no-scrollbar ${
            useOpenCanvas
              ? 'pb-2.5 mb-1 border-b open-canvas-divider'
              : 'px-4 py-2 border-b border-[var(--border-widget)]'
          }`}
        >
          {KATEGORI_FORUM.map((kat) => {
            const active = selectedKategori === kat;
            return (
              <button
                key={kat}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectKategori(kat)}
                className={`min-h-[40px] px-3 py-1.5 rounded-full text-[11px] font-bold border whitespace-nowrap transition-colors duration-150 active:scale-95 shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)] glow-density-active'
                    : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border-[var(--border-widget)] hover:text-[var(--text-primary)]'
                }`}
              >
                {getKategoriShortLabel(kat)}
              </button>
            );
          })}
        </div>
      )}

      <span className="sr-only" aria-live="polite">
        {hotThreads.length} diskusi ditampilkan
      </span>

      {/* Konten Daftar */}
      {loading ? (
        skeletonRows
      ) : hotThreads.length === 0 ? (
        <div
          key={`empty-${selectedKategori}`}
          className={`empty-line-compact animate-fade-in ${useOpenCanvas ? 'px-1' : 'px-4'}`}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="truncate">
              {selectedKategori === 'Semua'
                ? 'Belum ada diskusi.'
                : `Kosong di ${getKategoriShortLabel(selectedKategori)}.`}
            </span>
          </span>
          {selectedKategori !== 'Semua' && (
            <button
              type="button"
              onClick={() => handleSelectKategori('Semua')}
              className="btn-ghost min-h-[40px] px-3 py-1.5 text-xs inline-flex items-center gap-1 shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          )}
        </div>
      ) : isSidebar ? (
        <div
          key={`sidebar-${selectedKategori}`}
          className="hover-dim-list divide-y divide-[var(--border-widget)] animate-fade-in"
        >
          {hotThreads.map((thread) => {
            const author = resolveAuthor(thread);
            const upvoteCount = Array.isArray(thread.upvotes) ? thread.upvotes.length : 0;
            const replyCount = commentCountMap[String(thread.id)] || 0;
            const isSolved = Boolean(
              thread.solution_comment_id || localSolutions?.[String(thread.id)]
            );
            const isPrivateMention = Boolean(thread.is_mention_only);
            const isModPost = !thread.is_anonymous && isModeratorEmail(thread.author_email);
            const { stripeCls, tintCls } = getHotRowAccentClasses({
              thread,
              isSolved,
              isPrivateMention,
              isModPost,
              openCanvas: false,
            });

            return (
              <article
                key={thread.id}
                role="button"
                tabIndex={0}
                onClick={() => handleOpenCard(thread, replyCount, isSolved)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenCard(thread, replyCount, isSolved);
                  }
                }}
                className={`hover-dim-item group pl-4 pr-3.5 py-2.5 flex items-center gap-2.5 transition-[opacity,background-color] duration-150 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-royal)] ${stripeCls} ${tintCls}`}
              >
                {author.isAnonymous ? (
                  <span
                    title={author.name}
                    className="w-7 h-7 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0"
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                  </span>
                ) : (
                  <SafeAvatar
                    src={author.avatarUrl}
                    alt={author.name}
                    className="w-7 h-7 rounded-full object-cover border border-[var(--border-solid)] shrink-0 bg-[var(--surface-1)]"
                    fallback={
                      <span className="w-7 h-7 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-[9.5px] font-extrabold inline-flex items-center justify-center shrink-0">
                        {getInitials(author.name)}
                      </span>
                    }
                  />
                )}

                <div className="flex-1 min-w-0">
                  <h4 className="text-xs font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 line-clamp-2 leading-snug">
                    {thread.judul}
                  </h4>
                  <div className="mt-1 flex items-center gap-2 text-[10.5px] text-[var(--text-muted)] tabular-nums">
                    <span
                      title={formatSupportLabel(upvoteCount)}
                      aria-label={formatSupportLabel(upvoteCount)}
                      className="inline-flex items-center gap-0.5 font-bold text-[var(--accent-royal)]"
                    >
                      <ArrowBigUp className="w-3.5 h-3.5" />
                      <span>{upvoteCount}</span>
                    </span>
                    <span
                      title={formatReplyTitle(replyCount)}
                      aria-label={formatReplyTitle(replyCount)}
                      className="inline-flex items-center gap-0.5"
                    >
                      <MessageSquare className="w-3 h-3" />
                      <span>{replyCount}</span>
                    </span>
                    {isPrivateMention && (
                      <Lock
                        title="Khusus Mention"
                        className="w-3 h-3 text-[var(--accent-indigo)] shrink-0"
                      />
                    )}
                    {isModPost && (
                      <ShieldCheck
                        title="Mod Kelas"
                        className="w-3 h-3 text-[var(--status-danger-text)] shrink-0"
                      />
                    )}
                    {isSolved && (
                      <CheckCircle2
                        title="Terjawab"
                        className="w-3 h-3 text-[var(--status-success-text)] shrink-0"
                      />
                    )}
                    {thread.is_pinned && (
                      <Pin
                        title="Disematkan"
                        className="w-3 h-3 text-[var(--accent-royal)] shrink-0"
                      />
                    )}
                  </div>
                </div>

                <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-transform duration-150 shrink-0" />
              </article>
            );
          })}
        </div>
      ) : (
        <div
          key={`list-${selectedKategori}`}
          className={`hover-dim-list animate-fade-in ${
            useOpenCanvas ? '' : 'divide-y divide-[var(--border-widget)]'
          }`}
        >
          {hotThreads.map((thread) => {
            const author = resolveAuthor(thread);
            const upvoteCount = Array.isArray(thread.upvotes) ? thread.upvotes.length : 0;
            const replyCount = commentCountMap[String(thread.id)] || 0;
            const isSolved = Boolean(
              thread.solution_comment_id || localSolutions?.[String(thread.id)]
            );
            const isPrivateMention = Boolean(thread.is_mention_only);
            const isModPost = !thread.is_anonymous && isModeratorEmail(thread.author_email);
            const attachmentLinks = parseAttachmentLinks(thread.link_lampiran);
            const attachmentSummary =
              attachmentLinks.length > 0 ? getAttachmentSummaryLabel(thread.link_lampiran) : '';
            const { stripeCls, tintCls } = getHotRowAccentClasses({
              thread,
              isSolved,
              isPrivateMention,
              isModPost,
              openCanvas: useOpenCanvas,
            });

            return (
              <article
                key={thread.id}
                role="button"
                tabIndex={0}
                onClick={() => handleOpenCard(thread, replyCount, isSolved)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenCard(thread, replyCount, isSolved);
                  }
                }}
                className={`hover-dim-item group flex items-start gap-2.5 transition-[opacity,background-color] duration-150 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-royal)] ${
                  useOpenCanvas ? 'pl-3.5 pr-2.5 py-3 -mx-1' : 'pl-4 pr-4 sm:pr-5 py-3'
                } ${stripeCls} ${tintCls}`}
              >
                {author.isAnonymous ? (
                  <span
                    title={author.name}
                    className="w-7 h-7 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0 mt-0.5"
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                  </span>
                ) : (
                  <SafeAvatar
                    src={author.avatarUrl}
                    alt={author.name}
                    className="w-7 h-7 rounded-full object-cover border border-[var(--border-solid)] shrink-0 bg-[var(--surface-1)] mt-0.5"
                    fallback={
                      <span className="w-7 h-7 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-[9.5px] font-extrabold inline-flex items-center justify-center shrink-0 mt-0.5">
                        {getInitials(author.name)}
                      </span>
                    }
                  />
                )}

                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="text-[11.5px] font-extrabold text-[var(--text-primary)] truncate">
                        {author.name}
                      </span>
                      <span
                        title={formatFullTimestamp(thread.created_at)}
                        className="text-[10.5px] text-[var(--text-muted)] shrink-0 tabular-nums"
                      >
                        · {formatTimeShort(thread.created_at)}
                      </span>
                      {thread.is_pinned && (
                        <Pin
                          title="Disematkan"
                          className="w-3 h-3 text-[var(--accent-royal)] shrink-0"
                        />
                      )}
                      {isSolved && (
                        <CheckCircle2
                          title="Terjawab"
                          className="w-3 h-3 text-[var(--status-success-text)] shrink-0"
                        />
                      )}
                      {thread.is_locked && (
                        <Lock
                          title="Dikunci"
                          className="w-3 h-3 text-[var(--status-warning-text)] shrink-0"
                        />
                      )}
                    </div>

                    {/* Maks. 2 pill per kartu: Status Khusus (Privat / Mod) + Kategori */}
                    <div className="flex items-center gap-1 shrink-0">
                      {isPrivateMention ? (
                        <span
                          title="Khusus Mention"
                          className="badge-indigo inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full"
                        >
                          <Lock className="w-2.5 h-2.5" />
                          <span className="hidden sm:inline">Privat</span>
                        </span>
                      ) : isModPost ? (
                        <span
                          title="Mod Kelas"
                          className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full"
                        >
                          <ShieldCheck className="w-2.5 h-2.5" />
                          <span className="hidden sm:inline">Mod</span>
                        </span>
                      ) : null}

                      <span
                        className={`text-[9.5px] font-bold px-1.5 py-0.2 rounded-full border shrink-0 ${getKategoriStyle(
                          thread.kategori
                        )}`}
                      >
                        {getKategoriShortLabel(thread.kategori)}
                      </span>
                    </div>
                  </div>

                  <h4 className="text-[13.5px] line-clamp-1 font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 leading-snug">
                    {thread.judul}
                  </h4>

                  <p className="text-xs text-[var(--text-secondary)] line-clamp-1 leading-relaxed">
                    <InlineFormattedSnippet
                      text={thread.konten}
                      mentionDirectory={mentionDirectory}
                    />
                  </p>

                  {/* Metadata sekunder polos bertitik (·) + tabular-nums */}
                  <div className="pt-0.5 flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                    <div className="flex items-center gap-1 min-w-0 tabular-nums">
                      <span className="shrink-0">
                        SMT {thread.semester || PORTAL_IDENTITY.activeSemester}
                      </span>
                      {thread.matkul && thread.matkul !== 'Umum' && (
                        <span className="truncate max-w-[120px] sm:max-w-[180px]">
                          · {thread.matkul}
                        </span>
                      )}
                      {attachmentLinks.length > 0 && (
                        <span
                          title={attachmentSummary}
                          className="inline-flex items-center gap-0.5 shrink-0"
                        >
                          · <Paperclip className="w-2.5 h-2.5" />
                          {attachmentLinks.length}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 font-bold text-[var(--text-secondary)] shrink-0 tabular-nums">
                      <span
                        title={formatSupportLabel(upvoteCount)}
                        aria-label={formatSupportLabel(upvoteCount)}
                        className="inline-flex items-center gap-0.5 text-[var(--accent-royal)]"
                      >
                        <ArrowBigUp className="w-3.5 h-3.5" />
                        <span>{upvoteCount}</span>
                      </span>
                      <span
                        title={formatReplyTitle(replyCount)}
                        aria-label={formatReplyTitle(replyCount)}
                        className="inline-flex items-center gap-0.5"
                      >
                        <MessageSquare className="w-3 h-3 text-[var(--text-muted)]" />
                        <span>{replyCount}</span>
                      </span>
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-transform duration-150" />
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default memo(ForumHotWidget);