import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  createDebouncedFn,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  readStorageJson,
  removeStorageKey,
  sanitizeAvatarUrl,
  sanitizePlainText,
  writeStorageJson,
} from '../utils/portalUtils';
import SafeAvatar from './SafeAvatar';
import {
  InlineFormattedSnippet,
  formatFullTimestamp,
  formatTimeShort,
  getAttachmentSummaryLabel,
  getInitials,
  getKategoriLabel,
  getKategoriStyle,
  parseAttachmentLinks,
} from '../utils/forumHelpers';
import {
  ArrowRight,
  CheckCircle2,
  Flame,
  Lock,
  MessageSquare,
  Paperclip,
  Pin,
  Sparkles,
} from 'lucide-react';

const HOT_FORUM_CACHE_KEY = 'sifp013_forum_hot_cache_v3';
const LEGACY_HOT_CACHE_KEY = 'sifp013_forum_hot_cache_v2';
const FULL_FORUM_CACHE_KEY_V3 = 'sifp013_forum_cache_v3';
const FULL_FORUM_CACHE_KEY_V2 = 'sifp013_forum_cache_v2';
const LEGACY_FORUM_CACHE_KEY = 'sifp013_forum_cache_v1';
const SOLUTIONS_STORAGE_KEY = 'sifp013_forum_solutions_v1';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const QUICK_CATEGORIES = ['Semua', 'Kisi-Kisi', 'Tanya Tugas', 'Catatan Materi'];
const THREAD_SELECT_COLUMNS =
  'id, author_email, author_name, kategori, semester, matkul, judul, konten, upvotes, is_pinned, is_locked, solution_comment_id, link_lampiran, created_at';
const EMPTY_MAP = {};

function sanitizeThreadSnapshot(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined || String(row.id).trim() === '') return null;

  return {
    id: row.id,
    author_email: normalizeEmail(row.author_email),
    author_name: sanitizePlainText(row.author_name || 'Mahasiswa', { maxLen: 120 }),
    cached_author_name: sanitizePlainText(row.cached_author_name || '', { maxLen: 120 }),
    cached_author_avatar: sanitizeAvatarUrl(row.cached_author_avatar || '') || null,
    kategori: sanitizePlainText(row.kategori || 'Diskusi', { maxLen: 60 }) || 'Diskusi',
    semester: Number(row.semester) || 3,
    matkul: sanitizePlainText(row.matkul || '', { maxLen: 100 }),
    judul: sanitizePlainText(row.judul || 'Diskusi Kelas', { maxLen: 180 }),
    konten: String(row.konten || '').slice(0, 1200),
    upvotes: Array.isArray(row.upvotes) ? row.upvotes : [],
    is_pinned: Boolean(row.is_pinned),
    is_locked: Boolean(row.is_locked),
    solution_comment_id: row.solution_comment_id ? String(row.solution_comment_id) : null,
    link_lampiran: typeof row.link_lampiran === 'string' ? row.link_lampiran.slice(0, 2000) : '',
    created_at: row.created_at || null,
  };
}

