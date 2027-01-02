import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  createDebouncedFn,
  getWibDateInfo,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  readStorageJson,
  removeStorageKey,
  sanitizePlainText,
  triggerHaptic,
  withTransientRetry,
  writeSecureStorageJson,
  writeStorageJson,
} from '../utils/portalUtils';
import SafeAvatar from './SafeAvatar';
import {
  AtSign,
  Bell,
  BellOff,
  BellRing,
  BookOpen,
  Calendar,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock,
  Dices,
  Eraser,
  Flame,
  History,
  Layers,
  Loader2,
  LogIn,
  MessageSquare,
  Moon,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';

const NOTIF_CACHE_PREFIX = 'sifp013_portal_notif_v4_';
const LEGACY_NOTIF_CACHE_PREFIX = 'sifp013_portal_notif_v3_';
const HIDDEN_NOTIF_PREFIX = 'sifp013_hidden_notif_v2_';
const LEGACY_HIDDEN_NOTIF_PREFIX = 'sifp013_hidden_notif_v1_';
const NOTIF_PREFS_PREFIX = 'sifp013_notif_prefs_v1_';
const DESKTOP_PUSH_PREF_KEY = 'sifp013_desktop_notif_enabled_v1';
const PENDING_QUICK_MODAL_KEY = 'sifp013_pending_quick_modal';
const MAX_CACHED_NOTIFS = 45;
const HISTORY_PAGE_SIZE = 25;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const STRICT_MODE_JOIN_DELAY_MS = 60;
const EMPTY_TASKS = [];
const EMPTY_MAP = {};

const DEFAULT_NOTIF_PREFS = Object.freeze({
  dndMode: 'off', // 'off' | 'night' (22:00-06:00 WIB) | 'on'
  deliveryMode: 'instant', // 'instant' | 'digest'
  priorityOnly: false,
});

const HIGH_PRIORITY_TYPES = new Set(['mention', 'solution', 'deadline', 'report']);

const NOTIF_SELECT_COLUMNS =
  'id, category, type, recipient_email, sender_email, sender_name, title, message, target_tab, target_id, is_read, read_by, created_at';

const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

const ALLOWED_NAV_TABS = new Set([
  'beranda',
  'forum',
  'jadwal',
  'kegiatan',
  'tugas',
  'matkul',
  'anggota',
  'randomizer',
  'profil',
  'admin-panel',
  'login',
  'register',
]);

const CATEGORY_TABS = [
  { id: 'all', label: 'Semua' },
  { id: 'forum', label: 'Forum' },
  { id: 'tugas', label: 'Tugas' },
  { id: 'jadwal', label: 'Jadwal' },
  { id: 'pengumuman', label: 'Pengumuman' },
  { id: 'kegiatan', label: 'Kegiatan' },
];

const POPUP_TAB_TO_MODAL = {
  tugas: 'tugas',
  jadwal: 'jadwal',
  kegiatan: 'event',
  makrab: 'event',
  event: 'event',
  seminar: 'event',
  kelompok: 'kelompok',
  randomizer: 'kelompok',
};

const ADMIN_MODAL_TO_TAB = {
  tugas: 'tugas',
  jadwal: 'jadwal',
  event: 'kegiatan',
  kelompok: 'randomizer',
};

const GENERIC_BOILERPLATE_PATTERNS = [
  /^tugas baru mata kuliah .+ udah ditambahkan\. cek deadline-nya ya!?$/i,
  /^cek rincian tugas dan tenggat pengumpulan terbaru\.?$/i,
  /^cek detail perubahan jadwal terbaru di jadwal perkuliahan\.?$/i,
];

function isValidEmailAddress(email) {
  return typeof email === 'string' && email.length <= 160 && SAFE_EMAIL_RE.test(email);
}

function normalizeNotifPrefs(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    dndMode: ['off', 'night', 'on'].includes(src.dndMode) ? src.dndMode : 'off',
    deliveryMode: src.deliveryMode === 'digest' ? 'digest' : 'instant',
    priorityOnly: Boolean(src.priorityOnly),
  };
}

function readScopedNotifPrefs(cleanEmail) {
  if (!cleanEmail) return DEFAULT_NOTIF_PREFS;
  return normalizeNotifPrefs(readStorageJson(`${NOTIF_PREFS_PREFIX}${cleanEmail}`, DEFAULT_NOTIF_PREFS));
}

function evaluateDndActive(dndMode, nowMs) {
  if (dndMode === 'on') return true;
  if (dndMode === 'night') {
    const { hour } = getWibDateInfo(nowMs);
    return hour >= 22 || hour < 6;
  }
  return false;
}

function isHighPriorityNotif(notif) {
  if (!notif) return false;
  const cat = String(notif.category || '').toLowerCase();
  const type = String(notif.type || '').toLowerCase();
  return cat === 'pengumuman' || HIGH_PRIORITY_TYPES.has(type);
}

function sanitizeNotificationRecord(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || !row.id) return null;
  return {
    id: row.id,
    category: sanitizePlainText(row.category || 'forum', { maxLen: 32 }).toLowerCase(),
    type: sanitizePlainText(row.type || 'info', { maxLen: 32 }).toLowerCase(),
    recipient_email: normalizeEmail(row.recipient_email),
    sender_email: normalizeEmail(row.sender_email),
    sender_name: sanitizePlainText(row.sender_name || '', { maxLen: 60 }),
    title: sanitizePlainText(row.title || 'Notifikasi', { maxLen: 140 }),
    message: row.message ? sanitizePlainText(row.message, { maxLen: 220 }) : '',
    target_tab: sanitizePlainText(row.target_tab || '', { maxLen: 32 }).toLowerCase(),
    target_id:
      row.target_id !== null && row.target_id !== undefined
        ? sanitizePlainText(String(row.target_id), { maxLen: 80 })
        : null,
    is_read: Boolean(row.is_read),
    read_by: Array.isArray(row.read_by)
      ? row.read_by.map((e) => normalizeEmail(e)).filter(Boolean)
      : [],
    created_at: row.created_at || null,
  };
}

function sanitizeActiveTaskItem(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const rawId = sanitizePlainText(String(row.rawId ?? row.id ?? ''), { maxLen: 80 });
  if (!rawId) return null;

  return {
    id: sanitizePlainText(String(row.id ?? rawId), { maxLen: 96 }) || rawId,
    rawId,
    judul: sanitizePlainText(row.judul || 'Tugas Kelas', { maxLen: 140 }) || 'Tugas Kelas',
    matkul: sanitizePlainText(row.matkul || row.mata_kuliah || 'Umum', { maxLen: 90 }) || 'Umum',
    kategori: sanitizePlainText(row.kategori || 'Mentari', { maxLen: 40 }) || 'Mentari',
    deadline: row.deadline || null,
  };
}

function getActiveTaskDeadlineMeta(deadlineStr, nowMs) {
  if (!deadlineStr) {
    return { expired: false, isUrgent: false, label: 'Terjadwal', shortTime: '' };
  }
  const target = new Date(deadlineStr);
  const targetMs = target.getTime();
  if (Number.isNaN(targetMs)) {
    return { expired: false, isUrgent: false, label: 'Terjadwal', shortTime: '' };
  }

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return { expired: true, isUrgent: false, label: 'Lewat', shortTime: '' };
  }

  const shortTime = target.toLocaleString('id-ID', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  if (diffMs < HOUR_MS) {
    const mins = Math.max(1, Math.ceil(diffMs / 60000));
    return { expired: false, isUrgent: true, label: `Mendesak • ${mins}m`, shortTime };
  }

  if (diffMs < DAY_MS) {
    const hours = Math.max(1, Math.floor(diffMs / HOUR_MS));
    return { expired: false, isUrgent: true, label: `Mendesak • ${hours}j`, shortTime };
  }

  const days = Math.ceil(diffMs / DAY_MS);
  return {
    expired: false,
    isUrgent: false,
    label: days === 1 ? 'Besok' : `H-${days}`,
    shortTime,
  };
}

function readScopedNotifications(cleanEmail, cacheKey, legacyCacheKey) {
  if (!cleanEmail) return [];
  const cached = readSecureStorageJson(cacheKey, null);
  if (Array.isArray(cached)) {
    return cached.map(sanitizeNotificationRecord).filter(Boolean);
  }
  const legacy = readSecureStorageJson(legacyCacheKey, null);
  if (legacyCacheKey) removeStorageKey(legacyCacheKey);
  return Array.isArray(legacy) ? legacy.map(sanitizeNotificationRecord).filter(Boolean) : [];
}

