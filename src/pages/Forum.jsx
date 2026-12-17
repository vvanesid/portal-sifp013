import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import SafeAvatar from '../components/SafeAvatar';
import ContributorBadge from '../components/ContributorBadge';
import ForumLeaderboardBar from '../components/ForumLeaderboardBar';
import ForumHotWidget from '../components/ForumHotWidget';
import {
  PORTAL_EVENTS,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  readStorageJson,
  removeStorageKey,
  sanitizeAvatarUrl,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  writeSecureStorageJson,
  writeStorageJson,
} from '../utils/portalUtils';
import { buildContributorMap } from '../utils/contributorUtils';
import {
  getActiveMentionQuery,
  resolveMentionedEmails,
  sendForumNotifications,
} from '../utils/mentionHelper';
import {
  DEFAULT_FORUM_CATEGORY,
  InlineFormattedSnippet,
  KATEGORI_FORUM,
  MAX_ATTACHMENTS,
  MediaGallery,
  ThreadSquareThumbnail,
  UPLOAD_PLATFORMS,
  formatFullTimestamp,
  formatTimeAgo,
  getInitials,
  getKategoriLabel,
  getKategoriShortLabel,
  getKategoriStyle,
  getKategoriVisualMeta,
  normalizeAgreeEmails,
  normalizeForumCategory,
  parseMediaInfo,
  validateAttachmentLinks,
  validateThirdPartyMediaUrl,
} from '../utils/forumHelpers';
import {
  AlertCircle,
  ArrowBigUp,
  ArrowRight,
  AtSign,
  Bold,
  Bookmark,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Code,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Filter,
  Flame,
  HelpCircle,
  Link2,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  Paperclip,
  Pin,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Trash2,
  UploadCloud,
  UserCheck,
  X,
} from 'lucide-react';

const ThreadDetailModal = lazy(() => import('../components/ThreadDetailModal'));

const DRAFT_STORAGE_KEY = 'sifp013_forum_draft_v1';
const LOCAL_AGREES_KEY = 'sifp013_forum_agrees_v2';
const FORUM_CACHE_KEY = 'sifp013_forum_cache_v3';
const FORUM_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const BOOKMARKS_STORAGE_KEY = 'sifp013_forum_bookmarks_v1';
const SOLUTIONS_STORAGE_KEY = 'sifp013_forum_solutions_v1';
const REACTIONS_STORAGE_KEY = 'sifp013_forum_reactions_v1';
const LAST_VISIT_STORAGE_KEY = 'sifp013_forum_last_visit_v1';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';

const THREAD_SELECT_COLUMNS =
  'id, author_email, author_name, kategori, matkul, judul, konten, link_lampiran, upvotes, is_pinned, created_at, semester, is_locked, reactions, solution_comment_id, is_anonymous, is_mention_only, mentioned_emails';
const COMMENT_COLUMNS =
  'id, thread_id, parent_id, author_email, author_name, konten, is_solution, agrees, created_at, is_anonymous';

const INITIAL_THREAD_LIMIT = 12;
const THREAD_PAGE_STEP = 12;
const MAX_JUDUL_LENGTH = 140;
const MAX_KONTEN_LENGTH = 5000;
const MAX_COMMENT_LENGTH = 3000;
const POST_COOLDOWN_MS = 5000;
const COMMENT_COOLDOWN_MS = 2500;
const EMPTY_ARRAY = [];

const MONTH_ABBR_ID = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MEI',
  'JUN',
  'JUL',
  'AGU',
  'SEP',
  'OKT',
  'NOV',
  'DES',
];

const QUICK_POST_TEMPLATES = [
  {
    id: 'tanya',
    label: 'Tanya Jawab',
    kategori: 'Tanya Jawab',
    judul: '[Tanya] ',
    konten: '**Topik:** \n**Kendala:** \n**Sudah dicoba:** ',
  },
  {
    id: 'info',
    label: 'Berbagi Info',
    kategori: 'Berbagi Info',
    judul: '[Info] ',
    konten: '**Ringkasan info:**\n• Poin 1\n• Poin 2\n\n> Catatan: ',
  },
  {
    id: 'diskusi',
    label: 'Diskusi Umum',
    kategori: 'Diskusi Umum',
    judul: '',
    konten: '**Topik diskusi:** \n**Pendapat awal:** ',
  },
];

function sanitizeForumInput(rawVal, maxLen, preserveNewlines = true) {
  return sanitizePlainText(rawVal, { maxLen, preserveNewlines });
}

function sanitizeThreadParam(rawParam) {
  if (!rawParam || typeof rawParam !== 'string') return null;
  const clean = sanitizePlainText(rawParam, { maxLen: 64, preserveNewlines: false });
  if (!clean || !/^[a-zA-Z0-9_-]+$/.test(clean)) return null;
  return clean;
}

function normalizeEmailArray(rawArr) {
  if (!Array.isArray(rawArr)) return [];
  const unique = new Set();
  for (let i = 0; i < rawArr.length; i += 1) {
    const clean = normalizeEmail(rawArr[i]);
    if (clean) unique.add(clean);
  }
  return Array.from(unique);
}

function formatSafeDbError(err, fallbackMsg) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('row-level security') || msg.includes('permission') || msg.includes('42501')) {
    return `${fallbackMsg} (izin ditolak).`;
  }
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout')) {
    return `${fallbackMsg} (gangguan koneksi).`;
  }
  return fallbackMsg;
}

function sanitizeMahasiswaMapSnapshot(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const cleanMap = {};
  Object.entries(rawMap).forEach(([key, m]) => {
    if (!m || typeof m !== 'object') return;
    const cleanEmail = normalizeEmail(m.email || key);
    if (!cleanEmail) return;
    cleanMap[cleanEmail] = {
      email: cleanEmail,
      nim: sanitizeForumInput(m.nim || '', 30, false),
      nama: sanitizeForumInput(m.nama || '', 120, false),
      nickname: sanitizeForumInput(m.nickname || '', 50, false),
      username: sanitizeForumInput(m.username || '', 50, false),
      avatar_url: sanitizeAvatarUrl(m.avatar_url),
    };
  });
  return cleanMap;
}

function buildCacheableThreadRow(row) {
  if (!row || typeof row !== 'object') return null;
  const isAnonymous = Boolean(row.is_anonymous);
  return {
    ...row,
    author_email: isAnonymous ? '' : normalizeEmail(row.author_email),
    author_name: isAnonymous ? 'Mahasiswa Anonim' : row.author_name,
    kategori: normalizeForumCategory(row.kategori),
    is_anonymous: isAnonymous,
    is_mention_only: Boolean(row.is_mention_only),
    mentioned_emails: normalizeEmailArray(row.mentioned_emails),
  };
}

function buildCacheableCommentRow(row) {
  if (!row || typeof row !== 'object') return null;
  const isAnonymous = Boolean(row.is_anonymous);
  return {
    ...row,
    author_email: isAnonymous ? '' : normalizeEmail(row.author_email),
    author_name: isAnonymous ? 'Mahasiswa Anonim' : row.author_name,
    is_anonymous: isAnonymous,
  };
}

function readForumCache() {
  const raw = readSecureStorageJson(FORUM_CACHE_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.cachedAt && Date.now() - Number(raw.cachedAt) > FORUM_CACHE_TTL_MS) {
    return null;
  }
  return {
    threads: Array.isArray(raw.threads) ? raw.threads : [],
    comments: Array.isArray(raw.comments) ? raw.comments : [],
    matkulList: Array.isArray(raw.matkulList) ? raw.matkulList : [],
    mahasiswaMap: sanitizeMahasiswaMapSnapshot(raw.mahasiswaMap),
    daftarSemester: Array.isArray(raw.daftarSemester) ? raw.daftarSemester : [1, 2, 3],
    aktifSmt: Number(raw.aktifSmt) || 3,
  };
}