function buildCacheableThread(thread) {
  return {
    id: thread.id,
    author_name: thread.author_name,
    cached_author_name: thread.cached_author_name,
    cached_author_avatar: thread.cached_author_avatar,
    kategori: thread.kategori,
    semester: thread.semester,
    matkul: thread.matkul,
    judul: thread.judul,
    konten: thread.konten,
    upvotes: thread.upvotes,
    is_pinned: thread.is_pinned,
    is_locked: thread.is_locked,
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

function ForumHotWidget({ onOpenThread, onOpenForum, limit = 3 }) {
  const portalData = usePortalData();
  const mahasiswaMap = portalData?.mahasiswaMap || EMPTY_MAP;
  const safeLimit = Math.max(1, Math.min(12, Number(limit) || 3));

  const initialCache = useMemo(() => readCachedForumSnapshot(), []);
  const [threads, setThreads] = useState(() => initialCache?.threads || []);
  const [comments, setComments] = useState(() => initialCache?.comments || []);
  const [selectedKategori, setSelectedKategori] = useState('Semua');
  const [localSolutions, setLocalSolutions] = useState(() => {
    const raw = readStorageJson(SOLUTIONS_STORAGE_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  });
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);

  const lastFetchRef = useRef(0);
  const fetchSeqRef = useRef(0);
  const isMountedRef = useRef(true);
  const mahasiswaMapRef = useRef(mahasiswaMap);

  useEffect(() => {
    mahasiswaMapRef.current = mahasiswaMap;
  }, [mahasiswaMap]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchHotForumData = useCallback(async () => {
    if (!isSupabaseConfigured) {
      if (isMountedRef.current) setLoading(false);
      return;
    }

    const seq = ++fetchSeqRef.current;
    lastFetchRef.current = Date.now();

    try {
      const { data: threadRows, error: threadErr } = await supabase
        .from('forum_threads')
        .select(THREAD_SELECT_COLUMNS)
        .order('created_at', { ascending: false })
        .limit(36);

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
          const mhs = clean.author_email ? currentMap[clean.author_email] : null;
          return {
            ...clean,
            cached_author_name: sanitizePlainText(
              mhs?.nickname || mhs?.username || clean.author_name || mhs?.nama || 'Mahasiswa',
              { maxLen: 120 }
            ),
            cached_author_avatar: sanitizeAvatarUrl(mhs?.avatar_url || '') || null,
          };
        })
        .filter(Boolean);

      setThreads(nextThreads);

      // Minimalisasi data UU PDP: simpan cache tanpa author_email mentah
      const cacheableThreads = nextThreads.map(buildCacheableThread);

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
      const { data: commentRows, error: commentErr } = await supabase
        .from('forum_comments')
        .select('id, thread_id')
        .in('thread_id', threadIds);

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
  }, []);

  useEffect(() => {
    fetchHotForumData();

    const debouncedFetch = createDebouncedFn(fetchHotForumData, 400);

    const setupChannel = () => {
      if (!isSupabaseConfigured) return null;
      return supabase
        .channel(`beranda-forum-hot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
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

    let channel = setupChannel();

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
      } else if (e.key === SOLUTIONS_STORAGE_KEY) {
        const raw = readStorageJson(SOLUTIONS_STORAGE_KEY, {});
        setLocalSolutions(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {});
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('profil-updated', debouncedFetch);
    window.addEventListener('sifp013-roster-updated', debouncedFetch);

    return () => {
      debouncedFetch.cancel();
      unsubForumEvent();
      unsubProfileEvent();
      unsubAnggotaEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('profil-updated', debouncedFetch);
      window.removeEventListener('sifp013-roster-updated', debouncedFetch);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchHotForumData]);

  const commentCountMap = useMemo(() => {
    const counts = {};
    for (let i = 0; i < comments.length; i += 1) {
      const tid = String(comments[i].thread_id);
      counts[tid] = (counts[tid] || 0) + 1;
    }
    return counts;
  }, [comments]);

  const hotThreads = useMemo(() => {
    const now = Date.now();
    const filtered =
      selectedKategori === 'Semua'
        ? threads
        : threads.filter((t) => t.kategori === selectedKategori);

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
  }, [threads, selectedKategori, commentCountMap, safeLimit]);

  const resolveAuthor = useCallback(
    (thread) => {
      const email = normalizeEmail(thread?.author_email);
      const mhs = email ? mahasiswaMap[email] : null;
      const rawName =
        mhs?.nickname ||
        mhs?.username ||
        thread?.cached_author_name ||
        thread?.author_name ||
        mhs?.nama ||
        'Mahasiswa';
      const rawAvatar = mhs?.avatar_url || thread?.cached_author_avatar || '';

      return {
        name: sanitizePlainText(rawName, { maxLen: 120 }) || 'Mahasiswa',
        avatarUrl: sanitizeAvatarUrl(rawAvatar) || null,
      };
    },
    [mahasiswaMap]
  );

  const handleOpenCard = useCallback(
    (threadId) => {
      if (onOpenThread) {
        onOpenThread(threadId);
      } else {
        onOpenForum?.();
      }
    },
    [onOpenThread, onOpenForum]
  );

  return (
    <section className="card-elevated rounded-2xl border border-[#D3E1F0] p-5 sm:p-6 space-y-4 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/40 flex items-center justify-center shrink-0 shadow-2xs">
            <Flame className="w-5 h-5 text-[#38BDF8]" />
          </div>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2 className="text-base sm:text-lg font-extrabold text-[#0B1324] truncate">
              Diskusi Forum
            </h2>
            <span className="inline-flex items-center gap-1 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD]">
              <Sparkles className="w-3 h-3 text-[#0EA5E9]" />
              <span>Teraktif</span>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 ml-auto sm:ml-0">
          {threads.length > 0 && (
            <div className="hidden md:flex items-center gap-1 bg-[#E8F0F8] border border-[#D3E1F0] p-1 rounded-xl">
              {QUICK_CATEGORIES.map((kat) => {
                const active = selectedKategori === kat;
                return (
                  <button
                    key={kat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedKategori(kat)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                      active
                        ? 'bg-[#0A1326] text-[#7DD3FC] shadow-2xs'
                        : 'text-[#334155] hover:text-[#0B1324]'
                    }`}
                  >
                    {getKategoriLabel(kat)}
                  </button>
                );
              })}
            </div>
          )}

          {onOpenForum && (
            <button
              type="button"
              onClick={onOpenForum}
              className="group px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:opacity-95 text-[#7DD3FC] border border-[#38BDF8]/40 text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs transition-all duration-200 active:scale-[0.98] shrink-0 cursor-pointer"
            >
              <span>Lihat Forum</span>
              <ArrowRight className="w-3.5 h-3.5 text-[#38BDF8] group-hover:translate-x-0.5 transition-transform" />
            </button>
          )}
        </div>
      </div>

      {threads.length > 0 && (
        <div className="flex md:hidden items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {QUICK_CATEGORIES.map((kat) => {
            const active = selectedKategori === kat;
            return (
              <button
                key={kat}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedKategori(kat)}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border transition shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/50'
                    : 'bg-[#E8F0F8] text-[#334155] border-[#D3E1F0]'
                }`}
              >
                {getKategoriLabel(kat)}
              </button>
            );
          })}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5" aria-hidden="true">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="bg-white rounded-2xl border border-[#D3E1F0] p-4 space-y-3 animate-pulse"
            >
              <div className="flex items-center justify-between">
                <div className="h-5 w-20 rounded-full bg-[#E8F0F8]" />
                <div className="h-4 w-12 rounded bg-[#E8F0F8]" />
              </div>
              <div className="h-4 w-4/5 rounded bg-[#E8F0F8]" />
              <div className="h-3 w-full rounded bg-[#E8F0F8]" />
              <div className="pt-2.5 border-t border-[#E8F0F8] flex items-center justify-between">
                <div className="h-5 w-24 rounded-full bg-[#E8F0F8]" />
                <div className="h-4 w-14 rounded bg-[#E8F0F8]" />
              </div>
            </div>
          ))}
        </div>
      ) : hotThreads.length === 0 ? (
        <div className="px-4 py-3.5 rounded-xl border border-dashed border-[#B8CCE0] bg-[#F3F7FC] flex flex-wrap items-center justify-between gap-2.5">
          <span className="text-xs font-semibold text-[#334155]">
            {selectedKategori === 'Semua'
              ? 'Belum ada diskusi.'
              : `Belum ada topik di ${getKategoriLabel(selectedKategori)}.`}
          </span>
          {selectedKategori !== 'Semua' ? (
            <button
              type="button"
              onClick={() => setSelectedKategori('Semua')}
              className="px-3 py-1.5 rounded-xl bg-white hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-xs font-bold cursor-pointer transition"
            >
              Reset Filter
            </button>
          ) : (
            onOpenForum && (
              <button
                type="button"
                onClick={onOpenForum}
                className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:opacity-95 text-[#7DD3FC] border border-[#38BDF8]/40 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <MessageSquare className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Buat Topik</span>
              </button>
            )
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {hotThreads.map((thread, idx) => {
            const author = resolveAuthor(thread);
            const upvoteCount = Array.isArray(thread.upvotes) ? thread.upvotes.length : 0;
            const replyCount = commentCountMap[String(thread.id)] || 0;
            const isSolved = Boolean(
              thread.solution_comment_id || localSolutions?.[String(thread.id)]
            );
            const attachmentLinks = parseAttachmentLinks(thread.link_lampiran);
            const attachmentSummary =
              attachmentLinks.length > 0 ? getAttachmentSummaryLabel(thread.link_lampiran) : '';

            return (
              <article
                key={thread.id}
                role="button"
                tabIndex={0}
                onClick={() => handleOpenCard(thread.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenCard(thread.id);
                  }
                }}
                style={{ animationDelay: `${Math.min(idx, 5) * 35}ms` }}
                className={`animate-card-enter group bg-white rounded-2xl border p-4 flex flex-col justify-between transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/45 ${
                  thread.is_pinned
                    ? 'border-[#38BDF8]/75 bg-gradient-to-br from-[#F0F9FF]/65 to-white hover:border-[#0284C7]'
                    : 'border-[#D3E1F0] hover:border-[#38BDF8]/75'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-1.5 mb-2">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${getKategoriStyle(
                          thread.kategori
                        )}`}
                      >
                        {getKategoriLabel(thread.kategori)}
                      </span>
                      <span className="text-[10px] font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-1.5 py-0.5 rounded-md shrink-0">
                        SMT {thread.semester || 3}
                      </span>
                      {thread.matkul && thread.matkul !== 'Umum' && (
                        <span
                          title={thread.matkul}
                          className="text-[10px] font-semibold bg-[#F3F7FC] text-[#334155] border border-[#D3E1F0] px-1.5 py-0.5 rounded-md truncate"
                        >
                          {thread.matkul}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {attachmentLinks.length > 0 && (
                        <span
                          title={attachmentSummary}
                          className="px-1.5 py-0.5 rounded-full bg-[#E8F0F8] text-[#334155] border border-[#D3E1F0] text-[9px] font-extrabold inline-flex items-center gap-0.5"
                        >
                          <Paperclip className="w-2.5 h-2.5 text-[#0EA5E9]" />
                          <span className="tabular-nums">{attachmentLinks.length}</span>
                        </span>
                      )}
                      {isSolved && (
                        <span
                          title="Terjawab"
                          className="p-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                        </span>
                      )}
                      {thread.is_locked && (
                        <span
                          title="Dikunci"
                          className="p-1 rounded-full bg-[#E8F0F8] text-[#334155] border border-[#B8CCE0]"
                        >
                          <Lock className="w-3 h-3" />
                        </span>
                      )}
                      {thread.is_pinned && (
                        <span
                          title="Disematkan"
                          className="p-1 rounded-full bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/35"
                        >
                          <Pin className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                  </div>

                  <h3 className="text-sm font-extrabold text-[#0B1324] group-hover:text-[#0369A1] transition line-clamp-2 leading-snug">
                    {thread.judul}
                  </h3>

                  <p className="text-xs text-[#334155] mt-1.5 line-clamp-2 leading-relaxed">
                    <InlineFormattedSnippet text={thread.konten} />
                  </p>
                </div>

                <div className="mt-3 pt-2.5 border-t border-[#E8F0F8] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <SafeAvatar
                      src={author.avatarUrl}
                      alt={author.name}
                      className="w-5 h-5 rounded-full object-cover border border-[#D3E1F0] shrink-0 bg-white"
                      fallback={
                        <span className="w-5 h-5 rounded-full bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/35 text-[9px] font-extrabold inline-flex items-center justify-center shrink-0">
                          {getInitials(author.name)}
                        </span>
                      }
                    />
                    <span className="text-[11px] font-bold text-[#0B1324] truncate">
                      {author.name}
                    </span>
                    <span
                      title={formatFullTimestamp(thread.created_at)}
                      className="text-[10px] text-[#64748B] shrink-0"
                    >
                      • {formatTimeShort(thread.created_at)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-[11px] font-bold text-[#334155] shrink-0 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Flame className="w-3 h-3 text-[#0EA5E9]" />
                      <span>{upvoteCount}</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare className="w-3 h-3 text-[#64748B]" />
                      <span>{replyCount}</span>
                    </span>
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