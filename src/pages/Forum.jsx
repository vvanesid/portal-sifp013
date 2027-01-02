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
import UserProfileCardModal from '../components/UserProfileCardModal';
import HoverMiniProfile from '../components/HoverMiniProfile';
import {
  FORUM_DENSITY_STORAGE_KEY,
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  SAFE_ACCESS_DENIED_MESSAGES,
  UPVOTE_BUTTON_CLASSES,
  buildSafeRoutePath,
  createActionRateLimiter,
  createDebouncedFn,
  createThrottledFn,
  emitPortalEvent,
  mapSupabaseError,
  normalizeEmail,
  onPortalEvent,
  readForumDensity,
  readSecureStorageJson,
  readStorageJson,
  readStorageJsonWithTTL,
  removeStorageKey,
  resolveCanonicalDisplayName,
  sanitizeAvatarUrl,
  sanitizeHttpUrl,
  sanitizePlainText,
  shareContent,
  triggerHaptic,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeForumDensity,
  writeSecureStorageJson,
  writeStorageJson,
  writeStorageJsonWithTTL,
} from '../utils/portalUtils';
import {
  MODERATOR_EMAIL,
  buildContributorMap,
  isModeratorEmail,
  triggerMicroCelebration,
} from '../utils/contributorUtils';
import {
  buildMentionDirectory,
  filterMentionCandidates,
  getActiveMentionQuery,
  insertMentionAtCursor,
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
  extractPlainSnippet,
  formatFullTimestamp,
  formatTimeAgo,
  formatTimeShort,
  getInitials,
  getKategoriLabel,
  getKategoriShortLabel,
  getKategoriVisualMeta,
  getThreadBadgeSpec,
  getThreadCardVisualSpec,
  normalizeAgreeEmails,
  normalizeForumCategory,
  parseMediaInfo,
  validateAttachmentLinks,
  validateThirdPartyMediaUrl,
} from '../utils/forumHelpers';
import {
  AlertCircle,
  ArrowBigUp,
  ArrowDownUp,
  ArrowRight,
  AtSign,
  Bell,
  BellRing,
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
  Flag,
  Flame,
  FolderOpen,
  HelpCircle,
  LayoutList,
  Link2,
  List,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  MoreVertical,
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
  WifiOff,
  X,
} from 'lucide-react';

const ThreadDetailModal = lazy(() => import('../components/ThreadDetailModal'));
const PollingWidget = lazy(() => import('../components/PollingWidget'));

const LEGACY_DRAFT_STORAGE_KEY = 'sifp013_forum_draft_v1';
const THREAD_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const LOCAL_AGREES_KEY = 'sifp013_forum_agrees_v2';
const FORUM_CACHE_KEY = 'sifp013_forum_cache_v3';
const FORUM_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const BOOKMARKS_STORAGE_KEY = 'sifp013_forum_bookmarks_v1';
const EDITED_THREADS_STORAGE_KEY = 'sifp013_forum_edited_v1';
const SOLUTIONS_STORAGE_KEY = 'sifp013_forum_solutions_v1';
const REACTIONS_STORAGE_KEY = 'sifp013_forum_reactions_v1';
const LAST_VISIT_STORAGE_KEY = 'sifp013_forum_last_visit_v1';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const FILTER_SHEET_SWIPE_THRESHOLD_PX = 84;
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';

const BOOKMARK_COLLECTIONS = ['Semua', 'Umum', 'Materi', 'Tanya', 'Penting'];

const THREAD_SELECT_COLUMNS =
  'id, author_email, author_name, kategori, matkul, judul, konten, link_lampiran, upvotes, is_pinned, created_at, semester, is_locked, reactions, solution_comment_id, is_anonymous, is_mention_only, mentioned_emails';
const COMMENT_COLUMNS =
  'id, thread_id, parent_id, author_email, author_name, konten, is_solution, agrees, created_at, is_anonymous';

const MAX_FETCH_THREADS = 200;
const MAX_FETCH_COMMENTS = 1000;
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

function isEditableTarget(el) {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select' || el.isContentEditable) return true;
  if (tag === 'input') {
    const type = String(el.getAttribute('type') || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(
      type
    );
  }
  return false;
}

function isRecordEdited(createdAt, updatedAt) {
  if (!createdAt || !updatedAt) return false;
  const cTs = new Date(createdAt).getTime();
  const uTs = new Date(updatedAt).getTime();
  return Number.isFinite(cTs) && Number.isFinite(uTs) && uTs - cTs > 60000;
}

function getThreadDraftKey(userEmail) {
  const scope = normalizeEmail(userEmail) || 'guest';
  return `sifp013_forum_draft_thread_${scope}`;
}

function getHiddenThreadsKey(userEmail) {
  const scope = normalizeEmail(userEmail) || 'guest';
  return `sifp013_forum_hidden_v1_${scope}`;
}

function getFollowedThreadsKey(userEmail) {
  const scope = normalizeEmail(userEmail) || 'guest';
  return `sifp013_forum_followed_v1_${scope}`;
}

function getBookmarkCollectionsKey(userEmail) {
  const scope = normalizeEmail(userEmail) || 'guest';
  return `sifp013_forum_bm_col_v1_${scope}`;
}

function readHiddenThreadIds(userEmail) {
  if (!userEmail) return [];
  const raw = readStorageJson(getHiddenThreadsKey(userEmail), []);
  return Array.isArray(raw) ? Array.from(new Set(raw.map(String))).slice(0, 200) : [];
}

function writeHiddenThreadIds(userEmail, ids) {
  if (!userEmail) return;
  const clean = Array.from(new Set((Array.isArray(ids) ? ids : []).map(String))).slice(0, 200);
  writeStorageJson(getHiddenThreadsKey(userEmail), clean);
}

function readFollowedThreadIds(userEmail) {
  if (!userEmail) return [];
  const raw = readStorageJson(getFollowedThreadsKey(userEmail), []);
  return Array.isArray(raw) ? Array.from(new Set(raw.map(String))).slice(0, 150) : [];
}

function writeFollowedThreadIds(userEmail, ids) {
  if (!userEmail) return;
  const clean = Array.from(new Set((Array.isArray(ids) ? ids : []).map(String))).slice(0, 150);
  writeStorageJson(getFollowedThreadsKey(userEmail), clean);
}

function readBookmarkCollectionsMap(userEmail) {
  if (!userEmail) return {};
  const raw = readStorageJson(getBookmarkCollectionsKey(userEmail), null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function writeBookmarkCollectionsMap(userEmail, map) {
  if (!userEmail) return;
  writeStorageJson(getBookmarkCollectionsKey(userEmail), map || {});
}

function readEditedThreadIds() {
  const raw = readStorageJson(EDITED_THREADS_STORAGE_KEY, []);
  return Array.isArray(raw) ? Array.from(new Set(raw.map(String))).slice(0, 200) : [];
}

function readScopedThreadDraft(userEmail) {
  if (!userEmail) return null;
  removeStorageKey(LEGACY_DRAFT_STORAGE_KEY);
  const raw = readStorageJsonWithTTL(getThreadDraftKey(userEmail), THREAD_DRAFT_TTL_MS, null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}

function writeScopedThreadDraft(userEmail, draftObj) {
  if (!userEmail) return;
  const key = getThreadDraftKey(userEmail);
  if (!draftObj) {
    removeStorageKey(key);
    return;
  }
  writeStorageJsonWithTTL(key, draftObj);
}

function sanitizeForumInput(rawVal, maxLen, preserveNewlines = true) {
  return sanitizePlainText(rawVal, { maxLen, preserveNewlines });
}

function sanitizeThreadParam(rawParam) {
  if (!rawParam || typeof rawParam !== 'string') return null;
  const clean = sanitizePlainText(rawParam, { maxLen: 64, preserveNewlines: false });
  if (!clean || !/^[a-zA-Z0-9_-]+$/.test(clean)) return null;
  return clean;
}

function readThreadParamFromUrl() {
  if (typeof window === 'undefined') return null;
  try {
    const searchParam = new URLSearchParams(window.location.search).get('thread');
    const cleanSearch = sanitizeThreadParam(searchParam);
    if (cleanSearch) return cleanSearch;

    const rawHash = window.location.hash || '';
    const qIdx = rawHash.indexOf('?');
    if (qIdx !== -1) {
      const hashParam = new URLSearchParams(rawHash.slice(qIdx + 1)).get('thread');
      return sanitizeThreadParam(hashParam);
    }
  } catch {
    // Abaikan jika URL API dibatasi
  }
  return null;
}

function buildValidatedThreadDeepLink(threadId) {
  const safeId = sanitizeThreadParam(String(threadId || ''));
  if (!safeId || typeof window === 'undefined') return '';
  return `${window.location.origin}${buildSafeRoutePath('forum', { threadId: safeId })}`;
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

function sanitizeMahasiswaMapSnapshot(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const cleanMap = {};
  Object.entries(rawMap).forEach(([key, m]) => {
    if (!m || typeof m !== 'object') return;
    const cleanEmail = normalizeEmail(m.email || key);
    if (!cleanEmail) return;
    cleanMap[cleanEmail] = {
      id: m.id ?? null,
      userId: typeof m.userId === 'string' ? m.userId.trim() : null,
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
    is_mention_only: false,
    mentioned_emails: [],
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
    daftarSemester: Array.isArray(raw.daftarSemester) ? raw.daftarSemester : [1, 2, 3, 4],
    aktifSmt: Number(raw.aktifSmt) || PORTAL_IDENTITY.activeSemester,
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
    statusCls = 'badge-danger glow-badge-urgent-rose';
  } else if (diffDays === 1) {
    statusLabel = 'Besok';
    statusCls = 'badge-warning glow-badge-urgent-amber';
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
    <section className="surface-widget rounded-2xl overflow-hidden animate-fade-in">
      <div className="px-4 py-3 border-b border-[var(--border-widget)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg badge-info flex items-center justify-center shrink-0">
            <Calendar className="w-3.5 h-3.5" />
          </div>
          <h3 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
            Tenggat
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
            className="group inline-flex items-center gap-1 min-h-[36px] px-2 py-1 rounded-lg text-[11px] font-extrabold text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <span>Semua</span>
            <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" />
          </button>
        )}
      </div>

      {upcomingTasks.length === 0 ? (
        <div className="empty-line-compact px-4">
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="truncate">Tidak ada tenggat aktif.</span>
          </span>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-widget)]">
          {upcomingTasks.map((task) => {
            const box = formatDeadlineBox(task.deadline);
            return (
              <button
                key={task.id}
                type="button"
                onClick={onOpenTugas}
                className="group w-full px-3.5 py-2.5 flex items-center gap-3 text-left bg-transparent hover:bg-[var(--surface-sub)] transition-colors duration-150 cursor-pointer"
              >
                <div className="w-11 h-11 rounded-xl bg-[var(--surface-sub)] border border-[var(--border-widget)] flex flex-col items-center justify-center shrink-0">
                  <span className="text-[9px] font-extrabold tracking-wider text-[var(--accent-indigo)] leading-none">
                    {box.month}
                  </span>
                  <span className="text-sm font-black text-[var(--text-primary)] leading-tight tabular-nums">
                    {box.day}
                  </span>
                </div>

                <div className="flex-1 min-w-0">
                  <p className="text-xs font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] truncate leading-snug transition-colors duration-150">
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

function ForumStreamSkeleton({ density = 'comfortable' }) {
  if (density === 'compact') {
    return (
      <div className="min-h-[calc(100dvh-200px)] space-y-2" aria-hidden="true">
        {[1, 2, 3, 4, 5, 6].map((idx) => (
          <div
            key={idx}
            className="forum-card-elevated forum-card-compact skeleton-forum-compact flex items-center justify-between gap-3"
          >
            <div className="flex-1 min-w-0 flex items-center gap-2.5">
              <div className="h-3.5 w-3/5 max-w-[300px] rounded skeleton-shimmer" />
              <div className="hidden sm:block h-3 w-28 rounded skeleton-shimmer" />
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <div className="h-6 w-11 rounded-full skeleton-shimmer" />
              <div className="h-6 w-10 rounded-full skeleton-shimmer" />
              <div className="w-7 h-7 rounded-full skeleton-shimmer" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100dvh-140px)] space-y-3" aria-hidden="true">
      {[1, 2, 3, 4].map((idx) => (
        <div
          key={idx}
          className="forum-card-elevated skeleton-forum-comfortable rounded-2xl p-3.5 sm:p-4 flex items-start gap-3.5"
        >
          <div className="w-16 h-16 sm:w-24 sm:h-24 rounded-xl skeleton-shimmer shrink-0" />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="h-4 w-4/5 rounded skeleton-shimmer" />
              <div className="w-7 h-7 rounded-full skeleton-shimmer shrink-0" />
            </div>
            <div className="h-3 w-11/12 rounded skeleton-shimmer" />
            <div className="flex items-center gap-1.5">
              <div className="h-4 w-20 rounded-full skeleton-shimmer" />
              <div className="h-3 w-16 rounded skeleton-shimmer" />
            </div>
            <div className="pt-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full skeleton-shimmer" />
                <div className="h-3 w-24 rounded skeleton-shimmer" />
              </div>
              <div className="flex items-center gap-2">
                <div className="h-6 w-12 rounded-full skeleton-shimmer" />
                <div className="h-6 w-12 rounded-full skeleton-shimmer" />
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Menu aksi kartu (⋮) dirender lewat React Portal agar tidak pernah terpotong
 * oleh overflow: hidden kartu (baik mode Nyaman maupun mode Ringkas).
 */
const ThreadActionMenuPortal = memo(function ThreadActionMenuPortal({
  isOpen,
  anchorRect,
  onClose,
  thread,
  isOwner,
  isOnline,
  canManage,
  isBookmarked,
  isFollowed,
  bookmarkCollection,
  onToggleBookmark,
  onToggleFollow,
  onSetBookmarkCollection,
  onShare,
  onOpenInNewTab,
  onHide,
  onReport,
  onOpenEdit,
  onDelete,
}) {
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
  const backdropRef = useRef(null);
  const menuHistoryPushedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return undefined;

    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current?.();
      }
    };

    if (isMobile) {
      const currentBackdrop = backdropRef.current;
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';

      const currentUrl = `${window.location.pathname}${window.location.search}` || '/forum';
      if (!menuHistoryPushedRef.current) {
        menuHistoryPushedRef.current = true;
        window.history.pushState(
          { route: 'forum', overlay: 'forum-card-menu' },
          '',
          currentUrl
        );
      }

      const handlePopState = () => {
        menuHistoryPushedRef.current = false;
        onCloseRef.current?.();
      };

      window.addEventListener('keydown', handleEsc);
      window.addEventListener('popstate', handlePopState);
      return () => {
        window.removeEventListener('keydown', handleEsc);
        window.removeEventListener('popstate', handlePopState);
        const otherModals = Array.from(
          document.querySelectorAll('[data-portal-modal="true"], [data-confirm-modal="true"]')
        ).filter((el) => el !== currentBackdrop);
        if (otherModals.length === 0) {
          document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
        }
        if (menuHistoryPushedRef.current) {
          menuHistoryPushedRef.current = false;
          if (window.history.state?.overlay === 'forum-card-menu') {
            window.history.replaceState({ route: 'forum' }, '', currentUrl);
          }
        }
      };
    }

    const handleDismiss = () => onCloseRef.current?.();
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('scroll', handleDismiss, { passive: true, capture: true });
    window.addEventListener('resize', handleDismiss, { passive: true });
    return () => {
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('scroll', handleDismiss, { capture: true });
      window.removeEventListener('resize', handleDismiss);
    };
  }, [isOpen, isMobile]);

  if (!isOpen || typeof document === 'undefined') return null;

  const menuItemsContent = (
    <>
      <button
        type="button"
        role="menuitem"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
          onToggleFollow(e, thread.id);
        }}
        className="w-full min-h-[42px] md:min-h-[38px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
      >
        {isFollowed ? (
          <BellRing className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
        ) : (
          <Bell className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
        )}
        <span>{isFollowed ? 'Berhenti Mengikuti' : 'Ikuti Diskusi'}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
          onToggleBookmark(e, thread.id);
        }}
        className="w-full min-h-[42px] md:min-h-[38px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
      >
        <Bookmark
          className={`w-3.5 h-3.5 text-[var(--accent-royal)] ${isBookmarked ? 'fill-current' : ''}`}
        />
        <span>{isBookmarked ? 'Hapus dari Koleksi' : 'Simpan'}</span>
      </button>

      {isBookmarked && typeof onSetBookmarkCollection === 'function' && (
        <div className="px-3 py-1.5 space-y-1 border-y border-[var(--border-widget)] my-1">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] block">
            Koleksi Simpan
          </span>
          <div className="flex flex-wrap gap-1">
            {BOOKMARK_COLLECTIONS.filter((c) => c !== 'Semua').map((col) => {
              const active = (bookmarkCollection || 'Umum') === col;
              return (
                <button
                  key={col}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSetBookmarkCollection(thread.id, col);
                    onClose();
                  }}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-royal)] text-white'
                      : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {col}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
          onShare(e, thread);
        }}
        className="w-full min-h-[42px] md:min-h-[38px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
      >
        <Share2 className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
        <span>Bagikan</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
          onOpenInNewTab(thread);
        }}
        className="w-full min-h-[42px] md:min-h-[38px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
      >
        <ExternalLink className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
        <span>Buka di Tab Baru</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
          onHide(thread);
        }}
        className="w-full min-h-[42px] md:min-h-[38px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
      >
        <EyeOff className="w-3.5 h-3.5 text-[var(--text-muted)]" />
        <span>Sembunyikan</span>
      </button>

      {!isOwner && (
        <button
          type="button"
          role="menuitem"
          disabled={!isOnline}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
            onReport(thread);
          }}
          className="w-full min-h-[42px] md:min-h-[38px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--status-warning-text)] hover:bg-[var(--status-warning-bg)] text-left transition-colors duration-150 cursor-pointer disabled:opacity-50"
        >
          <Flag className="w-3.5 h-3.5" />
          <span>Laporkan</span>
        </button>
      )}

      {canManage && (
        <button
          type="button"
          role="menuitem"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
            onOpenEdit(thread);
          }}
          className="w-full min-h-[42px] md:min-h-[38px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
        >
          <Edit3 className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
          <span>Edit</span>
        </button>
      )}

      {canManage && (
        <button
          type="button"
          role="menuitem"
          disabled={!isOnline}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
            onDelete(thread);
          }}
          className="w-full min-h-[42px] md:min-h-[38px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] text-left transition-colors duration-150 cursor-pointer disabled:opacity-50"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Hapus</span>
        </button>
      )}
    </>
  );

  if (isMobile) {
    return createPortal(
      <div
        ref={backdropRef}
        role="dialog"
        aria-modal="true"
        aria-label="Opsi diskusi"
        data-portal-modal="true"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="fixed inset-0 z-50 portal-modal-backdrop flex items-end justify-center animate-fade-in"
      >
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          className="mobile-bottom-sheet w-full max-w-lg animate-sheet-up"
        >
          <div aria-hidden="true" className="sheet-drag-handle" />
          <div className="px-4 py-2.5 border-b border-[var(--border-widget)] flex items-center justify-between gap-2">
            <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
              {thread.judul}
            </p>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup menu"
              className="w-9 h-9 rounded-full bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)] flex items-center justify-center shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-2.5 space-y-0.5">{menuItemsContent}</div>
        </div>
      </div>,
      document.body
    );
  }

  const menuWidth = 204;
  const estHeight = canManage ? 340 : 280;
  const viewportW = window.innerWidth;
  const viewportH = window.innerHeight;
  const openUpward =
    anchorRect && viewportH - anchorRect.bottom < estHeight && anchorRect.top > estHeight;
  const topPx = anchorRect
    ? openUpward
      ? Math.max(12, anchorRect.top - estHeight - 6)
      : Math.min(viewportH - estHeight - 12, anchorRect.bottom + 6)
    : 80;
  const rightPx = anchorRect
    ? Math.max(12, Math.min(viewportW - menuWidth - 12, viewportW - anchorRect.right))
    : 12;

  return createPortal(
    <>
      <div
        aria-hidden="true"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="fixed inset-0 z-[39]"
      />
      <div
        role="menu"
        aria-label="Opsi diskusi"
        style={{
          top: `${Math.round(topPx)}px`,
          right: `${Math.round(rightPx)}px`,
          width: `${menuWidth}px`,
        }}
        onClick={(e) => e.stopPropagation()}
        className="surface-overlay fixed rounded-2xl p-1.5 z-[40] menu-origin-tr"
      >
        {menuItemsContent}
      </div>
    </>,
    document.body
  );
});