function readJsonMap(key, fallback) {
  const raw = readStorageJson(key, null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : fallback;
}

function readBookmarks() {
  const raw = readStorageJson(BOOKMARKS_STORAGE_KEY, []);
  return Array.isArray(raw) ? raw.map(String) : [];
}

function readLastVisitTimestamp() {
  try {
    const val = Number(localStorage.getItem(LAST_VISIT_STORAGE_KEY) || 0);
    return Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

function formatDeadlineBox(deadlineStr) {
  if (!deadlineStr) {
    return {
      month: 'TGS',
      day: '--',
      statusLabel: 'Aktif',
      statusCls: 'badge-royal',
    };
  }
  const date = new Date(deadlineStr);
  if (Number.isNaN(date.getTime())) {
    return {
      month: 'TGS',
      day: '--',
      statusLabel: 'Aktif',
      statusCls: 'badge-royal',
    };
  }

  const diffMs = date.getTime() - Date.now();
  const diffHours = diffMs / 3600000;
  const diffDays = Math.ceil(diffHours / 24);

  let statusLabel = `${diffDays}h lagi`;
  let statusCls = 'badge-royal';
  if (diffHours <= 24) {
    statusLabel = diffHours <= 6 ? 'Mendesak' : 'Hari ini';
    statusCls = 'badge-danger';
  } else if (diffDays === 1) {
    statusLabel = 'Besok';
    statusCls = 'badge-warning';
  } else if (diffDays <= 3) {
    statusLabel = `${diffDays}h lagi`;
    statusCls = 'badge-warning';
  }

  return {
    month: MONTH_ABBR_ID[date.getMonth()] || 'BLN',
    day: String(date.getDate()).padStart(2, '0'),
    statusLabel,
    statusCls,
  };
}

const AgendaKelasCard = memo(function AgendaKelasCard({
  activeTugasList = EMPTY_ARRAY,
  urgentTugasCount = 0,
  onOpenTugas,
}) {
  const upcomingTasks = useMemo(
    () => (Array.isArray(activeTugasList) ? activeTugasList.slice(0, 3) : []),
    [activeTugasList]
  );

  return (
    <section className="surface-card rounded-2xl overflow-hidden animate-fade-in">
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg badge-info flex items-center justify-center shrink-0">
            <Calendar className="w-3.5 h-3.5" />
          </div>
          <h3 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
            Agenda Kelas
          </h3>
          {urgentTugasCount > 0 && (
            <span className="badge-danger text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full tabular-nums shrink-0">
              {urgentTugasCount}
            </span>
          )}
        </div>

        {onOpenTugas && (
          <button
            type="button"
            onClick={onOpenTugas}
            className="group inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-extrabold text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-200 cursor-pointer shrink-0"
          >
            <span>Lihat semua</span>
            <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" />
          </button>
        )}
      </div>

      {upcomingTasks.length === 0 ? (
        <div className="px-4 py-4 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--text-muted)]">
            Tidak ada tenggat aktif.
          </span>
          {onOpenTugas && (
            <button
              type="button"
              onClick={onOpenTugas}
              className="btn-ghost px-2.5 py-1 text-[11px] font-bold"
            >
              Buka Tugas
            </button>
          )}
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-subtle)]">
          {upcomingTasks.map((task) => {
            const box = formatDeadlineBox(task.deadline);
            return (
              <button
                key={task.id}
                type="button"
                onClick={onOpenTugas}
                className="group w-full px-3.5 py-2.5 flex items-center gap-3 text-left hover:bg-[var(--bg-subtle)] transition-colors duration-200 cursor-pointer"
              >
                <div className="w-11 h-11 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-strong)] flex flex-col items-center justify-center shrink-0">
                  <span className="text-[9px] font-extrabold tracking-wider text-[var(--accent-indigo)] leading-none">
                    {box.month}
                  </span>
                  <span className="text-sm font-black text-[var(--text-primary)] leading-tight tabular-nums">
                    {box.day}
                  </span>
                </div>

                <div className="flex-1 min-w-0">
                  <p className="text-xs font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] truncate leading-snug transition-colors duration-200">
                    {task.judul}
                  </p>
                  <div className="mt-1 flex items-center gap-1.5 min-w-0">
                    <span className="text-[10.5px] font-semibold text-[var(--text-muted)] truncate">
                      {task.matkul || 'Umum'}
                    </span>
                    <span
                      className={`text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0 ${box.statusCls}`}
                    >
                      {box.statusLabel}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
});

function ForumStreamSkeleton() {
  return (
    <div className="space-y-3" aria-hidden="true">
      {[1, 2, 3, 4].map((idx) => (
        <div
          key={idx}
          className="surface-card rounded-2xl p-3.5 sm:p-4 flex items-start gap-3.5"
        >
          <div className="w-16 h-16 sm:w-24 sm:h-24 rounded-xl skeleton-shimmer shrink-0" />
          <div className="flex-1 min-w-0 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="h-4 w-4/5 rounded skeleton-shimmer" />
              <div className="w-6 h-6 rounded-full skeleton-shimmer shrink-0" />
            </div>
            <div className="flex items-center gap-1.5">
              <div className="h-4 w-16 rounded-full skeleton-shimmer" />
              <div className="h-4 w-12 rounded-full skeleton-shimmer" />
              <div className="h-4 w-24 rounded-full skeleton-shimmer" />
            </div>
            <div className="pt-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full skeleton-shimmer" />
                <div className="h-3 w-24 rounded skeleton-shimmer" />
              </div>
              <div className="flex items-center gap-2">
                <div className="h-6 w-16 rounded-full skeleton-shimmer" />
                <div className="h-6 w-14 rounded-full skeleton-shimmer" />
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

const ThreadHorizontalCard = memo(function ThreadHorizontalCard({
  thread,
  authorInfo,
  isUpvoted,
  upvoteCount,
  replyCount,
  isBookmarked,
  hasSolution,
  isNewSinceVisit,
  isAdmin,
  onOpen,
  onToggleUpvote,
  onToggleBookmark,
  onShare,
  onDelete,
}) {
  const isAnonymous = Boolean(thread.is_anonymous);
  const isMentionOnly = Boolean(thread.is_mention_only);

  return (
    <article
      role="button"
      tabIndex={0}
      onClick={() => onOpen(thread)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(thread);
        }
      }}
      className={`group surface-card rounded-2xl p-3.5 sm:p-4 flex items-start gap-3 sm:gap-4 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xs cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] ${
        thread.is_pinned
          ? 'border-[var(--accent-royal-border)] bg-[var(--accent-royal-soft)]/45 hover:bg-[var(--accent-royal-soft)]/70'
          : isMentionOnly
          ? 'border-[var(--accent-indigo-border)] bg-[var(--accent-indigo-soft)]/40 hover:bg-[var(--accent-indigo-soft)]/65'
          : 'hover:border-[var(--accent-royal-border)]'
      }`}
    >
      {/* Sisi Kiri: Thumbnail Persegi Membulat */}
      <div className="hidden sm:block shrink-0">
        <ThreadSquareThumbnail
          rawLinkLampiran={thread.link_lampiran}
          kategori={thread.kategori}
          semester={thread.semester}
          compact={false}
        />
      </div>
      <div className="sm:hidden shrink-0">
        <ThreadSquareThumbnail
          rawLinkLampiran={thread.link_lampiran}
          kategori={thread.kategori}
          semester={thread.semester}
          compact
        />
      </div>

      {/* Sisi Kanan: Judul + Bookmark/Terjawab, Pill Tag, Penulis + Statistik */}
      <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
        {/* Baris Atas: Judul + Aksi Pojok Kanan */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <h3 className="text-[14px] sm:text-[15.5px] font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-200 line-clamp-2 leading-snug">
              {thread.is_pinned && (
                <Pin
                  title="Disematkan"
                  className="w-3.5 h-3.5 inline-block mr-1 -mt-0.5 text-[var(--accent-royal)]"
                />
              )}
              {thread.is_locked && (
                <Lock
                  title="Dikunci"
                  className="w-3.5 h-3.5 inline-block mr-1 -mt-0.5 text-[#D97706] dark:text-[#FBBF24]"
                />
              )}
              {thread.judul}
            </h3>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {hasSolution && (
              <span
                title="Terjawab"
                className="badge-success inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold"
              >
                <CheckCircle2 className="w-3 h-3" />
                <span className="hidden sm:inline">Terjawab</span>
              </span>
            )}

            {/* Avatar Penulis Ringkas di Pojok Kanan Atas (Mobile Compact) */}
            <div className="sm:hidden" title={authorInfo.displayName}>
              {isAnonymous ? (
                <span className="w-6 h-6 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center">
                  <EyeOff className="w-3 h-3" />
                </span>
              ) : (
                <SafeAvatar
                  src={authorInfo.avatarUrl}
                  alt={authorInfo.displayName}
                  className="w-6 h-6 rounded-full object-cover border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  fallback={
                    <span className="w-6 h-6 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/35 text-[9px] font-extrabold inline-flex items-center justify-center">
                      {getInitials(authorInfo.displayName)}
                    </span>
                  }
                />
              )}
            </div>

            <button
              type="button"
              aria-pressed={isBookmarked}
              onClick={(e) => onToggleBookmark(e, thread.id)}
              aria-label={isBookmarked ? 'Hapus dari tersimpan' : 'Simpan diskusi'}
              className={`p-1.5 rounded-full transition-colors duration-200 active:scale-95 cursor-pointer ${
                isBookmarked
                  ? 'text-[var(--accent-royal)] bg-[var(--accent-royal-soft)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-current' : ''}`} />
            </button>
          </div>
        </div>

        {/* Baris Tengah: Deretan Pill Tag Ringkas (Privasi, Kategori, SMT, Matkul) */}
        <div className="flex flex-wrap items-center gap-1.5">
          {isMentionOnly && (
            <span
              title="Hanya dapat dilihat oleh pembuat, admin, dan mahasiswa yang di-mention"
              className="badge-indigo inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full"
            >
              <Lock className="w-2.5 h-2.5" />
              <span>Khusus Mention</span>
            </span>
          )}

          <span
            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getKategoriStyle(
              thread.kategori
            )}`}
          >
            {getKategoriShortLabel(thread.kategori)}
          </span>

          <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums">
            SMT {thread.semester || 3}
          </span>

          {thread.matkul && thread.matkul !== 'Umum' && (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)] truncate max-w-[160px] sm:max-w-[200px]">
              {thread.matkul}
            </span>
          )}

          {isNewSinceVisit && (
            <span className="badge-royal text-[9.5px] font-extrabold uppercase tracking-wider px-1.5 py-0.2 rounded-full">
              Baru
            </span>
          )}
        </div>

        {/* Baris Bawah: Profil Penulis (Kiri) + Statistik Ringkas (Kanan) */}
        <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
          {/* Penulis & Waktu Relatif */}
          <div className="flex items-center gap-1.5 min-w-0">
            <div className="hidden sm:block shrink-0">
              {isAnonymous ? (
                <span className="w-6 h-6 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center">
                  <EyeOff className="w-3.5 h-3.5" />
                </span>
              ) : (
                <SafeAvatar
                  src={authorInfo.avatarUrl}
                  alt={authorInfo.displayName}
                  className="w-6 h-6 rounded-full object-cover border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  fallback={
                    <span className="w-6 h-6 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/35 text-[9px] font-extrabold inline-flex items-center justify-center">
                      {getInitials(authorInfo.displayName)}
                    </span>
                  }
                />
              )}
            </div>
            <span className="text-[11.5px] font-extrabold text-[var(--text-primary)] truncate max-w-[125px] sm:max-w-[155px]">
              {authorInfo.displayName}
            </span>
            {isAnonymous && isAdmin && authorInfo.realName && (
              <span
                title={`Identitas asli (Moderasi Admin): ${authorInfo.realName}`}
                className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0"
              >
                <ShieldCheck className="w-2.5 h-2.5" />
                <span className="truncate max-w-[95px]">{authorInfo.realName}</span>
              </span>
            )}
            {!isAnonymous && (
              <div className="hidden sm:inline-flex">
                <ContributorBadge
                  points={authorInfo.points}
                  email={thread.author_email}
                  compact
                />
              </div>
            )}
            <span
              title={formatFullTimestamp(thread.created_at)}
              className="text-[11px] text-[var(--text-muted)] shrink-0"
            >
              · {formatTimeAgo(thread.created_at)}
            </span>
          </div>

          {/* Statistik & Aksi Cepat */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              aria-pressed={isUpvoted}
              onClick={(e) => onToggleUpvote(e, thread)}
              aria-label="Upvote diskusi"
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold border transition-colors duration-200 active:scale-95 cursor-pointer tabular-nums ${
                isUpvoted
                  ? 'bg-[var(--accent-royal)] text-white border-transparent shadow-2xs'
                  : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-subtle)]'
              }`}
            >
              <ArrowBigUp className={`w-3.5 h-3.5 ${isUpvoted ? 'fill-current' : ''}`} />
              <span>{upvoteCount}</span>
              <span className="hidden xl:inline font-bold">Upvotes</span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpen(thread);
              }}
              aria-label="Lihat komentar"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-bold text-[var(--text-secondary)] hover:text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-200 active:scale-95 cursor-pointer tabular-nums"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>{replyCount}</span>
              <span className="hidden xl:inline">Komentar</span>
            </button>

            <button
              type="button"
              onClick={(e) => onShare(e, thread)}
              aria-label="Salin link diskusi"
              className="hidden sm:inline-flex p-1.5 rounded-full text-[var(--text-muted)] hover:text-[var(--accent-royal)] hover:bg-[var(--bg-muted)] transition-colors duration-200 active:scale-95 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(thread);
                }}
                aria-label="Hapus thread"
                className="p-1.5 rounded-full text-[var(--text-muted)] hover:text-[#E11D48] dark:hover:text-[#FB7185] hover:bg-rose-500/12 transition-colors duration-200 active:scale-95 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
});

export default function Forum({
  userEmail,
  isAdmin,
  showAlert,
  showConfirm,
  requireLogin,
  focusedThreadId,
  onClearFocusedThread,
}) {
  const portalData = usePortalData();
  const activeTugasList = portalData?.activeTugasList || EMPTY_ARRAY;
  const urgentTugasCount = portalData?.urgentTugasCount || 0;
  const navigateToRoute = portalData?.navigateToRoute;

  const isGuest = !userEmail;
  const normalizedUserEmail = normalizeEmail(userEmail);
  const initialCache = useMemo(() => (isGuest ? null : readForumCache()), [isGuest]);
  const previousVisitRef = useRef(readLastVisitTimestamp());

  const [threads, setThreads] = useState(() => initialCache?.threads || []);
  const [comments, setComments] = useState(() => initialCache?.comments || []);
  const [matkulList, setMatkulList] = useState(() => initialCache?.matkulList || []);
  const [mahasiswaMap, setMahasiswaMap] = useState(() => initialCache?.mahasiswaMap || {});
  const [daftarSemester, setDaftarSemester] = useState(
    () => initialCache?.daftarSemester || [1, 2, 3]
  );
  const [aktifSmt, setAktifSmt] = useState(() => initialCache?.aktifSmt || 3);
  const [currentUserName, setCurrentUserName] = useState('');
  const [loading, setLoading] = useState(() => !isGuest && !initialCache && isSupabaseConfigured);
  const [refreshing, setRefreshing] = useState(false);
  const [votingThreadId, setVotingThreadId] = useState(null);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_THREAD_LIMIT);
  const [bookmarkedIds, setBookmarkedIds] = useState(() => readBookmarks());
  const [solutionsMap, setSolutionsMap] = useState(() => readJsonMap(SOLUTIONS_STORAGE_KEY, {}));
  const [reactionsMap, setReactionsMap] = useState(() => readJsonMap(REACTIONS_STORAGE_KEY, {}));
  const [lightboxMedia, setLightboxMedia] = useState(null);
  const [localAgrees, setLocalAgrees] = useState(() => readJsonMap(LOCAL_AGREES_KEY, {}));

  // Mode Feed, Filter, Sort & Search
  const [filterKategori, setFilterKategori] = useState('Semua');
  const [filterSemester, setFilterSemester] = useState('Semua');
  const [filterMatkul, setFilterMatkul] = useState('Semua');
  const [onlyMyThreads, setOnlyMyThreads] = useState(false);
  const [onlyMentionedMe, setOnlyMentionedMe] = useState(false);
  const [onlyBookmarked, setOnlyBookmarked] = useState(false);
  const [onlyUnanswered, setOnlyUnanswered] = useState(false);
  const [authorFilter, setAuthorFilter] = useState('');
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const deferredSearchQuery = useDeferredValue(debouncedSearch);
  const [sortBy, setSortBy] = useState('terbaru');

  // Inline Quick Composer State
  const initialDraft = useMemo(
    () => (isGuest ? null : readJsonMap(DRAFT_STORAGE_KEY, null)),
    [isGuest]
  );
  const initialDraftRef = useRef(initialDraft);

  const initialDraftLinks = useMemo(() => {
    if (Array.isArray(initialDraft?.links)) {
      return initialDraft.links
        .map((l) => (typeof l === 'string' ? l.trim() : ''))
        .filter(Boolean)
        .slice(0, MAX_ATTACHMENTS);
    }
    if (typeof initialDraft?.link === 'string' && initialDraft.link.trim()) {
      return [initialDraft.link.trim()];
    }
    return [];
  }, [initialDraft]);

  const [composerExpanded, setComposerExpanded] = useState(false);
  const [composerTab, setComposerTab] = useState('write'); // 'write' | 'preview'
  const [showUploadHelper, setShowUploadHelper] = useState(false);
  const [newKategori, setNewKategori] = useState(() =>
    initialDraft?.kategori
      ? normalizeForumCategory(initialDraft.kategori)
      : DEFAULT_FORUM_CATEGORY
  );
  const [newSemester, setNewSemester] = useState(
    initialDraft?.semester || initialCache?.aktifSmt || 3
  );
  const [newMatkul, setNewMatkul] = useState(initialDraft?.matkul || 'Umum');
  const [newJudul, setNewJudul] = useState(initialDraft?.judul || '');
  const [newKonten, setNewKonten] = useState(initialDraft?.konten || '');
  const [newLinks, setNewLinks] = useState(initialDraftLinks);
  const [isAnonymousPost, setIsAnonymousPost] = useState(Boolean(initialDraft?.isAnonymous));
  const [isMentionOnlyPost, setIsMentionOnlyPost] = useState(Boolean(initialDraft?.isMentionOnly));
  const [linkInput, setLinkInput] = useState('');
  const [editingLinkIdx, setEditingLinkIdx] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // State @Mention Autocomplete di Composer
  const [mentionState, setMentionState] = useState(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);

  // Modal Detail Thread & Preservasi Scroll
  const [activeThreadId, setActiveThreadId] = useState(() => {
    if (isGuest) return null;
    try {
      const param = new URLSearchParams(window.location.search).get('thread');
      return sanitizeThreadParam(param);
    } catch {
      return null;
    }
  });

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const submittingRef = useRef(false);
  const savedScrollYRef = useRef(null);
  const newJudulRef = useRef(null);
  const newKontenRef = useRef(null);
  const linkInputRef = useRef(null);
  const searchInputRef = useRef(null);
  const lastFetchRef = useRef(0);
  const lastPostAtRef = useRef(0);
  const lastCommentAtRef = useRef(0);
  const upvotingIdsRef = useRef(new Set());
  const reactingIdsRef = useRef(new Set());
  const hydratedThreadIdsRef = useRef(new Set());
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Bersihkan seluruh state & cache forum segera bila Mode Tamu
  useEffect(() => {
    if (isGuest) {
      setThreads([]);
      setComments([]);
      setMahasiswaMap({});
      setOnlyMyThreads(false);
      setOnlyMentionedMe(false);
      setComposerExpanded(false);
      setActiveThreadId(null);
      setLoading(false);
      removeStorageKey(FORUM_CACHE_KEY);
    }
  }, [isGuest]);

  // Debounce input pencarian untuk rendering mulus
  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearch('');
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  // Ekstraksi real-time email mahasiswa yang di-tag (@nama / @nickname / @nim)
  const resolvedMentionEmails = useMemo(
    () =>
      resolveMentionedEmails(`${newJudul}\n${newKonten}`, mahasiswaMap, {
        excludeEmail: normalizedUserEmail,
      }),
    [newJudul, newKonten, mahasiswaMap, normalizedUserEmail]
  );

  const resolvedMentionLabels = useMemo(
    () =>
      resolvedMentionEmails.map((em) => {
        const mhs = mahasiswaMap[em];
        return mhs?.nickname || mhs?.username || mhs?.nama || em.split('@')[0];
      }),
    [resolvedMentionEmails, mahasiswaMap]
  );

  const hasDraft = Boolean(
    newJudul.trim() ||
      newKonten.trim() ||
      newLinks.length > 0 ||
      isAnonymousPost ||
      isMentionOnlyPost
  );

  // Validasi URL real-time untuk input lampiran
  const linkInputValidation = useMemo(() => {
    const trimmed = linkInput.trim();
    if (!trimmed) return { empty: true, valid: true, url: null, info: null, error: '' };
    const check = validateThirdPartyMediaUrl(trimmed);
    if (!check.valid) {
      return { empty: false, valid: false, url: null, info: null, error: check.error };
    }
    const duplicate = newLinks.some(
      (existing, idx) => idx !== editingLinkIdx && existing === check.url
    );
    if (duplicate) {
      return {
        empty: false,
        valid: false,
        url: check.url,
        info: null,
        error: 'Link sudah dilampirkan.',
      };
    }
    return {
      empty: false,
      valid: true,
      url: check.url,
      info: parseMediaInfo(check.url),
      error: '',
    };
  }, [linkInput, newLinks, editingLinkIdx]);

  // Simpan waktu kunjungan forum terbaru setelah 8 detik (khusus user login)
  useEffect(() => {
    if (isGuest) return undefined;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(LAST_VISIT_STORAGE_KEY, String(Date.now()));
      } catch {
        // Abaikan jika storage diblokir
      }
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [isGuest]);

  const notifyAlert = useCallback(
    (msg, type = 'info', options = {}) => {
      if (typeof showAlert === 'function') {
        showAlert(msg, type, options);
      }
    },
    [showAlert]
  );

  const triggerAutoToast = useCallback(
    (msg) => {
      notifyAlert(msg, 'sukses', { duration: 2400 });
    },
    [notifyAlert]
  );

  const syncThreadUrlParam = useCallback((threadId) => {
    try {
      const url = new URL(window.location.href);
      const safeId = threadId ? sanitizeThreadParam(String(threadId)) : null;
      if (safeId) {
        url.searchParams.set('thread', safeId);
      } else {
        url.searchParams.delete('thread');
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Abaikan jika history API dibatasi
    }
  }, []);

  useEffect(() => {
    setVisibleLimit(INITIAL_THREAD_LIMIT);
  }, [
    filterKategori,
    filterSemester,
    filterMatkul,
    onlyMyThreads,
    onlyMentionedMe,
    onlyBookmarked,
    onlyUnanswered,
    authorFilter,
    deferredSearchQuery,
    sortBy,
  ]);

  // UU PDP: Enkripsi cache forum (XOR), kecualikan thread privat is_mention_only & email anonim
  useEffect(() => {
    if (isGuest || loading) return undefined;
    const timer = window.setTimeout(() => {
      const safeThreads = threads
        .filter((t) => !t.is_mention_only)
        .slice(0, 150)
        .map(buildCacheableThreadRow)
        .filter(Boolean);
      const safeComments = comments
        .slice(-400)
        .map(buildCacheableCommentRow)
        .filter(Boolean);

      writeSecureStorageJson(FORUM_CACHE_KEY, {
        threads: safeThreads,
        comments: safeComments,
        matkulList,
        mahasiswaMap: sanitizeMahasiswaMapSnapshot(mahasiswaMap),
        daftarSemester,
        aktifSmt,
        cachedAt: Date.now(),
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [isGuest, loading, threads, comments, matkulList, mahasiswaMap, daftarSemester, aktifSmt]);

  useEffect(() => {
    if (isGuest) return undefined;
    const handleStorageSync = (e) => {
      if (e.key === FORUM_CACHE_KEY && e.newValue) {
        const synced = readForumCache();
        if (synced && isMountedRef.current) {
          setThreads(synced.threads);
          setComments(synced.comments);
          setMatkulList(synced.matkulList);
          setMahasiswaMap(synced.mahasiswaMap);
          setDaftarSemester(synced.daftarSemester);
          setAktifSmt(synced.aktifSmt);
        }
      } else if (e.key === LOCAL_AGREES_KEY) {
        setLocalAgrees(readJsonMap(LOCAL_AGREES_KEY, {}));
      } else if (e.key === BOOKMARKS_STORAGE_KEY) {
        setBookmarkedIds(readBookmarks());
      } else if (e.key === SOLUTIONS_STORAGE_KEY) {
        setSolutionsMap(readJsonMap(SOLUTIONS_STORAGE_KEY, {}));
      } else if (e.key === REACTIONS_STORAGE_KEY) {
        setReactionsMap(readJsonMap(REACTIONS_STORAGE_KEY, {}));
      }
    };

    window.addEventListener('storage', handleStorageSync);
    return () => window.removeEventListener('storage', handleStorageSync);
  }, [isGuest]);

  const openExpandableSearch = useCallback(() => {
    setSearchExpanded(true);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
  }, []);

  // Pintasan keyboard global: '/' untuk cari, 'n' untuk buka composer
  useEffect(() => {
    if (isGuest) return undefined;
    const handleGlobalShortcuts = (e) => {
      if (
        activeThreadId ||
        lightboxMedia ||
        document.querySelector('[data-confirm-modal="true"], [data-portal-modal="true"]')
      ) {
        return;
      }
      const tag = (e.target?.tagName || '').toLowerCase();
      const isEditable =
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        e.target?.isContentEditable;

      if (isEditable) return;

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        openExpandableSearch();
      } else if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setComposerExpanded(true);
        window.setTimeout(() => newJudulRef.current?.focus(), 40);
      }
    };

    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts);
  }, [isGuest, activeThreadId, lightboxMedia, openExpandableSearch]);

  // Isolasi akses berlapis di UI: thread is_mention_only hanya tampil bagi author, mentioned_emails, dan Admin
  const visibleThreads = useMemo(() => {
    if (isGuest) return EMPTY_ARRAY;
    return threads.filter((t) => {
      if (!t || typeof t !== 'object') return false;
      if (!t.is_mention_only) return true;
      if (isAdmin) return true;
      const authorEm = normalizeEmail(t.author_email);
      if (normalizedUserEmail && authorEm === normalizedUserEmail) return true;
      const mentioned = normalizeEmailArray(t.mentioned_emails);
      if (normalizedUserEmail && mentioned.includes(normalizedUserEmail)) return true;
      return false;
    });
  }, [isGuest, threads, isAdmin, normalizedUserEmail]);

  const commentsByThreadId = useMemo(() => {
    const grouped = new Map();
    for (let i = 0; i < comments.length; i += 1) {
      const c = comments[i];
      const key = String(c.thread_id);
      let bucket = grouped.get(key);
      if (!bucket) {
        bucket = [];
        grouped.set(key, bucket);
      }
      bucket.push(c);
    }
    return grouped;
  }, [comments]);

  const { scoreMap, ranking } = useMemo(
    () => buildContributorMap(visibleThreads, comments, mahasiswaMap),
    [visibleThreads, comments, mahasiswaMap]
  );

  const categoryCounts = useMemo(() => {
    const counts = {};
    KATEGORI_FORUM.forEach((k) => {
      if (k !== 'Semua') counts[k] = 0;
    });
    for (let i = 0; i < visibleThreads.length; i += 1) {
      const kat = normalizeForumCategory(visibleThreads[i]?.kategori);
      if (Object.prototype.hasOwnProperty.call(counts, kat)) {
        counts[kat] += 1;
      } else {
        counts[DEFAULT_FORUM_CATEGORY] = (counts[DEFAULT_FORUM_CATEGORY] || 0) + 1;
      }
    }
    return counts;
  }, [visibleThreads]);

  const mentionCandidates = useMemo(() => {
    const list = [];
    const seen = new Set();

    Object.values(mahasiswaMap).forEach((mhs) => {
      const rawHandle = (mhs.nickname || mhs.username || mhs.nama || '')
        .trim()
        .split(/\s+/)[0]
        .replace(/[^a-zA-Z0-9_.-]/g, '');
      if (!rawHandle || rawHandle.length < 2) return;
      const lowerKey = rawHandle.toLowerCase();
      if (seen.has(lowerKey)) return;
      seen.add(lowerKey);

      const subParts = [];
      if (mhs.nama && (mhs.nickname || mhs.username)) subParts.push(mhs.nama);
      if (mhs.nim && !String(mhs.nim).toUpperCase().startsWith('EXT-')) subParts.push(mhs.nim);

      list.push({
        handle: rawHandle,
        label: mhs.nickname || mhs.username || mhs.nama || rawHandle,
        subLabel: subParts.join(' • '),
        avatarUrl: sanitizeAvatarUrl(mhs.avatar_url) || null,
      });
    });

    return list;
  }, [mahasiswaMap]);

  const filteredMentions = useMemo(() => {
    if (!mentionState) return [];
    const q = mentionState.query.toLowerCase();
    return mentionCandidates
      .filter(
        (cand) =>
          !q ||
          cand.handle.toLowerCase().includes(q) ||
          cand.label.toLowerCase().includes(q) ||
          cand.subLabel.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [mentionState, mentionCandidates]);

  const topCommentIdByThread = useMemo(() => {
    const winners = {};
    commentsByThreadId.forEach((list, tid) => {
      let bestId = null;
      let bestScore = 0;

      const sortedChrono = [...list].sort(
        (a, b) =>
          (new Date(a.created_at || 0).getTime() || 0) -
          (new Date(b.created_at || 0).getTime() || 0)
      );

      sortedChrono.forEach((c) => {
        const count = normalizeAgreeEmails(c, localAgrees).length;
        if (count > bestScore) {
          bestScore = count;
          bestId = c.id;
        }
      });

      if (bestScore > 0 && bestId !== null) {
        winners[tid] = bestId;
      }
    });

    return winners;
  }, [commentsByThreadId, localAgrees]);

  useEffect(() => {
    if (isGuest) return;
    if (
      newJudul.trim() ||
      newKonten.trim() ||
      newLinks.length > 0 ||
      isAnonymousPost ||
      isMentionOnlyPost
    ) {
      writeStorageJson(DRAFT_STORAGE_KEY, {
        kategori: newKategori,
        semester: newSemester,
        matkul: newMatkul,
        judul: newJudul,
        konten: newKonten,
        links: newLinks,
        isAnonymous: isAnonymousPost,
        isMentionOnly: isMentionOnlyPost,
      });
    } else {
      removeStorageKey(DRAFT_STORAGE_KEY);
    }
  }, [
    isGuest,
    newKategori,
    newSemester,
    newMatkul,
    newJudul,
    newKonten,
    newLinks,
    isAnonymousPost,
    isMentionOnlyPost,
  ]);

  const myProfile = useMemo(() => {
    const mhs = normalizedUserEmail ? mahasiswaMap[normalizedUserEmail] : null;
    const displayName =
      currentUserName || mhs?.nickname || mhs?.username || mhs?.nama || 'Anggota';
    return {
      displayName,
      avatarUrl: sanitizeAvatarUrl(mhs?.avatar_url) || null,
    };
  }, [normalizedUserEmail, mahasiswaMap, currentUserName]);

  // Mode Feed Aktif (untuk navigasi sidebar kiri & segmented tabs mobile)
  const activeFeedMode = useMemo(() => {
    if (onlyMentionedMe) return 'untuk_saya';
    if (onlyBookmarked) return 'tersimpan';
    if (onlyUnanswered) return 'belum_dijawab';
    if (onlyMyThreads) return 'saya';
    if (sortBy === 'populer') return 'populer';
    return 'terbaru';
  }, [onlyMentionedMe, onlyBookmarked, onlyUnanswered, onlyMyThreads, sortBy]);

  const handleSelectFeedMode = useCallback((mode) => {
    setOnlyMentionedMe(mode === 'untuk_saya');
    setOnlyBookmarked(mode === 'tersimpan');
    setOnlyUnanswered(mode === 'belum_dijawab');
    setOnlyMyThreads(mode === 'saya');
    if (mode === 'populer') {
      setSortBy('populer');
    } else if (mode === 'terbaru') {
      setSortBy('terbaru');
    }
  }, []);

  const handleViewAllHot = useCallback(() => {
    handleSelectFeedMode('populer');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [handleSelectFeedMode]);

  const handleOpenTugasPage = useCallback(() => {
    navigateToRoute?.('tugas');
  }, [navigateToRoute]);

  const handleToggleBookmark = useCallback(
    (e, threadId) => {
      e?.stopPropagation();
      const targetStr = String(threadId);
      setBookmarkedIds((prev) => {
        const exists = prev.includes(targetStr);
        const next = exists ? prev.filter((id) => id !== targetStr) : [targetStr, ...prev];
        writeStorageJson(BOOKMARKS_STORAGE_KEY, next);
        if (!isGuest && isSupabaseConfigured) {
          supabase.auth
            .updateUser({ data: { forum_bookmarks: next.slice(0, 100) } })
            .catch(() => {});
        }
        notifyAlert(
          exists ? 'Dihapus dari tersimpan.' : 'Diskusi disimpan.',
          exists ? 'info' : 'sukses',
          { duration: 2200 }
        );
        return next;
      });
    },
    [isGuest, notifyAlert]
  );

  const handleToggleReaction = useCallback(
    async (threadId, reactionKey) => {
      if (isGuest || !normalizedUserEmail) {
        requireLogin?.('forum', 'Masuk untuk memberi reaksi.');
        return;
      }
      if (!isSupabaseConfigured) return;

      const tid = String(threadId);
      const lockKey = `${tid}:${reactionKey}`;
      if (reactingIdsRef.current.has(lockKey)) return;
      reactingIdsRef.current.add(lockKey);

      const targetThread = threads.find((t) => String(t.id) === tid);
      const prevThreadReactions = targetThread?.reactions ?? null;
      const prevReactionsMap = reactionsMap;

      const baseReactions =
        prevThreadReactions &&
        typeof prevThreadReactions === 'object' &&
        !Array.isArray(prevThreadReactions)
          ? prevThreadReactions
          : reactionsMap[tid] || {};

      const currentList = Array.isArray(baseReactions[reactionKey])
        ? baseReactions[reactionKey]
        : [];
      const hasReacted = currentList.some((em) => normalizeEmail(em) === normalizedUserEmail);
      const nextList = hasReacted
        ? currentList.filter((em) => normalizeEmail(em) !== normalizedUserEmail)
        : [...currentList, normalizedUserEmail];

      const nextThreadReactions = {
        ...baseReactions,
        [reactionKey]: nextList,
      };

      setThreads((prev) =>
        prev.map((t) => (String(t.id) === tid ? { ...t, reactions: nextThreadReactions } : t))
      );

      setReactionsMap((prev) => {
        const nextMap = { ...prev, [tid]: nextThreadReactions };
        writeStorageJson(REACTIONS_STORAGE_KEY, nextMap);
        return nextMap;
      });

      try {
        const { error } = await supabase
          .from('forum_threads')
          .update({ reactions: nextThreadReactions })
          .eq('id', threadId);

        if (error) throw error;
      } catch (err) {
        if (isMountedRef.current) {
          setThreads((prev) =>
            prev.map((t) => (String(t.id) === tid ? { ...t, reactions: prevThreadReactions } : t))
          );
          setReactionsMap(prevReactionsMap);
          writeStorageJson(REACTIONS_STORAGE_KEY, prevReactionsMap);
          notifyAlert(formatSafeDbError(err, 'Gagal memperbarui reaksi.'), 'error');
        }
      } finally {
        reactingIdsRef.current.delete(lockKey);
      }
    },
    [isGuest, normalizedUserEmail, requireLogin, threads, reactionsMap, notifyAlert]
  );

  const handleToggleSolution = useCallback(
    async (threadId, commentId) => {
      if (isGuest || !normalizedUserEmail) {
        requireLogin?.('forum', 'Masuk terlebih dahulu.');
        return;
      }
      if (!isSupabaseConfigured) return;

      const tid = String(threadId);
      const cid = String(commentId);
      const targetThread = threads.find((t) => String(t.id) === tid);
      if (!targetThread) return;

      const authorEmail = normalizeEmail(targetThread.author_email);
      const isOwner = Boolean(authorEmail) && authorEmail === normalizedUserEmail;
      if (!isOwner) {
        if (!isAdmin) {
          notifyAlert('Hanya pembuat thread atau admin.', 'error');
          return;
        }
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized) {
          notifyAlert('Akses admin tidak terverifikasi.', 'error');
          return;
        }
      }

      const prevSol = targetThread?.solution_comment_id
        ? String(targetThread.solution_comment_id)
        : solutionsMap[tid]
        ? String(solutionsMap[tid])
        : null;
      const nextSol = prevSol && prevSol === cid ? null : cid;

      setSolutionsMap((prev) => {
        const next = { ...prev };
        if (nextSol) {
          next[tid] = nextSol;
        } else {
          delete next[tid];
        }
        writeStorageJson(SOLUTIONS_STORAGE_KEY, next);
        return next;
      });

      setThreads((prev) =>
        prev.map((t) => (String(t.id) === tid ? { ...t, solution_comment_id: nextSol } : t))
      );

      setComments((prev) =>
        prev.map((c) => {
          if (String(c.thread_id) !== tid) return c;
          return { ...c, is_solution: Boolean(nextSol && String(c.id) === nextSol) };
        })
      );

      try {
        const { data: updatedRows, error } = await supabase
          .from('forum_threads')
          .update({ solution_comment_id: nextSol })
          .eq('id', threadId)
          .select('id');

        if (error || !updatedRows || updatedRows.length === 0) {
          throw error || new Error('Perubahan solusi ditolak server.');
        }

        const commentSyncOps = [];
        if (prevSol && prevSol !== nextSol) {
          commentSyncOps.push(
            supabase.from('forum_comments').update({ is_solution: false }).eq('id', prevSol)
          );
        }
        if (nextSol) {
          commentSyncOps.push(
            supabase.from('forum_comments').update({ is_solution: true }).eq('id', nextSol)
          );
        }
        if (commentSyncOps.length > 0) {
          await Promise.allSettled(commentSyncOps);
        }

        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId,
          action: 'solution',
        });

        if (nextSol && targetThread) {
          const solvedComment = comments.find((c) => String(c.id) === cid);
          if (solvedComment?.author_email) {
            sendForumNotifications({
              senderEmail: normalizedUserEmail,
              senderName: currentUserName || normalizedUserEmail.split('@')[0] || 'Pembuat Thread',
              thread: targetThread,
              content: solvedComment.konten || 'Jawaban ditandai sebagai solusi.',
              type: 'solution',
              targetEmail: solvedComment.author_email,
              mahasiswaMap,
              isAnonymous: Boolean(targetThread.is_anonymous),
            }).catch(() => {});
          }
        }

        notifyAlert(
          nextSol ? 'Ditandai sebagai jawaban terpilih.' : 'Tanda solusi dilepas.',
          nextSol ? 'sukses' : 'info',
          { duration: 2400 }
        );
      } catch (err) {
        if (!isMountedRef.current) return;
        setSolutionsMap((prev) => {
          const rollback = { ...prev };
          if (prevSol) {
            rollback[tid] = prevSol;
          } else {
            delete rollback[tid];
          }
          writeStorageJson(SOLUTIONS_STORAGE_KEY, rollback);
          return rollback;
        });
        setThreads((prev) =>
          prev.map((t) => (String(t.id) === tid ? { ...t, solution_comment_id: prevSol } : t))
        );
        setComments((prev) =>
          prev.map((c) => {
            if (String(c.thread_id) !== tid) return c;
            return { ...c, is_solution: Boolean(prevSol && String(c.id) === prevSol) };
          })
        );
        notifyAlert(formatSafeDbError(err, 'Gagal memperbarui solusi.'), 'error');
      }
    },
    [
      isGuest,
      requireLogin,
      threads,
      normalizedUserEmail,
      isAdmin,
      solutionsMap,
      comments,
      currentUserName,
      mahasiswaMap,
      notifyAlert,
    ]
  );

  const handleShareThreadInfo = useCallback(
    async (e, thread) => {
      e?.stopPropagation();
      const deepUrl = `${window.location.origin}${window.location.pathname}?thread=${encodeURIComponent(
        String(thread.id)
      )}`;
      const ok = await copyToClipboard(deepUrl);
      if (ok) {
        notifyAlert('Link disalin.', 'sukses', { duration: 2200 });
      } else {
        notifyAlert('Gagal menyalin link.', 'error');
      }
    },
    [notifyAlert]
  );

  const evaluateMentionTrigger = useCallback((textVal, cursorPos) => {
    const active = getActiveMentionQuery(textVal, cursorPos);
    if (!active) {
      setMentionState(null);
      return;
    }
    setMentionState({
      startIndex: active.startIndex,
      endIndex: active.endIndex,
      query: active.query,
    });
    setMentionActiveIdx(0);
  }, []);

  const handleSelectMention = useCallback(
    (candidate) => {
      if (!mentionState || !candidate) return;
      const before = newKonten.slice(0, mentionState.startIndex);
      const after = newKonten.slice(mentionState.endIndex);
      const inserted = `@${candidate.handle} `;
      const nextText = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;

      setNewKonten(nextText);
      setMentionState(null);

      window.setTimeout(() => {
        const el = newKontenRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      }, 10);
    },
    [mentionState, newKonten]
  );

  const handleInsertSnippet = (prefix, suffix = '', placeholder = 'teks') => {
    setComposerTab('write');
    const el = newKontenRef.current;
    if (!el) {
      setNewKonten((prev) => `${prev}${prev ? ' ' : ''}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = el.selectionStart ?? newKonten.length;
    const end = el.selectionEnd ?? newKonten.length;
    const needsSpace =
      prefix === '@' && start > 0 && !/[\s([{\n]/.test(newKonten[start - 1]);
    const effectivePrefix = needsSpace ? ' @' : prefix;
    const selected = newKonten.slice(start, end) || placeholder;
    const nextVal = `${newKonten.slice(0, start)}${effectivePrefix}${selected}${suffix}${newKonten.slice(end)}`;
    setNewKonten(nextVal);
    setMentionState(null);
    window.setTimeout(() => {
      el.focus();
      const cursorStart = start + effectivePrefix.length;
      el.setSelectionRange(cursorStart, cursorStart + selected.length);
      if (prefix === '@') {
        evaluateMentionTrigger(nextVal, cursorStart + selected.length);
      }
    }, 10);
  };

  const handleApplyTemplate = (tpl) => {
    setComposerTab('write');
    setNewKategori(normalizeForumCategory(tpl.kategori));
    if (!newJudul.trim() && tpl.judul) {
      setNewJudul(tpl.judul);
    }
    setNewKonten((prev) => (prev.trim() ? `${prev.trim()}\n\n${tpl.konten}` : tpl.konten));
    window.setTimeout(() => newKontenRef.current?.focus(), 20);
  };

  const handleClearDraft = useCallback(() => {
    setNewJudul('');
    setNewKonten('');
    setNewLinks([]);
    setLinkInput('');
    setEditingLinkIdx(null);
    setNewMatkul('Umum');
    setNewSemester(aktifSmt);
    setNewKategori(DEFAULT_FORUM_CATEGORY);
    setIsAnonymousPost(false);
    setIsMentionOnlyPost(false);
    setComposerTab('write');
    setShowUploadHelper(false);
    setMentionState(null);
    removeStorageKey(DRAFT_STORAGE_KEY);
  }, [aktifSmt]);

  const handleRequestClearDraft = () => {
    if (!hasDraft) return;
    if (typeof showConfirm === 'function') {
      showConfirm(
        'Kosongkan isi draft diskusi?',
        () => {
          handleClearDraft();
          notifyAlert('Draft dihapus.', 'info', { duration: 2000 });
        },
        {
          title: 'Hapus Draft?',
          variant: 'warning',
          targetLabel: newJudul.trim() || 'Draft Diskusi',
          confirmText: 'Hapus',
          impactNote: null,
          requireAck: false,
        }
      );
    } else {
      handleClearDraft();
    }
  };

  const handleCommitLinkInput = () => {
    if (linkInputValidation.empty) return;
    if (!linkInputValidation.valid || !linkInputValidation.url) {
      notifyAlert(linkInputValidation.error || 'Tautan tidak valid.', 'error');
      return;
    }

    if (editingLinkIdx !== null) {
      setNewLinks((prev) =>
        prev.map((item, idx) => (idx === editingLinkIdx ? linkInputValidation.url : item))
      );
      setEditingLinkIdx(null);
      setLinkInput('');
      return;
    }

    if (newLinks.length >= MAX_ATTACHMENTS) {
      notifyAlert(`Maksimal ${MAX_ATTACHMENTS} lampiran.`, 'warning');
      return;
    }

    setNewLinks((prev) => [...prev, linkInputValidation.url]);
    setLinkInput('');
  };

  const handleStartEditLink = (idx) => {
    const target = newLinks[idx];
    if (!target) return;
    setEditingLinkIdx(idx);
    setLinkInput(target);
    window.setTimeout(() => linkInputRef.current?.focus(), 20);
  };

  const handleRemoveLink = (idx) => {
    setNewLinks((prev) => prev.filter((_, i) => i !== idx));
    if (editingLinkIdx === idx) {
      setEditingLinkIdx(null);
      setLinkInput('');
    } else if (editingLinkIdx !== null && idx < editingLinkIdx) {
      setEditingLinkIdx(editingLinkIdx - 1);
    }
  };

  // Tutup modal + pulihkan posisi gulir feed sebelumnya
  const closeThreadModal = useCallback(() => {
    setActiveThreadId(null);
    syncThreadUrlParam(null);
    if (savedScrollYRef.current !== null && typeof window !== 'undefined') {
      const targetY = savedScrollYRef.current;
      savedScrollYRef.current = null;
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'auto' });
      });
    }
  }, [syncThreadUrlParam]);

  const fetchForumData = useCallback(
    async (isManual = false) => {
      // Blokir total semua kueri Supabase untuk Mode Tamu
      if (isGuest || !normalizedUserEmail || !isSupabaseConfigured) {
        if (isMountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
        return;
      }

      if (isManual) {
        if (!refreshRateLimiterRef.current.tryAcquire()) return;
        setRefreshing(true);
        hydratedThreadIdsRef.current.clear();
      }

      const seq = ++fetchSeqRef.current;
      lastFetchRef.current = Date.now();

      try {
        const [mhsAllRes, authRes, setSmtRes, matkulRes, threadRes, commentRes] =
          await Promise.all([
            supabase.from('mahasiswa').select('nim, nama, nickname, username, email, avatar_url'),
            supabase.auth.getUser(),
            supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
            supabase.from('matkul').select('id, nama, semester').order('nama', { ascending: true }),
            supabase
              .from('forum_threads')
              .select(THREAD_SELECT_COLUMNS)
              .order('created_at', { ascending: false }),
            supabase
              .from('forum_comments')
              .select(COMMENT_COLUMNS)
              .order('created_at', { ascending: true }),
          ]);

        if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

        const mapByEmail = {};
        if (!mhsAllRes.error && Array.isArray(mhsAllRes.data)) {
          mhsAllRes.data.forEach((m) => {
            const cleanEmail = normalizeEmail(m.email);
            if (cleanEmail) {
              mapByEmail[cleanEmail] = {
                email: cleanEmail,
                nim: sanitizeForumInput(m.nim || '', 30, false),
                nama: sanitizeForumInput(m.nama || '', 120, false),
                nickname: sanitizeForumInput(m.nickname || '', 50, false),
                username: sanitizeForumInput(m.username || '', 50, false),
                avatar_url: sanitizeAvatarUrl(m.avatar_url),
              };
            }
          });
          setMahasiswaMap(mapByEmail);
        }

        const meta = authRes?.data?.user?.user_metadata || {};
        if (Array.isArray(meta.forum_bookmarks)) {
          const merged = Array.from(
            new Set([...meta.forum_bookmarks.map(String), ...readBookmarks()])
          );
          setBookmarkedIds(merged);
          writeStorageJson(BOOKMARKS_STORAGE_KEY, merged);
        }

        const myMhs = normalizedUserEmail ? mapByEmail[normalizedUserEmail] : null;
        const myNick = myMhs?.nickname || myMhs?.username || meta.nickname || meta.username || '';

        if (myNick) {
          setCurrentUserName(myNick);
        } else if (isAdmin) {
          setCurrentUserName('Admin SIFP013');
        } else if (myMhs?.nama) {
          setCurrentUserName(myMhs.nama);
        } else if (normalizedUserEmail) {
          setCurrentUserName(normalizedUserEmail.split('@')[0]);
        }

        if (!setSmtRes.error && setSmtRes.data?.data) {
          const rawList = Array.isArray(setSmtRes.data.data.list)
            ? setSmtRes.data.data.list
            : [1, 2, 3];
          const list = rawList.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 14);
          const safeList = list.length > 0 ? list : [1, 2, 3];
          const aktif =
            Number(setSmtRes.data.data.aktif) || safeList[safeList.length - 1] || 3;
          setDaftarSemester(safeList);
          setAktifSmt(aktif);
          if (!initialDraftRef.current?.semester) {
            setNewSemester((prev) => (safeList.includes(Number(prev)) ? prev : aktif));
          }
        }

        if (!matkulRes.error && Array.isArray(matkulRes.data)) setMatkulList(matkulRes.data);
        if (!threadRes.error && Array.isArray(threadRes.data)) setThreads(threadRes.data);
        if (!commentRes.error && Array.isArray(commentRes.data)) setComments(commentRes.data);
      } catch {
        // Pertahankan cache terakhir saat offline
      } finally {
        if (isMountedRef.current && seq === fetchSeqRef.current) {
          setLoading(false);
          if (isManual) setRefreshing(false);
        }
      }
    },
    [isGuest, normalizedUserEmail, isAdmin]
  );

  useEffect(() => {
    if (isGuest || !activeThreadId || !isSupabaseConfigured) return undefined;
    const tidStr = String(activeThreadId);
    if (hydratedThreadIdsRef.current.has(tidStr)) return undefined;

    let cancelled = false;
    supabase
      .from('forum_comments')
      .select(COMMENT_COLUMNS)
      .eq('thread_id', activeThreadId)
      .order('created_at', { ascending: true })
      .then(({ data, error }) => {
        if (cancelled || error || !Array.isArray(data)) return;
        hydratedThreadIdsRef.current.add(tidStr);
        setComments((prev) => {
          const fetchedById = new Map(data.map((row) => [String(row.id), row]));
          const updatedExisting = prev.map((c) =>
            String(c.thread_id) === tidStr && fetchedById.has(String(c.id))
              ? { ...c, ...fetchedById.get(String(c.id)) }
              : c
          );
          const existingIds = new Set(updatedExisting.map((c) => String(c.id)));
          const missingRows = data.filter((row) => !existingIds.has(String(row.id)));
          return [...updatedExisting, ...missingRows];
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isGuest, activeThreadId, refreshing]);

  useEffect(() => {
    if (isGuest || !normalizedUserEmail) return undefined;

    fetchForumData(false);

    const debouncedMetaRefresh = createDebouncedFn(() => fetchForumData(false), 400);

    let cancelled = false;
    let channel = null;

    const setupChannel = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return null;
      const uniqueChannelName = `auth-forum-${normalizedUserEmail}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 6)}`;

      return supabase
        .channel(uniqueChannelName)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'forum_threads' },
          (payload) => {
            if (!isMountedRef.current || cancelled) return;
            if (payload.eventType === 'INSERT' && payload.new) {
              setThreads((prev) =>
                prev.some((t) => String(t.id) === String(payload.new.id))
                  ? prev
                  : [payload.new, ...prev]
              );
            } else if (payload.eventType === 'UPDATE' && payload.new) {
              setThreads((prev) =>
                prev.map((t) =>
                  String(t.id) === String(payload.new.id) ? { ...t, ...payload.new } : t
                )
              );
            } else if (payload.eventType === 'DELETE' && payload.old) {
              setThreads((prev) =>
                prev.filter((t) => String(t.id) !== String(payload.old.id))
              );
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'forum_comments' },
          (payload) => {
            if (!isMountedRef.current || cancelled) return;
            if (payload.eventType === 'INSERT' && payload.new) {
              const incoming = payload.new;
              const senderEmail = normalizeEmail(incoming.author_email);

              setComments((prev) => {
                if (prev.some((c) => String(c.id) === String(incoming.id))) return prev;
                const tempIdx = prev.findIndex(
                  (c) =>
                    String(c.id).startsWith('temp-') &&
                    String(c.thread_id) === String(incoming.thread_id) &&
                    c.konten === incoming.konten &&
                    normalizeEmail(c.author_email) === senderEmail
                );
                if (tempIdx !== -1) {
                  const next = [...prev];
                  next[tempIdx] = incoming;
                  return next;
                }
                return [...prev, incoming];
              });
            } else if (payload.eventType === 'UPDATE' && payload.new) {
              setComments((prev) =>
                prev.map((c) =>
                  String(c.id) === String(payload.new.id) ? { ...c, ...payload.new } : c
                )
              );
            } else if (payload.eventType === 'DELETE' && payload.old) {
              setComments((prev) =>
                prev.filter((c) => String(c.id) !== String(payload.old.id))
              );
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'matkul' },
          debouncedMetaRefresh
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'mahasiswa' },
          debouncedMetaRefresh
        )
        .subscribe();
    };

    const joinTimer = window.setTimeout(() => {
      channel = setupChannel();
    }, STRICT_MODE_JOIN_DELAY_MS);

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastFetchRef.current > 20000) {
          fetchForumData(false);
          if (channel) {
            supabase.removeChannel(channel);
            channel = setupChannel();
          }
        }
      }
    };

    const unsubProfilEvent = onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, debouncedMetaRefresh);
    const unsubAnggotaEvent = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedMetaRefresh);
    const unsubAkademikEvent = onPortalEvent(AKADEMIK_EVENT_NAME, debouncedMetaRefresh);

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('profil-updated', debouncedMetaRefresh);
    window.addEventListener('sifp013-roster-updated', debouncedMetaRefresh);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedMetaRefresh.cancel();
      unsubProfilEvent();
      unsubAnggotaEvent();
      unsubAkademikEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('profil-updated', debouncedMetaRefresh);
      window.removeEventListener('sifp013-roster-updated', debouncedMetaRefresh);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [isGuest, normalizedUserEmail, fetchForumData]);

  useEffect(() => {
    if (isGuest || !focusedThreadId || loading) return;
    const safeFocusedId = sanitizeThreadParam(String(focusedThreadId));
    if (safeFocusedId) {
      if (savedScrollYRef.current === null && typeof window !== 'undefined') {
        savedScrollYRef.current = window.scrollY;
      }
      setActiveThreadId(safeFocusedId);
      syncThreadUrlParam(safeFocusedId);
    }
    if (onClearFocusedThread) onClearFocusedThread();
  }, [isGuest, focusedThreadId, loading, onClearFocusedThread, syncThreadUrlParam]);

  useEffect(() => {
    if (!lightboxMedia) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLightboxMedia(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lightboxMedia]);

  const matkulFormOptions = useMemo(() => {
    return matkulList.filter((m) => Number(m.semester) === Number(newSemester));
  }, [matkulList, newSemester]);

  const matkulFilterOptions = useMemo(() => {
    const base =
      filterSemester === 'Semua'
        ? matkulList
        : matkulList.filter((m) => Number(m.semester) === Number(filterSemester));
    return Array.from(new Set(base.map((m) => m.nama)));
  }, [matkulList, filterSemester]);

  const myThreadsCount = useMemo(() => {
    if (isGuest) return 0;
    return visibleThreads.filter((t) => normalizeEmail(t.author_email) === normalizedUserEmail)
      .length;
  }, [visibleThreads, normalizedUserEmail, isGuest]);

  const mentionedMeCount = useMemo(() => {
    if (isGuest || !normalizedUserEmail) return 0;
    return visibleThreads.filter((t) => {
      const mentioned = normalizeEmailArray(t.mentioned_emails);
      if (mentioned.includes(normalizedUserEmail)) return true;
      const tagged = resolveMentionedEmails(`${t.judul || ''}\n${t.konten || ''}`, mahasiswaMap, {
        excludeEmail: t.author_email,
      });
      return tagged.includes(normalizedUserEmail);
    }).length;
  }, [isGuest, normalizedUserEmail, visibleThreads, mahasiswaMap]);

  const activeSavedCount = useMemo(() => {
    if (bookmarkedIds.length === 0) return 0;
    const idSet = new Set(visibleThreads.map((t) => String(t.id)));
    return bookmarkedIds.filter((id) => idSet.has(id)).length;
  }, [visibleThreads, bookmarkedIds]);

  const unansweredCount = useMemo(() => {
    return visibleThreads.filter((t) => (commentsByThreadId.get(String(t.id))?.length || 0) === 0)
      .length;
  }, [visibleThreads, commentsByThreadId]);

  const selectedAuthorLabel = useMemo(() => {
    if (!authorFilter) return '';
    return scoreMap[authorFilter]?.name || authorFilter;
  }, [authorFilter, scoreMap]);

  const hasActiveFilters = Boolean(
    filterKategori !== 'Semua' ||
      filterSemester !== 'Semua' ||
      filterMatkul !== 'Semua' ||
      onlyMyThreads ||
      onlyMentionedMe ||
      onlyBookmarked ||
      onlyUnanswered ||
      authorFilter ||
      searchQuery.trim()
  );

  const handleResetAllFilters = useCallback(() => {
    setFilterKategori('Semua');
    setFilterSemester('Semua');
    setFilterMatkul('Semua');
    setOnlyMyThreads(false);
    setOnlyMentionedMe(false);
    setOnlyBookmarked(false);
    setOnlyUnanswered(false);
    setAuthorFilter('');
    setSearchQuery('');
    setDebouncedSearch('');
    setSearchExpanded(false);
    setSortBy('terbaru');
  }, []);

  const handleChangeNewSemester = (smtVal) => {
    setNewSemester(Number(smtVal));
    setNewMatkul('Umum');
  };

  const resolveAuthorProfile = useCallback(
    (email, fallbackName, options = {}) => {
      const cleanEmail = normalizeEmail(email);
      const isAnonymous = Boolean(options?.isAnonymous);
      const isSelf = Boolean(cleanEmail && cleanEmail === normalizedUserEmail);
      const key = cleanEmail || String(fallbackName || '').trim().toLowerCase();
      const mhs = cleanEmail ? mahasiswaMap[cleanEmail] : null;
      const realDisplayName =
        mhs?.nickname || mhs?.username || fallbackName || mhs?.nama || 'Anggota Kelas';

      if (isAnonymous) {
        return {
          displayName: isSelf ? 'Anonim (Anda)' : 'Mahasiswa Anonim',
          realName: isAdmin ? realDisplayName : '',
          avatarUrl: null,
          points: 0,
          isAnonymous: true,
          isSelf,
        };
      }

      const avatarUrl = sanitizeAvatarUrl(mhs?.avatar_url) || null;
      const points = key ? scoreMap[key]?.points || 0 : 0;
      return {
        displayName: realDisplayName,
        realName: realDisplayName,
        avatarUrl,
        points,
        isAnonymous: false,
        isSelf,
      };
    },
    [mahasiswaMap, scoreMap, normalizedUserEmail, isAdmin]
  );

  const handleExpandComposer = () => {
    if (isGuest) {
      requireLogin?.('forum', 'Masuk untuk memulai diskusi.');
      return;
    }
    setComposerExpanded(true);
    window.setTimeout(() => newJudulRef.current?.focus(), 40);
  };

  const handleCreateThread = async (e) => {
    e?.preventDefault();
    if (submittingRef.current || !isSupabaseConfigured) return;
    if (isGuest || !normalizedUserEmail) {
      requireLogin?.('forum', 'Masuk untuk memulai diskusi.');
      return;
    }

    const cleanJudul = sanitizeForumInput(newJudul, MAX_JUDUL_LENGTH, false);
    const cleanKonten = sanitizeForumInput(newKonten, MAX_KONTEN_LENGTH, true);

    if (!cleanJudul || !cleanKonten) {
      notifyAlert('Judul dan isi diskusi wajib diisi.', 'error');
      return;
    }

    const targetMentionEmails = resolveMentionedEmails(
      `${cleanJudul}\n${cleanKonten}`,
      mahasiswaMap,
      { excludeEmail: normalizedUserEmail }
    );

    if (isMentionOnlyPost && targetMentionEmails.length === 0) {
      notifyAlert('Tag minimal 1 mahasiswa (@nama atau @nim) untuk mode Khusus Mention.', 'warning');
      newKontenRef.current?.focus();
      return;
    }

    let candidateLinks = [...newLinks];
    if (linkInput.trim()) {
      if (!linkInputValidation.valid) {
        notifyAlert(linkInputValidation.error || 'Tautan lampiran tidak valid.', 'error');
        return;
      }
      if (editingLinkIdx !== null) {
        candidateLinks = candidateLinks.map((item, idx) =>
          idx === editingLinkIdx ? linkInputValidation.url : item
        );
      } else if (candidateLinks.length < MAX_ATTACHMENTS && linkInputValidation.url) {
        candidateLinks.push(linkInputValidation.url);
      }
    }

    const safeKategori = normalizeForumCategory(newKategori);

    const now = Date.now();
    if (now - lastPostAtRef.current < POST_COOLDOWN_MS) {
      notifyAlert('Tunggu beberapa detik sebelum posting lagi.', 'warning');
      return;
    }

    const linksCheck = validateAttachmentLinks(candidateLinks);
    if (!linksCheck.valid) {
      notifyAlert(linksCheck.error, 'error');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);

    try {
      const realAuthorDisplay = sanitizeForumInput(
        currentUserName || normalizedUserEmail.split('@')[0],
        60,
        false
      );
      const storedAuthorName = isAnonymousPost ? 'Mahasiswa Anonim' : realAuthorDisplay;

      const basePayload = {
        author_email: normalizedUserEmail,
        author_name: storedAuthorName,
        kategori: safeKategori,
        semester: Number(newSemester) || aktifSmt || 3,
        matkul: sanitizeForumInput(newMatkul || 'Umum', 100, false) || 'Umum',
        judul: cleanJudul,
        konten: cleanKonten,
        link_lampiran: linksCheck.serialized,
        upvotes: [normalizedUserEmail],
        is_locked: false,
        is_anonymous: Boolean(isAnonymousPost),
        is_mention_only: Boolean(isMentionOnlyPost),
        mentioned_emails: targetMentionEmails,
      };

      const { data: createdThread, error } = await supabase
        .from('forum_threads')
        .insert([basePayload])
        .select(THREAD_SELECT_COLUMNS)
        .single();

      if (error) {
        notifyAlert(formatSafeDbError(error, 'Gagal memposting diskusi.'), 'error');
        return;
      }

      lastPostAtRef.current = Date.now();

      if (createdThread && isMountedRef.current) {
        setThreads((prev) => [
          createdThread,
          ...prev.filter((t) => String(t.id) !== String(createdThread.id)),
        ]);
        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId: createdThread.id,
          action: 'create',
        });
        sendForumNotifications({
          senderEmail: normalizedUserEmail,
          senderName: storedAuthorName,
          thread: createdThread,
          content: `${cleanJudul}\n${cleanKonten}`,
          type: 'post',
          mahasiswaMap,
          isAnonymous: Boolean(isAnonymousPost),
        }).catch(() => {});
      }

      if (isMountedRef.current) {
        handleClearDraft();
        setComposerExpanded(false);
        notifyAlert(
          isMentionOnlyPost
            ? 'Diskusi privat khusus mention diposting.'
            : isAnonymousPost
            ? 'Diskusi anonim diposting.'
            : 'Diskusi diposting.',
          'sukses'
        );
      }
    } catch (err) {
      if (isMountedRef.current) {
        notifyAlert(formatSafeDbError(err, 'Gagal memposting diskusi.'), 'error');
      }
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setSubmitting(false);
    }
  };

  const handleSaveEditThread = useCallback(
    async (threadId, draft) => {
      if (isGuest || !normalizedUserEmail || !isSupabaseConfigured) return false;
      const targetThread = threads.find((t) => String(t.id) === String(threadId));
      if (!targetThread) return false;

      const authorEmail = normalizeEmail(targetThread.author_email);
      const isOwner = Boolean(authorEmail) && authorEmail === normalizedUserEmail;
      if (!isOwner) {
        if (!isAdmin) {
          notifyAlert('Akses edit ditolak.', 'error');
          return false;
        }
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized) {
          notifyAlert('Akses admin tidak terverifikasi.', 'error');
          return false;
        }
      }

      const cleanJudul = sanitizeForumInput(draft.judul, MAX_JUDUL_LENGTH, false);
      const cleanKonten = sanitizeForumInput(draft.konten, MAX_KONTEN_LENGTH, true);

      if (!cleanJudul || !cleanKonten) {
        notifyAlert('Judul dan isi wajib diisi.', 'error');
        return false;
      }

      const updatedMentions = resolveMentionedEmails(
        `${cleanJudul}\n${cleanKonten}`,
        mahasiswaMap,
        { excludeEmail: authorEmail || normalizedUserEmail }
      );

      if (targetThread.is_mention_only && updatedMentions.length === 0) {
        notifyAlert('Diskusi Khusus Mention wajib men-tag minimal 1 mahasiswa.', 'warning');
        return false;
      }

      const linksCheck = validateAttachmentLinks(draft.links);
      if (!linksCheck.valid) {
        notifyAlert(linksCheck.error, 'error');
        return false;
      }

      const patch = {
        judul: cleanJudul,
        konten: cleanKonten,
        link_lampiran: linksCheck.serialized,
        mentioned_emails: updatedMentions,
      };

      const prevSnapshot = targetThread;
      setThreads((prev) =>
        prev.map((t) => (String(t.id) === String(threadId) ? { ...t, ...patch } : t))
      );

      try {
        const { data: updatedRows, error } = await supabase
          .from('forum_threads')
          .update(patch)
          .eq('id', threadId)
          .select('id');

        if (error || !updatedRows || updatedRows.length === 0) {
          throw error || new Error('Perubahan ditolak server.');
        }

        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId,
          action: 'update',
        });
        notifyAlert('Perubahan disimpan.', 'sukses');
        return true;
      } catch (err) {
        if (isMountedRef.current) {
          setThreads((prev) =>
            prev.map((t) => (String(t.id) === String(threadId) ? prevSnapshot : t))
          );
          notifyAlert(formatSafeDbError(err, 'Gagal menyimpan perubahan.'), 'error');
        }
        return false;
      }
    },
    [isGuest, threads, normalizedUserEmail, isAdmin, mahasiswaMap, notifyAlert]
  );

  const handleToggleUpvote = useCallback(
    async (e, thread) => {
      e?.stopPropagation();
      if (isGuest || !normalizedUserEmail) {
        requireLogin?.('forum', 'Masuk untuk memberi upvote.');
        return;
      }
      if (!isSupabaseConfigured) return;

      const tid = String(thread.id);
      if (upvotingIdsRef.current.has(tid)) return;
      upvotingIdsRef.current.add(tid);

      const currentUpvotes = Array.isArray(thread.upvotes) ? thread.upvotes : [];
      const hasVoted = currentUpvotes.some((em) => normalizeEmail(em) === normalizedUserEmail);
      const nextUpvotes = hasVoted
        ? currentUpvotes.filter((em) => normalizeEmail(em) !== normalizedUserEmail)
        : [...currentUpvotes, normalizedUserEmail];

      setThreads((prev) =>
        prev.map((t) => (String(t.id) === tid ? { ...t, upvotes: nextUpvotes } : t))
      );

      try {
        const { error } = await supabase
          .from('forum_threads')
          .update({ upvotes: nextUpvotes })
          .eq('id', thread.id);

        if (error) throw error;
      } catch {
        if (isMountedRef.current) {
          setThreads((prev) =>
            prev.map((t) => (String(t.id) === tid ? { ...t, upvotes: currentUpvotes } : t))
          );
        }
      } finally {
        upvotingIdsRef.current.delete(tid);
      }
    },
    [isGuest, normalizedUserEmail, requireLogin]
  );

  const handleTogglePin = useCallback(
    async (thread) => {
      if (!isAdmin || isGuest || !normalizedUserEmail || !isSupabaseConfigured) {
        notifyAlert('Khusus admin.', 'error');
        return;
      }

      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        notifyAlert('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const nextPinned = !thread.is_pinned;
      setThreads((prev) =>
        prev.map((t) => (String(t.id) === String(thread.id) ? { ...t, is_pinned: nextPinned } : t))
      );

      try {
        const { data: updatedRows, error } = await supabase
          .from('forum_threads')
          .update({ is_pinned: nextPinned })
          .eq('id', thread.id)
          .select('id');

        if (error || !updatedRows || updatedRows.length === 0) {
          throw error || new Error('Akses moderasi ditolak server.');
        }

        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId: thread.id,
          action: 'pin',
        });
        notifyAlert(nextPinned ? 'Diskusi disematkan.' : 'Sematan dilepas.', 'info', {
          duration: 2200,
        });
      } catch (err) {
        if (isMountedRef.current) {
          setThreads((prev) =>
            prev.map((t) =>
              String(t.id) === String(thread.id) ? { ...t, is_pinned: !nextPinned } : t
            )
          );
          notifyAlert(formatSafeDbError(err, 'Gagal mengubah sematan.'), 'error');
        }
      }
    },
    [isAdmin, isGuest, normalizedUserEmail, notifyAlert]
  );

  const handleToggleLock = useCallback(
    async (thread) => {
      if (!isAdmin || isGuest || !normalizedUserEmail || !isSupabaseConfigured) {
        notifyAlert('Khusus admin.', 'error');
        return;
      }

      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        notifyAlert('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const nextLocked = !thread.is_locked;
      setThreads((prev) =>
        prev.map((t) => (String(t.id) === String(thread.id) ? { ...t, is_locked: nextLocked } : t))
      );

      try {
        const { data: updatedRows, error } = await supabase
          .from('forum_threads')
          .update({ is_locked: nextLocked })
          .eq('id', thread.id)
          .select('id');

        if (error || !updatedRows || updatedRows.length === 0) {
          throw error || new Error('Akses moderasi ditolak server.');
        }

        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId: thread.id,
          action: 'lock',
        });
        notifyAlert(nextLocked ? 'Diskusi dikunci.' : 'Diskusi dibuka.', 'info', {
          duration: 2200,
        });
      } catch (err) {
        if (isMountedRef.current) {
          setThreads((prev) =>
            prev.map((t) =>
              String(t.id) === String(thread.id) ? { ...t, is_locked: !nextLocked } : t
            )
          );
          notifyAlert(formatSafeDbError(err, 'Gagal mengubah kunci.'), 'error');
        }
      }
    },
    [isAdmin, isGuest, normalizedUserEmail, notifyAlert]
  );

  // Hapus atomik langsung pada public.forum_threads (ON DELETE CASCADE otomatis menghapus balasan)
  const executeDeleteThread = useCallback(
    async (targetThread) => {
      if (!targetThread || isGuest || !normalizedUserEmail || !isSupabaseConfigured) return;
      const authorEmail = normalizeEmail(targetThread.author_email);
      const isOwner = Boolean(authorEmail) && authorEmail === normalizedUserEmail;
      if (!isOwner) {
        if (!isAdmin) {
          notifyAlert('Akses hapus ditolak.', 'error');
          return;
        }
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized) {
          notifyAlert('Akses admin tidak terverifikasi.', 'error');
          return;
        }
      }

      const targetIdStr = String(targetThread.id);
      const deletedCommentsBackup = comments.filter((c) => String(c.thread_id) === targetIdStr);

      setThreads((prev) => prev.filter((t) => String(t.id) !== targetIdStr));
      setComments((prev) => prev.filter((c) => String(c.thread_id) !== targetIdStr));
      if (String(activeThreadId) === targetIdStr) {
        closeThreadModal();
      }

      try {
        const { data: deletedRows, error } = await supabase
          .from('forum_threads')
          .delete()
          .eq('id', targetThread.id)
          .select('id');

        if (error || !deletedRows || deletedRows.length === 0) {
          throw error || new Error('Akses hapus ditolak server.');
        }

        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId: targetThread.id,
          action: 'delete',
        });
        notifyAlert('Diskusi dihapus.', 'sukses');
      } catch (err) {
        if (isMountedRef.current) {
          setThreads((prev) =>
            prev.some((t) => String(t.id) === targetIdStr) ? prev : [targetThread, ...prev]
          );
          if (deletedCommentsBackup.length > 0) {
            setComments((prev) => [...prev, ...deletedCommentsBackup]);
          }
          notifyAlert(formatSafeDbError(err, 'Gagal menghapus diskusi.'), 'error');
        }
      }
    },
    [
      isGuest,
      normalizedUserEmail,
      isAdmin,
      comments,
      activeThreadId,
      closeThreadModal,
      notifyAlert,
    ]
  );

  const handleRequestDeleteThread = useCallback(
    (thread) => {
      if (typeof showConfirm === 'function') {
        showConfirm(
          'Hapus diskusi dan seluruh balasannya?',
          () => executeDeleteThread(thread),
          {
            title: 'Hapus Diskusi?',
            variant: 'danger',
            targetLabel: thread.judul,
            confirmText: 'Hapus',
            impactNote: isAdmin ? 'Moderasi admin: hapus permanen.' : null,
            requireAck: Boolean(isAdmin),
          }
        );
      }
    },
    [showConfirm, executeDeleteThread, isAdmin]
  );

  const handleOpenThreadModal = useCallback(
    (thread) => {
      if (typeof window !== 'undefined') {
        savedScrollYRef.current = window.scrollY;
      }
      setActiveThreadId(thread.id);
      syncThreadUrlParam(thread.id);
    },
    [syncThreadUrlParam]
  );

  const handleOpenThreadById = useCallback(
    (threadId) => {
      if (threadId === null || threadId === undefined) return;
      if (typeof window !== 'undefined') {
        savedScrollYRef.current = window.scrollY;
      }
      setActiveThreadId(threadId);
      syncThreadUrlParam(threadId);
    },
    [syncThreadUrlParam]
  );

  const handleToggleAgree = useCallback(
    async (e, targetComment, thread) => {
      e?.stopPropagation();
      if (isGuest || !normalizedUserEmail) {
        closeThreadModal();
        requireLogin?.('forum', 'Masuk untuk menyetujui jawaban.');
        return;
      }
      if (!isSupabaseConfigured || votingThreadId === thread.id) return;

      setVotingThreadId(thread.id);

      const prevLocalAgrees = localAgrees;
      const prevComments = comments;

      try {
        const targetAgrees = normalizeAgreeEmails(targetComment, localAgrees);
        const alreadyAgreedHere = targetAgrees.includes(normalizedUserEmail);
        const nextSelectedId = alreadyAgreedHere ? null : targetComment.id;

        const nextLocalAgrees = { ...localAgrees };
        if (nextSelectedId !== null) {
          nextLocalAgrees[String(thread.id)] = {
            commentId: nextSelectedId,
            emails: [normalizedUserEmail],
          };
        } else {
          delete nextLocalAgrees[String(thread.id)];
        }
        setLocalAgrees(nextLocalAgrees);
        writeStorageJson(LOCAL_AGREES_KEY, nextLocalAgrees);

        const updatesToPersist = [];

        const nextCommentsState = comments.map((c) => {
          if (String(c.thread_id) !== String(thread.id)) return c;
          const currentList = normalizeAgreeEmails(c, localAgrees);
          const withoutMe = currentList.filter((em) => em !== normalizedUserEmail);
          const updatedList =
            String(c.id) === String(nextSelectedId)
              ? [...withoutMe, normalizedUserEmail]
              : withoutMe;

          if (
            updatedList.length !== currentList.length ||
            updatedList.some((v, idx) => v !== currentList[idx])
          ) {
            updatesToPersist.push({ id: c.id, agrees: updatedList });
          }

          return { ...c, agrees: updatedList };
        });

        setComments(nextCommentsState);

        for (const item of updatesToPersist) {
          const { error } = await supabase
            .from('forum_comments')
            .update({ agrees: item.agrees })
            .eq('id', item.id);
          if (error) throw error;
        }
      } catch (err) {
        if (isMountedRef.current) {
          setLocalAgrees(prevLocalAgrees);
          writeStorageJson(LOCAL_AGREES_KEY, prevLocalAgrees);
          setComments(prevComments);
          notifyAlert(formatSafeDbError(err, 'Gagal memperbarui persetujuan.'), 'error');
        }
      } finally {
        if (isMountedRef.current) setVotingThreadId(null);
      }
    },
    [
      isGuest,
      closeThreadModal,
      requireLogin,
      votingThreadId,
      localAgrees,
      normalizedUserEmail,
      comments,
      notifyAlert,
    ]
  );

  const handleSaveEditComment = useCallback(
    async (comment, finalContent) => {
      if (isGuest || !normalizedUserEmail || !isSupabaseConfigured) return false;
      const authorEmail = normalizeEmail(comment.author_email);
      const isOwner = Boolean(authorEmail) && authorEmail === normalizedUserEmail;
      if (!isOwner) {
        if (!isAdmin) {
          notifyAlert('Akses edit ditolak.', 'error');
          return false;
        }
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized) {
          notifyAlert('Akses admin tidak terverifikasi.', 'error');
          return false;
        }
      }

      const cleanText = sanitizeForumInput(finalContent, MAX_COMMENT_LENGTH, true);
      if (!cleanText) {
        notifyAlert(`Balasan 1–${MAX_COMMENT_LENGTH} karakter.`, 'error');
        return false;
      }

      const prevContent = comment.konten;
      setComments((prev) =>
        prev.map((c) => (String(c.id) === String(comment.id) ? { ...c, konten: cleanText } : c))
      );

      try {
        const { data: updatedRows, error } = await supabase
          .from('forum_comments')
          .update({ konten: cleanText })
          .eq('id', comment.id)
          .select('id');

        if (error || !updatedRows || updatedRows.length === 0) {
          throw error || new Error('Perubahan balasan ditolak server.');
        }

        notifyAlert('Balasan diperbarui.', 'sukses', { duration: 2200 });
        return true;
      } catch (err) {
        if (isMountedRef.current) {
          setComments((prev) =>
            prev.map((c) =>
              String(c.id) === String(comment.id) ? { ...c, konten: prevContent } : c
            )
          );
          notifyAlert(formatSafeDbError(err, 'Gagal mengedit balasan.'), 'error');
        }
        return false;
      }
    },
    [isGuest, normalizedUserEmail, isAdmin, notifyAlert]
  );

  const handleAddComment = useCallback(
    async (thread, text, parentId = null, isAnonymousReply = false) => {
      if (isGuest || !normalizedUserEmail || !isSupabaseConfigured) return false;
      if (thread.is_locked && !isAdmin) {
        notifyAlert('Diskusi ini dikunci.', 'error');
        return false;
      }

      const now = Date.now();
      if (now - lastCommentAtRef.current < COMMENT_COOLDOWN_MS) {
        notifyAlert('Tunggu sebentar sebelum membalas.', 'warning');
        return false;
      }

      const cleanText = sanitizeForumInput(text, MAX_COMMENT_LENGTH, true);
      if (!cleanText) {
        notifyAlert(`Balasan 1–${MAX_COMMENT_LENGTH} karakter.`, 'error');
        return false;
      }

      const safeParentId =
        parentId !== null && !String(parentId).startsWith('temp-') ? parentId : null;

      lastCommentAtRef.current = now;
      const realAuthorDisplay = sanitizeForumInput(
        currentUserName || normalizedUserEmail.split('@')[0],
        60,
        false
      );
      const storedAuthorName = isAnonymousReply ? 'Mahasiswa Anonim' : realAuthorDisplay;
      const tempId = `temp-${Date.now()}`;
      const optimisticComment = {
        id: tempId,
        thread_id: thread.id,
        parent_id: safeParentId,
        author_email: normalizedUserEmail,
        author_name: storedAuthorName,
        konten: cleanText,
        is_solution: false,
        is_anonymous: Boolean(isAnonymousReply),
        agrees: [],
        created_at: new Date().toISOString(),
      };

      setComments((prev) => [...prev, optimisticComment]);

      try {
        const { data: insertedComment, error } = await supabase
          .from('forum_comments')
          .insert([
            {
              thread_id: thread.id,
              parent_id: safeParentId,
              author_email: normalizedUserEmail,
              author_name: storedAuthorName,
              konten: cleanText,
              is_anonymous: Boolean(isAnonymousReply),
              agrees: [],
            },
          ])
          .select(COMMENT_COLUMNS)
          .single();

        if (error) throw error;

        if (insertedComment && isMountedRef.current) {
          setComments((prev) => {
            if (prev.some((c) => String(c.id) === String(insertedComment.id))) {
              return prev.filter((c) => c.id !== tempId);
            }
            return prev.map((c) => (c.id === tempId ? insertedComment : c));
          });
        }

        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId: thread.id,
          action: 'comment',
        });

        sendForumNotifications({
          senderEmail: normalizedUserEmail,
          senderName: storedAuthorName,
          thread,
          content: cleanText,
          type: 'reply',
          mahasiswaMap,
          isAnonymous: Boolean(isAnonymousReply),
        }).catch(() => {});

        return true;
      } catch (err) {
        if (isMountedRef.current) {
          setComments((prev) => prev.filter((c) => c.id !== tempId));
          notifyAlert(formatSafeDbError(err, 'Gagal mengirim balasan.'), 'error');
        }
        return false;
      }
    },
    [isGuest, normalizedUserEmail, isAdmin, currentUserName, mahasiswaMap, notifyAlert]
  );

  const executeDeleteComment = useCallback(
    async (targetComment) => {
      if (!targetComment || isGuest || !normalizedUserEmail || !isSupabaseConfigured) return;
      const authorEmail = normalizeEmail(targetComment.author_email);
      const isOwner = Boolean(authorEmail) && authorEmail === normalizedUserEmail;
      if (!isOwner) {
        if (!isAdmin) {
          notifyAlert('Akses hapus ditolak.', 'error');
          return;
        }
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized) {
          notifyAlert('Akses admin tidak terverifikasi.', 'error');
          return;
        }
      }

      const targetId = targetComment.id;
      setComments((prev) => prev.filter((c) => String(c.id) !== String(targetId)));

      try {
        const { data: deletedRows, error } = await supabase
          .from('forum_comments')
          .delete()
          .eq('id', targetId)
          .select('id');

        if (error || !deletedRows || deletedRows.length === 0) {
          throw error || new Error('Penghapusan balasan ditolak server.');
        }

        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId: targetComment.thread_id,
          action: 'delete-comment',
        });
        notifyAlert('Balasan dihapus.', 'sukses', { duration: 2200 });
      } catch (err) {
        if (isMountedRef.current) {
          setComments((prev) => [...prev, targetComment]);
          notifyAlert(formatSafeDbError(err, 'Gagal menghapus balasan.'), 'error');
        }
      }
    },
    [isGuest, normalizedUserEmail, isAdmin, notifyAlert]
  );

  const handleRequestDeleteComment = useCallback(
    (comment) => {
      const rawText = (comment.konten || '').trim();
      const snippet =
        rawText.length > 90
          ? `${rawText.slice(0, 90).trimEnd()}...`
          : rawText || '(Balasan kosong)';

      if (typeof showConfirm === 'function') {
        showConfirm(
          'Hapus balasan ini secara permanen?',
          () => executeDeleteComment(comment),
          {
            title: 'Hapus Balasan?',
            variant: 'danger',
            targetLabel: `"${snippet}"`,
            confirmText: 'Hapus',
            impactNote: isAdmin ? 'Moderasi admin: hapus komentar.' : null,
            requireAck: false,
          }
        );
      }
    },
    [showConfirm, executeDeleteComment, isAdmin]
  );

  const filteredThreads = useMemo(() => {
    const bookmarkSet = onlyBookmarked ? new Set(bookmarkedIds) : null;
    const q = deferredSearchQuery.trim().toLowerCase();

    return visibleThreads
      .filter((t) => {
        if (onlyMyThreads && !isGuest) {
          if (normalizeEmail(t.author_email) !== normalizedUserEmail) {
            return false;
          }
        }
        if (onlyMentionedMe && !isGuest) {
          const mentioned = normalizeEmailArray(t.mentioned_emails);
          const inArray = Boolean(normalizedUserEmail && mentioned.includes(normalizedUserEmail));
          if (!inArray) {
            const tagged = resolveMentionedEmails(
              `${t.judul || ''}\n${t.konten || ''}`,
              mahasiswaMap,
              { excludeEmail: t.author_email }
            );
            if (!normalizedUserEmail || !tagged.includes(normalizedUserEmail)) {
              return false;
            }
          }
        }
        if (bookmarkSet && !bookmarkSet.has(String(t.id))) {
          return false;
        }
        if (onlyUnanswered) {
          const count = commentsByThreadId.get(String(t.id))?.length || 0;
          if (count > 0) return false;
        }
        if (authorFilter) {
          // Jangan bocorkan thread anonim ke filter kontributor publik untuk non-admin
          if (t.is_anonymous && !isAdmin) return false;
          const cleanTarget = authorFilter.replace(/^email:/, '');
          const tAuthorKey =
            normalizeEmail(t.author_email) || String(t.author_name || '').trim().toLowerCase();
          if (tAuthorKey !== cleanTarget) return false;
        }
        const normalizedThreadKat = normalizeForumCategory(t.kategori);
        const matchKat = filterKategori === 'Semua' || normalizedThreadKat === filterKategori;
        const threadSmt = Number(t.semester) || 3;
        const matchSmt = filterSemester === 'Semua' || threadSmt === Number(filterSemester);
        const matchMatkul = filterMatkul === 'Semua' || t.matkul === filterMatkul;

        if (!matchKat || !matchSmt || !matchMatkul) return false;
        if (!q) return true;

        const authorInfo = resolveAuthorProfile(t.author_email, t.author_name, {
          isAnonymous: Boolean(t.is_anonymous),
        });
        const searchableAuthor = t.is_anonymous
          ? `${authorInfo.displayName} ${isAdmin ? authorInfo.realName : ''}`
          : `${t.author_name || ''} ${authorInfo.displayName}`;

        return (
          String(t.judul || '').toLowerCase().includes(q) ||
          String(t.konten || '').toLowerCase().includes(q) ||
          String(t.matkul || '').toLowerCase().includes(q) ||
          searchableAuthor.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (Boolean(a.is_pinned) !== Boolean(b.is_pinned)) return a.is_pinned ? -1 : 1;
        if (sortBy === 'populer') {
          const scoreA =
            (Array.isArray(a.upvotes) ? a.upvotes.length : 0) * 2 +
            (commentsByThreadId.get(String(a.id))?.length || 0);
          const scoreB =
            (Array.isArray(b.upvotes) ? b.upvotes.length : 0) * 2 +
            (commentsByThreadId.get(String(b.id))?.length || 0);
          if (scoreB !== scoreA) return scoreB - scoreA;
        } else if (sortBy === 'ramai') {
          const cA = commentsByThreadId.get(String(a.id))?.length || 0;
          const cB = commentsByThreadId.get(String(b.id))?.length || 0;
          if (cB !== cA) return cB - cA;
        }
        return (
          (new Date(b.created_at || 0).getTime() || 0) -
          (new Date(a.created_at || 0).getTime() || 0)
        );
      });
  }, [
    visibleThreads,
    onlyMyThreads,
    onlyMentionedMe,
    isGuest,
    normalizedUserEmail,
    mahasiswaMap,
    onlyBookmarked,
    bookmarkedIds,
    onlyUnanswered,
    commentsByThreadId,
    authorFilter,
    isAdmin,
    filterKategori,
    filterSemester,
    filterMatkul,
    deferredSearchQuery,
    resolveAuthorProfile,
    sortBy,
  ]);

  const displayedThreads = useMemo(
    () => filteredThreads.slice(0, visibleLimit),
    [filteredThreads, visibleLimit]
  );

  const hasMoreThreads = filteredThreads.length > visibleLimit;

  const activeThreadIndex = useMemo(() => {
    if (!activeThreadId) return -1;
    return filteredThreads.findIndex((t) => String(t.id) === String(activeThreadId));
  }, [filteredThreads, activeThreadId]);

  const activeThread = useMemo(() => {
    if (!activeThreadId) return null;
    return visibleThreads.find((t) => String(t.id) === String(activeThreadId)) || null;
  }, [visibleThreads, activeThreadId]);

  const activeThreadComments = useMemo(() => {
    if (!activeThread) return [];
    return commentsByThreadId.get(String(activeThread.id)) || [];
  }, [commentsByThreadId, activeThread]);

  const activeThreadReactions = useMemo(() => {
    if (!activeThread) return {};
    if (
      activeThread.reactions &&
      typeof activeThread.reactions === 'object' &&
      !Array.isArray(activeThread.reactions)
    ) {
      return activeThread.reactions;
    }
    return reactionsMap[String(activeThread.id)] || {};
  }, [activeThread, reactionsMap]);

  const handleNavigateThread = useCallback(
    (offset) => {
      if (activeThreadIndex === -1) return;
      const target = filteredThreads[activeThreadIndex + offset];
      if (!target) return;
      setActiveThreadId(target.id);
      syncThreadUrlParam(target.id);
    },
    [activeThreadIndex, filteredThreads, syncThreadUrlParam]
  );

  const safeLightboxOriginalHref = useMemo(
    () => sanitizeHttpUrl(lightboxMedia?.originalUrl || lightboxMedia?.url),
    [lightboxMedia]
  );

  const lightboxPopup =
    lightboxMedia &&
    typeof document !== 'undefined' &&
    createPortal(
      <div
        role="dialog"
        aria-modal="true"
        aria-label={lightboxMedia.label || 'Pratinjau Media'}
        data-forum-lightbox="true"
        onClick={() => setLightboxMedia(null)}
        className="fixed inset-0 z-[10002] bg-[#090E17]/90 backdrop-blur-sm flex flex-col items-center justify-center p-3 sm:p-6 animate-fade-in"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-4xl flex items-center justify-between gap-2 mb-3 text-white"
        >
          <span className="badge-info text-xs font-extrabold px-3 py-1 rounded-full">
            {lightboxMedia.label}
          </span>
          <div className="flex items-center gap-2">
            {safeLightboxOriginalHref && (
              <a
                href={safeLightboxOriginalHref}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-bold inline-flex items-center gap-1.5 transition-colors duration-200"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Buka Asli</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => setLightboxMedia(null)}
              className="btn-primary px-3 py-1.5 text-xs"
            >
              <X className="w-4 h-4" />
              <span>Tutup</span>
            </button>
          </div>
        </div>

        <img
          onClick={(e) => e.stopPropagation()}
          src={lightboxMedia.url}
          alt={lightboxMedia.label}
          referrerPolicy="no-referrer"
          className="max-h-[80vh] max-w-full object-contain rounded-2xl border border-[#38BDF8]/25 shadow-2xl bg-black/40"
        />
      </div>,
      document.body
    );

  const feedModeItems = useMemo(
    () => [
      {
        id: 'terbaru',
        label: 'Terbaru',
        sub: 'Diskusi terkini',
        Icon: Clock,
        iconCls: 'badge-info',
        badge: null,
      },
      {
        id: 'populer',
        label: 'Populer',
        sub: 'Upvote tertinggi',
        Icon: Flame,
        iconCls: 'badge-warning',
        badge: null,
      },
      {
        id: 'untuk_saya',
        label: 'Untuk Saya',
        sub: 'Tag & diskusi privat',
        Icon: AtSign,
        iconCls: 'badge-indigo',
        badge: mentionedMeCount > 0 ? mentionedMeCount : null,
      },
      {
        id: 'belum_dijawab',
        label: 'Belum Dijawab',
        sub: 'Butuh bantuan',
        Icon: HelpCircle,
        iconCls: 'badge-danger',
        badge: unansweredCount > 0 ? unansweredCount : null,
      },
      {
        id: 'tersimpan',
        label: 'Tersimpan',
        sub: 'Diskusi pilihanmu',
        Icon: Bookmark,
        iconCls: 'badge-royal',
        badge: activeSavedCount > 0 ? activeSavedCount : null,
      },
      {
        id: 'saya',
        label: 'Diskusi Saya',
        sub: 'Postingan milikmu',
        Icon: UserCheck,
        iconCls: 'badge-success',
        badge: myThreadsCount > 0 ? myThreadsCount : null,
      },
    ],
    [mentionedMeCount, unansweredCount, activeSavedCount, myThreadsCount]
  );

  const kategoriNavItems = useMemo(
    () => KATEGORI_FORUM.filter((k) => k !== 'Semua'),
    []
  );

  // GERBANG WAJIB LOGIN UNTUK MODE TAMU
  if (isGuest) {
    return (
      <div className="max-w-lg mx-auto my-8 sm:my-12 animate-fade-in">
        <div className="surface-card rounded-3xl overflow-hidden text-center">
          <div
            aria-hidden="true"
            className="h-[3px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
          />
          <div className="p-6 sm:p-8 space-y-4">
            <div className="w-14 h-14 rounded-2xl badge-royal flex items-center justify-center mx-auto">
              <Lock className="w-7 h-7" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)]">
                Forum Khusus Anggota
              </h2>
              <p className="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed">
                Masuk untuk melihat dan ikut berdiskusi bersama anggota kelas.
              </p>
            </div>
            <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => requireLogin?.('forum', 'Masuk untuk mengakses forum diskusi.')}
                className="btn-primary px-5 py-2.5 text-xs sm:text-sm rounded-full active:scale-95"
              >
                <LogIn className="w-4 h-4" />
                <span>Masuk untuk Akses Forum</span>
              </button>
              {navigateToRoute && (
                <button
                  type="button"
                  onClick={() => navigateToRoute('beranda')}
                  className="btn-ghost px-4 py-2.5 text-xs sm:text-sm rounded-full"
                >
                  <span>Kembali ke Beranda</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1380px] mx-auto animate-fade-in">
      {/* GRID 3-KOLOM DESKTOP (3 : 6 : 3) & 1-KOLOM ADAPTIF MOBILE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* ============================================================
            KOLOM KIRI (~22% / 3 cols, Sticky Desktop)
        ============================================================ */}
        <aside className="hidden lg:block lg:col-span-3 lg:sticky lg:top-20 space-y-4">
          {/* 1. Kartu Mode Feed */}
          <nav
            aria-label="Mode feed forum"
            className="surface-card rounded-2xl p-3 space-y-1"
          >
            {feedModeItems.map((item) => {
              const active = activeFeedMode === item.id;
              const ItemIcon = item.Icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectFeedMode(item.id)}
                  className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left transition-all duration-200 active:scale-[0.98] cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-royal-soft)] text-[var(--accent-royal)] ring-1 ring-[var(--accent-royal-border)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span
                    className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${item.iconCls}`}
                  >
                    <ItemIcon className="w-4 h-4" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <p
                      className={`text-xs font-extrabold truncate leading-tight ${
                        active ? 'text-[var(--accent-royal)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {item.label}
                    </p>
                    <p className="text-[10.5px] text-[var(--text-muted)] truncate mt-0.5">
                      {item.sub}
                    </p>
                  </div>
                  {item.badge !== null && (
                    <span className="badge-royal text-[10px] font-extrabold px-1.5 py-0.5 rounded-full tabular-nums shrink-0">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* 2. Kartu Kategori Umum */}
          <section className="surface-card rounded-2xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 px-1">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                Kategori Umum
              </h3>
              {filterKategori !== 'Semua' && (
                <button
                  type="button"
                  onClick={() => setFilterKategori('Semua')}
                  className="text-[10.5px] font-bold text-[var(--accent-royal)] hover:underline cursor-pointer"
                >
                  Semua
                </button>
              )}
            </div>

            <div className="space-y-1">
              {kategoriNavItems.map((kat) => {
                const active = filterKategori === kat;
                const visual = getKategoriVisualMeta(kat);
                const KatIcon = visual.Icon;
                const count = categoryCounts[kat] || 0;

                return (
                  <button
                    key={kat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilterKategori(active ? 'Semua' : kat)}
                    className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left transition-all duration-200 active:scale-[0.98] cursor-pointer ${
                      active
                        ? 'bg-[var(--accent-royal-soft)] ring-1 ring-[var(--accent-royal-border)]'
                        : 'hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <span
                      className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${visual.iconBgCls}`}
                    >
                      <KatIcon className="w-4 h-4" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <p
                        className={`text-xs font-extrabold truncate leading-tight ${
                          active ? 'text-[var(--accent-royal)]' : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {getKategoriLabel(kat)}
                      </p>
                      <p className="text-[10.5px] text-[var(--text-muted)] tabular-nums mt-0.5">
                        {count} diskusi aktif
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 3. Kartu Filter Semester & Mata Kuliah */}
          <section className="surface-card rounded-2xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                  Filter Akademik
                </h3>
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetAllFilters}
                  className="text-[10.5px] font-bold text-[#E11D48] dark:text-[#FB7185] hover:underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>

            <div className="space-y-2">
              <select
                value={filterSemester}
                aria-label="Filter semester"
                onChange={(e) => {
                  setFilterSemester(e.target.value);
                  setFilterMatkul('Semua');
                }}
                className="w-full px-3 py-2 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl text-xs font-bold text-[var(--text-primary)] cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
              >
                <option value="Semua">Semua Semester</option>
                {daftarSemester.map((smt) => (
                  <option key={smt} value={smt}>
                    Semester {smt}
                  </option>
                ))}
              </select>

              <select
                value={filterMatkul}
                aria-label="Filter mata kuliah"
                onChange={(e) => setFilterMatkul(e.target.value)}
                className="w-full px-3 py-2 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl text-xs font-semibold text-[var(--text-secondary)] cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
              >
                <option value="Semua">Semua Mata Kuliah</option>
                <option value="Umum">Umum</option>
                {matkulFilterOptions.map((nama) => (
                  <option key={nama} value={nama}>
                    {nama}
                  </option>
                ))}
              </select>
            </div>
          </section>
        </aside>

        {/* ============================================================
            KOLOM TENGAH (~52% / 6 cols — Area Feed Utama)
        ============================================================ */}
        <main className="lg:col-span-6 min-w-0 space-y-4">
          {/* NAVIGASI MOBILE (< lg): Segmented Tab Bar + Horizontal Kategori + Filter */}
          <section className="lg:hidden surface-card rounded-2xl overflow-hidden">
            <div
              aria-hidden="true"
              className="h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
            />
            <div className="p-3.5 space-y-2.5">
              {/* Segmented Tab Bar Mobile */}
              <div className="segmented-control grid grid-cols-4 w-full" role="tablist">
                {[
                  { id: 'terbaru', label: 'Terbaru', Icon: Clock },
                  { id: 'populer', label: 'Populer', Icon: Flame },
                  {
                    id: 'untuk_saya',
                    label: mentionedMeCount > 0 ? `Tag (${mentionedMeCount})` : 'Untuk Saya',
                    Icon: AtSign,
                  },
                  {
                    id: 'tersimpan',
                    label: activeSavedCount > 0 ? `Simpan (${activeSavedCount})` : 'Simpan',
                    Icon: Bookmark,
                  },
                ].map((tab) => {
                  const active = activeFeedMode === tab.id;
                  const TabIcon = tab.Icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => handleSelectFeedMode(tab.id)}
                      className={`px-1.5 py-1.5 rounded-lg text-[11px] font-extrabold inline-flex items-center justify-center gap-1 transition-colors duration-200 cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      <TabIcon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Strip Kategori Umum Horizontal Halus (.scroll-fade-x) */}
              <div className="scroll-fade-x flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                {KATEGORI_FORUM.map((kat) => (
                  <button
                    key={kat}
                    type="button"
                    aria-pressed={filterKategori === kat}
                    onClick={() => setFilterKategori(kat)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors duration-200 active:scale-95 cursor-pointer shrink-0 ${
                      filterKategori === kat
                        ? 'bg-[var(--accent-royal)] text-white'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]'
                    }`}
                  >
                    {getKategoriShortLabel(kat)}
                  </button>
                ))}

                <button
                  type="button"
                  aria-pressed={onlyUnanswered}
                  onClick={() =>
                    handleSelectFeedMode(onlyUnanswered ? 'terbaru' : 'belum_dijawab')
                  }
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors duration-200 cursor-pointer shrink-0 tabular-nums ${
                    onlyUnanswered
                      ? 'badge-warning'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]'
                  }`}
                >
                  Belum Dijawab{unansweredCount > 0 ? ` (${unansweredCount})` : ''}
                </button>
              </div>

              {/* Filter Semester & Matkul Mobile */}
              <div className="flex items-center gap-1.5">
                <select
                  value={filterSemester}
                  aria-label="Filter semester mobile"
                  onChange={(e) => {
                    setFilterSemester(e.target.value);
                    setFilterMatkul('Semua');
                  }}
                  className="px-2.5 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl text-[11px] font-bold text-[var(--text-primary)]"
                >
                  <option value="Semua">Semua SMT</option>
                  {daftarSemester.map((smt) => (
                    <option key={smt} value={smt}>
                      SMT {smt}
                    </option>
                  ))}
                </select>

                <select
                  value={filterMatkul}
                  aria-label="Filter matkul mobile"
                  onChange={(e) => setFilterMatkul(e.target.value)}
                  className="flex-1 min-w-0 px-2.5 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl text-[11px] font-semibold text-[var(--text-secondary)]"
                >
                  <option value="Semua">Semua Matkul</option>
                  <option value="Umum">Umum</option>
                  {matkulFilterOptions.map((nama) => (
                    <option key={nama} value={nama}>
                      {nama}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={openExpandableSearch}
                  aria-label="Cari diskusi"
                  className="w-8 h-8 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-200 active:scale-95 shrink-0 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => fetchForumData(true)}
                  disabled={refreshing}
                  aria-label="Segarkan"
                  className="w-8 h-8 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-200 active:scale-95 disabled:opacity-50 shrink-0 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''
                    }`}
                  />
                </button>
              </div>
            </div>
          </section>

          {/* BAR PENCARIAN & HEADER RINGKAS FEED */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tracking-tight">
                Forum Diskusi
              </h2>
              {authorFilter && (
                <span className="badge-royal inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold">
                  <span className="truncate max-w-[120px]">{selectedAuthorLabel}</span>
                  <button
                    type="button"
                    onClick={() => setAuthorFilter('')}
                    aria-label="Hapus filter kontributor"
                    className="cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetAllFilters}
                  className="badge-danger hover:opacity-90 px-2.5 py-0.5 rounded-full text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-200 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset Filter</span>
                </button>
              )}
            </div>

            <div className="hidden lg:flex items-center gap-1.5">
              {searchExpanded || searchQuery ? (
                <div className="relative w-56 animate-fade-in">
                  <Search className="w-3.5 h-3.5 text-[var(--accent-cyan)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    maxLength={100}
                    value={searchQuery}
                    aria-label="Cari diskusi forum"
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setSearchQuery('');
                        setDebouncedSearch('');
                        setSearchExpanded(false);
                      }
                    }}
                    onBlur={() => {
                      if (!searchQuery.trim()) setSearchExpanded(false);
                    }}
                    placeholder="Cari topik, matkul..."
                    className="w-full pl-8 pr-7 py-1.5 bg-[var(--bg-surface)] border border-[var(--accent-royal-border)] rounded-full text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                  />
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setSearchQuery('');
                      setDebouncedSearch('');
                      setSearchExpanded(false);
                    }}
                    aria-label="Tutup pencarian"
                    className="w-5 h-5 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={openExpandableSearch}
                  aria-label="Cari diskusi"
                  title="Cari (/)"
                  className="w-8 h-8 rounded-full bg-transparent hover:bg-[var(--bg-muted)] border border-transparent hover:border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-all duration-200 active:scale-95 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={() => fetchForumData(true)}
                disabled={refreshing}
                aria-label="Segarkan forum"
                title="Segarkan"
                className="w-8 h-8 rounded-full bg-transparent hover:bg-[var(--bg-muted)] border border-transparent hover:border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Input Pencarian Mobile Saat Diperluas */}
          {(searchExpanded || searchQuery) && (
            <div className="lg:hidden relative animate-fade-in">
              <Search className="w-3.5 h-3.5 text-[var(--accent-cyan)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                maxLength={100}
                value={searchQuery}
                aria-label="Cari diskusi forum mobile"
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setSearchQuery('');
                    setDebouncedSearch('');
                    setSearchExpanded(false);
                  }
                }}
                placeholder="Cari judul, isi, atau matkul..."
                className="w-full pl-9 pr-9 py-2 bg-[var(--bg-surface)] border border-[var(--accent-royal-border)] rounded-2xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setDebouncedSearch('');
                  setSearchExpanded(false);
                }}
                aria-label="Tutup pencarian"
                className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* INLINE COMPOSER BAR */}
          <section className="surface-card rounded-2xl overflow-hidden transition-all duration-200">
            {!composerExpanded ? (
              <div
                role="button"
                tabIndex={0}
                onClick={handleExpandComposer}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleExpandComposer();
                  }
                }}
                className="w-full px-3.5 sm:px-4 py-3 flex items-center gap-3 text-left hover:bg-[var(--bg-subtle)] transition-colors duration-200 cursor-pointer"
              >
                <SafeAvatar
                  src={myProfile.avatarUrl}
                  alt={myProfile.displayName}
                  className="w-9 h-9 rounded-full object-cover border border-[var(--border-subtle)] shrink-0 bg-[var(--bg-surface)]"
                  fallback={
                    <span className="w-9 h-9 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/35 text-xs font-extrabold inline-flex items-center justify-center shrink-0">
                      {getInitials(myProfile.displayName)}
                    </span>
                  }
                />
                <div className="flex-1 min-w-0 px-3.5 py-2 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs sm:text-[13px] text-[var(--text-muted)] font-medium truncate">
                  {hasDraft
                    ? `Lanjutkan draft: ${newJudul.trim() || 'Diskusi baru...'}`
                    : 'Mulai diskusi, tanya jawab, atau berbagi info...'}
                </div>
                <span className="btn-primary px-3.5 py-2 text-xs rounded-full shrink-0 active:scale-95">
                  {hasDraft ? 'Lanjut' : 'Buat Post'}
                </span>
              </div>
            ) : (
              <form
                onSubmit={handleCreateThread}
                className="p-4 sm:p-5 space-y-3.5 animate-fade-in"
              >
                {/* Header Composer */}
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isAnonymousPost ? (
                      <span className="w-8 h-8 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0">
                        <EyeOff className="w-4 h-4" />
                      </span>
                    ) : (
                      <SafeAvatar
                        src={myProfile.avatarUrl}
                        alt={myProfile.displayName}
                        className="w-8 h-8 rounded-full object-cover border border-[var(--border-subtle)] shrink-0 bg-[var(--bg-surface)]"
                        fallback={
                          <span className="w-8 h-8 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/35 text-[11px] font-extrabold inline-flex items-center justify-center shrink-0">
                            {getInitials(myProfile.displayName)}
                          </span>
                        }
                      />
                    )}
                    <div className="min-w-0">
                      <span className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate block">
                        {isAnonymousPost ? 'Mahasiswa Anonim (Anda)' : myProfile.displayName}
                      </span>
                    </div>
                    {hasDraft && (
                      <span className="badge-warning text-[10px] font-bold px-2 py-0.5 rounded-full">
                        Draft
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {hasDraft && (
                      <button
                        type="button"
                        onClick={handleRequestClearDraft}
                        className="badge-warning hover:opacity-90 px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-200 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reset</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setComposerExpanded(false);
                        setMentionState(null);
                      }}
                      aria-label="Tutup composer"
                      className="w-8 h-8 rounded-full bg-transparent hover:bg-[var(--bg-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Sakelar Mode Anonim & Khusus Mention */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isAnonymousPost}
                    onClick={() => setIsAnonymousPost((prev) => !prev)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border inline-flex items-center gap-1.5 transition-all duration-200 active:scale-95 cursor-pointer ${
                      isAnonymousPost
                        ? 'bg-[#0F172A] text-[#38BDF8] border-[#38BDF8]/65 dark:bg-sky-500/20 dark:text-[#38BDF8]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>Posting Anonim</span>
                    <span
                      className={`ml-0.5 text-[10px] px-1.5 py-0.2 rounded-full ${
                        isAnonymousPost
                          ? 'bg-[#38BDF8] text-[#090E17]'
                          : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'
                      }`}
                    >
                      {isAnonymousPost ? 'Aktif' : 'Off'}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={isMentionOnlyPost}
                    onClick={() => setIsMentionOnlyPost((prev) => !prev)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border inline-flex items-center gap-1.5 transition-all duration-200 active:scale-95 cursor-pointer ${
                      isMentionOnlyPost
                        ? 'bg-[#4F46E5] text-white border-[#4F46E5] dark:bg-indigo-500/25 dark:text-[#A5B4FC] dark:border-[#818CF8]/60'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Khusus Mention</span>
                    <span
                      className={`ml-0.5 text-[10px] px-1.5 py-0.2 rounded-full ${
                        isMentionOnlyPost
                          ? 'bg-white text-[#4F46E5] dark:bg-[#818CF8] dark:text-[#090E17]'
                          : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'
                      }`}
                    >
                      {isMentionOnlyPost ? 'Privat' : 'Publik'}
                    </span>
                  </button>
                </div>

                {/* Banner Status Khusus Mention */}
                {isMentionOnlyPost && (
                  <div
                    className={`p-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 animate-fade-in ${
                      resolvedMentionEmails.length > 0 ? 'badge-indigo' : 'badge-warning'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AtSign className="w-3.5 h-3.5 shrink-0" />
                      {resolvedMentionEmails.length > 0 ? (
                        <span className="truncate font-semibold">
                          Hanya terlihat untuk: <b>{resolvedMentionLabels.join(', ')}</b>
                        </span>
                      ) : (
                        <span className="font-bold">
                          Wajib tag minimal 1 mahasiswa (@nama atau @nim) di isi diskusi.
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleInsertSnippet('@', '', '')}
                      className="btn-ghost px-2 py-0.5 text-[11px] font-extrabold shrink-0"
                    >
                      + Tag Mahasiswa
                    </button>
                  </div>
                )}

                {/* Pemilih Kategori Umum, Semester, Matkul & Template */}
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={newKategori}
                    onChange={(e) => setNewKategori(e.target.value)}
                    aria-label="Kategori diskusi"
                    className="px-2.5 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                  >
                    {kategoriNavItems.map((k) => (
                      <option key={k} value={k}>
                        {getKategoriLabel(k)}
                      </option>
                    ))}
                  </select>

                  <select
                    value={newSemester}
                    onChange={(e) => handleChangeNewSemester(e.target.value)}
                    aria-label="Semester diskusi"
                    className="px-2.5 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                  >
                    {daftarSemester.map((smt) => (
                      <option key={smt} value={smt}>
                        SMT {smt}
                      </option>
                    ))}
                  </select>

                  <select
                    value={newMatkul}
                    onChange={(e) => setNewMatkul(e.target.value)}
                    aria-label="Mata kuliah diskusi"
                    className="px-2.5 py-1.5 bg-[var(--bg-subtle)] border border-[var(--border-strong)] rounded-xl text-xs font-medium text-[var(--text-primary)] max-w-[180px] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                  >
                    <option value="Umum">Umum</option>
                    {matkulFormOptions.map((m) => (
                      <option key={m.id} value={m.nama}>
                        {m.nama}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-1 ml-auto">
                    {QUICK_POST_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => handleApplyTemplate(tpl)}
                        className="btn-ghost px-2 py-1 text-[10.5px]"
                      >
                        + {tpl.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Judul */}
                <div className="relative">
                  <input
                    ref={newJudulRef}
                    type="text"
                    maxLength={MAX_JUDUL_LENGTH}
                    value={newJudul}
                    aria-label="Judul diskusi"
                    onChange={(e) => setNewJudul(e.target.value)}
                    placeholder="Judul diskusi atau topik..."
                    className="w-full px-3.5 py-2.5 pr-16 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                    {newJudul.length}/{MAX_JUDUL_LENGTH}
                  </span>
                </div>

                {/* Toolbar Format + Switch Tulis/Pratinjau */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleInsertSnippet('**', '**', 'teks')}
                        className="btn-ghost px-2 py-1 text-[11px]"
                      >
                        <Bold className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertSnippet('`', '`', 'kode')}
                        className="btn-ghost px-2 py-1 text-[11px]"
                      >
                        <Code className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertSnippet('\n> ', '', 'kutipan')}
                        className="btn-ghost px-2 py-1 text-[11px]"
                      >
                        <Quote className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertSnippet('@', '', '')}
                        className="btn-ghost px-2 py-1 text-[11px]"
                      >
                        @Mention
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="segmented-control p-0.5 rounded-lg">
                        <button
                          type="button"
                          aria-pressed={composerTab === 'write'}
                          onClick={() => setComposerTab('write')}
                          className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold transition-colors duration-200 cursor-pointer ${
                            composerTab === 'write'
                              ? 'bg-[var(--accent-royal)] text-white'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          Tulis
                        </button>
                        <button
                          type="button"
                          aria-pressed={composerTab === 'preview'}
                          onClick={() => setComposerTab('preview')}
                          className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold inline-flex items-center gap-1 transition-colors duration-200 cursor-pointer ${
                            composerTab === 'preview'
                              ? 'bg-[var(--accent-royal)] text-white'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          <Eye className="w-2.5 h-2.5" />
                          <span>Pratinjau</span>
                        </button>
                      </div>
                      <span className="text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                        {newKonten.length}/{MAX_KONTEN_LENGTH}
                      </span>
                    </div>
                  </div>

                  {composerTab === 'preview' ? (
                    <div className="w-full min-h-[88px] p-3.5 bg-[var(--bg-subtle)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-line">
                      {newKonten.trim() ? (
                        <InlineFormattedSnippet text={newKonten} />
                      ) : (
                        <span className="text-xs text-[var(--text-muted)]">Belum ada teks.</span>
                      )}
                    </div>
                  ) : (
                    <div className="relative">
                      <textarea
                        ref={newKontenRef}
                        rows="3"
                        maxLength={MAX_KONTEN_LENGTH}
                        value={newKonten}
                        aria-label="Isi diskusi"
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setNewKonten(nextVal);
                          evaluateMentionTrigger(
                            nextVal,
                            e.target.selectionStart ?? nextVal.length
                          );
                        }}
                        onClick={(e) => {
                          evaluateMentionTrigger(
                            e.currentTarget.value,
                            e.currentTarget.selectionStart ?? 0
                          );
                        }}
                        onKeyUp={(e) => {
                          if (
                            ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)
                          ) {
                            return;
                          }
                          evaluateMentionTrigger(
                            e.currentTarget.value,
                            e.currentTarget.selectionStart ?? 0
                          );
                        }}
                        onKeyDown={(e) => {
                          if (mentionState && filteredMentions.length > 0) {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              setMentionActiveIdx((prev) => (prev + 1) % filteredMentions.length);
                              return;
                            }
                            if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              setMentionActiveIdx(
                                (prev) =>
                                  (prev - 1 + filteredMentions.length) % filteredMentions.length
                              );
                              return;
                            }
                            if (e.key === 'Enter' || e.key === 'Tab') {
                              e.preventDefault();
                              handleSelectMention(filteredMentions[mentionActiveIdx]);
                              return;
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setMentionState(null);
                              return;
                            }
                          }

                          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                            e.preventDefault();
                            handleCreateThread(e);
                          }
                        }}
                        placeholder="Tulis detail diskusi atau bagikan informasi... (@mention)"
                        className="w-full p-3.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                      />

                      {mentionState && filteredMentions.length > 0 && (
                        <div className="liquid-glass-strong mt-1.5 rounded-xl overflow-hidden z-20 animate-fade-in">
                          <div className="px-3 py-1.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex items-center justify-between text-[10px] font-bold text-[var(--text-muted)]">
                            <span>Mention</span>
                            <span>↑↓ • Enter</span>
                          </div>
                          <div className="max-h-44 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                            {filteredMentions.map((cand, idx) => {
                              const active = idx === mentionActiveIdx;
                              return (
                                <button
                                  key={cand.handle}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    handleSelectMention(cand);
                                  }}
                                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors duration-200 cursor-pointer ${
                                    active
                                      ? 'bg-[var(--accent-royal-soft)]'
                                      : 'hover:bg-[var(--bg-subtle)]'
                                  }`}
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <SafeAvatar
                                      src={cand.avatarUrl}
                                      alt={cand.label}
                                      className="w-6 h-6 rounded-full object-cover border border-[var(--border-subtle)] shrink-0 bg-[var(--bg-surface)]"
                                      fallback={
                                        <span className="w-6 h-6 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/35 text-[10px] font-extrabold inline-flex items-center justify-center shrink-0">
                                          {getInitials(cand.label)}
                                        </span>
                                      }
                                    />
                                    <div className="min-w-0">
                                      <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                                        {cand.label}
                                      </p>
                                      {cand.subLabel && (
                                        <p className="text-[10px] text-[var(--text-muted)] truncate">
                                          {cand.subLabel}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                  <span className="badge-royal text-[11px] font-bold px-2 py-0.5 rounded-full shrink-0">
                                    @{cand.handle}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Lampiran Link (Maks. 4) */}
                <div className="surface-subcard p-3 rounded-xl space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                      <Paperclip className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>
                        Lampiran ({newLinks.length}/{MAX_ATTACHMENTS})
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowUploadHelper((prev) => !prev)}
                      className="btn-ghost text-[11px] px-2 py-0.5"
                    >
                      <UploadCloud className="w-3 h-3" />
                      <span>{showUploadHelper ? 'Tutup Host' : 'Host Upload'}</span>
                    </button>
                  </div>

                  {showUploadHelper && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5 animate-fade-in">
                      {UPLOAD_PLATFORMS.map((plat) => (
                        <a
                          key={plat.name}
                          href={plat.url}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          className={`px-2 py-0.5 rounded-lg border text-[10.5px] font-bold inline-flex items-center gap-1 transition ${plat.badgeCls}`}
                        >
                          <span>{plat.name}</span>
                          <ExternalLink className="w-2.5 h-2.5 opacity-75" />
                        </a>
                      ))}
                    </div>
                  )}

                  {(newLinks.length < MAX_ATTACHMENTS || editingLinkIdx !== null) && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <div className="relative flex-1 min-w-0">
                          <Link2 className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={linkInputRef}
                            type="url"
                            value={linkInput}
                            aria-label="Tambahkan link lampiran"
                            onChange={(e) => setLinkInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleCommitLinkInput();
                              } else if (e.key === 'Escape' && editingLinkIdx !== null) {
                                e.preventDefault();
                                setEditingLinkIdx(null);
                                setLinkInput('');
                              }
                            }}
                            placeholder="Tempel link HTTPS (Instagram, Giphy, YouTube, Drive)..."
                            className={`w-full pl-8 pr-24 py-2 bg-[var(--bg-surface)] border rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-200 ${
                              !linkInputValidation.empty && !linkInputValidation.valid
                                ? 'border-[#E11D48] dark:border-[#FB7185] focus:ring-rose-500/30'
                                : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)]'
                            }`}
                          />
                          {linkInputValidation.info && (
                            <span className="badge-indigo absolute right-2 top-1/2 -translate-y-1/2 text-[9.5px] font-extrabold px-1.5 py-0.5 rounded-full">
                              {linkInputValidation.info.platformLabel}
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={linkInputValidation.empty || !linkInputValidation.valid}
                          onClick={handleCommitLinkInput}
                          className="btn-primary px-3 py-2 text-xs shrink-0 disabled:opacity-45"
                        >
                          {editingLinkIdx !== null ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Simpan</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>Tambah</span>
                            </>
                          )}
                        </button>

                        {editingLinkIdx !== null && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingLinkIdx(null);
                              setLinkInput('');
                            }}
                            aria-label="Batal edit link"
                            className="btn-ghost w-8 h-8 p-0 shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {!linkInputValidation.empty && !linkInputValidation.valid && (
                        <p className="text-[11px] font-semibold text-[#E11D48] dark:text-[#FB7185] inline-flex items-center gap-1">
                          <AlertCircle className="w-3 h-3 shrink-0" />
                          <span>{linkInputValidation.error}</span>
                        </p>
                      )}
                    </div>
                  )}

                  {newLinks.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="space-y-1.5">
                        {newLinks.map((lnk, idx) => {
                          const info = parseMediaInfo(lnk);
                          const isEditingThis = editingLinkIdx === idx;
                          return (
                            <div
                              key={`composer-lnk-${idx}-${lnk}`}
                              className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-xs ${
                                isEditingThis
                                  ? 'bg-[var(--accent-royal-soft)] border-[var(--accent-royal-border)]'
                                  : 'bg-[var(--bg-surface)] border-[var(--border-subtle)]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="badge-indigo text-[9.5px] font-extrabold px-1.5 py-0.5 rounded-full shrink-0">
                                  {info?.platformLabel || 'Tautan'}
                                </span>
                                <span className="text-[11.5px] text-[var(--text-secondary)] truncate">
                                  {lnk}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleStartEditLink(idx)}
                                  aria-label="Edit lampiran"
                                  className="p-1 rounded-full text-[var(--text-muted)] hover:text-[#D97706] dark:hover:text-[#FBBF24] hover:bg-amber-500/12 transition-colors duration-200 cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveLink(idx)}
                                  aria-label="Hapus lampiran"
                                  className="p-1 rounded-full text-[var(--text-muted)] hover:text-[#E11D48] dark:hover:text-[#FB7185] hover:bg-rose-500/12 transition-colors duration-200 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <MediaGallery
                        rawLinkLampiran={newLinks}
                        isPreview
                        onOpenLightbox={setLightboxMedia}
                      />
                    </div>
                  )}
                </div>

                {/* Tombol Posting */}
                <div className="flex items-center justify-end pt-0.5">
                  <button
                    type="submit"
                    disabled={
                      submitting ||
                      !newJudul.trim() ||
                      !newKonten.trim() ||
                      (isMentionOnlyPost && resolvedMentionEmails.length === 0)
                    }
                    className="btn-primary px-5 py-2 text-xs rounded-full active:scale-95"
                  >
                    {submitting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>{submitting ? 'Mengirim...' : 'Buat Post'}</span>
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* DAFTAR KARTU THREAD HORIZONTAL */}
          {loading ? (
            <ForumStreamSkeleton />
          ) : filteredThreads.length === 0 ? (
            <div className="surface-card rounded-2xl p-10 text-center border-dashed space-y-3">
              <p className="text-xs font-semibold text-[var(--text-muted)]">
                {hasActiveFilters ? 'Belum ada diskusi yang cocok.' : 'Belum ada diskusi.'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetAllFilters}
                  className="btn-primary px-4 py-1.5 text-xs rounded-full"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Filter</span>
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {displayedThreads.map((thread) => {
                const upvoteList = Array.isArray(thread.upvotes) ? thread.upvotes : [];
                const isUpvoted =
                  !isGuest && upvoteList.some((em) => normalizeEmail(em) === normalizedUserEmail);
                const isBookmarked = bookmarkedIds.includes(String(thread.id));
                const threadComments = commentsByThreadId.get(String(thread.id)) || [];
                const hasSolution = Boolean(
                  thread.solution_comment_id ||
                    solutionsMap[String(thread.id)] ||
                    topCommentIdByThread[String(thread.id)]
                );
                const createdMs = new Date(thread.created_at).getTime();
                const isNewSinceVisit =
                  previousVisitRef.current > 0 &&
                  Number.isFinite(createdMs) &&
                  createdMs > previousVisitRef.current &&
                  normalizeEmail(thread.author_email) !== normalizedUserEmail;
                const authorInfo = resolveAuthorProfile(thread.author_email, thread.author_name, {
                  isAnonymous: Boolean(thread.is_anonymous),
                });

                return (
                  <ThreadHorizontalCard
                    key={thread.id}
                    thread={thread}
                    authorInfo={authorInfo}
                    isUpvoted={isUpvoted}
                    upvoteCount={upvoteList.length}
                    replyCount={threadComments.length}
                    isBookmarked={isBookmarked}
                    hasSolution={hasSolution}
                    isNewSinceVisit={isNewSinceVisit}
                    isAdmin={isAdmin}
                    onOpen={handleOpenThreadModal}
                    onToggleUpvote={handleToggleUpvote}
                    onToggleBookmark={handleToggleBookmark}
                    onShare={handleShareThreadInfo}
                    onDelete={handleRequestDeleteThread}
                  />
                );
              })}

              {hasMoreThreads && (
                <div className="flex flex-col items-center gap-2 pt-2">
                  <span className="text-[11px] font-semibold text-[var(--text-muted)] tabular-nums">
                    {displayedThreads.length} / {filteredThreads.length} diskusi
                  </span>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((prev) => prev + THREAD_PAGE_STEP)}
                    className="btn-ghost px-4 py-2 text-xs rounded-full"
                  >
                    <ChevronDown className="w-4 h-4" />
                    <span>
                      Muat Lagi (+
                      {Math.min(
                        THREAD_PAGE_STEP,
                        filteredThreads.length - displayedThreads.length
                      )}
                      )
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* WIDGET TUMPUKAN BAWAH MOBILE (< lg): Agenda Kelas + Diskusi Hangat + Klasemen */}
          <div className="lg:hidden space-y-4 pt-2">
            <AgendaKelasCard
              activeTugasList={activeTugasList}
              urgentTugasCount={urgentTugasCount}
              onOpenTugas={handleOpenTugasPage}
            />

            <ForumHotWidget
              variant="sidebar"
              limit={4}
              isGuest={isGuest}
              externalThreads={visibleThreads}
              externalComments={comments}
              externalMahasiswaMap={mahasiswaMap}
              onOpenThread={handleOpenThreadById}
              onViewAll={handleViewAllHot}
              viewAllLabel="Lihat semua"
            />

            <ForumLeaderboardBar
              userEmail={userEmail}
              isAdmin={isAdmin}
              scoreMap={scoreMap}
              ranking={ranking}
              selectedAuthor={authorFilter}
              onSelectAuthor={setAuthorFilter}
              variant="sidebar"
              maxItems={5}
            />
          </div>
        </main>

        {/* ============================================================
            KOLOM KANAN (~26% / 3 cols, Sticky Desktop)
        ============================================================ */}
        <aside className="hidden lg:block lg:col-span-3 lg:sticky lg:top-20 space-y-4">
          <AgendaKelasCard
            activeTugasList={activeTugasList}
            urgentTugasCount={urgentTugasCount}
            onOpenTugas={handleOpenTugasPage}
          />

          <ForumHotWidget
            variant="sidebar"
            limit={4}
            isGuest={isGuest}
            externalThreads={visibleThreads}
            externalComments={comments}
            externalMahasiswaMap={mahasiswaMap}
            onOpenThread={handleOpenThreadById}
            onViewAll={handleViewAllHot}
            viewAllLabel="Lihat semua"
          />

          <ForumLeaderboardBar
            userEmail={userEmail}
            isAdmin={isAdmin}
            scoreMap={scoreMap}
            ranking={ranking}
            selectedAuthor={authorFilter}
            onSelectAuthor={setAuthorFilter}
            variant="sidebar"
            maxItems={5}
          />
        </aside>
      </div>

      {activeThread && (
        <Suspense fallback={null}>
          <ThreadDetailModal
            thread={activeThread}
            comments={activeThreadComments}
            isGuest={isGuest}
            userEmail={userEmail}
            normalizedUserEmail={normalizedUserEmail}
            currentUserName={currentUserName}
            isAdmin={isAdmin}
            isBookmarked={bookmarkedIds.includes(String(activeThread.id))}
            solutionCommentId={
              activeThread.solution_comment_id ?? solutionsMap[String(activeThread.id)] ?? null
            }
            reactionsMap={activeThreadReactions}
            localAgrees={localAgrees}
            votingThreadId={votingThreadId}
            mentionCandidates={mentionCandidates}
            resolveAuthorProfile={resolveAuthorProfile}
            hasPrevThread={activeThreadIndex > 0}
            hasNextThread={activeThreadIndex !== -1 && activeThreadIndex < filteredThreads.length - 1}
            onPrevThread={() => handleNavigateThread(-1)}
            onNextThread={() => handleNavigateThread(1)}
            onClose={closeThreadModal}
            onToggleUpvote={handleToggleUpvote}
            onToggleBookmark={handleToggleBookmark}
            onShareThreadInfo={handleShareThreadInfo}
            onToggleReaction={handleToggleReaction}
            onTogglePin={handleTogglePin}
            onToggleLock={handleToggleLock}
            onSaveEditThread={handleSaveEditThread}
            onRequestDeleteThread={handleRequestDeleteThread}
            onAddComment={handleAddComment}
            onSaveEditComment={handleSaveEditComment}
            onRequestDeleteComment={handleRequestDeleteComment}
            onToggleAgree={handleToggleAgree}
            onToggleSolution={handleToggleSolution}
            onOpenLightbox={setLightboxMedia}
            requireLogin={requireLogin}
            notifyAlert={notifyAlert}
            triggerAutoToast={triggerAutoToast}
          />
        </Suspense>
      )}

      {lightboxPopup}
    </div>
  );
}