function readScopedHiddenIds(cleanEmail, hiddenKey, legacyHiddenKey) {
  if (!cleanEmail) return [];
  const saved = readSecureStorageJson(hiddenKey, null);
  if (Array.isArray(saved)) return saved.map(String);
  const legacy = readSecureStorageJson(legacyHiddenKey, null);
  if (legacyHiddenKey) removeStorageKey(legacyHiddenKey);
  return Array.isArray(legacy) ? legacy.map(String) : [];
}

function isNotifReadByUser(notif, cleanEmail) {
  if (!notif) return true;
  if (normalizeEmail(notif.recipient_email) === 'all') {
    return Array.isArray(notif.read_by)
      ? notif.read_by.some((e) => normalizeEmail(e) === cleanEmail)
      : false;
  }
  return Boolean(notif.is_read);
}

function getInitials(name) {
  if (!name) return 'SI';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function formatNotifTime(dateStr, nowMs) {
  if (!dateStr) return '';
  const target = new Date(dateStr);
  if (Number.isNaN(target.getTime())) return '';

  const diffSec = Math.max(1, Math.floor((nowMs - target.getTime()) / 1000));
  if (diffSec < 60) return 'Baru';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}j`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return 'Kemarin';
  if (diffDay < 7) return `${diffDay}h`;

  return target.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
  });
}

function isToday(dateStr, nowMs) {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date(nowMs);
  return (
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear()
  );
}

function parseStructuredNotifContent(notif) {
  const rawMsg = String(notif?.message || '').trim();
  if (!rawMsg) {
    return { deadlineChip: null, snippet: null };
  }

  if (GENERIC_BOILERPLATE_PATTERNS.some((rx) => rx.test(rawMsg))) {
    return { deadlineChip: null, snippet: null };
  }

  const deadlineMatch = rawMsg.match(/^(?:deadline|tenggat)\s*:\s*(.+)$/i);
  if (deadlineMatch) {
    return {
      deadlineChip: deadlineMatch[1].trim(),
      snippet: null,
    };
  }

  return {
    deadlineChip: null,
    snippet: rawMsg,
  };
}

function collapseRedundantNotifications(list) {
  if (!Array.isArray(list) || list.length <= 1) return list;

  const result = [];
  for (let i = 0; i < list.length; i += 1) {
    const current = list[i];
    const currentCat = (current.category || 'forum').toLowerCase();
    const currentTitle = String(current.title || '').trim().toLowerCase();
    const currentTs = new Date(current.created_at || 0).getTime();

    const duplicateIdx = result.findIndex((existing) => {
      const exCat = (existing.category || 'forum').toLowerCase();
      if (exCat !== currentCat) return false;

      const exTs = new Date(existing.created_at || 0).getTime();
      if (Math.abs(exTs - currentTs) > 3 * 60 * 1000) return false;

      const exTitle = String(existing.title || '').trim().toLowerCase();
      if (!currentTitle || !exTitle) return false;

      return (
        exTitle === currentTitle ||
        exTitle.includes(currentTitle) ||
        currentTitle.includes(exTitle)
      );
    });

    if (duplicateIdx === -1) {
      result.push(current);
    } else {
      const existing = result[duplicateIdx];
      const existingHasDeadline = /^(?:deadline|tenggat)\s*:/i.test(
        String(existing.message || '').trim()
      );
      const currentHasDeadline = /^(?:deadline|tenggat)\s*:/i.test(
        String(current.message || '').trim()
      );
      if (!existingHasDeadline && currentHasDeadline) {
        result[duplicateIdx] = current;
      }
    }
  }

  return result;
}

function getNotifBadgeMeta(notif) {
  const cat = (notif.category || 'forum').toLowerCase();
  const type = (notif.type || '').toLowerCase();

  if (cat === 'tugas') {
    const isUpdate = type === 'update';
    return {
      label: isUpdate ? 'Update Tugas' : 'Tugas',
      badgeCls: isUpdate ? 'badge-warning' : 'badge-info',
      iconWrapCls: isUpdate ? 'badge-warning' : 'badge-info',
      icon: <ClipboardList className="w-3 h-3" />,
      fallbackIcon: <ClipboardList className="w-4 h-4" />,
    };
  }
  if (cat === 'jadwal') {
    const isUpdate = type === 'update';
    return {
      label: isUpdate ? 'Ubah Jadwal' : 'Jadwal',
      badgeCls: isUpdate ? 'badge-warning' : 'badge-indigo',
      iconWrapCls: isUpdate ? 'badge-warning' : 'badge-indigo',
      icon: <Calendar className="w-3 h-3" />,
      fallbackIcon: <Calendar className="w-4 h-4" />,
    };
  }
  if (cat === 'kegiatan') {
    return {
      label: type === 'update' ? 'Update Kegiatan' : 'Kegiatan',
      badgeCls: 'badge-success',
      iconWrapCls: 'badge-success',
      icon: <Sparkles className="w-3 h-3" />,
      fallbackIcon: <BookOpen className="w-4 h-4" />,
    };
  }
  if (cat === 'pengumuman') {
    return {
      label: 'Pengumuman',
      badgeCls: 'badge-indigo',
      iconWrapCls: 'badge-indigo',
      icon: <BellRing className="w-3 h-3" />,
      fallbackIcon: <BellRing className="w-4 h-4" />,
    };
  }
  if (cat === 'kelompok' || type === 'kelompok') {
    return {
      label: 'Kelompok',
      badgeCls: 'badge-indigo',
      iconWrapCls: 'badge-indigo',
      icon: <Dices className="w-3 h-3" />,
      fallbackIcon: <Dices className="w-4 h-4" />,
    };
  }

  if (type === 'mention') {
    return {
      label: '@Sebutan',
      badgeCls: 'badge-royal',
      iconWrapCls: 'badge-royal',
      icon: <AtSign className="w-3 h-3" />,
      fallbackIcon: null,
    };
  }
  if (type === 'solution') {
    return {
      label: 'Solusi',
      badgeCls: 'badge-success',
      iconWrapCls: 'badge-success',
      icon: <CheckCircle2 className="w-3 h-3" />,
      fallbackIcon: null,
    };
  }
  return {
    label: 'Balasan',
    badgeCls:
      'bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-widget)]',
    iconWrapCls: 'badge-info',
    icon: <MessageSquare className="w-3 h-3 text-[var(--accent-cyan)]" />,
    fallbackIcon: null,
  };
}

function NotifSkeletonList() {
  return (
    <div className="divide-y divide-[var(--border-widget)]" aria-hidden="true">
      {[1, 2, 3].map((item) => (
        <div key={item} className="px-3.5 py-3 flex items-start gap-3">
          <div className="w-9 h-9 rounded-full skeleton-shimmer shrink-0 mt-0.5" />
          <div className="flex-1 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="h-4 w-20 rounded-full skeleton-shimmer" />
              <div className="h-3 w-12 rounded skeleton-shimmer" />
            </div>
            <div className="h-3.5 w-5/6 rounded skeleton-shimmer" />
            <div className="h-3 w-2/3 rounded skeleton-shimmer" />
          </div>
        </div>
      ))}
    </div>
  );
}

const ActiveTaskRow = memo(function ActiveTaskRow({ task, meta, onSelect }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(task.rawId)}
      className={`w-full text-left px-3.5 py-2.5 flex items-start justify-between gap-2.5 transition-colors duration-150 cursor-pointer ${
        meta.isUrgent
          ? 'bg-[var(--status-danger-bg)] hover:bg-[var(--surface-sub)] border-l-[3px] border-l-[var(--status-danger-text)]'
          : 'bg-transparent hover:bg-[var(--surface-sub)] border-l-[3px] border-l-[var(--accent-royal)]'
      }`}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-[12.5px] font-extrabold text-[var(--text-primary)] line-clamp-1 leading-snug">
          {task.judul}
        </p>
        <p className="text-[11px] text-[var(--text-muted)] line-clamp-1">
          {task.matkul} • {task.kategori}
        </p>
      </div>

      <div className="flex flex-col items-end gap-0.5 shrink-0">
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
            meta.isUrgent ? 'badge-danger glow-badge-urgent-rose' : 'badge-royal'
          }`}
        >
          {meta.isUrgent && (
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-danger-text)] animate-pulse shrink-0" />
          )}
          <span>{meta.label}</span>
        </span>
        {meta.shortTime && (
          <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
            {meta.shortTime}
          </span>
        )}
      </div>
    </button>
  );
});