const ThreadHorizontalCard = memo(function ThreadHorizontalCard({
  thread,
  density = 'comfortable',
  authorInfo,
  isOnline,
  isUpvoted,
  upvoteCount,
  replyCount,
  recentResponders,
  latestReplyAt,
  isBookmarked,
  isFollowed,
  bookmarkCollection,
  isEdited,
  hasSolution,
  isNewSinceVisit,
  isAdmin,
  isOwner,
  mentionDirectory,
  onOpen,
  onToggleUpvote,
  onToggleBookmark,
  onToggleFollow,
  onSetBookmarkCollection,
  onShare,
  onOpenInNewTab,
  onHide,
  onReport,
  onDelete,
  onOpenProfile,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchorRect, setMenuAnchorRect] = useState(null);
  const menuBtnRef = useRef(null);

  const isCompact = density === 'compact';
  const isAnonymous = Boolean(thread.is_anonymous);
  const isMentionOnly = Boolean(thread.is_mention_only);
  const isModPost = !isAnonymous && isModeratorEmail(thread.author_email);
  const canManage = Boolean(isAdmin || isOwner);
  const canOpenAuthorProfile = Boolean(
    typeof onOpenProfile === 'function' && (!isAnonymous || isAdmin)
  );

  const badgeSpec = useMemo(() => getThreadBadgeSpec(thread), [thread]);
  const cardVisual = useMemo(
    () => getThreadCardVisualSpec({ thread, hasSolution, isModPost }),
    [thread, hasSolution, isModPost]
  );
  const contentSnippet = useMemo(
    () =>
      isCompact
        ? ''
        : extractPlainSnippet(thread.konten, { maxLen: 180, mentionDirectory }),
    [isCompact, thread.konten, mentionDirectory]
  );

  const handleOpenMenu = (e) => {
    e.stopPropagation();
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    const rect = menuBtnRef.current?.getBoundingClientRect() || null;
    setMenuAnchorRect(rect);
    setMenuOpen(true);
  };

  const handleCloseMenu = useCallback(() => {
    setMenuOpen(false);
  }, []);

  const handleOpenAuthorProfile = (e) => {
    if (!canOpenAuthorProfile) return;
    e.stopPropagation();
    onOpenProfile({
      email: isAnonymous && !isAdmin ? '' : normalizeEmail(thread.author_email),
      nama: authorInfo.realName || authorInfo.displayName,
      displayName: authorInfo.displayName,
      avatar_url: isAnonymous && !isAdmin ? '' : authorInfo.avatarUrl || '',
      isAnonymous,
    });
  };

  const supportLabel =
    upvoteCount === 0 ? 'Belum ada dukungan' : `${upvoteCount} dukungan`;
  const supportAriaLabel = isUpvoted
    ? `Batalkan dukungan (${supportLabel})`
    : `Beri dukungan (${supportLabel})`;
  const replyLabel =
    replyCount === 0 ? 'Belum ada komentar' : `${replyCount} komentar`;

  const actionMenuPortal = (
    <ThreadActionMenuPortal
      isOpen={menuOpen}
      anchorRect={menuAnchorRect}
      onClose={handleCloseMenu}
      thread={thread}
      isOwner={isOwner}
      isOnline={isOnline}
      canManage={canManage}
      isBookmarked={isBookmarked}
      isFollowed={isFollowed}
      bookmarkCollection={bookmarkCollection}
      onToggleBookmark={onToggleBookmark}
      onToggleFollow={onToggleFollow}
      onSetBookmarkCollection={onSetBookmarkCollection}
      onShare={onShare}
      onOpenInNewTab={onOpenInNewTab}
      onHide={onHide}
      onReport={onReport}
      onOpenEdit={onOpen}
      onDelete={onDelete}
    />
  );

  // MODE RINGKAS (1 baris padat tanpa thumbnail & cuplikan)
  if (isCompact) {
    return (
      <>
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
          className={`group forum-card-elevated forum-card-compact flex items-center justify-between gap-2 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] ${cardVisual.combinedCls}`}
        >
          <div className="flex-1 min-w-0 flex flex-col md:flex-row md:items-center md:gap-2">
            <div className="flex items-center gap-1.5 min-w-0 md:max-w-[64%]">
              {thread.is_pinned && (
                <Pin
                  title="Disematkan"
                  className="w-3.5 h-3.5 text-[var(--accent-royal)] shrink-0"
                />
              )}
              {thread.is_locked && (
                <Lock
                  title="Dikunci"
                  className="w-3.5 h-3.5 text-[var(--status-warning-text)] shrink-0"
                />
              )}
              <h3 className="text-[13px] font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 truncate leading-tight">
                {thread.judul}
              </h3>
              {isNewSinceVisit && (
                <span
                  aria-label="Diskusi baru"
                  title="Baru"
                  className="w-1.5 h-1.5 rounded-full bg-[var(--accent-royal)] shrink-0"
                />
              )}
            </div>

            <p className="text-[10.5px] md:text-[11px] text-[var(--text-muted)] truncate tabular-nums mt-0.5 md:mt-0 md:flex-1">
              <span className="hidden md:inline">· </span>
              <span>{badgeSpec.shortLabel}</span>
              <span> · {badgeSpec.semesterLabel}</span>
              <span> · {formatTimeShort(thread.created_at)}</span>
              {isEdited && <span className="italic"> · diedit</span>}
              {!isAnonymous && (
                <span className="hidden xl:inline"> · {authorInfo.displayName}</span>
              )}
              {isMentionOnly && (
                <span className="text-[var(--accent-indigo)] font-bold"> · Privat</span>
              )}
            </p>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {isFollowed && (
              <BellRing
                title="Mengikuti"
                aria-label="Mengikuti"
                className="w-3.5 h-3.5 text-[var(--accent-royal)] shrink-0"
              />
            )}
            {hasSolution && (
              <CheckCircle2
                title="Terjawab"
                aria-label="Terjawab"
                className="w-3.5 h-3.5 text-[var(--status-success-text)] shrink-0"
              />
            )}
            {isModPost && (
              <ShieldCheck
                title="Mod Kelas"
                aria-label="Mod Kelas"
                className="w-3.5 h-3.5 text-[var(--status-danger-text)] shrink-0"
              />
            )}

            <button
              type="button"
              aria-pressed={isUpvoted}
              disabled={!isOnline}
              onClick={(e) => onToggleUpvote(e, thread)}
              title={supportLabel}
              aria-label={supportAriaLabel}
              className={`min-h-[32px] inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-extrabold border transition-colors duration-150 active:scale-95 cursor-pointer tabular-nums disabled:opacity-50 ${
                isUpvoted
                  ? `${UPVOTE_BUTTON_CLASSES.active} liquid-pop-active`
                  : UPVOTE_BUTTON_CLASSES.inactive
              }`}
            >
              <ArrowBigUp
                className={`w-3.5 h-3.5 ${isUpvoted ? 'fill-current animate-upvote-pop' : ''}`}
              />
              <span key={upvoteCount} className="animate-odometer-up">
                {upvoteCount}
              </span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpen(thread);
              }}
              title={replyLabel}
              aria-label={`Lihat balasan (${replyLabel})`}
              className="min-h-[32px] inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold text-[var(--text-secondary)] hover:text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer tabular-nums"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>{replyCount}</span>
            </button>

            <button
              type="button"
              aria-pressed={isBookmarked}
              onClick={(e) => onToggleBookmark(e, thread.id)}
              title={isBookmarked ? 'Hapus dari koleksi' : 'Simpan ke koleksi'}
              aria-label={isBookmarked ? 'Hapus dari koleksi tersimpan' : 'Simpan ke koleksi'}
              className={`hidden sm:flex w-8 h-8 rounded-full items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer ${
                isBookmarked
                  ? 'text-[var(--status-warning-text)] bg-[var(--status-warning-bg)] liquid-pop-active liquid-pop-amber'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              <Bookmark
                className={`w-3.5 h-3.5 ${
                  isBookmarked ? 'fill-current animate-bookmark-pop' : ''
                }`}
              />
            </button>

            <button
              ref={menuBtnRef}
              type="button"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              aria-label="Opsi diskusi"
              title="Opsi"
              onClick={handleOpenMenu}
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
            >
              <MoreVertical className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            </button>
          </div>
        </article>
        {actionMenuPortal}
      </>
    );
  }

  // MODE NYAMAN (Standar — thumbnail geometris + cuplikan 2 baris + maks. 2-3 pill)
  return (
    <>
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
        className={`group forum-card-elevated rounded-2xl p-3.5 sm:p-4 flex items-start gap-3 sm:gap-4 hover:-translate-y-0.5 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] ${cardVisual.combinedCls}`}
      >
        {/* Sisi Kiri: Thumbnail Persegi Membulat */}
        <div className="hidden sm:block shrink-0">
          <ThreadSquareThumbnail
            rawLinkLampiran={thread.link_lampiran}
            kategori={thread.kategori}
            compact={false}
          />
        </div>
        <div className="sm:hidden shrink-0">
          <ThreadSquareThumbnail
            rawLinkLampiran={thread.link_lampiran}
            kategori={thread.kategori}
            compact
          />
        </div>

        {/* Sisi Kanan */}
        <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
          {/* Baris Atas: Judul + Cuplikan Isi + Simpan + Menu ⋮ */}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <h3 className="text-[14px] sm:text-[15.5px] font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 line-clamp-2 leading-snug">
                {thread.is_pinned && (
                  <Pin
                    title="Disematkan"
                    className="w-3.5 h-3.5 inline-block mr-1 -mt-0.5 text-[var(--accent-royal)]"
                  />
                )}
                {thread.is_locked && (
                  <Lock
                    title="Dikunci"
                    className="w-3.5 h-3.5 inline-block mr-1 -mt-0.5 text-[var(--status-warning-text)]"
                  />
                )}
                {thread.judul}
              </h3>

              {contentSnippet && (
                <p className="text-xs text-[var(--text-secondary)] line-clamp-1 sm:line-clamp-2 leading-relaxed">
                  {contentSnippet}
                </p>
              )}
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                aria-pressed={isBookmarked}
                onClick={(e) => onToggleBookmark(e, thread.id)}
                title={isBookmarked ? 'Hapus dari koleksi' : 'Simpan ke koleksi'}
                aria-label={isBookmarked ? 'Hapus dari koleksi tersimpan' : 'Simpan ke koleksi'}
                className={`w-10 h-10 sm:w-8 sm:h-8 rounded-full flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer ${
                  isBookmarked
                    ? 'text-[var(--status-warning-text)] bg-[var(--status-warning-bg)] liquid-pop-active liquid-pop-amber'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                }`}
              >
                <Bookmark
                  className={`w-4 h-4 sm:w-3.5 sm:h-3.5 ${
                    isBookmarked ? 'fill-current animate-bookmark-pop' : ''
                  }`}
                />
              </button>

              <button
                ref={menuBtnRef}
                type="button"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                aria-label="Opsi diskusi"
                title="Opsi"
                onClick={handleOpenMenu}
                className="w-10 h-10 sm:w-8 sm:h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
              >
                <MoreVertical className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              </button>
            </div>
          </div>

          {/* Baris Tengah: Maks. 3 pill utama + Metadata sekunder polos bertitik (·) */}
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
              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border truncate max-w-[200px] sm:max-w-[260px] ${badgeSpec.styleCls}`}
            >
              {badgeSpec.breadcrumbLabel}
            </span>

            {hasSolution && (
              <span
                title="Terjawab"
                className="badge-success inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold"
              >
                <CheckCircle2 className="w-3 h-3" />
                <span>Terjawab</span>
              </span>
            )}

            <span className="text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
              · {badgeSpec.semesterLabel}
              {isFollowed && (
                <span className="font-extrabold text-[var(--accent-royal)]"> · Diikuti</span>
              )}
              {isNewSinceVisit && (
                <span className="font-extrabold text-[var(--accent-royal)]"> · Baru</span>
              )}
            </span>
          </div>

          {/* Baris Bawah: Profil Penulis (Kiri + HoverMiniProfile) + Indikator Diskusi Aktif & Statistik (Kanan) */}
          <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <HoverMiniProfile
                displayName={authorInfo.displayName}
                avatarUrl={authorInfo.avatarUrl || ''}
                points={authorInfo.points}
                threadsCount={authorInfo.threadsCount || 0}
                repliesCount={authorInfo.repliesCount || 0}
                solvedCount={authorInfo.solvedCount || 0}
                email={isAnonymous && !isAdmin ? '' : thread.author_email}
                isAnonymous={isAnonymous}
                isAdminViewer={isAdmin}
                className="min-w-0"
              >
                {canOpenAuthorProfile ? (
                  <button
                    type="button"
                    onClick={handleOpenAuthorProfile}
                    aria-label={`Lihat profil ${authorInfo.displayName}`}
                    className="inline-flex items-center gap-1.5 min-w-0 rounded-full hover:text-[var(--accent-royal)] transition-colors duration-150 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
                  >
                    <span className="shrink-0">
                      {isAnonymous ? (
                        <span className="w-6 h-6 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center">
                          <EyeOff className="w-3 h-3" />
                        </span>
                      ) : (
                        <SafeAvatar
                          src={authorInfo.avatarUrl}
                          alt={authorInfo.displayName}
                          className="w-6 h-6 rounded-full object-cover border border-[var(--border-solid)] bg-[var(--surface-1)]"
                          fallback={
                            <span className="w-6 h-6 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-[9px] font-extrabold inline-flex items-center justify-center">
                              {getInitials(authorInfo.displayName)}
                            </span>
                          }
                        />
                      )}
                    </span>
                    <span className="text-[11.5px] font-extrabold text-[var(--text-primary)] hover:text-[var(--accent-royal)] hover:underline truncate max-w-[125px] sm:max-w-[155px]">
                      {authorInfo.displayName}
                    </span>
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1.5 min-w-0">
                    <span className="w-6 h-6 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0">
                      <EyeOff className="w-3 h-3" />
                    </span>
                    <span className="text-[11.5px] font-extrabold text-[var(--text-primary)] truncate max-w-[125px] sm:max-w-[155px]">
                      {authorInfo.displayName}
                    </span>
                  </div>
                )}
              </HoverMiniProfile>

              {isAnonymous && isAdmin && authorInfo.realName && (
                <button
                  type="button"
                  onClick={handleOpenAuthorProfile}
                  title={`Identitas asli (Moderasi Admin): ${authorInfo.realName}`}
                  className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0 cursor-pointer"
                >
                  <ShieldCheck className="w-2.5 h-2.5" />
                  <span className="truncate max-w-[95px]">{authorInfo.realName}</span>
                </button>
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
                className="text-[11px] text-[var(--text-muted)] shrink-0 tabular-nums"
              >
                · {formatTimeAgo(thread.created_at)}
                {isEdited && <span className="ml-1 italic">(diedit)</span>}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {replyCount > 0 && recentResponders.length > 0 && (
                <div
                  title={
                    latestReplyAt
                      ? `Balasan terakhir ${formatTimeAgo(latestReplyAt)}`
                      : replyLabel
                  }
                  className="hidden sm:inline-flex items-center gap-1.5 pr-1"
                >
                  <div className="flex items-center -space-x-1.5">
                    {recentResponders.map((resp, rIdx) =>
                      resp.isAnonymous ? (
                        <span
                          key={`anon-${rIdx}`}
                          title="Mahasiswa Anonim"
                          className="w-5 h-5 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--surface-1)] ring-1 ring-[var(--border-strong)] inline-flex items-center justify-center shrink-0"
                        >
                          <EyeOff className="w-2.5 h-2.5" />
                        </span>
                      ) : (
                        <SafeAvatar
                          key={resp.key}
                          src={resp.avatarUrl}
                          alt={resp.displayName}
                          className="w-5 h-5 rounded-full object-cover border border-[var(--surface-1)] ring-1 ring-[var(--border-solid)] bg-[var(--surface-1)] shrink-0"
                          fallback={
                            <span className="w-5 h-5 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[var(--surface-1)] ring-1 ring-[#25468A] text-[8px] font-extrabold inline-flex items-center justify-center shrink-0">
                              {getInitials(resp.displayName)}
                            </span>
                          }
                        />
                      )
                    )}
                  </div>
                  {latestReplyAt && (
                    <span className="text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                      balasan {formatTimeShort(latestReplyAt)}
                    </span>
                  )}
                </div>
              )}

              <button
                type="button"
                aria-pressed={isUpvoted}
                disabled={!isOnline}
                onClick={(e) => onToggleUpvote(e, thread)}
                title={supportLabel}
                aria-label={supportAriaLabel}
                className={`min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold border transition-colors duration-150 active:scale-95 cursor-pointer tabular-nums disabled:opacity-50 ${
                  isUpvoted
                    ? `${UPVOTE_BUTTON_CLASSES.active} liquid-pop-active`
                    : UPVOTE_BUTTON_CLASSES.inactive
                }`}
              >
                <ArrowBigUp
                  className={`w-3.5 h-3.5 ${isUpvoted ? 'fill-current animate-upvote-pop' : ''}`}
                />
                <span key={upvoteCount} className="animate-odometer-up">
                  {upvoteCount}
                </span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(thread);
                }}
                title={replyLabel}
                aria-label={`Lihat balasan (${replyLabel})`}
                className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold text-[var(--text-secondary)] hover:text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 active:scale-95 cursor-pointer tabular-nums"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>{replyCount}</span>
              </button>
            </div>
          </div>
        </div>
      </article>
      {actionMenuPortal}
    </>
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
  const userId = portalData?.userId || null;

  const communityPollingEnabled = Boolean(
    typeof portalData?.isFiturAktif === 'function'
      ? portalData.isFiturAktif('community_polling')
      : false
  );
  const smartRecommendationsEnabled = Boolean(
    typeof portalData?.isFiturAktif === 'function'
      ? portalData.isFiturAktif('smart_recommendations')
      : false
  );

  const isGuest = !userEmail;
  const normalizedUserEmail = normalizeEmail(userEmail);
  const initialCache = useMemo(() => (isGuest ? null : readForumCache()), [isGuest]);
  const previousVisitRef = useRef(readLastVisitTimestamp());

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [density, setDensity] = useState(() => readForumDensity());
  const [composerCollapsed, setComposerCollapsed] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [pwaBannerVisible, setPwaBannerVisible] = useState(false);

  const [threads, setThreads] = useState(() => initialCache?.threads || []);
  const [comments, setComments] = useState(() => initialCache?.comments || []);
  const [matkulList, setMatkulList] = useState(() => initialCache?.matkulList || []);
  const [mahasiswaMap, setMahasiswaMap] = useState(() => initialCache?.mahasiswaMap || {});
  const [daftarSemester, setDaftarSemester] = useState(
    () => initialCache?.daftarSemester || [1, 2, 3, 4]
  );
  const [aktifSmt, setAktifSmt] = useState(
    () =>
      Number(portalData?.aktifSmt) ||
      initialCache?.aktifSmt ||
      PORTAL_IDENTITY.activeSemester
  );
  const [currentUserName, setCurrentUserName] = useState('');
  const [loading, setLoading] = useState(() => !isGuest && !initialCache && isSupabaseConfigured);
  const [refreshing, setRefreshing] = useState(false);
  const [votingThreadId, setVotingThreadId] = useState(null);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_THREAD_LIMIT);
  const [bookmarkedIds, setBookmarkedIds] = useState(() => readBookmarks());
  const bookmarkedIdsRef = useRef(bookmarkedIds);
  bookmarkedIdsRef.current = bookmarkedIds;
  const [bookmarkCollections, setBookmarkCollections] = useState(() =>
    isGuest ? {} : readBookmarkCollectionsMap(normalizedUserEmail)
  );
  const [activeBookmarkCollection, setActiveBookmarkCollection] = useState('Semua');
  const [followedIds, setFollowedIds] = useState(() =>
    isGuest ? [] : readFollowedThreadIds(normalizedUserEmail)
  );
  const followedIdsRef = useRef(followedIds);
  followedIdsRef.current = followedIds;
  const [hiddenThreadIds, setHiddenThreadIds] = useState(() =>
    isGuest ? [] : readHiddenThreadIds(normalizedUserEmail)
  );
  const [editedThreadIds, setEditedThreadIds] = useState(() => readEditedThreadIds());
  const [solutionsMap, setSolutionsMap] = useState(() => readJsonMap(SOLUTIONS_STORAGE_KEY, {}));
  const [reactionsMap, setReactionsMap] = useState(() => readJsonMap(REACTIONS_STORAGE_KEY, {}));
  const [lightboxMedia, setLightboxMedia] = useState(null);
  const [localAgrees, setLocalAgrees] = useState(() => readJsonMap(LOCAL_AGREES_KEY, {}));
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [profileModalTarget, setProfileModalTarget] = useState(null);

  // Mode Feed, Filter, Sort & Search
  const [filterKategori, setFilterKategori] = useState('Semua');
  const [filterSemester, setFilterSemester] = useState('Semua');
  const [filterMatkul, setFilterMatkul] = useState('Semua');
  const [onlyMyThreads, setOnlyMyThreads] = useState(false);
  const [onlyMentionedMe, setOnlyMentionedMe] = useState(false);
  const [onlyBookmarked, setOnlyBookmarked] = useState(false);
  const [onlyFollowed, setOnlyFollowed] = useState(false);
  const [onlyUnanswered, setOnlyUnanswered] = useState(false);
  const [authorFilter, setAuthorFilter] = useState('');
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const deferredSearchQuery = useDeferredValue(debouncedSearch);
  const [sortBy, setSortBy] = useState('terbaru');

  // Inline Quick Composer State (draf terisolasi per akun)
  const initialDraft = useMemo(
    () => (isGuest ? null : readScopedThreadDraft(normalizedUserEmail)),
    [isGuest, normalizedUserEmail]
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
  const [composerTab, setComposerTab] = useState('write');
  const [showUploadHelper, setShowUploadHelper] = useState(false);
  const [newKategori, setNewKategori] = useState(() =>
    initialDraft?.kategori
      ? normalizeForumCategory(initialDraft.kategori)
      : DEFAULT_FORUM_CATEGORY
  );
  const [newSemester, setNewSemester] = useState(
    initialDraft?.semester ||
      Number(portalData?.aktifSmt) ||
      initialCache?.aktifSmt ||
      PORTAL_IDENTITY.activeSemester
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
    return readThreadParamFromUrl();
  });
  const [deepLinkChecking, setDeepLinkChecking] = useState(false);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const submittingRef = useRef(false);
  const savedScrollYRef = useRef(null);
  const newJudulRef = useRef(null);
  const newKontenRef = useRef(null);
  const linkInputRef = useRef(null);
  const searchInputRef = useRef(null);
  const filterBackdropRef = useRef(null);
  const filterSheetRef = useRef(null);
  const filterSheetSwipeRef = useRef({ active: false, startY: 0, startX: 0, deltaY: 0 });
  const filterHistoryPushedRef = useRef(false);
  const lightboxHistoryPushedRef = useRef(false);
  const lastFetchRef = useRef(0);
  const lastPostAtRef = useRef(0);
  const lastCommentAtRef = useRef(0);
  const upvotingIdsRef = useRef(new Set());
  const reactingIdsRef = useRef(new Set());
  const hydratedThreadIdsRef = useRef(new Set());
  const attemptedDeepLinkIdsRef = useRef(new Set());
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const handleChangeDensity = useCallback((nextMode) => {
    const safeMode = nextMode === 'compact' ? 'compact' : 'comfortable';
    triggerHaptic(8);
    setDensity(safeMode);
    writeForumDensity(safeMode);
  }, []);

  // Pantau status online/offline untuk menonaktifkan mutasi jaringan tanpa menghapus draf
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Deteksi keyboard virtual di mobile agar FAB Buat Post (+) tersembunyi saat mengetik
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const baselineRef = { current: window.innerHeight };

    const evaluate = () => {
      if (window.innerWidth >= 768) {
        setKeyboardOpen(false);
        return;
      }
      const vv = window.visualViewport;
      const vpHeight = vv ? vv.height : window.innerHeight;
      if (vpHeight > baselineRef.current) baselineRef.current = vpHeight;
      const shrunk = baselineRef.current - vpHeight > 140;
      const active = document.activeElement;
      const focusedInput =
        isEditableTarget(active) && !active.closest('[data-portal-modal="true"]');
      setKeyboardOpen(Boolean(shrunk || focusedInput));
    };

    const handleResize = createThrottledFn(evaluate, 80);
    const onFocusIn = () => window.setTimeout(evaluate, 60);
    const onFocusOut = () => window.setTimeout(evaluate, 120);

    window.visualViewport?.addEventListener('resize', handleResize);
    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('focusin', onFocusIn, { passive: true });
    document.addEventListener('focusout', onFocusOut, { passive: true });

    return () => {
      handleResize.cancel();
      window.visualViewport?.removeEventListener('resize', handleResize);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // Deteksi keberadaan Pop-Up Install PWA agar FAB Buat Post (+) mobile otomatis naik bebas tabrakan
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;

    const checkBanner = () => {
      setPwaBannerVisible(Boolean(document.querySelector('.pwa-install-banner')));
    };

    checkBanner();
    const host = document.querySelector('.portal-content-layer') || document.body;
    const observer =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(checkBanner) : null;

    observer?.observe(host, {
      childList: true,
      subtree: host === document.body,
    });

    return () => {
      observer?.disconnect();
    };
  }, []);

  // Collapsible Sticky Inline Composer Bar di mobile (< md) via rAF + hysteresis (nol scroll jump)
  useEffect(() => {
    if (typeof window === 'undefined' || isGuest) return undefined;

    if (composerExpanded) {
      setComposerCollapsed(false);
      return undefined;
    }

    let rafId = null;
    let lastScrollY = window.scrollY || 0;
    let lastCollapsed = false;

    const evaluateScroll = () => {
      rafId = null;
      if (window.innerWidth >= 768) {
        if (lastCollapsed) {
          lastCollapsed = false;
          setComposerCollapsed(false);
        }
        lastScrollY = window.scrollY || 0;
        return;
      }

      const currentY = Math.max(0, window.scrollY || 0);
      const delta = currentY - lastScrollY;

      if (currentY <= 80) {
        if (lastCollapsed) {
          lastCollapsed = false;
          setComposerCollapsed(false);
        }
        lastScrollY = currentY;
        return;
      }

      if (delta > 14 && currentY > 140) {
        if (!lastCollapsed) {
          lastCollapsed = true;
          setComposerCollapsed(true);
        }
        lastScrollY = currentY;
      } else if (delta < -12) {
        if (lastCollapsed) {
          lastCollapsed = false;
          setComposerCollapsed(false);
        }
        lastScrollY = currentY;
      }
    };

    const handleScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(evaluateScroll);
      }
    };

    const handleResize = createThrottledFn(() => {
      if (window.innerWidth >= 768 && lastCollapsed) {
        lastCollapsed = false;
        setComposerCollapsed(false);
      }
    }, 120);

    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      handleResize.cancel();
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', handleResize);
    };
  }, [isGuest, composerExpanded]);

  // Kunci scroll, Escape, dan Back Android untuk Bottom Sheet Filter Mobile
  useEffect(() => {
    if (!mobileFilterOpen || typeof window === 'undefined') return undefined;

    const currentBackdrop = filterBackdropRef.current;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const currentUrl = `${window.location.pathname}${window.location.search}` || '/forum';
    if (!filterHistoryPushedRef.current) {
      filterHistoryPushedRef.current = true;
      window.history.pushState({ route: 'forum', overlay: 'forum-filter' }, '', currentUrl);
    }

    const onEsc = (e) => {
      if (e.key === 'Escape') setMobileFilterOpen(false);
    };
    const onPopState = () => {
      filterHistoryPushedRef.current = false;
      setMobileFilterOpen(false);
    };

    window.addEventListener('keydown', onEsc);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('popstate', onPopState);
      const otherModals = Array.from(
        document.querySelectorAll('[data-portal-modal="true"], [data-confirm-modal="true"]')
      ).filter((el) => el !== currentBackdrop);
      if (otherModals.length === 0) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      }
      if (filterHistoryPushedRef.current) {
        filterHistoryPushedRef.current = false;
        if (window.history.state?.overlay === 'forum-filter') {
          window.history.replaceState({ route: 'forum' }, '', currentUrl);
        }
      }
    };
  }, [mobileFilterOpen]);

  // Gestur swipe-down untuk menutup Bottom Sheet Filter Mobile (GPU-only)
  const handleFilterSheetTouchStart = (e) => {
    if (e.touches.length !== 1) return;
    filterSheetSwipeRef.current = {
      active: true,
      startY: e.touches[0].clientY,
      startX: e.touches[0].clientX,
      deltaY: 0,
    };
    if (filterSheetRef.current) {
      filterSheetRef.current.style.transition = 'none';
    }
  };

  const handleFilterSheetTouchMove = (e) => {
    const st = filterSheetSwipeRef.current;
    if (!st.active || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - st.startY;
    const dx = Math.abs(e.touches[0].clientX - st.startX);
    if (dy <= 0 || dx > dy * 1.2) {
      st.deltaY = 0;
      if (filterSheetRef.current) {
        filterSheetRef.current.style.transform = 'translate3d(0, 0, 0)';
      }
      return;
    }
    st.deltaY = dy;
    if (filterSheetRef.current) {
      filterSheetRef.current.style.transform = `translate3d(0, ${Math.min(220, dy)}px, 0)`;
    }
  };

  const handleFilterSheetTouchEnd = () => {
    const st = filterSheetSwipeRef.current;
    if (!st.active) return;
    const finalDy = st.deltaY;
    st.active = false;
    st.deltaY = 0;
    if (filterSheetRef.current) {
      filterSheetRef.current.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      filterSheetRef.current.style.transform = 'translate3d(0, 0, 0)';
    }
    if (finalDy >= FILTER_SHEET_SWIPE_THRESHOLD_PX) {
      triggerHaptic(10);
      setMobileFilterOpen(false);
    }
  };

  // Bersihkan seluruh state & cache forum segera bila Mode Tamu
  useEffect(() => {
    if (isGuest) {
      setThreads([]);
      setComments([]);
      setMahasiswaMap({});
      setHiddenThreadIds([]);
      setFollowedIds([]);
      setBookmarkCollections({});
      setOnlyMyThreads(false);
      setOnlyMentionedMe(false);
      setOnlyFollowed(false);
      setComposerExpanded(false);
      setComposerCollapsed(false);
      setMobileFilterOpen(false);
      setProfileModalTarget(null);
      setActiveThreadId(null);
      setLoading(false);
      attemptedDeepLinkIdsRef.current.clear();
      removeStorageKey(FORUM_CACHE_KEY);
    } else {
      setHiddenThreadIds(readHiddenThreadIds(normalizedUserEmail));
      setFollowedIds(readFollowedThreadIds(normalizedUserEmail));
      setBookmarkCollections(readBookmarkCollectionsMap(normalizedUserEmail));
    }
  }, [isGuest, normalizedUserEmail]);

  // Dengarkan perintah "Buat Diskusi Baru" dari CommandPalette (App.jsx)
  useEffect(() => {
    if (isGuest) return undefined;
    const handleOpenComposerEvent = () => {
      setComposerCollapsed(false);
      setComposerExpanded(true);
      window.setTimeout(() => {
        newJudulRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        newJudulRef.current?.focus();
      }, 60);
    };
    window.addEventListener('sifp013-forum-open-composer', handleOpenComposerEvent);
    return () =>
      window.removeEventListener('sifp013-forum-open-composer', handleOpenComposerEvent);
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

  // Direktori @mention terikat identitas penuh (user_id / handle unik tanpa spasi)
  const mentionDirectory = useMemo(
    () => buildMentionDirectory(mahasiswaMap),
    [mahasiswaMap]
  );

  // Ekstraksi real-time email mahasiswa yang di-tag (memakai ulang mentionDirectory)
  const resolvedMentionEmails = useMemo(
    () =>
      resolveMentionedEmails(`${newJudul}\n${newKonten}`, mahasiswaMap, {
        excludeEmail: normalizedUserEmail,
        mentionDirectory,
      }),
    [newJudul, newKonten, mahasiswaMap, normalizedUserEmail, mentionDirectory]
  );

  const resolvedMentionLabels = useMemo(
    () =>
      resolvedMentionEmails.map((em) => {
        const mhs = mahasiswaMap[em];
        return resolveCanonicalDisplayName(mhs, null, em, 'Anggota', { maxLen: 40 });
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

  const mobileAcademicFilterCount =
    (filterSemester !== 'Semua' ? 1 : 0) +
    (filterMatkul !== 'Semua' ? 1 : 0) +
    (sortBy !== 'terbaru' ? 1 : 0) +
    (onlyUnanswered ? 1 : 0) +
    (onlyFollowed ? 1 : 0);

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

  const handleOpenProfile = useCallback((target) => {
    if (!target || typeof target !== 'object') return;
    setProfileModalTarget(target);
  }, []);

  const handleCloseProfile = useCallback(() => {
    setProfileModalTarget(null);
  }, []);

  // Sinkronisasi URL kanonis History API (/forum atau deep-link /forum?thread={id})
  const syncThreadUrlParam = useCallback((threadId = null) => {
    try {
      if (typeof window === 'undefined') return;
      const safeId = threadId ? sanitizeThreadParam(String(threadId)) : null;
      const targetUrl = buildSafeRoutePath('forum', { threadId: safeId });
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (currentUrl !== targetUrl || window.location.hash) {
        window.history.replaceState({ route: 'forum', threadId: safeId }, '', targetUrl);
      }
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
    onlyFollowed,
    activeBookmarkCollection,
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
    const hiddenKey = getHiddenThreadsKey(normalizedUserEmail);
    const followedKey = getFollowedThreadsKey(normalizedUserEmail);
    const bmColKey = getBookmarkCollectionsKey(normalizedUserEmail);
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
      } else if (e.key === FORUM_DENSITY_STORAGE_KEY) {
        setDensity(readForumDensity());
      } else if (e.key === hiddenKey) {
        setHiddenThreadIds(readHiddenThreadIds(normalizedUserEmail));
      } else if (e.key === followedKey) {
        setFollowedIds(readFollowedThreadIds(normalizedUserEmail));
      } else if (e.key === bmColKey) {
        setBookmarkCollections(readBookmarkCollectionsMap(normalizedUserEmail));
      } else if (e.key === EDITED_THREADS_STORAGE_KEY) {
        setEditedThreadIds(readEditedThreadIds());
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
  }, [isGuest, normalizedUserEmail]);

  const openExpandableSearch = useCallback(() => {
    setSearchExpanded(true);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
  }, []);

  // Pintasan keyboard global (diam-diam aktif): '/' untuk cari, 'n' untuk buka composer
  useEffect(() => {
    if (isGuest) return undefined;
    const handleGlobalShortcuts = (e) => {
      if (
        activeThreadId ||
        profileModalTarget ||
        lightboxMedia ||
        mobileFilterOpen ||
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
        setComposerCollapsed(false);
        setComposerExpanded(true);
        window.setTimeout(() => newJudulRef.current?.focus(), 40);
      }
    };

    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts);
  }, [
    isGuest,
    activeThreadId,
    profileModalTarget,
    lightboxMedia,
    mobileFilterOpen,
    openExpandableSearch,
  ]);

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

  const hiddenThreadIdSet = useMemo(() => new Set(hiddenThreadIds), [hiddenThreadIds]);
  const editedThreadIdSet = useMemo(() => new Set(editedThreadIds), [editedThreadIds]);

  const activeHiddenCount = useMemo(() => {
    if (hiddenThreadIds.length === 0) return 0;
    let count = 0;
    for (let i = 0; i < visibleThreads.length; i += 1) {
      if (hiddenThreadIdSet.has(String(visibleThreads[i].id))) count += 1;
    }
    return count;
  }, [visibleThreads, hiddenThreadIds.length, hiddenThreadIdSet]);

  const categoryCounts = useMemo(() => {
    const counts = {};
    KATEGORI_FORUM.forEach((k) => {
      if (k !== 'Semua') counts[k] = 0;
    });
    for (let i = 0; i < visibleThreads.length; i += 1) {
      const th = visibleThreads[i];
      if (hiddenThreadIdSet.has(String(th?.id))) continue;
      const kat = normalizeForumCategory(th?.kategori);
      if (Object.prototype.hasOwnProperty.call(counts, kat)) {
        counts[kat] += 1;
      } else {
        counts[DEFAULT_FORUM_CATEGORY] = (counts[DEFAULT_FORUM_CATEGORY] || 0) + 1;
      }
    }
    return counts;
  }, [visibleThreads, hiddenThreadIdSet]);

  const filteredMentions = useMemo(() => {
    if (!mentionState) return [];
    return filterMentionCandidates(mentionDirectory.candidates, mentionState.query, 6);
  }, [mentionState, mentionDirectory]);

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
    if (isGuest || !normalizedUserEmail) return;
    if (
      newJudul.trim() ||
      newKonten.trim() ||
      newLinks.length > 0 ||
      isAnonymousPost ||
      isMentionOnlyPost
    ) {
      writeScopedThreadDraft(normalizedUserEmail, {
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
      writeScopedThreadDraft(normalizedUserEmail, null);
    }
  }, [
    isGuest,
    normalizedUserEmail,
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
    const displayName = resolveCanonicalDisplayName(
      mhs,
      currentUserName ? { nickname: currentUserName } : null,
      normalizedUserEmail,
      'Anggota',
      { maxLen: 60 }
    );
    return {
      displayName,
      avatarUrl: sanitizeAvatarUrl(mhs?.avatar_url) || null,
    };
  }, [normalizedUserEmail, mahasiswaMap, currentUserName]);

  const activeFeedMode = useMemo(() => {
    if (onlyMentionedMe) return 'untuk_saya';
    if (onlyFollowed) return 'diikuti';
    if (onlyBookmarked) return 'tersimpan';
    if (onlyUnanswered) return 'belum_dijawab';
    if (onlyMyThreads) return 'saya';
    if (sortBy === 'populer') return 'populer';
    return 'terbaru';
  }, [onlyMentionedMe, onlyFollowed, onlyBookmarked, onlyUnanswered, onlyMyThreads, sortBy]);

  const handleSelectFeedMode = useCallback((mode) => {
    setOnlyMentionedMe(mode === 'untuk_saya');
    setOnlyFollowed(mode === 'diikuti');
    setOnlyBookmarked(mode === 'tersimpan');
    if (mode !== 'tersimpan') {
      setActiveBookmarkCollection('Semua');
    }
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

  const persistBookmarksList = useCallback(
    (nextList) => {
      writeStorageJson(BOOKMARKS_STORAGE_KEY, nextList);
      if (!isGuest && isSupabaseConfigured && navigator.onLine) {
        supabase.auth
          .updateUser({ data: { forum_bookmarks: nextList.slice(0, 100) } })
          .catch(() => {});
      }
    },
    [isGuest]
  );

  const persistFollowedList = useCallback(
    (nextList) => {
      writeFollowedThreadIds(normalizedUserEmail, nextList);
      if (!isGuest && isSupabaseConfigured && navigator.onLine) {
        supabase.auth
          .updateUser({ data: { forum_followed: nextList.slice(0, 100) } })
          .catch(() => {});
      }
    },
    [isGuest, normalizedUserEmail]
  );

  const handleToggleFollow = useCallback(
    (e, threadId) => {
      e?.stopPropagation();
      if (isGuest || !normalizedUserEmail) return;
      triggerHaptic(10);
      const targetStr = String(threadId);
      const currentList = followedIdsRef.current;
      const wasFollowed = currentList.includes(targetStr);
      const nextList = wasFollowed
        ? currentList.filter((id) => id !== targetStr)
        : [targetStr, ...currentList].slice(0, 150);

      followedIdsRef.current = nextList;
      setFollowedIds(nextList);
      persistFollowedList(nextList);

      notifyAlert(
        wasFollowed ? 'Berhenti mengikuti diskusi.' : 'Mengikuti diskusi.',
        wasFollowed ? 'info' : 'sukses',
        { duration: 2200 }
      );
    },
    [isGuest, normalizedUserEmail, persistFollowedList, notifyAlert]
  );

  const handleSetBookmarkCollection = useCallback(
    (threadId, collectionName) => {
      if (isGuest || !normalizedUserEmail) return;
      const safeCol = BOOKMARK_COLLECTIONS.includes(collectionName) ? collectionName : 'Umum';
      const targetStr = String(threadId);
      setBookmarkCollections((prev) => {
        const next = { ...prev, [targetStr]: safeCol };
        writeBookmarkCollectionsMap(normalizedUserEmail, next);
        return next;
      });
      notifyAlert(`Dipindahkan ke koleksi "${safeCol}".`, 'sukses', { duration: 2000 });
    },
    [isGuest, normalizedUserEmail, notifyAlert]
  );

  // Deterministik di React 19: kalkulasi & side-effect dilakukan di luar updater setState
  const handleToggleBookmark = useCallback(
    (e, threadId) => {
      e?.stopPropagation();
      triggerHaptic(10);
      const targetStr = String(threadId);
      const currentList = bookmarkedIdsRef.current;
      const wasSaved = currentList.includes(targetStr);
      const nextList = wasSaved
        ? currentList.filter((id) => id !== targetStr)
        : [targetStr, ...currentList];

      bookmarkedIdsRef.current = nextList;
      setBookmarkedIds(nextList);
      persistBookmarksList(nextList);

      if (wasSaved) {
        notifyAlert('Dihapus dari koleksi.', 'info', {
          duration: 3200,
          action: {
            label: 'Urungkan',
            onClick: () => {
              const curr = bookmarkedIdsRef.current;
              if (curr.includes(targetStr)) return;
              const restored = [targetStr, ...curr];
              bookmarkedIdsRef.current = restored;
              setBookmarkedIds(restored);
              persistBookmarksList(restored);
            },
          },
        });
      } else {
        notifyAlert('Tersimpan ke koleksi.', 'sukses', {
          duration: 3400,
          action: {
            label: 'Urungkan',
            onClick: () => {
              const curr = bookmarkedIdsRef.current;
              const reverted = curr.filter((id) => id !== targetStr);
              bookmarkedIdsRef.current = reverted;
              setBookmarkedIds(reverted);
              persistBookmarksList(reverted);
            },
          },
        });
      }
    },
    [persistBookmarksList, notifyAlert]
  );

  const handleHideThread = useCallback(
    (thread) => {
      if (!thread?.id || isGuest || !normalizedUserEmail) return;
      triggerHaptic(8);
      const targetStr = String(thread.id);

      setHiddenThreadIds((prev) => {
        if (prev.includes(targetStr)) return prev;
        const next = [targetStr, ...prev];
        writeHiddenThreadIds(normalizedUserEmail, next);
        return next;
      });

      notifyAlert('Diskusi disembunyikan.', 'info', {
        duration: 4000,
        action: {
          label: 'Urungkan',
          onClick: () => {
            setHiddenThreadIds((curr) => {
              const restored = curr.filter((id) => id !== targetStr);
              writeHiddenThreadIds(normalizedUserEmail, restored);
              return restored;
            });
          },
        },
      });
    },
    [isGuest, normalizedUserEmail, notifyAlert]
  );

  const handleRestoreHiddenThreads = useCallback(() => {
    if (isGuest || !normalizedUserEmail) return;
    triggerHaptic(8);
    setHiddenThreadIds([]);
    writeHiddenThreadIds(normalizedUserEmail, []);
    notifyAlert('Diskusi tersembunyi dipulihkan.', 'sukses', { duration: 2400 });
  }, [isGuest, normalizedUserEmail, notifyAlert]);

  const handleToggleReaction = useCallback(
    async (threadId, reactionKey) => {
      if (isGuest || !normalizedUserEmail) {
        requireLogin?.('forum', 'Masuk untuk memberi reaksi.');
        return;
      }
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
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
          notifyAlert(mapSupabaseError(err, 'Gagal memperbarui reaksi.'), 'error');
        }
      } finally {
        reactingIdsRef.current.delete(lockKey);
      }
    },
    [isGuest, isOnline, normalizedUserEmail, requireLogin, threads, reactionsMap, notifyAlert]
  );

  const handleToggleSolution = useCallback(
    async (threadId, commentId) => {
      if (isGuest || !normalizedUserEmail) {
        requireLogin?.('forum', 'Masuk terlebih dahulu.');
        return;
      }
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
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

        if (nextSol) {
          triggerMicroCelebration();
          if (targetThread) {
            const solvedComment = comments.find((c) => String(c.id) === cid);
            if (solvedComment?.author_email) {
              sendForumNotifications({
                senderEmail: normalizedUserEmail,
                senderName:
                  currentUserName || normalizedUserEmail.split('@')[0] || 'Pembuat Thread',
                thread: targetThread,
                content: solvedComment.konten || 'Jawaban ditandai sebagai solusi.',
                type: 'solution',
                targetEmail: solvedComment.author_email,
                mahasiswaMap,
                mentionDirectory,
                isAnonymous: Boolean(targetThread.is_anonymous),
              }).catch(() => {});
            }
          }
        }

        notifyAlert(
          nextSol ? 'Ditandai sebagai solusi.' : 'Tanda solusi dilepas.',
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
        notifyAlert(mapSupabaseError(err, 'Gagal memperbarui solusi.'), 'error');
      }
    },
    [
      isGuest,
      isOnline,
      requireLogin,
      threads,
      normalizedUserEmail,
      isAdmin,
      solutionsMap,
      comments,
      currentUserName,
      mahasiswaMap,
      mentionDirectory,
      notifyAlert,
    ]
  );

  const handleShareThreadInfo = useCallback(
    async (e, thread) => {
      e?.stopPropagation();
      triggerHaptic(10);
      const deepUrl = buildValidatedThreadDeepLink(thread?.id);
      if (!deepUrl) {
        notifyAlert('Tautan diskusi tidak valid.', 'error');
        return;
      }

      const safeTitle = sanitizeForumInput(thread?.judul || 'Diskusi Kelas', 120, false);
      const res = await shareContent({
        title: `${safeTitle} • Forum ${PORTAL_IDENTITY.classSuffix}`,
        text: `Diskusi kelas: ${safeTitle}`,
        url: deepUrl,
      });

      if (res.method === 'clipboard' && res.ok) {
        notifyAlert('Tautan tersalin.', 'sukses', { duration: 2000 });
      } else if (res.method === 'failed') {
        notifyAlert('Gagal membagikan tautan.', 'error');
      }
    },
    [notifyAlert]
  );

  const handleOpenThreadInNewTab = useCallback(
    (thread) => {
      const deepUrl = buildValidatedThreadDeepLink(thread?.id);
      if (!deepUrl) {
        notifyAlert('Tautan diskusi tidak valid.', 'error');
        return;
      }
      window.open(deepUrl, '_blank', 'noopener,noreferrer');
    },
    [notifyAlert]
  );

  // Laporan diskusi dikirim ke portal_notifications moderator (tanpa menembak tabel fiktif forum_reports)
  const handleReportThread = useCallback(
    (thread) => {
      if (isGuest || !normalizedUserEmail || !thread?.id) return;
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
        return;
      }
      const runReport = async () => {
        if (!isSupabaseConfigured || !MODERATOR_EMAIL) {
          notifyAlert('Laporan dicatat.', 'info');
          return;
        }
        try {
          const reporterName =
            sanitizeForumInput(currentUserName || normalizedUserEmail.split('@')[0], 60, false) ||
            'Anggota';
          const { error } = await supabase.from('portal_notifications').insert([
            {
              category: 'forum',
              type: 'report',
              recipient_email: MODERATOR_EMAIL,
              sender_email: normalizedUserEmail,
              sender_name: reporterName,
              title: sanitizeForumInput(`Laporan: ${thread.judul}`, 140, false),
              message: `${reporterName} melaporkan diskusi untuk ditinjau moderator.`,
              target_tab: 'forum',
              target_id: String(thread.id),
              is_read: false,
              read_by: [],
            },
          ]);
          if (error) throw error;
          notifyAlert('Laporan dikirim ke moderator.', 'sukses');
        } catch (err) {
          notifyAlert(mapSupabaseError(err, 'Gagal mengirim laporan.'), 'error');
        }
      };

      if (typeof showConfirm === 'function') {
        showConfirm(
          'Laporkan diskusi ini kepada moderator kelas?',
          runReport,
          {
            title: 'Laporkan Diskusi?',
            variant: 'warning',
            targetLabel: thread.judul,
            confirmText: 'Laporkan',
            impactNote: null,
            requireAck: false,
          }
        );
      } else {
        runReport();
      }
    },
    [isGuest, isOnline, normalizedUserEmail, currentUserName, showConfirm, notifyAlert]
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
      const { nextText, nextCursor } = insertMentionAtCursor(
        newKonten,
        mentionState.endIndex,
        candidate
      );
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
    writeScopedThreadDraft(normalizedUserEmail, null);
  }, [aktifSmt, normalizedUserEmail]);

  const handleRequestClearDraft = () => {
    if (!hasDraft) return;
    if (typeof showConfirm === 'function') {
      showConfirm(
        'Hapus draft diskusi?',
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
        attemptedDeepLinkIdsRef.current.clear();
      }

      const seq = ++fetchSeqRef.current;
      lastFetchRef.current = Date.now();

      try {
        const [mhsAllRes, authRes, setSmtRes, matkulRes, threadRes, commentRes] =
          await Promise.all([
            withTransientRetry(() =>
              supabase
                .from('mahasiswa')
                .select('id, userId, nim, nama, nickname, username, email, avatar_url')
            ),
            supabase.auth.getUser(),
            withTransientRetry(() =>
              supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle()
            ),
            withTransientRetry(() =>
              supabase.from('matkul').select('id, nama, semester').order('nama', { ascending: true })
            ),
            withTransientRetry(() =>
              supabase
                .from('forum_threads')
                .select(THREAD_SELECT_COLUMNS)
                .order('created_at', { ascending: false })
                .limit(MAX_FETCH_THREADS)
            ),
            withTransientRetry(() =>
              supabase
                .from('forum_comments')
                .select(COMMENT_COLUMNS)
                .order('created_at', { ascending: false })
                .limit(MAX_FETCH_COMMENTS)
            ),
          ]);

        if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

        const mapByEmail = {};
        if (!mhsAllRes.error && Array.isArray(mhsAllRes.data)) {
          mhsAllRes.data.forEach((m) => {
            const cleanEmail = normalizeEmail(m.email);
            if (cleanEmail) {
              mapByEmail[cleanEmail] = {
                id: m.id ?? null,
                userId: typeof m.userId === 'string' ? m.userId.trim() : null,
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
          bookmarkedIdsRef.current = merged;
          setBookmarkedIds(merged);
          writeStorageJson(BOOKMARKS_STORAGE_KEY, merged);
        }
        if (Array.isArray(meta.forum_followed)) {
          const mergedFollowed = Array.from(
            new Set([
              ...meta.forum_followed.map(String),
              ...readFollowedThreadIds(normalizedUserEmail),
            ])
          ).slice(0, 150);
          followedIdsRef.current = mergedFollowed;
          setFollowedIds(mergedFollowed);
          writeFollowedThreadIds(normalizedUserEmail, mergedFollowed);
        }

        const myMhs = normalizedUserEmail ? mapByEmail[normalizedUserEmail] : null;
        const resolvedSelfName = resolveCanonicalDisplayName(
          myMhs,
          meta,
          normalizedUserEmail,
          isAdmin ? `Admin ${PORTAL_IDENTITY.classSuffix}` : 'Anggota',
          { maxLen: 60 }
        );
        setCurrentUserName(resolvedSelfName);

        if (!setSmtRes.error && setSmtRes.data?.data) {
          const rawList = Array.isArray(setSmtRes.data.data.list)
            ? setSmtRes.data.data.list
            : [1, 2, 3, 4];
          const list = rawList.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 14);
          const safeList = list.length > 0 ? list : [1, 2, 3, 4];
          const aktif =
            Number(setSmtRes.data.data.aktif) ||
            safeList[safeList.length - 1] ||
            PORTAL_IDENTITY.activeSemester;
          setDaftarSemester(safeList);
          setAktifSmt(aktif);
          if (!initialDraftRef.current?.semester) {
            setNewSemester((prev) => (safeList.includes(Number(prev)) ? prev : aktif));
          }
        }

        if (!matkulRes.error && Array.isArray(matkulRes.data)) setMatkulList(matkulRes.data);
        if (!threadRes.error && Array.isArray(threadRes.data)) setThreads(threadRes.data);
        if (!commentRes.error && Array.isArray(commentRes.data)) {
          setComments([...commentRes.data].reverse());
        }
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
    withTransientRetry(() =>
      supabase
        .from('forum_comments')
        .select(COMMENT_COLUMNS)
        .eq('thread_id', activeThreadId)
        .order('created_at', { ascending: true })
    )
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

    const handlePullRefresh = () => {
      void fetchForumData(true);
    };

    const unsubProfilEvent = onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, debouncedMetaRefresh);
    const unsubAnggotaEvent = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedMetaRefresh);
    const unsubAkademikEvent = onPortalEvent(AKADEMIK_EVENT_NAME, debouncedMetaRefresh);

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedMetaRefresh.cancel();
      unsubProfilEvent();
      unsubAnggotaEvent();
      unsubAkademikEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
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

  // Escape & Back Android untuk Lightbox Media Lampiran
  useEffect(() => {
    if (!lightboxMedia || typeof window === 'undefined') return undefined;

    const currentUrl = `${window.location.pathname}${window.location.search}` || '/forum';
    if (!lightboxHistoryPushedRef.current) {
      lightboxHistoryPushedRef.current = true;
      window.history.pushState(
        { route: 'forum', overlay: 'forum-lightbox' },
        '',
        currentUrl
      );
    }

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLightboxMedia(null);
      }
    };
    const handlePopState = () => {
      lightboxHistoryPushedRef.current = false;
      setLightboxMedia(null);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('popstate', handlePopState);
      if (lightboxHistoryPushedRef.current) {
        lightboxHistoryPushedRef.current = false;
        if (window.history.state?.overlay === 'forum-lightbox') {
          window.history.replaceState({ route: 'forum' }, '', currentUrl);
        }
      }
    };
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
    return visibleThreads.filter(
      (t) =>
        !hiddenThreadIdSet.has(String(t.id)) &&
        normalizeEmail(t.author_email) === normalizedUserEmail
    ).length;
  }, [visibleThreads, hiddenThreadIdSet, normalizedUserEmail, isGuest]);

  const mentionedMeCount = useMemo(() => {
    if (isGuest || !normalizedUserEmail) return 0;
    return visibleThreads.filter((t) => {
      if (hiddenThreadIdSet.has(String(t.id))) return false;
      const mentioned = normalizeEmailArray(t.mentioned_emails);
      if (mentioned.includes(normalizedUserEmail)) return true;
      const tagged = resolveMentionedEmails(`${t.judul || ''}\n${t.konten || ''}`, mahasiswaMap, {
        excludeEmail: t.author_email,
        mentionDirectory,
      });
      return tagged.includes(normalizedUserEmail);
    }).length;
  }, [isGuest, normalizedUserEmail, visibleThreads, hiddenThreadIdSet, mahasiswaMap, mentionDirectory]);

  const activeSavedCount = useMemo(() => {
    if (bookmarkedIds.length === 0) return 0;
    const idSet = new Set(
      visibleThreads
        .filter((t) => !hiddenThreadIdSet.has(String(t.id)))
        .map((t) => String(t.id))
    );
    return bookmarkedIds.filter((id) => idSet.has(id)).length;
  }, [visibleThreads, hiddenThreadIdSet, bookmarkedIds]);

  const activeFollowedCount = useMemo(() => {
    if (followedIds.length === 0) return 0;
    const idSet = new Set(
      visibleThreads
        .filter((t) => !hiddenThreadIdSet.has(String(t.id)))
        .map((t) => String(t.id))
    );
    return followedIds.filter((id) => idSet.has(id)).length;
  }, [visibleThreads, hiddenThreadIdSet, followedIds]);

  const unansweredCount = useMemo(() => {
    return visibleThreads.filter(
      (t) =>
        !hiddenThreadIdSet.has(String(t.id)) &&
        (commentsByThreadId.get(String(t.id))?.length || 0) === 0
    ).length;
  }, [visibleThreads, hiddenThreadIdSet, commentsByThreadId]);

  const selectedAuthorLabel = useMemo(() => {
    if (!authorFilter) return '';
    return scoreMap[authorFilter]?.name || authorFilter;
  }, [authorFilter, scoreMap]);

  const activeFilterPills = useMemo(() => {
    const pills = [];
    if (filterKategori !== 'Semua') {
      pills.push({
        id: 'kat',
        label: getKategoriShortLabel(filterKategori),
        onClear: () => setFilterKategori('Semua'),
      });
    }
    if (filterSemester !== 'Semua') {
      pills.push({
        id: 'smt',
        label: `SMT ${filterSemester}`,
        onClear: () => {
          setFilterSemester('Semua');
          setFilterMatkul('Semua');
        },
      });
    }
    if (filterMatkul !== 'Semua') {
      pills.push({
        id: 'mk',
        label: filterMatkul,
        onClear: () => setFilterMatkul('Semua'),
      });
    }
    if (authorFilter) {
      pills.push({
        id: 'author',
        label: selectedAuthorLabel,
        onClear: () => setAuthorFilter(''),
      });
    }
    if (onlyMentionedMe) {
      pills.push({
        id: 'tag',
        label: 'Untuk Saya',
        onClear: () => setOnlyMentionedMe(false),
      });
    }
    if (onlyFollowed) {
      pills.push({
        id: 'followed',
        label: 'Diikuti',
        onClear: () => setOnlyFollowed(false),
      });
    }
    if (onlyBookmarked) {
      pills.push({
        id: 'saved',
        label:
          activeBookmarkCollection !== 'Semua'
            ? `Tersimpan · ${activeBookmarkCollection}`
            : 'Tersimpan',
        onClear: () => {
          setOnlyBookmarked(false);
          setActiveBookmarkCollection('Semua');
        },
      });
    }
    if (onlyUnanswered) {
      pills.push({
        id: 'unanswered',
        label: 'Belum Dijawab',
        onClear: () => setOnlyUnanswered(false),
      });
    }
    if (onlyMyThreads) {
      pills.push({
        id: 'mine',
        label: 'Diskusi Saya',
        onClear: () => setOnlyMyThreads(false),
      });
    }
    if (searchQuery.trim()) {
      pills.push({
        id: 'search',
        label: `"${searchQuery.trim().slice(0, 24)}"`,
        onClear: () => {
          setSearchQuery('');
          setDebouncedSearch('');
          setSearchExpanded(false);
        },
      });
    }
    return pills;
  }, [
    filterKategori,
    filterSemester,
    filterMatkul,
    authorFilter,
    selectedAuthorLabel,
    onlyMentionedMe,
    onlyFollowed,
    onlyBookmarked,
    activeBookmarkCollection,
    onlyUnanswered,
    onlyMyThreads,
    searchQuery,
  ]);

  const hasActiveFilters = activeFilterPills.length > 0;

  const handleResetAllFilters = useCallback(() => {
    setFilterKategori('Semua');
    setFilterSemester('Semua');
    setFilterMatkul('Semua');
    setOnlyMyThreads(false);
    setOnlyMentionedMe(false);
    setOnlyFollowed(false);
    setOnlyBookmarked(false);
    setActiveBookmarkCollection('Semua');
    setOnlyUnanswered(false);
    setAuthorFilter('');
    setSearchQuery('');
    setDebouncedSearch('');
    setSearchExpanded(false);
    setMobileFilterOpen(false);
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
      const realDisplayName = resolveCanonicalDisplayName(
        mhs
          ? {
              nickname: mhs.nickname,
              username: mhs.username,
              nama: mhs.nama || fallbackName,
            }
          : { nama: fallbackName },
        null,
        cleanEmail,
        'Anggota Kelas',
        { maxLen: 60 }
      );

      if (isAnonymous) {
        return {
          displayName: isSelf ? 'Anonim (Anda)' : 'Mahasiswa Anonim',
          realName: isAdmin ? realDisplayName : '',
          avatarUrl: null,
          points: 0,
          threadsCount: 0,
          repliesCount: 0,
          solvedCount: 0,
          isAnonymous: true,
          isSelf,
        };
      }

      const avatarUrl = sanitizeAvatarUrl(mhs?.avatar_url) || null;
      const statsEntry = key ? scoreMap[key] : null;
      return {
        displayName: realDisplayName,
        realName: realDisplayName,
        avatarUrl,
        points: statsEntry?.points || 0,
        threadsCount: statsEntry?.threadsCount || 0,
        repliesCount: statsEntry?.repliesCount || 0,
        solvedCount: statsEntry?.solvedCount || 0,
        isAnonymous: false,
        isSelf,
      };
    },
    [mahasiswaMap, scoreMap, normalizedUserEmail, isAdmin]
  );

  const recentActivityByThreadId = useMemo(() => {
    const map = new Map();
    commentsByThreadId.forEach((list, tid) => {
      if (!Array.isArray(list) || list.length === 0) return;
      const desc = [...list].sort(
        (a, b) =>
          (new Date(b.created_at || 0).getTime() || 0) -
          (new Date(a.created_at || 0).getTime() || 0)
      );
      const latestReplyAt = desc[0]?.created_at || null;
      const responders = [];
      const seenKeys = new Set();

      for (let i = 0; i < desc.length && responders.length < 3; i += 1) {
        const c = desc[i];
        const isAnon = Boolean(c.is_anonymous);
        if (isAnon) {
          if (!seenKeys.has('anon')) {
            seenKeys.add('anon');
            responders.push({
              key: `anon-${c.id}`,
              isAnonymous: true,
              displayName: 'Mahasiswa Anonim',
              avatarUrl: null,
            });
          }
          continue;
        }
        const em = normalizeEmail(c.author_email);
        const dedupeKey = em || String(c.author_name || c.id).toLowerCase();
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        const prof = resolveAuthorProfile(em, c.author_name, { isAnonymous: false });
        responders.push({
          key: dedupeKey,
          isAnonymous: false,
          displayName: prof.displayName,
          avatarUrl: prof.avatarUrl,
        });
      }

      map.set(tid, { responders, latestReplyAt });
    });
    return map;
  }, [commentsByThreadId, resolveAuthorProfile]);

  const handleExpandComposer = useCallback(() => {
    if (isGuest) {
      requireLogin?.('forum', 'Masuk untuk memulai diskusi.');
      return;
    }
    setComposerCollapsed(false);
    setComposerExpanded(true);
    window.setTimeout(() => {
      newJudulRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      newJudulRef.current?.focus();
    }, 50);
  }, [isGuest, requireLogin]);

  const handleCreateThread = async (e) => {
    e?.preventDefault();
    if (submittingRef.current || !isSupabaseConfigured) return;
    if (isGuest || !normalizedUserEmail) {
      requireLogin?.('forum', 'Masuk untuk memulai diskusi.');
      return;
    }
    if (!isOnline) {
      notifyAlert('Offline. Draf diskusi tersimpan lokal.', 'warning');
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
      { excludeEmail: normalizedUserEmail, mentionDirectory }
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
        semester: Number(newSemester) || aktifSmt || PORTAL_IDENTITY.activeSemester,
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
        notifyAlert(mapSupabaseError(error, 'Gagal memposting diskusi.'), 'error');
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
          mentionDirectory,
          isAnonymous: Boolean(isAnonymousPost),
        }).catch(() => {});
      }

      if (isMountedRef.current) {
        triggerHaptic(10);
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
        notifyAlert(mapSupabaseError(err, 'Gagal memposting diskusi.'), 'error');
      }
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setSubmitting(false);
    }
  };

  const handleSaveEditThread = useCallback(
    async (threadId, draft) => {
      if (isGuest || !normalizedUserEmail || !isSupabaseConfigured) return false;
      if (!isOnline) {
        notifyAlert('Offline. Simpan saat koneksi aktif.', 'warning');
        return false;
      }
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
        { excludeEmail: authorEmail || normalizedUserEmail, mentionDirectory }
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
      const tidStr = String(threadId);
      setThreads((prev) =>
        prev.map((t) => (String(t.id) === tidStr ? { ...t, ...patch } : t))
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

        setEditedThreadIds((prev) => {
          if (prev.includes(tidStr)) return prev;
          const next = [tidStr, ...prev].slice(0, 200);
          writeStorageJson(EDITED_THREADS_STORAGE_KEY, next);
          return next;
        });

        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED, {
          threadId,
          action: 'update',
        });
        notifyAlert('Perubahan disimpan.', 'sukses');
        return true;
      } catch (err) {
        if (isMountedRef.current) {
          setThreads((prev) =>
            prev.map((t) => (String(t.id) === tidStr ? prevSnapshot : t))
          );
          notifyAlert(mapSupabaseError(err, 'Gagal menyimpan perubahan.'), 'error');
        }
        return false;
      }
    },
    [
      isGuest,
      isOnline,
      threads,
      normalizedUserEmail,
      isAdmin,
      mahasiswaMap,
      mentionDirectory,
      notifyAlert,
    ]
  );

  const handleToggleUpvote = useCallback(
    async (e, thread) => {
      e?.stopPropagation();
      if (isGuest || !normalizedUserEmail) {
        requireLogin?.('forum', 'Masuk untuk memberi dukungan.');
        return;
      }
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
        return;
      }
      if (!isSupabaseConfigured) return;

      const tid = String(thread.id);
      if (upvotingIdsRef.current.has(tid)) return;
      triggerHaptic(10);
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
    [isGuest, isOnline, normalizedUserEmail, requireLogin, notifyAlert]
  );

  const handleTogglePin = useCallback(
    async (thread) => {
      if (!isAdmin || isGuest || !normalizedUserEmail || !isSupabaseConfigured) {
        notifyAlert('Khusus admin.', 'error');
        return;
      }
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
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
          notifyAlert(mapSupabaseError(err, 'Gagal mengubah sematan.'), 'error');
        }
      }
    },
    [isAdmin, isGuest, isOnline, normalizedUserEmail, notifyAlert]
  );

  const handleToggleLock = useCallback(
    async (thread) => {
      if (!isAdmin || isGuest || !normalizedUserEmail || !isSupabaseConfigured) {
        notifyAlert('Khusus admin.', 'error');
        return;
      }
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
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
          notifyAlert(mapSupabaseError(err, 'Gagal mengubah kunci.'), 'error');
        }
      }
    },
    [isAdmin, isGuest, isOnline, normalizedUserEmail, notifyAlert]
  );

  const executeDeleteThread = useCallback(
    async (targetThread) => {
      if (!targetThread || isGuest || !normalizedUserEmail || !isSupabaseConfigured) return;
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
        return;
      }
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
          notifyAlert(mapSupabaseError(err, 'Gagal menghapus diskusi.'), 'error');
        }
      }
    },
    [
      isGuest,
      isOnline,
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
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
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
          notifyAlert(mapSupabaseError(err, 'Gagal memperbarui persetujuan.'), 'error');
        }
      } finally {
        if (isMountedRef.current) setVotingThreadId(null);
      }
    },
    [
      isGuest,
      isOnline,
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
      if (!isOnline) {
        notifyAlert('Offline. Simpan saat koneksi aktif.', 'warning');
        return false;
      }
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
          notifyAlert(mapSupabaseError(err, 'Gagal mengedit balasan.'), 'error');
        }
        return false;
      }
    },
    [isGuest, isOnline, normalizedUserEmail, isAdmin, notifyAlert]
  );

  const handleAddComment = useCallback(
    async (thread, text, parentId = null, isAnonymousReply = false) => {
      if (isGuest || !normalizedUserEmail || !isSupabaseConfigured) return false;
      if (!isOnline) {
        notifyAlert('Offline. Draf balasan tersimpan lokal.', 'warning');
        return false;
      }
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
          mentionDirectory,
          isAnonymous: Boolean(isAnonymousReply),
        }).catch(() => {});

        return true;
      } catch (err) {
        if (isMountedRef.current) {
          setComments((prev) => prev.filter((c) => c.id !== tempId));
          notifyAlert(mapSupabaseError(err, 'Gagal mengirim balasan.'), 'error');
        }
        return false;
      }
    },
    [
      isGuest,
      isOnline,
      normalizedUserEmail,
      isAdmin,
      currentUserName,
      mahasiswaMap,
      mentionDirectory,
      notifyAlert,
    ]
  );

  const executeDeleteComment = useCallback(
    async (targetComment) => {
      if (!targetComment || isGuest || !normalizedUserEmail || !isSupabaseConfigured) return;
      if (!isOnline) {
        notifyAlert('Offline. Coba lagi saat online.', 'warning');
        return;
      }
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
          notifyAlert(mapSupabaseError(err, 'Gagal menghapus balasan.'), 'error');
        }
      }
    },
    [isGuest, isOnline, normalizedUserEmail, isAdmin, notifyAlert]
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
    const followedSet = onlyFollowed ? new Set(followedIds) : null;
    const searchTokens = deferredSearchQuery
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    return visibleThreads
      .filter((t) => {
        const tidStr = String(t.id);
        if (hiddenThreadIdSet.has(tidStr)) {
          return false;
        }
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
              { excludeEmail: t.author_email, mentionDirectory }
            );
            if (!normalizedUserEmail || !tagged.includes(normalizedUserEmail)) {
              return false;
            }
          }
        }
        if (followedSet && !followedSet.has(tidStr)) {
          return false;
        }
        if (bookmarkSet) {
          if (!bookmarkSet.has(tidStr)) return false;
          if (activeBookmarkCollection !== 'Semua') {
            const assignedCol = bookmarkCollections[tidStr] || 'Umum';
            if (assignedCol !== activeBookmarkCollection) return false;
          }
        }
        if (onlyUnanswered) {
          const count = commentsByThreadId.get(tidStr)?.length || 0;
          if (count > 0) return false;
        }
        if (authorFilter) {
          if (t.is_anonymous && !isAdmin) return false;
          const cleanTarget = authorFilter.replace(/^email:/, '');
          const tAuthorKey =
            normalizeEmail(t.author_email) || String(t.author_name || '').trim().toLowerCase();
          if (tAuthorKey !== cleanTarget) return false;
        }
        const normalizedThreadKat = normalizeForumCategory(t.kategori);
        const matchKat = filterKategori === 'Semua' || normalizedThreadKat === filterKategori;
        const threadSmt = Number(t.semester) || PORTAL_IDENTITY.activeSemester;
        const matchSmt = filterSemester === 'Semua' || threadSmt === Number(filterSemester);
        const matchMatkul = filterMatkul === 'Semua' || t.matkul === filterMatkul;

        if (!matchKat || !matchSmt || !matchMatkul) return false;
        if (searchTokens.length === 0) return true;

        const authorInfo = resolveAuthorProfile(t.author_email, t.author_name, {
          isAnonymous: Boolean(t.is_anonymous),
        });
        const searchableAuthor = t.is_anonymous
          ? `${authorInfo.displayName} ${isAdmin ? authorInfo.realName : ''}`
          : `${t.author_name || ''} ${authorInfo.displayName}`;

        const haystack = [
          String(t.judul || ''),
          String(t.konten || ''),
          normalizedThreadKat,
          String(t.matkul || ''),
          searchableAuthor,
        ]
          .join(' ')
          .toLowerCase();

        return searchTokens.every((tok) => haystack.includes(tok));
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
    hiddenThreadIdSet,
    onlyMyThreads,
    onlyMentionedMe,
    onlyFollowed,
    followedIds,
    isGuest,
    normalizedUserEmail,
    mahasiswaMap,
    mentionDirectory,
    onlyBookmarked,
    bookmarkedIds,
    activeBookmarkCollection,
    bookmarkCollections,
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
  const showSidebarHotWidget = visibleThreads.length > 3;

  const activeThreadIndex = useMemo(() => {
    if (!activeThreadId) return -1;
    return filteredThreads.findIndex((t) => String(t.id) === String(activeThreadId));
  }, [filteredThreads, activeThreadId]);

  const prevThreadTitle =
    activeThreadIndex > 0 ? filteredThreads[activeThreadIndex - 1]?.judul || '' : '';
  const nextThreadTitle =
    activeThreadIndex !== -1 && activeThreadIndex < filteredThreads.length - 1
      ? filteredThreads[activeThreadIndex + 1]?.judul || ''
      : '';

  const activeThread = useMemo(() => {
    if (!activeThreadId) return null;
    return visibleThreads.find((t) => String(t.id) === String(activeThreadId)) || null;
  }, [visibleThreads, activeThreadId]);

  // Diskusi Terkait Deterministik (Non-AI — Feature-Flagged smart_recommendations, kecualikan thread privat)
  const relatedThreadsForActive = useMemo(() => {
    if (!smartRecommendationsEnabled || !activeThread) return EMPTY_ARRAY;
    const activeKat = normalizeForumCategory(activeThread.kategori);
    const activeMatkul = String(activeThread.matkul || '').trim().toLowerCase();
    const activeSmt = Number(activeThread.semester) || PORTAL_IDENTITY.activeSemester;

    return visibleThreads
      .filter((t) => {
        if (!t || String(t.id) === String(activeThread.id)) return false;
        if (t.is_mention_only) return false;
        if (hiddenThreadIdSet.has(String(t.id))) return false;
        return true;
      })
      .map((t) => {
        let score = 0;
        const tMatkul = String(t.matkul || '').trim().toLowerCase();
        if (activeMatkul && activeMatkul !== 'umum' && tMatkul === activeMatkul) score += 3;
        if (normalizeForumCategory(t.kategori) === activeKat) score += 2;
        if ((Number(t.semester) || PORTAL_IDENTITY.activeSemester) === activeSmt) score += 1;
        return { thread: t, score };
      })
      .filter((entry) => entry.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((entry) => entry.thread);
  }, [smartRecommendationsEnabled, activeThread, visibleThreads, hiddenThreadIdSet]);

  // On-demand fetch untuk deep-link /forum?thread={id} di luar 200 thread terbaru + Anti-Enumeration Guard
  useEffect(() => {
    if (isGuest || loading || !activeThreadId || activeThread) return undefined;

    const tidStr = String(activeThreadId);
    if (isSupabaseConfigured && !attemptedDeepLinkIdsRef.current.has(tidStr)) {
      attemptedDeepLinkIdsRef.current.add(tidStr);
      let cancelled = false;
      setDeepLinkChecking(true);

      withTransientRetry(() =>
        supabase
          .from('forum_threads')
          .select(THREAD_SELECT_COLUMNS)
          .eq('id', activeThreadId)
          .maybeSingle()
      )
        .then(({ data, error }) => {
          if (cancelled || !isMountedRef.current) return;
          if (!error && data && data.id !== null && data.id !== undefined) {
            setThreads((prev) =>
              prev.some((t) => String(t.id) === String(data.id)) ? prev : [data, ...prev]
            );
          } else {
            setActiveThreadId(null);
            syncThreadUrlParam(null);
            notifyAlert(SAFE_ACCESS_DENIED_MESSAGES.THREAD_UNAVAILABLE, 'warning', {
              duration: 3000,
            });
          }
        })
        .catch(() => {
          if (!cancelled && isMountedRef.current) {
            setActiveThreadId(null);
            syncThreadUrlParam(null);
            notifyAlert(SAFE_ACCESS_DENIED_MESSAGES.THREAD_UNAVAILABLE, 'warning', {
              duration: 3000,
            });
          }
        })
        .finally(() => {
          if (!cancelled && isMountedRef.current) setDeepLinkChecking(false);
        });

      return () => {
        cancelled = true;
      };
    }

    if (!deepLinkChecking) {
      setActiveThreadId(null);
      syncThreadUrlParam(null);
      notifyAlert(SAFE_ACCESS_DENIED_MESSAGES.THREAD_UNAVAILABLE, 'warning', { duration: 3000 });
    }
    return undefined;
  }, [isGuest, loading, activeThreadId, activeThread, deepLinkChecking, syncThreadUrlParam, notifyAlert]);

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
    () => sanitizeHttpUrl(lightboxMedia?.originalUrl || lightboxMedia?.url, { httpsOnly: true }),
    [lightboxMedia]
  );

  const hideMobileFab =
    composerExpanded ||
    keyboardOpen ||
    Boolean(activeThreadId) ||
    mobileFilterOpen ||
    Boolean(lightboxMedia) ||
    Boolean(profileModalTarget);

  // Lightbox Media Lampiran (z-[70])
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
        className="fixed inset-0 z-[70] portal-modal-backdrop flex flex-col items-center justify-center p-3 sm:p-6 pt-safe pb-safe animate-fade-in"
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
                className="btn-hero-solid min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Buka Asli</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => setLightboxMedia(null)}
              aria-label="Tutup pratinjau media"
              className="btn-hero-solid w-10 h-10 rounded-full flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <img
          onClick={(e) => e.stopPropagation()}
          src={lightboxMedia.url}
          alt={lightboxMedia.label}
          referrerPolicy="no-referrer"
          className="max-h-[80dvh] max-w-full object-contain rounded-2xl border border-[#25468A] bg-[#090E17] shadow-[var(--floating-shadow)]"
        />
      </div>,
      document.body
    );

  // Bottom Sheet Filter Akademik & Urutan Mobile (< lg) — z-50 + swipe-down + safe-area
  const mobileFilterSheet =
    mobileFilterOpen &&
    typeof document !== 'undefined' &&
    createPortal(
      <div
        ref={filterBackdropRef}
        role="dialog"
        aria-modal="true"
        aria-label="Filter Forum"
        data-portal-modal="true"
        onClick={() => setMobileFilterOpen(false)}
        className="fixed inset-0 z-50 portal-modal-backdrop flex items-end justify-center lg:hidden animate-fade-in"
      >
        <div
          ref={filterSheetRef}
          onClick={(e) => e.stopPropagation()}
          className="mobile-bottom-sheet w-full max-w-lg max-h-[85dvh] flex flex-col overflow-hidden animate-sheet-up"
        >
          <div
            onTouchStart={handleFilterSheetTouchStart}
            onTouchMove={handleFilterSheetTouchMove}
            onTouchEnd={handleFilterSheetTouchEnd}
            onTouchCancel={handleFilterSheetTouchEnd}
            className="shrink-0"
          >
            <div aria-hidden="true" className="sheet-drag-handle" />
            <div className="px-5 pt-2 pb-3 border-b border-[var(--border-widget)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-[var(--accent-cyan)]" />
                <h3 className="text-sm font-extrabold text-[var(--text-primary)]">
                  Filter &amp; Urutan
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setMobileFilterOpen(false)}
                aria-label="Tutup filter"
                className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] flex items-center justify-center active:scale-95 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="p-5 overflow-y-auto overscroll-contain space-y-3.5">
            <div>
              <label className="block text-xs font-bold text-[var(--text-secondary)] mb-1.5">
                Urutan Diskusi
              </label>
              <div className="segmented-control grid grid-cols-3 w-full" role="group">
                {[
                  { id: 'terbaru', label: 'Terbaru' },
                  { id: 'populer', label: 'Populer' },
                  { id: 'ramai', label: 'Ramai' },
                ].map((opt) => {
                  const active = sortBy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        triggerHaptic(8);
                        setSortBy(opt.id);
                      }}
                      className={`min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-extrabold transition-colors duration-150 cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--text-secondary)] mb-1">
                Semester
              </label>
              <select
                value={filterSemester}
                aria-label="Filter semester mobile"
                onChange={(e) => {
                  setFilterSemester(e.target.value);
                  setFilterMatkul('Semua');
                }}
                className="w-full min-h-[44px] px-3.5 py-2.5 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs font-bold text-[var(--text-primary)]"
              >
                <option value="Semua">Semua Semester</option>
                {daftarSemester.map((smt) => (
                  <option key={smt} value={smt}>
                    Semester {smt}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--text-secondary)] mb-1">
                Mata Kuliah
              </label>
              <select
                value={filterMatkul}
                aria-label="Filter mata kuliah mobile"
                onChange={(e) => setFilterMatkul(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2.5 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs font-semibold text-[var(--text-primary)]"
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

            <button
              type="button"
              aria-pressed={onlyFollowed}
              onClick={() => {
                triggerHaptic(8);
                handleSelectFeedMode(onlyFollowed ? 'terbaru' : 'diikuti');
              }}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-bold border flex items-center justify-between transition-colors duration-150 cursor-pointer tabular-nums ${
                onlyFollowed
                  ? 'badge-royal'
                  : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border-[var(--border-widget)]'
              }`}
            >
              <span>Diskusi Diikuti</span>
              {activeFollowedCount > 0 && <span>{activeFollowedCount}</span>}
            </button>

            <button
              type="button"
              aria-pressed={onlyUnanswered}
              onClick={() => {
                triggerHaptic(8);
                handleSelectFeedMode(onlyUnanswered ? 'terbaru' : 'belum_dijawab');
              }}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-bold border flex items-center justify-between transition-colors duration-150 cursor-pointer tabular-nums ${
                onlyUnanswered
                  ? 'badge-warning'
                  : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border-[var(--border-widget)]'
              }`}
            >
              <span>Belum Dijawab</span>
              {unansweredCount > 0 && <span>{unansweredCount}</span>}
            </button>

            <div className="flex items-center gap-2 pt-2">
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetAllFilters}
                  className="btn-ghost min-h-[44px] px-4 py-2.5 text-xs"
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                onClick={() => setMobileFilterOpen(false)}
                className="btn-primary tactile-btn min-h-[44px] flex-1 py-2.5 text-xs font-extrabold"
              >
                Terapkan
              </button>
            </div>
          </div>
        </div>
      </div>,
      document.body
    );

  // 1 FAB Buat Post (+) khusus Forum Mobile (< md, koordinasi dengan PWA Banner & Keyboard)
  const mobileCreateFab =
    typeof document !== 'undefined' &&
    createPortal(
      <button
        type="button"
        onClick={() => {
          triggerHaptic(10);
          handleExpandComposer();
        }}
        aria-label="Buat Post"
        title="Buat Post"
        className={`md:hidden forum-fab-post fab-adaptive tactile-btn !bg-gradient-to-br !from-[#2563EB] !to-[#1D4ED8] dark:!from-[#3B82F6] dark:!to-[#2563EB] !text-white w-12 h-12 rounded-2xl flex items-center justify-center active:scale-95 cursor-pointer ${
          pwaBannerVisible ? 'bottom-safe-fab-pwa' : 'bottom-safe-fab'
        } ${hideMobileFab ? 'forum-fab-hidden' : ''}`}
      >
        <Plus className="w-5 h-5" />
      </button>,
      document.body
    );

  const feedModeItems = useMemo(
    () => [
      {
        id: 'terbaru',
        label: 'Terbaru',
        Icon: Clock,
        iconCls: 'badge-info',
        badge: null,
      },
      {
        id: 'populer',
        label: 'Populer',
        Icon: Flame,
        iconCls: 'badge-warning',
        badge: null,
      },
      {
        id: 'diikuti',
        label: 'Diikuti',
        Icon: BellRing,
        iconCls: 'badge-royal',
        badge: activeFollowedCount > 0 ? activeFollowedCount : null,
      },
      {
        id: 'untuk_saya',
        label: 'Untuk Saya',
        Icon: AtSign,
        iconCls: 'badge-indigo',
        badge: mentionedMeCount > 0 ? mentionedMeCount : null,
      },
      {
        id: 'belum_dijawab',
        label: 'Belum Dijawab',
        Icon: HelpCircle,
        iconCls: 'badge-danger',
        badge: unansweredCount > 0 ? unansweredCount : null,
      },
      {
        id: 'tersimpan',
        label: 'Tersimpan',
        Icon: Bookmark,
        iconCls: 'badge-royal',
        badge: activeSavedCount > 0 ? activeSavedCount : null,
      },
      {
        id: 'saya',
        label: 'Diskusi Saya',
        Icon: UserCheck,
        iconCls: 'badge-success',
        badge: myThreadsCount > 0 ? myThreadsCount : null,
      },
    ],
    [activeFollowedCount, mentionedMeCount, unansweredCount, activeSavedCount, myThreadsCount]
  );

  const kategoriNavItems = useMemo(
    () => KATEGORI_FORUM.filter((k) => k !== 'Semua'),
    []
  );

  const densityToggleControl = (
    <div
      className="segmented-control p-0.5 rounded-xl shrink-0"
      role="group"
      aria-label="Tampilan kartu forum"
    >
      <button
        type="button"
        aria-pressed={density === 'comfortable'}
        aria-label="Mode Nyaman"
        title="Mode Nyaman"
        onClick={() => handleChangeDensity('comfortable')}
        className={`w-8 h-8 rounded-lg flex items-center justify-center border transition-colors duration-150 cursor-pointer ${
          density === 'comfortable'
            ? 'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)] glow-density-active'
            : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
        }`}
      >
        <LayoutList className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        aria-pressed={density === 'compact'}
        aria-label="Mode Ringkas"
        title="Mode Ringkas"
        onClick={() => handleChangeDensity('compact')}
        className={`w-8 h-8 rounded-lg flex items-center justify-center border transition-colors duration-150 cursor-pointer ${
          density === 'compact'
            ? 'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)] glow-density-active'
            : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
        }`}
      >
        <List className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  // GERBANG WAJIB LOGIN UNTUK MODE TAMU
  if (isGuest) {
    return (
      <div className="max-w-lg mx-auto my-8 sm:my-12 animate-fade-in">
        <div className="surface-widget rounded-3xl overflow-hidden text-center">
          <div
            aria-hidden="true"
            className="h-[3px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
          />
          <div className="p-6 sm:p-8 space-y-4">
            <div className="w-14 h-14 clay-icon badge-royal flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)]">
                Forum Terkunci
              </h2>
              <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                Masuk untuk membuka forum.
              </p>
            </div>
            <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => requireLogin?.('forum', 'Masuk untuk mengakses forum.')}
                className="btn-primary tactile-btn min-h-[42px] px-5 py-2.5 text-xs sm:text-sm rounded-full"
              >
                <LogIn className="w-4 h-4" />
                <span>Masuk</span>
              </button>
              {navigateToRoute && (
                <button
                  type="button"
                  onClick={() => navigateToRoute('beranda')}
                  className="btn-ghost min-h-[42px] px-4 py-2.5 text-xs sm:text-sm rounded-full"
                >
                  <span>Beranda</span>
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
        {/* KOLOM KIRI (~22% / 3 cols, Sticky Desktop & Ringkas agar Filter langsung terjangkau) */}
        <aside className="hidden lg:block lg:col-span-3 lg:sticky lg:top-20 space-y-3">
          <nav
            aria-label="Mode feed forum"
            className="surface-widget rounded-2xl p-2.5 space-y-0.5"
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
                  className={`w-full pl-2.5 pr-2 py-1.5 rounded-xl flex items-center gap-2.5 text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer ${
                    active
                      ? 'forum-nav-active bg-[var(--accent-royal-soft)] text-[var(--accent-royal)] border border-[var(--accent-royal-border)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-sub)] hover:text-[var(--text-primary)] border border-transparent'
                  }`}
                >
                  <span
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${item.iconCls}`}
                  >
                    <ItemIcon className="w-3.5 h-3.5" />
                  </span>
                  <span
                    className={`flex-1 min-w-0 text-xs font-extrabold truncate leading-tight ${
                      active ? 'text-[var(--accent-royal)]' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {item.label}
                  </span>
                  {item.badge !== null && (
                    <span className="badge-royal text-[10px] font-extrabold px-1.5 py-0.2 rounded-full tabular-nums shrink-0">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <section className="surface-widget rounded-2xl p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-1.5">
              <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                Kategori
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

            <div className="space-y-0.5">
              {kategoriNavItems.map((kat) => {
                const active = filterKategori === kat;
                const visual = getKategoriVisualMeta(kat);
                const KatIcon = visual.Icon;
                const count = categoryCounts[kat] || 0;
                const isEmptyCategory = count === 0 && !active;

                return (
                  <button
                    key={kat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilterKategori(active ? 'Semua' : kat)}
                    className={`group w-full pl-2.5 pr-2 py-1.5 rounded-xl flex items-center gap-2.5 text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer ${
                      active
                        ? 'forum-nav-active bg-[var(--accent-royal-soft)] border border-[var(--accent-royal-border)]'
                        : isEmptyCategory
                        ? 'opacity-55 hover:opacity-100 hover:bg-[var(--surface-sub)] border border-transparent'
                        : 'hover:bg-[var(--surface-sub)] border border-transparent'
                    }`}
                  >
                    <span
                      className={`clay-icon w-7 h-7 border flex items-center justify-center shrink-0 group-hover:scale-105 ${visual.iconBgCls}`}
                    >
                      <KatIcon className="w-3.5 h-3.5" />
                    </span>
                    <span
                      className={`flex-1 min-w-0 text-xs font-extrabold truncate leading-tight ${
                        active ? 'text-[var(--accent-royal)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {getKategoriLabel(kat)}
                    </span>
                    {count > 0 && (
                      <span className="text-[10.5px] font-bold text-[var(--text-muted)] tabular-nums shrink-0">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="surface-widget rounded-2xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                  Filter
                </h3>
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetAllFilters}
                  className="text-[10.5px] font-bold text-[var(--status-danger-text)] hover:underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              <select
                value={filterSemester}
                aria-label="Filter semester"
                onChange={(e) => {
                  setFilterSemester(e.target.value);
                  setFilterMatkul('Semua');
                }}
                className="w-full px-3 py-1.5 bg-[var(--surface-sub)] border border-[var(--border-widget)] rounded-xl text-xs font-bold text-[var(--text-primary)] cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
                className="w-full px-3 py-1.5 bg-[var(--surface-sub)] border border-[var(--border-widget)] rounded-xl text-xs font-semibold text-[var(--text-secondary)] cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
              >
                <option value="Semua">Semua Matkul</option>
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

        {/* KOLOM TENGAH (~52% / 6 cols — Area Feed Utama) */}
        <main className="lg:col-span-6 min-w-0 space-y-3.5">
          {/* NAVIGASI MOBILE (< lg) */}
          <section className="lg:hidden surface-widget rounded-2xl overflow-hidden">
            <div
              aria-hidden="true"
              className="h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
            />
            <div className="p-3 space-y-2.5">
              <div className="segmented-control grid grid-cols-4 w-full" role="tablist">
                {[
                  { id: 'terbaru', label: 'Terbaru', Icon: Clock },
                  { id: 'populer', label: 'Populer', Icon: Flame },
                  {
                    id: 'untuk_saya',
                    label: mentionedMeCount > 0 ? `Tag (${mentionedMeCount})` : 'Tag',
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
                      onClick={() => {
                        triggerHaptic(8);
                        handleSelectFeedMode(tab.id);
                      }}
                      className={`min-h-[38px] px-1.5 py-1.5 rounded-lg text-[11px] font-extrabold inline-flex items-center justify-center gap-1 transition-colors duration-150 cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      <TabIcon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="scroll-fade-x flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                {KATEGORI_FORUM.map((kat) => {
                  const isActive = filterKategori === kat;
                  const isEmpty =
                    kat !== 'Semua' && (categoryCounts[kat] || 0) === 0 && !isActive;
                  return (
                    <button
                      key={kat}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => {
                        triggerHaptic(8);
                        setFilterKategori(kat);
                      }}
                      className={`min-h-[38px] px-3 py-1.5 rounded-full text-[11px] font-bold transition-colors duration-150 active:scale-95 cursor-pointer shrink-0 ${
                        isActive
                          ? 'bg-[var(--accent-royal)] text-white border border-[var(--accent-royal)] glow-density-active'
                          : isEmpty
                          ? 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)] opacity-55 hover:opacity-100'
                          : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)]'
                      }`}
                    >
                      {getKategoriShortLabel(kat)}
                    </button>
                  );
                })}
              </div>

              <div className="pt-2 border-t border-[var(--border-widget)] flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-[var(--text-muted)] tabular-nums truncate">
                  {filteredThreads.length} diskusi
                </span>

                <div className="flex items-center gap-1.5 shrink-0">
                  {densityToggleControl}

                  <button
                    type="button"
                    aria-expanded={mobileFilterOpen}
                    onClick={() => setMobileFilterOpen(true)}
                    className={`min-h-[38px] px-2.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 active:scale-95 cursor-pointer ${
                      mobileAcademicFilterCount > 0
                        ? 'badge-royal glow-density-active'
                        : 'bg-[var(--surface-sub)] border-[var(--border-widget)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <Filter className="w-3.5 h-3.5" />
                    <span>Filter</span>
                    {mobileAcademicFilterCount > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-[var(--accent-royal)] text-white text-[9.5px] font-black tabular-nums">
                        {mobileAcademicFilterCount}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={openExpandableSearch}
                    aria-label="Cari diskusi"
                    className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                  >
                    <Search className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => fetchForumData(true)}
                    disabled={refreshing || !isOnline}
                    aria-label="Segarkan forum"
                    className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${
                        refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* HEADER STRIP TIPIS DESKTOP (z-20 — Pemicu Cari + Sort + Density Toggle) */}
          <div className="forum-header-strip hidden lg:flex items-center justify-between gap-2 px-3.5 py-2 rounded-2xl relative z-20">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] tracking-tight">
                Forum
              </h2>
              <span className="text-[11px] font-bold text-[var(--text-muted)] tabular-nums">
                · {filteredThreads.length} diskusi
              </span>
            </div>

            <div className="flex items-center gap-2">
              {searchExpanded || searchQuery ? (
                <div className="relative w-52 animate-fade-in">
                  <Search className="w-3.5 h-3.5 text-[var(--accent-cyan)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    inputMode="search"
                    enterKeyHint="search"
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
                    className="w-full pl-8 pr-8 py-1.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--accent-royal-border)] rounded-full text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
                    className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={openExpandableSearch}
                  aria-label="Cari diskusi"
                  title="Cari diskusi"
                  className="w-8 h-8 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              )}

              <div className="inline-flex items-center gap-1 h-8 bg-[var(--surface-sub)] border border-[var(--border-widget)] rounded-xl px-2.5">
                <ArrowDownUp className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  aria-label="Urutkan diskusi"
                  className="text-[11px] font-bold text-[var(--text-primary)] bg-transparent focus:outline-none cursor-pointer"
                >
                  <option value="terbaru">Terbaru</option>
                  <option value="populer">Populer</option>
                  <option value="ramai">Terbanyak Dibahas</option>
                </select>
              </div>

              {densityToggleControl}

              <button
                type="button"
                onClick={() => fetchForumData(true)}
                disabled={refreshing || !isOnline}
                aria-label="Segarkan forum"
                title="Segarkan forum"
                className="w-8 h-8 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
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
              <Search className="w-4 h-4 text-[var(--accent-cyan)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="search"
                inputMode="search"
                enterKeyHint="search"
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
                className="w-full min-h-[44px] pl-10 pr-11 py-2.5 bg-[var(--surface-widget)] border border-[var(--accent-royal-border)] rounded-2xl text-base text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setDebouncedSearch('');
                  setSearchExpanded(false);
                }}
                aria-label="Tutup pencarian"
                className="w-9 h-9 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* FILTER KOLEKSI BOOKMARK (Hanya tampil saat tab Tersimpan aktif) */}
          {onlyBookmarked && (
            <div className="surface-widget rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center gap-2 animate-fade-in">
              <span className="text-[11px] font-extrabold text-[var(--text-muted)] inline-flex items-center gap-1 shrink-0">
                <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                <span>Koleksi:</span>
              </span>
              <div className="flex flex-wrap gap-1.5">
                {BOOKMARK_COLLECTIONS.map((col) => {
                  const active = activeBookmarkCollection === col;
                  return (
                    <button
                      key={col}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setActiveBookmarkCollection(col)}
                      className={`min-h-[32px] px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors duration-150 cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-royal)] text-white'
                          : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {col}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* INLINE COMPOSER BAR (Collapsible Sticky di Mobile < md tanpa lompatan scroll-anchor) */}
          <section
            className={`surface-widget rounded-2xl overflow-hidden forum-composer-sticky ${
              composerCollapsed && !composerExpanded ? 'forum-composer-collapsed' : ''
            }`}
          >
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
                className="w-full px-3.5 sm:px-4 py-3 flex items-center gap-3 text-left hover:bg-[var(--surface-sub)] transition-colors duration-150 cursor-pointer"
              >
                <SafeAvatar
                  src={myProfile.avatarUrl}
                  alt={myProfile.displayName}
                  className="w-9 h-9 rounded-full object-cover border border-[var(--border-solid)] shrink-0 bg-[var(--surface-1)]"
                  fallback={
                    <span className="w-9 h-9 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-xs font-extrabold inline-flex items-center justify-center shrink-0">
                      {getInitials(myProfile.displayName)}
                    </span>
                  }
                />
                <div className="flex-1 min-w-0 px-3.5 py-2 rounded-full bg-[var(--surface-sub)] border border-[var(--border-widget)] text-xs sm:text-[13px] text-[var(--text-muted)] font-medium truncate">
                  {hasDraft
                    ? `Lanjutkan draft: ${newJudul.trim() || 'Diskusi baru...'}`
                    : 'Mulai diskusi...'}
                </div>
                <span className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs rounded-full shrink-0">
                  {hasDraft ? 'Lanjut' : 'Buat Post'}
                </span>
              </div>
            ) : (
              <form
                onSubmit={handleCreateThread}
                className="p-4 sm:p-5 space-y-3.5 animate-fade-in"
              >
                {!isOnline && (
                  <div className="badge-warning px-3 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1.5">
                    <WifiOff className="w-3.5 h-3.5 shrink-0" />
                    <span>Offline. Draf diskusi tetap tersimpan lokal.</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-widget)]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isAnonymousPost ? (
                      <span className="w-8 h-8 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0">
                        <EyeOff className="w-4 h-4" />
                      </span>
                    ) : (
                      <SafeAvatar
                        src={myProfile.avatarUrl}
                        alt={myProfile.displayName}
                        className="w-8 h-8 rounded-full object-cover border border-[var(--border-solid)] shrink-0 bg-[var(--surface-1)]"
                        fallback={
                          <span className="w-8 h-8 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-[11px] font-extrabold inline-flex items-center justify-center shrink-0">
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
                        className="badge-warning min-h-[36px] px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer"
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
                      className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isAnonymousPost}
                    onClick={() => {
                      triggerHaptic(8);
                      setIsAnonymousPost((prev) => !prev);
                    }}
                    className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-extrabold border inline-flex items-center gap-1.5 transition-colors duration-150 active:scale-95 cursor-pointer ${
                      isAnonymousPost
                        ? 'bg-[#0C2538] text-[#38BDF8] border-[#154C73] toggle-squash-active'
                        : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border-[var(--border-widget)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>Anonim</span>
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
                    onClick={() => {
                      triggerHaptic(8);
                      setIsMentionOnlyPost((prev) => !prev);
                    }}
                    className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-extrabold border inline-flex items-center gap-1.5 transition-colors duration-150 active:scale-95 cursor-pointer ${
                      isMentionOnlyPost
                        ? 'bg-[#4F46E5] text-white border-[#4F46E5] dark:bg-[#1B1F44] dark:text-[#A5B4FC] dark:border-[#4338CA] toggle-squash-active'
                        : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border-[var(--border-widget)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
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
                          Khusus untuk: <b>{resolvedMentionLabels.join(', ')}</b>
                        </span>
                      ) : (
                        <span className="font-bold">
                          Wajib tag minimal 1 mahasiswa (@nama atau @nim).
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleInsertSnippet('@', '', '')}
                      className="btn-ghost min-h-[32px] px-2.5 py-1 text-[11px] font-extrabold shrink-0"
                    >
                      + Tag
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={newKategori}
                    onChange={(e) => setNewKategori(e.target.value)}
                    aria-label="Kategori diskusi"
                    className="min-h-[38px] px-2.5 py-1.5 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
                    className="min-h-[38px] px-2.5 py-1.5 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
                    className="min-h-[38px] px-2.5 py-1.5 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs font-medium text-[var(--text-primary)] max-w-[180px] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                  >
                    <option value="Umum">Umum</option>
                    {matkulFormOptions.map((m) => (
                      <option key={m.id} value={m.nama}>
                        {m.nama}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-1 ml-auto flex-wrap">
                    {QUICK_POST_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => handleApplyTemplate(tpl)}
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[10.5px]"
                      >
                        + {tpl.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="relative">
                  <input
                    ref={newJudulRef}
                    type="text"
                    maxLength={MAX_JUDUL_LENGTH}
                    value={newJudul}
                    aria-label="Judul diskusi"
                    onChange={(e) => setNewJudul(e.target.value)}
                    placeholder="Judul diskusi..."
                    className="w-full px-3.5 py-2.5 pr-16 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                    {newJudul.length}/{MAX_JUDUL_LENGTH}
                  </span>
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleInsertSnippet('**', '**', 'teks')}
                        aria-label="Teks tebal"
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[11px]"
                      >
                        <Bold className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertSnippet('`', '`', 'kode')}
                        aria-label="Teks kode"
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[11px]"
                      >
                        <Code className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertSnippet('\n> ', '', 'kutipan')}
                        aria-label="Kutipan"
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[11px]"
                      >
                        <Quote className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertSnippet('@', '', '')}
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[11px]"
                      >
                        @Mention
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="segmented-control p-0.5 rounded-lg grid grid-cols-2 relative">
                        <span
                          aria-hidden="true"
                          className={`absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-[var(--accent-royal)] transition-transform duration-150 pointer-events-none ${
                            composerTab === 'preview' ? 'translate-x-full' : 'translate-x-0'
                          }`}
                        />
                        <button
                          type="button"
                          aria-pressed={composerTab === 'write'}
                          onClick={() => setComposerTab('write')}
                          className={`relative z-10 px-2.5 py-1 rounded-md text-[10.5px] font-extrabold transition-colors duration-150 cursor-pointer ${
                            composerTab === 'write'
                              ? 'text-white'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          Tulis
                        </button>
                        <button
                          type="button"
                          aria-pressed={composerTab === 'preview'}
                          onClick={() => setComposerTab('preview')}
                          className={`relative z-10 px-2.5 py-1 rounded-md text-[10.5px] font-extrabold inline-flex items-center justify-center gap-1 transition-colors duration-150 cursor-pointer ${
                            composerTab === 'preview'
                              ? 'text-white'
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
                    <div className="w-full min-h-[88px] p-3.5 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-line animate-fade-in">
                      {newKonten.trim() ? (
                        <InlineFormattedSnippet
                          text={newKonten}
                          mentionDirectory={mentionDirectory}
                        />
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
                        placeholder="Tulis detail diskusi... (@mention)"
                        className={`w-full p-3.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-150 ${
                          isAnonymousPost
                            ? 'border-[#6366F1] ring-1 ring-[#6366F1]/35 focus:ring-[#6366F1]/45 focus:border-[#6366F1]'
                            : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)]'
                        }`}
                      />

                      {mentionState && filteredMentions.length > 0 && (
                        <div className="surface-overlay mt-1.5 rounded-xl overflow-hidden z-[40] animate-scale-fade">
                          <div className="px-3 py-1.5 bg-[var(--surface-sub)] border-b border-[var(--border-widget)] text-[10px] font-bold text-[var(--text-muted)]">
                            Pilih Anggota
                          </div>
                          <div
                            role="listbox"
                            aria-label="Daftar saran mention"
                            className="max-h-44 overflow-y-auto divide-y divide-[var(--border-widget)]"
                          >
                            {filteredMentions.map((cand, idx) => {
                              const active = idx === mentionActiveIdx;
                              const candLabel = cand.shortLabel || cand.nama || cand.label;
                              return (
                                <button
                                  key={cand.handle}
                                  type="button"
                                  role="option"
                                  aria-selected={active}
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    handleSelectMention(cand);
                                  }}
                                  className={`w-full min-h-[40px] px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors duration-150 cursor-pointer ${
                                    active
                                      ? 'bg-[var(--accent-royal-soft)]'
                                      : 'hover:bg-[var(--surface-sub)]'
                                  }`}
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <SafeAvatar
                                      src={cand.avatarUrl}
                                      alt={candLabel}
                                      className="w-6 h-6 rounded-full object-cover border border-[var(--border-solid)] shrink-0 bg-[var(--surface-1)]"
                                      fallback={
                                        <span className="w-6 h-6 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-[10px] font-extrabold inline-flex items-center justify-center shrink-0">
                                          {getInitials(candLabel)}
                                        </span>
                                      }
                                    />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                                          {candLabel}
                                        </p>
                                        {cand.role && cand.role !== 'Anggota' && (
                                          <span
                                            className={`text-[9px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0 ${
                                              cand.isMod ? 'badge-danger' : 'badge-indigo'
                                            }`}
                                          >
                                            {cand.role}
                                          </span>
                                        )}
                                      </div>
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
                <div className="surface-sub p-3 rounded-xl space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5 tabular-nums">
                      <Paperclip className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>
                        Lampiran ({newLinks.length}/{MAX_ATTACHMENTS})
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowUploadHelper((prev) => !prev)}
                      className="btn-ghost min-h-[34px] text-[11px] px-2.5 py-1"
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
                          className={`px-2 py-1 rounded-lg border text-[10.5px] font-bold inline-flex items-center gap-1 transition-colors ${plat.badgeCls}`}
                        >
                          <span>{plat.name}</span>
                          <ExternalLink className="w-2.5 h-2.5" />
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
                            inputMode="url"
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
                            placeholder="Tempel link HTTPS (YouTube, Instagram, Giphy, Drive)..."
                            className={`w-full pl-8 pr-24 py-2 bg-[var(--surface-1)] border rounded-xl text-base sm:text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-150 ${
                              !linkInputValidation.empty && !linkInputValidation.valid
                                ? 'border-[var(--status-danger-text)] focus:ring-[var(--status-danger-border)]'
                                : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)]'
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
                          className="btn-ghost min-h-[40px] px-3 py-2 text-xs shrink-0 disabled:opacity-45"
                        >
                          {editingLinkIdx !== null ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                              <span>Simpan</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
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
                            className="btn-ghost w-10 h-10 p-0 shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {!linkInputValidation.empty && !linkInputValidation.valid && (
                        <p className="text-[11px] font-semibold text-[var(--status-danger-text)] inline-flex items-center gap-1">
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
                                  : 'bg-[var(--surface-1)] border-[var(--border-solid)]'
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
                                  className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--status-warning-text)] hover:bg-[var(--status-warning-bg)] transition-colors duration-150 cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveLink(idx)}
                                  aria-label="Hapus lampiran"
                                  className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] transition-colors duration-150 cursor-pointer"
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

                {/* Tombol Posting Utama */}
                <div className="flex items-center justify-end pt-0.5">
                  <button
                    type="submit"
                    disabled={
                      !isOnline ||
                      submitting ||
                      !newJudul.trim() ||
                      !newKonten.trim() ||
                      (isMentionOnlyPost && resolvedMentionEmails.length === 0)
                    }
                    className="btn-primary tactile-btn min-h-[42px] px-5 py-2 text-xs rounded-full"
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

          {/* DERETAN PILL FILTER AKTIF & PULIHKAN TERSEMBUNYI */}
          {(activeFilterPills.length > 0 || activeHiddenCount > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 px-0.5 animate-fade-in">
              {activeFilterPills.map((pill) => (
                <span
                  key={pill.id}
                  className="badge-royal glow-density-active inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 rounded-full text-[11px] font-bold"
                >
                  <span className="truncate max-w-[160px]">{pill.label}</span>
                  <button
                    type="button"
                    onClick={pill.onClear}
                    aria-label={`Hapus filter ${pill.label}`}
                    className="w-6 h-6 rounded-full hover:bg-[var(--surface-1)] flex items-center justify-center cursor-pointer transition-colors duration-150"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}

              {activeHiddenCount > 0 && (
                <button
                  type="button"
                  onClick={handleRestoreHiddenThreads}
                  className="btn-ghost min-h-[30px] px-2.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums"
                >
                  <EyeOff className="w-3 h-3 text-[var(--text-muted)]" />
                  <span>{activeHiddenCount} disembunyikan · Pulihkan</span>
                </button>
              )}

              {activeFilterPills.length >= 2 && (
                <button
                  type="button"
                  onClick={handleResetAllFilters}
                  className="min-h-[32px] text-[11px] font-extrabold text-[var(--status-danger-text)] hover:underline px-2 py-0.5 cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          )}

          <span className="sr-only" aria-live="polite">
            {filteredThreads.length} diskusi ditampilkan
          </span>

          {/* DAFTAR KARTU THREAD (Nyaman vs Ringkas + Skeleton Handoff Nol-CLS) */}
          {loading ? (
            <ForumStreamSkeleton density={density} />
          ) : filteredThreads.length === 0 ? (
            <div className="surface-widget rounded-2xl py-6 px-4 text-center border-dashed space-y-2.5 animate-fade-in">
              <div className="inline-flex items-center justify-center gap-2 text-xs font-semibold text-[var(--text-muted)]">
                <MessageSquare className="w-4 h-4 shrink-0" />
                <span>
                  {hasActiveFilters ? 'Belum ada diskusi cocok.' : 'Belum ada diskusi.'}
                </span>
              </div>
              {hasActiveFilters && (
                <div>
                  <button
                    type="button"
                    onClick={handleResetAllFilters}
                    className="btn-primary tactile-btn min-h-[40px] px-4 py-1.5 text-xs rounded-full"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Filter</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className={`skeleton-handoff ${density === 'compact' ? 'space-y-2' : 'space-y-3'}`}>
              {displayedThreads.map((thread) => {
                const tidStr = String(thread.id);
                const upvoteList = Array.isArray(thread.upvotes) ? thread.upvotes : [];
                const isUpvoted =
                  !isGuest && upvoteList.some((em) => normalizeEmail(em) === normalizedUserEmail);
                const isBookmarked = bookmarkedIds.includes(tidStr);
                const isFollowed = followedIds.includes(tidStr);
                const isEdited =
                  editedThreadIdSet.has(tidStr) ||
                  isRecordEdited(thread.created_at, thread.updated_at);
                const threadComments = commentsByThreadId.get(tidStr) || [];
                const recentActivity = recentActivityByThreadId.get(tidStr);
                const hasSolution = Boolean(
                  thread.solution_comment_id ||
                    solutionsMap[tidStr] ||
                    topCommentIdByThread[tidStr]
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
                const isOwner =
                  !isGuest &&
                  Boolean(normalizedUserEmail) &&
                  normalizeEmail(thread.author_email) === normalizedUserEmail;

                return (
                  <ThreadHorizontalCard
                    key={thread.id}
                    thread={thread}
                    density={density}
                    authorInfo={authorInfo}
                    isOnline={isOnline}
                    isUpvoted={isUpvoted}
                    upvoteCount={upvoteList.length}
                    replyCount={threadComments.length}
                    recentResponders={recentActivity?.responders || EMPTY_ARRAY}
                    latestReplyAt={recentActivity?.latestReplyAt || null}
                    isBookmarked={isBookmarked}
                    isFollowed={isFollowed}
                    bookmarkCollection={bookmarkCollections[tidStr] || 'Umum'}
                    isEdited={isEdited}
                    hasSolution={hasSolution}
                    isNewSinceVisit={isNewSinceVisit}
                    isAdmin={isAdmin}
                    isOwner={isOwner}
                    mentionDirectory={mentionDirectory}
                    onOpen={handleOpenThreadModal}
                    onToggleUpvote={handleToggleUpvote}
                    onToggleBookmark={handleToggleBookmark}
                    onToggleFollow={handleToggleFollow}
                    onSetBookmarkCollection={handleSetBookmarkCollection}
                    onShare={handleShareThreadInfo}
                    onOpenInNewTab={handleOpenThreadInNewTab}
                    onHide={handleHideThread}
                    onReport={handleReportThread}
                    onDelete={handleRequestDeleteThread}
                    onOpenProfile={handleOpenProfile}
                  />
                );
              })}

              {hasMoreThreads && (
                <div className="flex flex-col items-center gap-2 pt-2">
                  <span className="text-[11px] font-semibold text-[var(--canvas-muted)] tabular-nums">
                    {displayedThreads.length} / {filteredThreads.length} diskusi
                  </span>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((prev) => prev + THREAD_PAGE_STEP)}
                    className="btn-ghost min-h-[42px] px-4 py-2 text-xs rounded-full"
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

          {/* WIDGET TUMPUKAN BAWAH MOBILE (< lg) */}
          <div className="lg:hidden space-y-4 pt-2">
            {communityPollingEnabled && (
              <Suspense fallback={null}>
                <PollingWidget
                  userId={userId}
                  userEmail={userEmail}
                  isAdmin={isAdmin}
                  showAlert={showAlert}
                  setActiveTab={navigateToRoute}
                />
              </Suspense>
            )}

            <AgendaKelasCard
              activeTugasList={activeTugasList}
              urgentTugasCount={urgentTugasCount}
              onOpenTugas={handleOpenTugasPage}
            />

            {showSidebarHotWidget && (
              <ForumHotWidget
                variant="sidebar"
                limit={4}
                isGuest={isGuest}
                externalThreads={visibleThreads}
                externalComments={comments}
                externalMahasiswaMap={mahasiswaMap}
                onOpenThread={handleOpenThreadById}
                onViewAll={handleViewAllHot}
                viewAllLabel="Semua"
              />
            )}

            <ForumLeaderboardBar
              userEmail={userEmail}
              isAdmin={isAdmin}
              scoreMap={scoreMap}
              ranking={ranking}
              selectedAuthor={authorFilter}
              onSelectAuthor={setAuthorFilter}
              onOpenProfile={handleOpenProfile}
              variant="sidebar"
              maxItems={5}
            />
          </div>
        </main>

        {/* KOLOM KANAN (~26% / 3 cols, Sticky Desktop) */}
        <aside className="hidden lg:block lg:col-span-3 lg:sticky lg:top-20 space-y-4">
          {communityPollingEnabled && (
            <Suspense fallback={null}>
              <PollingWidget
                userId={userId}
                userEmail={userEmail}
                isAdmin={isAdmin}
                showAlert={showAlert}
                setActiveTab={navigateToRoute}
              />
            </Suspense>
          )}

          <AgendaKelasCard
            activeTugasList={activeTugasList}
            urgentTugasCount={urgentTugasCount}
            onOpenTugas={handleOpenTugasPage}
          />

          {showSidebarHotWidget && (
            <ForumHotWidget
              variant="sidebar"
              limit={4}
              isGuest={isGuest}
              externalThreads={visibleThreads}
              externalComments={comments}
              externalMahasiswaMap={mahasiswaMap}
              onOpenThread={handleOpenThreadById}
              onViewAll={handleViewAllHot}
              viewAllLabel="Semua"
            />
          )}

          <ForumLeaderboardBar
            userEmail={userEmail}
            isAdmin={isAdmin}
            scoreMap={scoreMap}
            ranking={ranking}
            selectedAuthor={authorFilter}
            onSelectAuthor={setAuthorFilter}
            onOpenProfile={handleOpenProfile}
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
            isFollowed={followedIds.includes(String(activeThread.id))}
            isThreadEditedProp={
              editedThreadIdSet.has(String(activeThread.id)) ||
              isRecordEdited(activeThread.created_at, activeThread.updated_at)
            }
            solutionCommentId={
              activeThread.solution_comment_id ?? solutionsMap[String(activeThread.id)] ?? null
            }
            reactionsMap={activeThreadReactions}
            localAgrees={localAgrees}
            votingThreadId={votingThreadId}
            mentionCandidates={mentionDirectory.candidates}
            mentionDirectory={mentionDirectory}
            relatedThreads={relatedThreadsForActive}
            resolveAuthorProfile={resolveAuthorProfile}
            hasPrevThread={activeThreadIndex > 0}
            hasNextThread={activeThreadIndex !== -1 && activeThreadIndex < filteredThreads.length - 1}
            prevThreadTitle={prevThreadTitle}
            nextThreadTitle={nextThreadTitle}
            onPrevThread={() => handleNavigateThread(-1)}
            onNextThread={() => handleNavigateThread(1)}
            onSelectRelatedThread={handleOpenThreadModal}
            onClose={closeThreadModal}
            onToggleUpvote={handleToggleUpvote}
            onToggleBookmark={handleToggleBookmark}
            onToggleFollow={handleToggleFollow}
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
            onOpenProfile={handleOpenProfile}
            requireLogin={requireLogin}
            notifyAlert={notifyAlert}
            triggerAutoToast={triggerAutoToast}
          />
        </Suspense>
      )}

      {/* Kartu Profil Anggota Terpusat */}
      <UserProfileCardModal
        isOpen={Boolean(profileModalTarget)}
        onClose={handleCloseProfile}
        profile={profileModalTarget}
        scoreMap={scoreMap}
        currentUserEmail={normalizedUserEmail}
        isCurrentUserAdmin={isAdmin}
        isGuest={isGuest}
      />

      {mobileFilterSheet}
      {lightboxPopup}
      {mobileCreateFab}
    </div>
  );
}