const NotifItemRow = memo(function NotifItemRow({
  notif,
  isUnread,
  isFocused,
  senderMhs,
  nowMs,
  onSelect,
  onDismiss,
}) {
  const rowRef = useRef(null);
  const displaySender = sanitizePlainText(
    senderMhs?.nickname ||
      senderMhs?.username ||
      notif.sender_name ||
      senderMhs?.nama ||
      `Portal ${PORTAL_IDENTITY.classCode}`,
    { maxLen: 48 }
  );
  const avatarUrl = senderMhs?.avatar_url || null;
  const badgeMeta = useMemo(() => getNotifBadgeMeta(notif), [notif]);
  const { deadlineChip, snippet } = useMemo(
    () => parseStructuredNotifContent(notif),
    [notif]
  );

  useEffect(() => {
    if (isFocused && rowRef.current) {
      rowRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [isFocused]);

  return (
    <div
      ref={rowRef}
      role="option"
      aria-selected={isFocused}
      tabIndex={0}
      onClick={() => onSelect(notif)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(notif);
        }
      }}
      className={`group relative w-full text-left px-3.5 py-3 flex items-start gap-3 transition-colors duration-150 cursor-pointer focus:outline-none ${
        isUnread
          ? 'bg-[var(--accent-royal-soft)] hover:bg-[var(--surface-sub)] border-l-[3px] border-l-[var(--accent-royal)]'
          : 'bg-transparent hover:bg-[var(--surface-sub)] border-l-[3px] border-l-transparent'
      } ${isFocused ? 'ring-2 ring-inset ring-[var(--accent-royal)]' : ''}`}
    >
      {badgeMeta.fallbackIcon && !avatarUrl ? (
        <span
          className={`w-9 h-9 rounded-xl inline-flex items-center justify-center shrink-0 mt-0.5 ${badgeMeta.iconWrapCls}`}
        >
          {badgeMeta.fallbackIcon}
        </span>
      ) : (
        <SafeAvatar
          src={avatarUrl}
          alt={displaySender}
          className="w-9 h-9 rounded-full object-cover border border-[var(--border-widget)] shrink-0 bg-[var(--surface-1)] mt-0.5"
          fallback={
            <span className="w-9 h-9 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-xs font-extrabold inline-flex items-center justify-center shrink-0 mt-0.5">
              {getInitials(displaySender)}
            </span>
          }
        />
      )}

      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full ${badgeMeta.badgeCls}`}
            >
              {badgeMeta.icon}
              <span>{badgeMeta.label}</span>
            </span>
            {isUnread && (
              <span
                title="Belum dibaca"
                className="w-1.5 h-1.5 rounded-full bg-[var(--accent-royal)] shrink-0"
              />
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[10px] font-medium text-[var(--text-muted)] tabular-nums">
              {formatNotifTime(notif.created_at, nowMs)}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDismiss(notif);
              }}
              title="Sembunyikan"
              aria-label="Sembunyikan notifikasi"
              className="opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] transition-colors duration-150 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>

        <p
          className={`text-[13px] leading-snug break-words ${
            isUnread
              ? 'font-extrabold text-[var(--text-primary)]'
              : 'font-semibold text-[var(--text-secondary)]'
          }`}
        >
          {notif.title}
        </p>

        <div className="space-y-1.5">
          {snippet && (
            <p className="text-[11.5px] text-[var(--text-secondary)] leading-relaxed line-clamp-2 bg-[var(--surface-sub)] px-2.5 py-1.5 rounded-lg border-l-2 border-l-[var(--accent-cyan)] border border-[var(--border-widget)]">
              {snippet}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
            {deadlineChip ? (
              <span className="badge-warning inline-flex items-center gap-1 font-bold px-2 py-0.5 rounded-full">
                <Clock className="w-3 h-3 shrink-0" />
                <span>{deadlineChip}</span>
              </span>
            ) : (
              <span />
            )}

            <span className="text-[10.5px] text-[var(--text-muted)] truncate max-w-[180px]">
              {displaySender}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
});

export default function NotificationBell({
  userEmail = null,
  isAdmin = false,
  activeTasks: propActiveTasks = null,
  onOpenThread,
  onNavigateTab,
  onOpenQuickModal,
  onOpenTask,
  onOpenLogin,
}) {
  const rawCleanEmail = normalizeEmail(userEmail);
  const cleanEmail = isValidEmailAddress(rawCleanEmail) ? rawCleanEmail : '';
  const isGuest = !cleanEmail;

  const cacheKey = `${NOTIF_CACHE_PREFIX}${cleanEmail}`;
  const legacyCacheKey = `${LEGACY_NOTIF_CACHE_PREFIX}${cleanEmail}`;
  const hiddenKey = `${HIDDEN_NOTIF_PREFIX}${cleanEmail}`;
  const legacyHiddenKey = `${LEGACY_HIDDEN_NOTIF_PREFIX}${cleanEmail}`;
  const prefsKey = `${NOTIF_PREFS_PREFIX}${cleanEmail}`;

  const portalData = usePortalData();
  const mahasiswaMap = portalData?.mahasiswaMap || EMPTY_MAP;
  const resolvedIsAdmin = Boolean(isAdmin || portalData?.isAdmin);
  const ctxActiveTugasList = portalData?.activeTugasList;
  const rawTasksSource = Array.isArray(propActiveTasks)
    ? propActiveTasks
    : Array.isArray(ctxActiveTugasList)
    ? ctxActiveTugasList
    : EMPTY_TASKS;

  const [open, setOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [bellRinging, setBellRinging] = useState(false);
  const [activeCategory, setActiveCategory] = useState(() => (isGuest ? 'tugas' : 'all'));
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [markingAll, setMarkingAll] = useState(false);
  const [markAllDone, setMarkAllDone] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(
    () =>
      !isGuest &&
      isSupabaseConfigured &&
      readScopedNotifications(cleanEmail, cacheKey, legacyCacheKey).length === 0
  );
  const [desktopPushEnabled, setDesktopPushEnabled] = useState(() =>
    Boolean(readStorageJson(DESKTOP_PUSH_PREF_KEY, false))
  );
  const [notifPrefs, setNotifPrefs] = useState(() => readScopedNotifPrefs(cleanEmail));

  const [hiddenIds, setHiddenIds] = useState(() =>
    readScopedHiddenIds(cleanEmail, hiddenKey, legacyHiddenKey)
  );

  const [notifications, setNotifications] = useState(() =>
    readScopedNotifications(cleanEmail, cacheKey, legacyCacheKey)
  );

  const dropdownRef = useRef(null);
  const triggerButtonRef = useRef(null);
  const lastFetchRef = useRef(0);
  const fetchSeqRef = useRef(0);
  const isMountedRef = useRef(true);
  const markingAllRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const requestingPushRef = useRef(false);
  const desktopPushRef = useRef(desktopPushEnabled);
  const notifPrefsRef = useRef(notifPrefs);
  const bellRingTimerRef = useRef(null);
  const markDoneTimerRef = useRef(null);

  const isDndActive = useMemo(
    () => !isGuest && evaluateDndActive(notifPrefs.dndMode, nowMs),
    [isGuest, notifPrefs.dndMode, nowMs]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (bellRingTimerRef.current) window.clearTimeout(bellRingTimerRef.current);
      if (markDoneTimerRef.current) window.clearTimeout(markDoneTimerRef.current);
    };
  }, []);

  useEffect(() => {
    desktopPushRef.current = desktopPushEnabled;
  }, [desktopPushEnabled]);

  useEffect(() => {
    notifPrefsRef.current = notifPrefs;
  }, [notifPrefs]);

  useEffect(() => {
    setNotifPrefs(readScopedNotifPrefs(cleanEmail));
    setPrefsOpen(false);
  }, [cleanEmail]);

  const updateNotifPrefs = useCallback(
    (patch) => {
      if (isGuest || !cleanEmail) return;
      triggerHaptic(8);
      setNotifPrefs((prev) => {
        const next = normalizeNotifPrefs({ ...prev, ...(patch || {}) });
        writeStorageJson(prefsKey, next);
        if (isSupabaseConfigured && navigator.onLine) {
          supabase.auth.updateUser({ data: { notif_prefs: next } }).catch(() => {});
        }
        return next;
      });
    },
    [isGuest, cleanEmail, prefsKey]
  );

  const triggerBellPendulum = useCallback(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (evaluateDndActive(notifPrefsRef.current?.dndMode, Date.now())) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    setBellRinging(false);
    window.requestAnimationFrame(() => {
      if (isMountedRef.current) setBellRinging(true);
    });
    if (bellRingTimerRef.current) window.clearTimeout(bellRingTimerRef.current);
    bellRingTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setBellRinging(false);
    }, 620);
  }, []);

  // Ticker 60 detik saat tab terlihat untuk hitung mundur tenggat, DND WIB & waktu relatif
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNowMs(Date.now());
    };
    const intervalId = window.setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick, { passive: true });
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const closeDropdown = useCallback(({ returnFocus = false } = {}) => {
    setOpen(false);
    setPrefsOpen(false);
    setFocusedIndex(-1);
    if (returnFocus) {
      window.requestAnimationFrame(() => {
        triggerButtonRef.current?.focus();
      });
    }
  }, []);

  const handleToggleDropdown = useCallback(() => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setNowMs(Date.now());
        triggerBellPendulum();
      } else {
        setPrefsOpen(false);
      }
      return next;
    });
    setFocusedIndex(-1);
  }, [triggerBellPendulum]);

  const handleSelectCategory = useCallback((catId) => {
    setActiveCategory(catId);
    setFocusedIndex(-1);
  }, []);

  const handleSetUnreadFilter = useCallback((nextUnread) => {
    setOnlyUnread(Boolean(nextUnread));
    setFocusedIndex(-1);
  }, []);

  const persistNotifCache = useCallback(
    (list) => {
      if (!cleanEmail) return;
      writeSecureStorageJson(cacheKey, list.slice(0, MAX_CACHED_NOTIFS));
    },
    [cleanEmail, cacheKey]
  );

  const triggerBrowserDesktopNotif = useCallback((notif) => {
    const currentPrefs = notifPrefsRef.current || DEFAULT_NOTIF_PREFS;
    if (
      !desktopPushRef.current ||
      evaluateDndActive(currentPrefs.dndMode, Date.now()) ||
      currentPrefs.deliveryMode === 'digest' ||
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      Notification.permission !== 'granted' ||
      document.visibilityState === 'visible'
    ) {
      return;
    }

    const safeNotif = sanitizeNotificationRecord(notif);
    if (!safeNotif) return;
    if (currentPrefs.priorityOnly && !isHighPriorityNotif(safeNotif)) return;

    const badgeMeta = getNotifBadgeMeta(safeNotif);
    const title = `${badgeMeta.label}: ${safeNotif.title || `Portal ${PORTAL_IDENTITY.classCode}`}`;
    const body = safeNotif.message || `Buka detail di Portal ${PORTAL_IDENTITY.classCode}.`;
    const tag = `sifp013-notif-${safeNotif.id}`;

    const showFallback = () => {
      try {
        const desktopNotif = new Notification(title, { body, tag });
        desktopNotif.onclick = () => {
          window.focus();
          desktopNotif.close();
        };
      } catch {
        // Abaikan jika browser membatasi Notification constructor
      }
    };

    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.ready
        .then((reg) => reg.showNotification(title, { body, tag }))
        .catch(showFallback);
    } else {
      showFallback();
    }
  }, []);

  const handleToggleDesktopPush = async () => {
    if (isGuest || typeof window === 'undefined' || !('Notification' in window)) return;
    if (requestingPushRef.current) return;

    if (desktopPushEnabled) {
      setDesktopPushEnabled(false);
      writeStorageJson(DESKTOP_PUSH_PREF_KEY, false);
      return;
    }

    if (Notification.permission === 'granted') {
      setDesktopPushEnabled(true);
      writeStorageJson(DESKTOP_PUSH_PREF_KEY, true);
      return;
    }

    if (Notification.permission !== 'denied') {
      requestingPushRef.current = true;
      try {
        const permission = await Notification.requestPermission();
        if (!isMountedRef.current) return;
        const granted = permission === 'granted';
        setDesktopPushEnabled(granted);
        writeStorageJson(DESKTOP_PUSH_PREF_KEY, granted);
      } catch {
        // Abaikan jika browser menolak permintaan izin
      } finally {
        requestingPushRef.current = false;
      }
    }
  };

  const markSingleLocalAsRead = useCallback(
    (notifId) => {
      if (!cleanEmail || !notifId) return;
      setNotifications((prev) => {
        let changed = false;
        const updated = prev.map((item) => {
          if (item.id !== notifId || isNotifReadByUser(item, cleanEmail)) return item;
          changed = true;
          if (normalizeEmail(item.recipient_email) === 'all') {
            const nextReadBy = Array.isArray(item.read_by) ? [...item.read_by] : [];
            if (!nextReadBy.includes(cleanEmail)) nextReadBy.push(cleanEmail);
            return { ...item, read_by: nextReadBy };
          }
          return { ...item, is_read: true };
        });

        if (changed) {
          persistNotifCache(updated);
          return updated;
        }
        return prev;
      });
    },
    [cleanEmail, persistNotifCache]
  );

  const markLocalBatchAsRead = useCallback(
    (categoryFilter = 'all') => {
      if (!cleanEmail) return;
      setNotifications((prev) => {
        let changed = false;
        const updated = prev.map((item) => {
          const catMatch =
            categoryFilter === 'all' ||
            (item.category || 'forum').toLowerCase() === categoryFilter;
          if (!catMatch || isNotifReadByUser(item, cleanEmail)) return item;

          changed = true;
          if (normalizeEmail(item.recipient_email) === 'all') {
            const nextReadBy = Array.isArray(item.read_by) ? [...item.read_by] : [];
            if (!nextReadBy.includes(cleanEmail)) nextReadBy.push(cleanEmail);
            return { ...item, read_by: nextReadBy };
          }
          return { ...item, is_read: true };
        });

        if (changed) {
          persistNotifCache(updated);
          return updated;
        }
        return prev;
      });
    },
    [cleanEmail, persistNotifCache]
  );

  const fetchNotifications = useCallback(async () => {
    if (!cleanEmail || !isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;
    lastFetchRef.current = Date.now();

    try {
      const [notifRes, authRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('portal_notifications')
            .select(NOTIF_SELECT_COLUMNS)
            .or(`recipient_email.ilike."${cleanEmail}",recipient_email.ilike.all`)
            .order('created_at', { ascending: false })
            .limit(MAX_CACHED_NOTIFS)
        ),
        supabase.auth.getUser(),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const remotePrefs = authRes?.data?.user?.user_metadata?.notif_prefs;
      if (remotePrefs && typeof remotePrefs === 'object') {
        const normalized = normalizeNotifPrefs(remotePrefs);
        setNotifPrefs(normalized);
        writeStorageJson(prefsKey, normalized);
      }

      if (!notifRes.error && Array.isArray(notifRes.data)) {
        const sanitizedList = notifRes.data.map(sanitizeNotificationRecord).filter(Boolean);
        setNotifications(sanitizedList);
        setHasMoreHistory(notifRes.data.length >= MAX_CACHED_NOTIFS);
        persistNotifCache(sanitizedList);
      }
    } catch {
      // Pertahankan cache terakhir saat koneksi bermasalah
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoadingInitial(false);
      }
    }
  }, [cleanEmail, prefsKey, persistNotifCache]);

  const handleLoadMoreHistory = useCallback(async () => {
    if (isGuest || !cleanEmail || !isSupabaseConfigured || loadingMoreRef.current) return;
    const oldest = notifications[notifications.length - 1];
    if (!oldest?.created_at) {
      setHasMoreHistory(false);
      return;
    }

    loadingMoreRef.current = true;
    setLoadingMore(true);

    try {
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('portal_notifications')
          .select(NOTIF_SELECT_COLUMNS)
          .or(`recipient_email.ilike."${cleanEmail}",recipient_email.ilike.all`)
          .lt('created_at', oldest.created_at)
          .order('created_at', { ascending: false })
          .limit(HISTORY_PAGE_SIZE)
      );

      if (!isMountedRef.current) return;
      if (!error && Array.isArray(data)) {
        const olderRows = data.map(sanitizeNotificationRecord).filter(Boolean);
        setHasMoreHistory(data.length >= HISTORY_PAGE_SIZE);
        if (olderRows.length > 0) {
          setNotifications((prev) => {
            const existingIds = new Set(prev.map((n) => String(n.id)));
            const uniqueOlder = olderRows.filter((n) => !existingIds.has(String(n.id)));
            return [...prev, ...uniqueOlder];
          });
        }
      }
    } catch {
      // Abaikan gangguan transien saat memuat riwayat lama
    } finally {
      loadingMoreRef.current = false;
      if (isMountedRef.current) setLoadingMore(false);
    }
  }, [isGuest, cleanEmail, notifications]);

  useEffect(() => {
    if (!cleanEmail) return undefined;

    fetchNotifications();

    const debouncedFetch = createDebouncedFn(() => {
      fetchNotifications();
    }, 300);

    const unsubNotifEvent = onPortalEvent(
      PORTAL_EVENTS.NOTIFICATIONS_UPDATED,
      debouncedFetch
    );

    let cancelled = false;
    let channel = null;
    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          channel = supabase
            .channel(`portal-notif-${cleanEmail}-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'portal_notifications' },
              (payload) => {
                if (cancelled || !isMountedRef.current) return;
                const row = payload.new || payload.old || {};
                const targetEmail = normalizeEmail(row.recipient_email);
                if (targetEmail && targetEmail !== cleanEmail && targetEmail !== 'all') {
                  return;
                }

                if (payload.eventType === 'INSERT' && payload.new) {
                  const incoming = sanitizeNotificationRecord(payload.new);
                  if (!incoming) return;
                  triggerBellPendulum();
                  triggerBrowserDesktopNotif(incoming);

                  setNotifications((prev) => {
                    if (prev.some((n) => n.id === incoming.id)) return prev;
                    const next = [incoming, ...prev];
                    persistNotifCache(next);
                    return next;
                  });
                } else if (payload.eventType === 'UPDATE' && payload.new) {
                  const updatedRow = sanitizeNotificationRecord(payload.new);
                  if (!updatedRow) return;
                  setNotifications((prev) => {
                    const next = prev.map((n) =>
                      n.id === updatedRow.id ? { ...n, ...updatedRow } : n
                    );
                    persistNotifCache(next);
                    return next;
                  });
                } else if (payload.eventType === 'DELETE' && payload.old) {
                  setNotifications((prev) => {
                    const next = prev.filter((n) => n.id !== payload.old.id);
                    persistNotifCache(next);
                    return next;
                  });
                }
              }
            )
            .subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const handleVisibilityResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 30000) {
        fetchNotifications();
      }
    };

    const handleStorageSync = (e) => {
      if (e.key === cacheKey) {
        const cached = readSecureStorageJson(cacheKey, []);
        if (Array.isArray(cached)) {
          setNotifications(cached.map(sanitizeNotificationRecord).filter(Boolean));
        }
      } else if (e.key === hiddenKey) {
        const saved = readSecureStorageJson(hiddenKey, []);
        if (Array.isArray(saved)) setHiddenIds(saved.map(String));
      } else if (e.key === prefsKey) {
        setNotifPrefs(readScopedNotifPrefs(cleanEmail));
      } else if (e.key === DESKTOP_PUSH_PREF_KEY) {
        setDesktopPushEnabled(Boolean(readStorageJson(DESKTOP_PUSH_PREF_KEY, false)));
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityResume, { passive: true });
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubNotifEvent();
      document.removeEventListener('visibilitychange', handleVisibilityResume);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [
    cleanEmail,
    cacheKey,
    hiddenKey,
    prefsKey,
    fetchNotifications,
    persistNotifCache,
    triggerBellPendulum,
    triggerBrowserDesktopNotif,
  ]);

  // Hitung daftar tugas aktif & status mendesak (< 24 jam) dari PortalContext
  const { liveActiveTasks, liveUrgentCount } = useMemo(() => {
    const entries = [];
    let urgent = 0;

    for (let i = 0; i < rawTasksSource.length; i += 1) {
      const task = sanitizeActiveTaskItem(rawTasksSource[i]);
      if (!task) continue;
      const meta = getActiveTaskDeadlineMeta(task.deadline, nowMs);
      if (meta.expired) continue;
      if (meta.isUrgent) urgent += 1;
      entries.push({ task, meta });
    }

    return {
      liveActiveTasks: entries,
      liveUrgentCount: urgent,
    };
  }, [rawTasksSource, nowMs]);

  const visibleNotifications = useMemo(() => {
    if (isGuest) return [];
    const hiddenSet = new Set(hiddenIds.map(String));
    const filteredVisible = notifications.filter((n) => !hiddenSet.has(String(n.id)));
    return collapseRedundantNotifications(filteredVisible);
  }, [isGuest, notifications, hiddenIds]);

  const { totalUnread, unreadByCategory } = useMemo(() => {
    const counts = { all: 0, forum: 0, tugas: 0, jadwal: 0, pengumuman: 0, kegiatan: 0 };
    if (isGuest) return { totalUnread: 0, unreadByCategory: counts };

    for (let i = 0; i < visibleNotifications.length; i += 1) {
      const n = visibleNotifications[i];
      if (!isNotifReadByUser(n, cleanEmail)) {
        counts.all += 1;
        const cat = (n.category || 'forum').toLowerCase();
        if (counts[cat] !== undefined) counts[cat] += 1;
      }
    }
    return { totalUnread: counts.all, unreadByCategory: counts };
  }, [isGuest, visibleNotifications, cleanEmail]);

  // Ringkasan Digest deterministik (Non-AI) untuk mode Ringkasan
  const digestSummaryItems = useMemo(() => {
    if (isGuest) return [];
    return [
      { id: 'forum', label: 'Forum', count: unreadByCategory.forum || 0 },
      { id: 'tugas', label: 'Tugas', count: (unreadByCategory.tugas || 0) + liveUrgentCount },
      { id: 'jadwal', label: 'Jadwal', count: unreadByCategory.jadwal || 0 },
      { id: 'pengumuman', label: 'Pengumuman', count: unreadByCategory.pengumuman || 0 },
      { id: 'kegiatan', label: 'Kegiatan', count: unreadByCategory.kegiatan || 0 },
    ].filter((item) => item.count > 0);
  }, [isGuest, unreadByCategory, liveUrgentCount]);

  const activeTaskCount = liveActiveTasks.length;
  const totalBellBadge = totalUnread + activeTaskCount;

  // Sinkronisasi App Badging API (opsional aman, bersih saat dibaca/Mode Tamu/DND aktif)
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    try {
      if (
        !isGuest &&
        !isDndActive &&
        totalUnread > 0 &&
        typeof navigator.setAppBadge === 'function'
      ) {
        navigator.setAppBadge(totalUnread).catch(() => {});
      } else if (typeof navigator.clearAppBadge === 'function') {
        navigator.clearAppBadge().catch(() => {});
      }
    } catch {
      // Abaikan bila App Badging API tidak didukung
    }
  }, [isGuest, isDndActive, totalUnread]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const currentCleanTitle = document.title.replace(/^\(\d+\)\s*/, '');
    document.title =
      !isGuest && !isDndActive && totalUnread > 0
        ? `(${totalUnread}) ${currentCleanTitle}`
        : currentCleanTitle;

    return () => {
      document.title = document.title.replace(/^\(\d+\)\s*/, '');
    };
  }, [isGuest, isDndActive, totalUnread]);

  const { recentList, earlierList, flatFilteredList, readCountInView } = useMemo(() => {
    const filtered = visibleNotifications.filter((n) => {
      const catOk =
        activeCategory === 'all' || (n.category || 'forum').toLowerCase() === activeCategory;
      if (!catOk) return false;
      if (onlyUnread && isNotifReadByUser(n, cleanEmail)) return false;
      if (notifPrefs.priorityOnly && !isHighPriorityNotif(n)) return false;
      return true;
    });

    const recent = [];
    const earlier = [];
    let readCount = 0;

    for (let i = 0; i < filtered.length; i += 1) {
      const item = filtered[i];
      if (isNotifReadByUser(item, cleanEmail)) {
        readCount += 1;
      }
      if (isToday(item.created_at, nowMs)) {
        recent.push(item);
      } else {
        earlier.push(item);
      }
    }

    return {
      recentList: recent,
      earlierList: earlier,
      flatFilteredList: [...recent, ...earlier],
      readCountInView: readCount,
    };
  }, [
    visibleNotifications,
    activeCategory,
    onlyUnread,
    notifPrefs.priorityOnly,
    cleanEmail,
    nowMs,
  ]);

  const dispatchQuickModalForNonAdmin = useCallback(
    (modalType, notif) => {
      const detail = {
        type: modalType,
        targetId: notif?.target_id
          ? sanitizePlainText(String(notif.target_id), { maxLen: 80 })
          : null,
        ts: Date.now(),
      };

      try {
        sessionStorage.setItem(PENDING_QUICK_MODAL_KEY, JSON.stringify(detail));
      } catch {
        // Abaikan jika sessionStorage dibatasi
      }

      if (typeof onOpenQuickModal === 'function') {
        onOpenQuickModal(modalType, notif);
      }

      onNavigateTab?.('beranda');

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('sifp013-open-quick-modal', { detail }));
      }
    },
    [onNavigateTab, onOpenQuickModal]
  );

  const safeNavigateTab = useCallback(
    (tabCandidate) => {
      const normalized = String(tabCandidate || '').trim().toLowerCase();
      if (ALLOWED_NAV_TABS.has(normalized)) {
        onNavigateTab?.(normalized);
      }
    },
    [onNavigateTab]
  );

  const handleOpenTaskItem = useCallback(
    (taskRawId = null) => {
      closeDropdown();
      if (typeof onOpenTask === 'function') {
        onOpenTask(taskRawId);
        return;
      }
      if (resolvedIsAdmin) {
        safeNavigateTab('tugas');
      } else {
        dispatchQuickModalForNonAdmin('tugas', { target_id: taskRawId });
      }
    },
    [closeDropdown, onOpenTask, resolvedIsAdmin, safeNavigateTab, dispatchQuickModalForNonAdmin]
  );

  const handleClickNotif = useCallback(
    async (notif) => {
      closeDropdown();

      if (!isGuest && !isNotifReadByUser(notif, cleanEmail)) {
        markSingleLocalAsRead(notif.id);
        if (isSupabaseConfigured) {
          try {
            const { error } = await supabase.rpc('mark_portal_notif_read', {
              p_notif_id: notif.id,
              p_user_email: cleanEmail,
            });
            if (error && isMountedRef.current) {
              fetchNotifications();
            }
          } catch {
            // Biarkan status lokal tetap terbaca hingga sinkronisasi berikutnya
          }
        }
      }

      const cat = (notif.category || 'forum').trim().toLowerCase();
      const rawTab = (notif.target_tab || '').trim().toLowerCase();

      if (cat === 'forum' && notif.target_id) {
        onOpenThread?.(notif.target_id);
        return;
      }

      if (cat === 'pengumuman' || rawTab === 'pengumuman') {
        safeNavigateTab('beranda');
        return;
      }

      if (rawTab === 'forum' || rawTab === 'anggota' || rawTab === 'profil') {
        safeNavigateTab(rawTab);
        return;
      }

      const modalType = POPUP_TAB_TO_MODAL[rawTab] || POPUP_TAB_TO_MODAL[cat];
      if (modalType) {
        if (!resolvedIsAdmin) {
          dispatchQuickModalForNonAdmin(modalType, notif);
        } else {
          safeNavigateTab(ADMIN_MODAL_TO_TAB[modalType] || rawTab || cat);
        }
        return;
      }

      if (rawTab) {
        safeNavigateTab(rawTab);
      } else if (cat !== 'forum') {
        safeNavigateTab(cat);
      }
    },
    [
      closeDropdown,
      isGuest,
      cleanEmail,
      markSingleLocalAsRead,
      fetchNotifications,
      onOpenThread,
      safeNavigateTab,
      resolvedIsAdmin,
      dispatchQuickModalForNonAdmin,
    ]
  );

  const handleDismissNotif = useCallback(
    async (notif) => {
      if (isGuest) return;
      const idStr = String(notif.id);
      setHiddenIds((prev) => {
        if (prev.includes(idStr)) return prev;
        const next = [idStr, ...prev].slice(0, 120);
        writeSecureStorageJson(hiddenKey, next);
        return next;
      });

      const recipient = normalizeEmail(notif.recipient_email);
      if (recipient === cleanEmail) {
        setNotifications((prev) => {
          const next = prev.filter((item) => item.id !== notif.id);
          persistNotifCache(next);
          return next;
        });
        if (isSupabaseConfigured) {
          try {
            await supabase
              .from('portal_notifications')
              .delete()
              .eq('id', notif.id)
              .ilike('recipient_email', cleanEmail);
          } catch {
            // Tetap disembunyikan di sisi klien
          }
        }
      } else if (!isNotifReadByUser(notif, cleanEmail)) {
        markSingleLocalAsRead(notif.id);
        if (isSupabaseConfigured) {
          try {
            await supabase.rpc('mark_portal_notif_read', {
              p_notif_id: notif.id,
              p_user_email: cleanEmail,
            });
          } catch {
            // Tetap disembunyikan di sisi klien
          }
        }
      }
    },
    [isGuest, cleanEmail, hiddenKey, persistNotifCache, markSingleLocalAsRead]
  );

  const handleClearReadInView = useCallback(() => {
    if (isGuest) return;
    const readIds = flatFilteredList
      .filter((n) => isNotifReadByUser(n, cleanEmail))
      .map((n) => String(n.id));
    if (readIds.length === 0) return;

    setHiddenIds((prev) => {
      const merged = Array.from(new Set([...readIds, ...prev])).slice(0, 150);
      writeSecureStorageJson(hiddenKey, merged);
      return merged;
    });
  }, [isGuest, flatFilteredList, cleanEmail, hiddenKey]);

  const handleMarkAllRead = async () => {
    if (isGuest || markingAllRef.current || (unreadByCategory[activeCategory] || 0) === 0) {
      return;
    }

    const prevSnapshot = notifications;
    markingAllRef.current = true;
    setMarkingAll(true);
    setMarkAllDone(false);
    markLocalBatchAsRead(activeCategory);

    try {
      if (isSupabaseConfigured) {
        const { error } = await supabase.rpc('mark_all_portal_notifs_read', {
          p_user_email: cleanEmail,
          p_category: activeCategory === 'all' ? null : activeCategory,
        });

        if (error) {
          throw error;
        }
      }

      if (isMountedRef.current) {
        setMarkAllDone(true);
        if (markDoneTimerRef.current) window.clearTimeout(markDoneTimerRef.current);
        markDoneTimerRef.current = window.setTimeout(() => {
          if (isMountedRef.current) setMarkAllDone(false);
        }, 1200);
      }
    } catch {
      // Optimistic rollback bila RPC gagal
      if (isMountedRef.current) {
        setNotifications(prevSnapshot);
        persistNotifCache(prevSnapshot);
      }
    } finally {
      markingAllRef.current = false;
      if (isMountedRef.current) setMarkingAll(false);
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    const handleOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        closeDropdown();
      }
    };
    const handleKeyNav = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDropdown({ returnFocus: true });
        return;
      }
      if (flatFilteredList.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedIndex((prev) => (prev + 1) % flatFilteredList.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusedIndex((prev) => (prev - 1 + flatFilteredList.length) % flatFilteredList.length);
      } else if (e.key === 'Enter' && focusedIndex >= 0 && flatFilteredList[focusedIndex]) {
        e.preventDefault();
        handleClickNotif(flatFilteredList[focusedIndex]);
      }
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleKeyNav);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleKeyNav);
    };
  }, [open, flatFilteredList, focusedIndex, handleClickNotif, closeDropdown]);

  const canUseDesktopNotif = !isGuest && typeof window !== 'undefined' && 'Notification' in window;
  const isDesktopBlocked = canUseDesktopNotif && Notification.permission === 'denied';
  const totalFilteredCount = flatFilteredList.length;
  const showActiveTasksPanel =
    activeCategory === 'tugas' || (isGuest && activeCategory === 'all');

  const handleGuestLoginClick = () => {
    closeDropdown();
    if (typeof onOpenLogin === 'function') {
      onOpenLogin();
    } else {
      safeNavigateTab('login');
    }
  };

  return (
    <div ref={dropdownRef} data-notif-open={open ? 'true' : undefined} className="relative">
      {/* Tombol Lonceng Pendulum — Ghost Button h-10 seragam dengan Theme Toggle */}
      <div className="nav-tooltip-host">
        <button
          ref={triggerButtonRef}
          type="button"
          onClick={handleToggleDropdown}
          aria-label={isDndActive ? 'Notifikasi (Mode Senyap aktif)' : 'Notifikasi'}
          aria-expanded={open}
          aria-haspopup="listbox"
          className={`bell-pendulum-trigger relative w-10 h-10 rounded-full flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer ${
            open
              ? 'bg-[var(--accent-royal-soft)] text-[var(--accent-royal)]'
              : 'bg-transparent hover:bg-[var(--surface-sub)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          {isDndActive ? (
            <BellOff className="w-4 h-4 text-[var(--accent-indigo)]" />
          ) : (
            <Bell
              className={`w-4 h-4 bell-pendulum-icon ${bellRinging ? 'bell-pendulum-active' : ''}`}
            />
          )}
          {totalBellBadge > 0 && !isDndActive && (
            <span
              className={`absolute top-0.5 right-0.5 min-w-[17px] h-[17px] px-1 rounded-full text-[9.5px] font-black flex items-center justify-center ring-2 ring-[var(--surface-1)] tabular-nums ${
                liveUrgentCount > 0
                  ? 'bg-[#E11D48] text-white badge-urgent-pulse'
                  : 'bg-[var(--accent-royal)] text-white'
              }`}
            >
              {totalBellBadge > 9 ? '9+' : totalBellBadge}
            </span>
          )}
        </button>
        {!open && (
          <span role="tooltip" className="nav-tooltip-bubble">
            {isDndActive
              ? 'Mode Senyap (DND)'
              : liveUrgentCount > 0
              ? `Notifikasi (${liveUrgentCount} mendesak)`
              : 'Notifikasi'}
          </span>
        )}
      </div>

      {open && (
        <div className="portal-floating-layer surface-overlay fixed inset-x-3 top-[68px] sm:absolute sm:inset-auto sm:right-0 sm:top-full sm:mt-2.5 sm:w-[412px] z-[40] rounded-2xl overflow-hidden menu-origin-tr">
          <div
            aria-hidden="true"
            className={`h-[2.5px] w-full bg-gradient-to-r ${
              isDndActive
                ? 'from-[#4F46E5] via-[#6366F1] to-[#818CF8]'
                : liveUrgentCount > 0
                ? 'from-[#E11D48] via-[#F59E0B] to-[#3B82F6]'
                : 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]'
            }`}
          />

          {/* Header */}
          <div className="px-4 py-3 border-b border-[var(--border-widget)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {isDndActive ? (
                <Moon className="w-4 h-4 text-[var(--accent-indigo)] shrink-0" />
              ) : (
                <Bell className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
              )}
              <h4 className="text-xs font-extrabold text-[var(--text-primary)] uppercase tracking-wide truncate">
                Notifikasi
              </h4>
              {!isGuest ? (
                isDndActive ? (
                  <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
                    DND
                  </span>
                ) : totalUnread > 0 ? (
                  <span className="badge-royal text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 tabular-nums">
                    {totalUnread} Baru
                  </span>
                ) : (
                  <span className="badge-success text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0">
                    Terbaca
                  </span>
                )
              ) : activeTaskCount > 0 ? (
                <span className="badge-royal text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 tabular-nums">
                  {activeTaskCount} Aktif
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {!isGuest && ((unreadByCategory[activeCategory] || 0) > 0 || markAllDone) && (
                <button
                  type="button"
                  disabled={markingAll}
                  onClick={handleMarkAllRead}
                  title="Tandai semua dibaca"
                  className={`px-2 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                    markAllDone
                      ? 'badge-success'
                      : 'text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)]'
                  }`}
                >
                  {markingAll ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : markAllDone ? (
                    <Check className="w-3.5 h-3.5 btn-morph-check" />
                  ) : (
                    <CheckCheck className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">
                    {markAllDone ? 'Dibaca' : 'Baca semua'}
                  </span>
                </button>
              )}

              {!isGuest && (
                <button
                  type="button"
                  aria-expanded={prefsOpen}
                  aria-label="Pengaturan notifikasi"
                  title="Preferensi DND, Digest & Prioritas"
                  onClick={() => setPrefsOpen((prev) => !prev)}
                  className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors duration-150 cursor-pointer ${
                    prefsOpen || isDndActive || notifPrefs.priorityOnly
                      ? 'badge-royal'
                      : 'bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
              )}

              {canUseDesktopNotif && (
                <button
                  type="button"
                  onClick={handleToggleDesktopPush}
                  disabled={isDesktopBlocked}
                  title={
                    isDesktopBlocked
                      ? 'Notifikasi browser diblokir'
                      : desktopPushEnabled
                      ? 'Matikan notifikasi desktop'
                      : 'Aktifkan notifikasi desktop'
                  }
                  aria-label="Toggle notifikasi desktop"
                  className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors duration-150 cursor-pointer ${
                    isDesktopBlocked
                      ? 'bg-[var(--surface-sub)] border-[var(--border-widget)] text-[var(--text-muted)] opacity-50 cursor-not-allowed'
                      : desktopPushEnabled
                      ? 'badge-success'
                      : 'bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {desktopPushEnabled ? (
                    <BellRing className="w-3.5 h-3.5" />
                  ) : (
                    <BellOff className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => closeDropdown({ returnFocus: true })}
                aria-label="Tutup notifikasi"
                className="w-8 h-8 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Panel Preferensi V2.0: DND WIB, Digest & Prioritas (sinkron antarperangkat) */}
          {!isGuest && prefsOpen && (
            <div className="px-3.5 py-3 bg-[var(--surface-sub)] border-b border-[var(--border-widget)] space-y-2.5 text-xs animate-fade-in">
              <div className="space-y-1">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1">
                  <Moon className="w-3 h-3 text-[var(--accent-indigo)]" />
                  <span>Mode Senyap (Do Not Disturb)</span>
                </span>
                <div className="segmented-control grid grid-cols-3 w-full" role="group">
                  {[
                    { id: 'off', label: 'Nonaktif' },
                    { id: 'night', label: 'Malam 22–06' },
                    { id: 'on', label: 'Selalu' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={notifPrefs.dndMode === opt.id}
                      onClick={() => updateNotifPrefs({ dndMode: opt.id })}
                      className={`min-h-[32px] px-2 py-1 rounded-lg text-[10.5px] font-extrabold transition-colors duration-150 cursor-pointer ${
                        notifPrefs.dndMode === opt.id
                          ? 'bg-[var(--accent-royal)] text-white'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-pressed={notifPrefs.deliveryMode === 'digest'}
                  onClick={() =>
                    updateNotifPrefs({
                      deliveryMode:
                        notifPrefs.deliveryMode === 'digest' ? 'instant' : 'digest',
                    })
                  }
                  className={`min-h-[36px] px-2.5 py-1.5 rounded-xl border text-[11px] font-bold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                    notifPrefs.deliveryMode === 'digest'
                      ? 'badge-indigo'
                      : 'bg-[var(--surface-1)] border-[var(--border-widget)] text-[var(--text-secondary)]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 shrink-0" />
                  <span>{notifPrefs.deliveryMode === 'digest' ? 'Mode Digest' : 'Langsung'}</span>
                </button>

                <button
                  type="button"
                  aria-pressed={notifPrefs.priorityOnly}
                  onClick={() => updateNotifPrefs({ priorityOnly: !notifPrefs.priorityOnly })}
                  className={`min-h-[36px] px-2.5 py-1.5 rounded-xl border text-[11px] font-bold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                    notifPrefs.priorityOnly
                      ? 'badge-warning'
                      : 'bg-[var(--surface-1)] border-[var(--border-widget)] text-[var(--text-secondary)]'
                  }`}
                >
                  <Flame className="w-3.5 h-3.5 shrink-0" />
                  <span>Prioritas Tinggi</span>
                </button>
              </div>
            </div>
          )}

          {/* Bar Filter Kategori + Segmented Control Semua / Belum Dibaca (Tap Pill Glide) */}
          <div className="px-3 py-2 bg-[var(--surface-sub)] border-b border-[var(--border-widget)] space-y-2">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {CATEGORY_TABS.map((cat) => {
                const isActive = activeCategory === cat.id;
                const pillCount =
                  cat.id === 'tugas'
                    ? (unreadByCategory.tugas || 0) + activeTaskCount
                    : cat.id === 'all'
                    ? totalUnread + (isGuest ? activeTaskCount : 0)
                    : unreadByCategory[cat.id] || 0;
                const isUrgentPill = cat.id === 'tugas' && liveUrgentCount > 0;

                return (
                  <button
                    key={cat.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => handleSelectCategory(cat.id)}
                    className={`px-2.5 py-1 rounded-xl text-[11px] font-bold inline-flex items-center gap-1.5 shrink-0 border transition-colors duration-150 cursor-pointer ${
                      isActive
                        ? 'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)]'
                        : 'bg-[var(--surface-1)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--border-widget)]'
                    }`}
                  >
                    <span>{cat.label}</span>
                    {pillCount > 0 && (
                      <span
                        className={`text-[9.5px] font-black px-1.5 py-0.2 rounded-full tabular-nums ${
                          isUrgentPill
                            ? 'bg-[#E11D48] text-white'
                            : isActive
                            ? 'bg-[#1D4ED8] text-white'
                            : 'badge-royal border-0'
                        }`}
                      >
                        {pillCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {!isGuest && (
              <div
                role="tablist"
                aria-label="Filter status baca notifikasi"
                className="relative grid grid-cols-2 p-0.5 rounded-xl bg-[var(--neu-inset-bg)] border border-[var(--border-widget)]"
              >
                <span
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${onlyUnread ? '100%' : '0%'}, 0, 0)`,
                  }}
                  className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-[10px] bg-[var(--surface-1)] shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
                />
                <button
                  type="button"
                  role="tab"
                  aria-selected={!onlyUnread}
                  onClick={() => handleSetUnreadFilter(false)}
                  className={`relative z-10 py-1 rounded-[10px] text-[10.5px] font-extrabold transition-colors duration-150 cursor-pointer ${
                    !onlyUnread
                      ? 'text-[var(--accent-royal)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Semua
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={onlyUnread}
                  onClick={() => handleSetUnreadFilter(true)}
                  className={`relative z-10 py-1 rounded-[10px] text-[10.5px] font-extrabold transition-colors duration-150 cursor-pointer tabular-nums ${
                    onlyUnread
                      ? 'text-[var(--accent-royal)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Belum Dibaca{totalUnread > 0 ? ` (${totalUnread})` : ''}
                </button>
              </div>
            )}
          </div>

          <span className="sr-only" aria-live="polite">
            {totalFilteredCount} notifikasi ditampilkan
          </span>

          {/* Konten Daftar: Digest + Tugas Aktif + Notifikasi */}
          <div
            role="listbox"
            aria-label="Daftar Notifikasi"
            className="max-h-[370px] overflow-y-auto overscroll-contain bg-transparent"
          >
            {/* Kartu Notification Digest (Deterministik Non-AI) */}
            {!isGuest &&
              notifPrefs.deliveryMode === 'digest' &&
              digestSummaryItems.length > 0 && (
                <div className="px-3.5 py-2.5 bg-[var(--accent-indigo-soft)] border-b border-[var(--accent-indigo-border)] space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[10.5px] font-extrabold text-[var(--accent-indigo)]">
                    <span className="inline-flex items-center gap-1">
                      <Layers className="w-3.5 h-3.5" />
                      <span>Ringkasan Digest</span>
                    </span>
                    <span className="tabular-nums">{totalUnread} belum dibaca</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {digestSummaryItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectCategory(item.id)}
                        className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--surface-1)] border border-[var(--border-widget)] text-[var(--text-primary)] hover:border-[var(--accent-royal)] transition-colors cursor-pointer tabular-nums"
                      >
                        {item.label}: {item.count}
                      </button>
                    ))}
                  </div>
                </div>
              )}

            {/* Strip Ringkas Tugas Aktif di Tab Semua (Auth) */}
            {!isGuest && activeCategory === 'all' && activeTaskCount > 0 && (
              <button
                type="button"
                onClick={() => handleSelectCategory('tugas')}
                className="w-full px-3.5 py-2.5 bg-[var(--accent-royal-soft)] hover:bg-[var(--surface-sub)] border-b border-[var(--border-widget)] flex items-center justify-between gap-2 text-left transition-colors duration-150 cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <ClipboardList className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
                  <span className="text-xs font-extrabold text-[var(--text-primary)] truncate tabular-nums">
                    {activeTaskCount} Tugas Aktif
                  </span>
                  {liveUrgentCount > 0 && (
                    <span className="badge-danger glow-badge-urgent-rose inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 tabular-nums">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-danger-text)] animate-pulse" />
                      <span>{liveUrgentCount} Mendesak</span>
                    </span>
                  )}
                </div>
                <ChevronRight className="w-4 h-4 text-[var(--accent-royal)] shrink-0" />
              </button>
            )}

            {/* Seksi Tugas Aktif di Tab Tugas & Mode Tamu */}
            {showActiveTasksPanel && (
              <div className="border-b border-[var(--border-widget)]">
                <div className="px-3.5 py-1.5 bg-[var(--surface-sub)] border-b border-[var(--border-widget)] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-primary)] tabular-nums">
                      Tugas Aktif{activeTaskCount > 0 ? ` (${activeTaskCount})` : ''}
                    </span>
                    {liveUrgentCount > 0 && (
                      <span className="badge-danger text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full tabular-nums">
                        {liveUrgentCount} &lt;24j
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleOpenTaskItem(null)}
                    className="text-[10.5px] font-bold text-[var(--accent-royal)] hover:underline cursor-pointer"
                  >
                    Semua
                  </button>
                </div>

                {activeTaskCount === 0 ? (
                  <div className="empty-line-compact px-4">
                    <span className="inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[var(--status-success-text)]" />
                      <span>Tidak ada tugas aktif.</span>
                    </span>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-widget)]">
                    {liveActiveTasks.slice(0, 6).map(({ task, meta }) => (
                      <ActiveTaskRow
                        key={task.id}
                        task={task}
                        meta={meta}
                        onSelect={handleOpenTaskItem}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Konten Mode Tamu */}
            {isGuest ? (
              !showActiveTasksPanel ? (
                <div className="p-7 text-center space-y-2.5">
                  <Bell className="w-7 h-7 text-[var(--text-muted)] mx-auto" />
                  <p className="text-xs font-extrabold text-[var(--text-primary)]">
                    Masuk untuk notifikasi.
                  </p>
                  <button
                    type="button"
                    onClick={handleGuestLoginClick}
                    className="btn-primary tactile-btn px-3.5 py-1.5 text-xs"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Masuk</span>
                  </button>
                </div>
              ) : (
                <div className="px-3.5 py-2.5 bg-[var(--surface-sub)] flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-[var(--text-secondary)] font-medium">
                    Masuk untuk notifikasi.
                  </span>
                  <button
                    type="button"
                    onClick={handleGuestLoginClick}
                    className="btn-primary px-2.5 py-1 text-[11px] shrink-0"
                  >
                    <LogIn className="w-3 h-3" />
                    <span>Masuk</span>
                  </button>
                </div>
              )
            ) : loadingInitial ? (
              <NotifSkeletonList />
            ) : totalFilteredCount === 0 ? (
              !(activeCategory === 'tugas' && activeTaskCount > 0 && !onlyUnread) && (
                <div className="empty-line-compact px-4 py-5 justify-center">
                  <span className="inline-flex items-center gap-1.5">
                    <Bell className="w-4 h-4 text-[var(--text-muted)]" />
                    <span>
                      {notifPrefs.priorityOnly
                        ? 'Tidak ada notifikasi prioritas tinggi.'
                        : onlyUnread
                        ? 'Semua sudah dibaca.'
                        : 'Belum ada notifikasi.'}
                    </span>
                  </span>
                </div>
              )
            ) : (
              <div>
                {recentList.length > 0 && (
                  <div>
                    <div className="px-3.5 py-1.5 bg-[var(--surface-sub)] border-b border-[var(--border-widget)] text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                      Terbaru ({recentList.length})
                    </div>
                    <div className="divide-y divide-[var(--border-widget)]">
                      {recentList.map((notif, idx) => (
                        <NotifItemRow
                          key={notif.id}
                          notif={notif}
                          isUnread={!isNotifReadByUser(notif, cleanEmail)}
                          isFocused={focusedIndex === idx}
                          senderMhs={
                            notif.sender_email
                              ? mahasiswaMap[normalizeEmail(notif.sender_email)]
                              : null
                          }
                          nowMs={nowMs}
                          onSelect={handleClickNotif}
                          onDismiss={handleDismissNotif}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {earlierList.length > 0 && (
                  <div>
                    <div className="px-3.5 py-1.5 bg-[var(--surface-sub)] border-y border-[var(--border-widget)] text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                      Sebelumnya ({earlierList.length})
                    </div>
                    <div className="divide-y divide-[var(--border-widget)]">
                      {earlierList.map((notif, idx) => (
                        <NotifItemRow
                          key={notif.id}
                          notif={notif}
                          isUnread={!isNotifReadByUser(notif, cleanEmail)}
                          isFocused={focusedIndex === recentList.length + idx}
                          senderMhs={
                            notif.sender_email
                              ? mahasiswaMap[normalizeEmail(notif.sender_email)]
                              : null
                          }
                          nowMs={nowMs}
                          onSelect={handleClickNotif}
                          onDismiss={handleDismissNotif}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {hasMoreHistory && (
                  <div className="p-2.5 border-t border-[var(--border-widget)] flex justify-center">
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={handleLoadMoreHistory}
                      className="btn-ghost min-h-[36px] px-3.5 py-1.5 text-[11px] rounded-full"
                    >
                      {loadingMore ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <History className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      )}
                      <span>{loadingMore ? 'Memuat...' : 'Muat Riwayat Lebih Lama'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer — Tanpa Teks Pintasan Keyboard */}
          {!isGuest && (totalFilteredCount > 0 || notifPrefs.priorityOnly) && (
            <div className="px-3.5 py-2 bg-[var(--surface-sub)] border-t border-[var(--border-widget)] flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
              <span className="font-semibold tabular-nums">
                {totalFilteredCount} item
                {notifPrefs.priorityOnly ? ' · Prioritas' : ''}
              </span>
              {readCountInView > 0 && (
                <button
                  type="button"
                  onClick={handleClearReadInView}
                  className="inline-flex items-center gap-1 font-bold text-[var(--accent-royal)] hover:text-[var(--status-danger-text)] transition-colors duration-150 cursor-pointer"
                >
                  <Eraser className="w-3 h-3" />
                  <span>Bersihkan ({readCountInView})</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}