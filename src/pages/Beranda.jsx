import {
  memo,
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
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  createActionRateLimiter,
  createDebouncedFn,
  createThrottledFn,
  dismissNotice,
  emitPortalEvent,
  escapeIcsText,
  formatTanggalIndo,
  isNoticeDismissed,
  mapSupabaseError,
  markAnnouncementRead,
  maskNim,
  normalizeEmail,
  onPortalEvent,
  readReadAnnouncementIds,
  readSecureStorageJson,
  readStorageJson,
  removeStorageKey,
  resolveCanonicalDisplayName,
  resolveEffectiveJadwalStatus,
  sanitizeHttpUrl,
  sanitizePlainText,
  savePendingPostLoginRoute,
  shareContent,
  triggerHaptic,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeSecureStorageJson,
  writeStorageJson,
} from '../utils/portalUtils';
import SafeAvatar from '../components/SafeAvatar';
import SeminarBerandaWidget from '../components/SeminarBerandaWidget';
import PollingWidget from '../components/PollingWidget';
import Kegiatan from './Kegiatan';
import ForumHotWidget from '../components/ForumHotWidget';
import { useLocalReminder } from '../hooks/useLocalReminder';
import {
  Calendar,
  CalendarDays,
  CalendarRange,
  Clock,
  MapPin,
  User,
  Megaphone,
  Tent,
  Users,
  ExternalLink,
  ArrowUpRight,
  BookOpen,
  FolderKanban,
  GraduationCap,
  Dices,
  ShieldCheck,
  ArrowRight,
  Edit3,
  Check,
  X,
  CheckSquare,
  Wifi,
  WifiOff,
  Ban,
  Bell,
  BellOff,
  Compass,
  LayoutGrid,
  BarChart2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Search,
  Square,
  RotateCcw,
  Radio,
  RefreshCw,
  Share2,
  Sparkles,
  Loader2,
  MessageSquare,
  HelpCircle,
  MoreVertical,
  Pin,
  Sun,
  Download,
} from 'lucide-react';

const NAMA_HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const HARI_KULIAH = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const HARI_TO_ICS = {
  senin: { byday: 'MO', jsDay: 1 },
  selasa: { byday: 'TU', jsDay: 2 },
  rabu: { byday: 'WE', jsDay: 3 },
  kamis: { byday: 'TH', jsDay: 4 },
  jumat: { byday: 'FR', jsDay: 5 },
  sabtu: { byday: 'SA', jsDay: 6 },
};
const BERANDA_CACHE_KEY = 'beranda_dashboard_cache_v4';
const MAKRAB_STATUS_CACHE_KEY = 'makrab_status_cache';
const QUICK_WIDGET_POS_KEY = 'sifp013_quick_widget_pos_v3';
const PENDING_QUICK_MODAL_KEY = 'sifp013_pending_quick_modal';
const WIDGET_BTN_SIZE = 52;
const STRICT_MODE_JOIN_DELAY_MS = 60;
const SWIPE_SHEET_THRESHOLD_PX = 84;
const SWIPE_COMPLETE_THRESHOLD_PX = 82;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MODAL_FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

const JADWAL_SELECT_COLUMNS =
  'id, semester, hari, jam, matkul, dosen, ruang, status_kelas, catatan_kelas';
const TUGAS_SELECT_COLUMNS =
  'id, semester, matkul, judul, deskripsi, deadline, link_kumpul, created_at, kategori, label, tanggal_mulai, jenis_kumpul';
const KEGIATAN_SELECT_COLUMNS = 'id, nama, ikon, deskripsi, status';

const FLOATING_TABS = [
  { id: 'polling', label: 'Polling', icon: BarChart2 },
  { id: 'event', label: 'Event', icon: Tent },
  { id: 'kelompok', label: 'Kelompok', icon: Dices },
  { id: 'portal', label: 'Portal', icon: Compass },
];

const PORTAL_LINKS = [
  {
    id: 'mentari',
    title: 'Mentari',
    subtitle: 'LMS Kuliah',
    href: 'https://mentari.unpam.ac.id/',
    icon: BookOpen,
  },
  {
    id: 'myunpam',
    title: 'MyUNPAM',
    subtitle: 'SIAKAD',
    href: 'https://my.unpam.ac.id/',
    icon: GraduationCap,
  },
];

const PANDUAN_ITEMS = [
  {
    title: 'Jadwal WIB',
    desc: 'Pantau kelas berlangsung, ruang kuliah, dan catatan dosen.',
    icon: Calendar,
  },
  {
    title: 'Checklist Tugas',
    desc: 'Tandai tugas selesai dan buka tautan Mentari langsung.',
    icon: CheckSquare,
  },
  {
    title: 'Forum Anggota',
    desc: 'Diskusi kelas, jawaban terpilih, dan mode anonim.',
    icon: MessageSquare,
  },
  {
    title: 'Pencarian Cepat',
    desc: 'Lompat cepat ke jadwal, mata kuliah, atau diskusi.',
    icon: Search,
  },
];

const WEEKDAY_EN_TO_IDX = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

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

function normalizeDayName(rawDay) {
  return String(rawDay || '').trim().toLowerCase();
}

function formatDurationMinutes(totalMins) {
  const mins = Math.max(1, Math.round(totalMins));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}j ${m}m` : `${h}j`;
}

function getHeroTimeOfDayTheme(timestamp) {
  try {
    const hourStr = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Jakarta',
    }).format(new Date(timestamp));
    const hour = Number(hourStr);
    if (hour >= 4 && hour < 11) {
      return { cls: 'hero-tod-pagi', greeting: 'Selamat Pagi' };
    }
    if (hour >= 11 && hour < 15) {
      return { cls: 'hero-tod-siang', greeting: 'Selamat Siang' };
    }
    if (hour >= 15 && hour < 19) {
      return { cls: 'hero-tod-sore', greeting: 'Selamat Sore' };
    }
    return { cls: 'hero-tod-malam', greeting: 'Selamat Malam' };
  } catch {
    return { cls: 'hero-tod-siang', greeting: 'Halo' };
  }
}

function getWibTimeSnapshot(timestamp) {
  const dateObj = new Date(timestamp);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(dateObj);

    const weekdayPart = parts.find((p) => p.type === 'weekday')?.value || '';
    const hourVal = parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10) % 24;
    const minVal = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);
    const idx =
      WEEKDAY_EN_TO_IDX[weekdayPart] !== undefined
        ? WEEKDAY_EN_TO_IDX[weekdayPart]
        : dateObj.getDay();
    const nextIdx = (idx + 1) % 7;

    const formattedDate = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(dateObj);

    const compactDate = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(dateObj);

    return {
      todayIdx: idx,
      todayName: NAMA_HARI[idx],
      tomorrowName: NAMA_HARI[nextIdx],
      currentMinutes: hourVal * 60 + minVal,
      formattedDate,
      compactDate,
    };
  } catch {
    const idx = dateObj.getDay();
    const nextIdx = (idx + 1) % 7;
    return {
      todayIdx: idx,
      todayName: NAMA_HARI[idx],
      tomorrowName: NAMA_HARI[nextIdx],
      currentMinutes: dateObj.getHours() * 60 + dateObj.getMinutes(),
      formattedDate: dateObj.toLocaleDateString('id-ID', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }),
      compactDate: dateObj.toLocaleDateString('id-ID', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
      }),
    };
  }
}

function sanitizeAnnouncementText(val, maxLen = 400, multiline = false) {
  return sanitizePlainText(val, { maxLen, multiline });
}

function isAnnouncementWithinSchedule(item, nowMs = Date.now()) {
  if (!item?.aktif) return false;
  const startMs = item.mulai_tayang ? new Date(item.mulai_tayang).getTime() : NaN;
  const endMs = item.selesai_tayang ? new Date(item.selesai_tayang).getTime() : NaN;
  if (Number.isFinite(startMs) && nowMs < startMs) return false;
  if (Number.isFinite(endMs) && nowMs > endMs) return false;
  return true;
}

function normalizePengumumanPayload(rawData, nowMs = Date.now()) {
  const defaultSingle = {
    id: 'ann-primary',
    judul: 'Pengumuman SIFP013',
    isi: 'Belum ada pengumuman.',
    prioritas: 'Info',
    link_tautan: '',
    aktif: true,
    pinned: false,
    mulai_tayang: '',
    selesai_tayang: '',
    created_at: null,
    updatedAt: null,
  };

  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    return { primary: defaultSingle, items: [] };
  }

  const rawItems = Array.isArray(rawData.items) ? rawData.items : [];
  const parsedItems = rawItems
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    .map((item, idx) => ({
      id: sanitizePlainText(String(item.id || `ann-${idx + 1}`), { maxLen: 64 }),
      judul: sanitizeAnnouncementText(item.judul || 'Pengumuman SIFP013', 120),
      isi: sanitizeAnnouncementText(item.isi || '', 500, true),
      prioritas: ['Penting', 'Akademik', 'Info'].includes(item.prioritas)
        ? item.prioritas
        : 'Info',
      link_tautan: sanitizeHttpUrl(item.link_tautan || '', { httpsOnly: true }) || '',
      aktif: item.aktif !== false,
      pinned: Boolean(item.pinned || item.prioritas === 'Penting'),
      mulai_tayang: typeof item.mulai_tayang === 'string' ? item.mulai_tayang.trim() : '',
      selesai_tayang: typeof item.selesai_tayang === 'string' ? item.selesai_tayang.trim() : '',
      created_at: item.created_at || rawData.updatedAt || null,
      updatedAt: item.updated_at || item.updatedAt || rawData.updatedAt || null,
    }))
    .filter((item) => isAnnouncementWithinSchedule(item, nowMs) && (item.judul || item.isi))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const prioRank = { Penting: 0, Akademik: 1, Info: 2 };
      const diffPrio = (prioRank[a.prioritas] ?? 2) - (prioRank[b.prioritas] ?? 2);
      if (diffPrio !== 0) return diffPrio;
      return (
        (new Date(b.created_at || 0).getTime() || 0) -
        (new Date(a.created_at || 0).getTime() || 0)
      );
    });

  if (parsedItems.length > 0) {
    return { primary: parsedItems[0], items: parsedItems };
  }

  if (rawItems.length > 0) {
    return { primary: defaultSingle, items: [] };
  }

  const singleAktif = rawData.aktif !== false;
  const single = {
    id: 'ann-primary',
    judul: sanitizeAnnouncementText(rawData.judul || 'Pengumuman SIFP013', 120),
    isi: sanitizeAnnouncementText(rawData.isi || 'Belum ada pengumuman.', 500, true),
    prioritas: ['Penting', 'Akademik', 'Info'].includes(rawData.prioritas)
      ? rawData.prioritas
      : 'Info',
    link_tautan: sanitizeHttpUrl(rawData.link_tautan || '', { httpsOnly: true }) || '',
    aktif: singleAktif,
    pinned: rawData.prioritas === 'Penting',
    mulai_tayang: '',
    selesai_tayang: '',
    created_at: rawData.created_at || rawData.updatedAt || null,
    updatedAt: rawData.updatedAt || null,
  };

  const hasMeaningfulBody =
    singleAktif &&
    single.isi &&
    single.isi.toLowerCase() !== 'belum ada pengumuman.';

  return {
    primary: single,
    items: hasMeaningfulBody ? [single] : [],
  };
}

function getScopedDoneStorageKeys(userEmail) {
  const cleanEmail = normalizeEmail(userEmail);
  const scope = cleanEmail || 'guest';
  return {
    doneStorageKey: cleanEmail ? `tugas_done_${cleanEmail}` : 'tugas_done_guest',
    doneMapKey: `sifp013_tugas_done_v3_${scope}`,
  };
}

function readMergedDoneIds(doneStorageKey, doneMapKey) {
  const doneSet = new Set();

  const rawMap = readStorageJson(doneMapKey, null);
  const hasStructuredMap =
    rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) && Object.keys(rawMap).length > 0;

  if (hasStructuredMap) {
    Object.entries(rawMap).forEach(([id, entry]) => {
      if (!id || FORBIDDEN_KEYS.has(id)) return;
      if (entry === true || (entry && typeof entry === 'object' && entry.done === true)) {
        doneSet.add(String(id));
      }
    });
    return Array.from(doneSet);
  }

  const legacyList = readStorageJson(doneStorageKey, []);
  if (Array.isArray(legacyList)) {
    legacyList.forEach((id) => {
      const cleanId = String(id ?? '').trim();
      if (cleanId && !FORBIDDEN_KEYS.has(cleanId)) {
        doneSet.add(cleanId);
      }
    });
  }

  return Array.from(doneSet);
}

function readDirtyDoneEntries(doneMapKey) {
  const rawMap = readStorageJson(doneMapKey, null);
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const dirty = {};
  Object.entries(rawMap).forEach(([id, entry]) => {
    if (!id || FORBIDDEN_KEYS.has(id)) return;
    if (entry && typeof entry === 'object' && entry.dirty === true) {
      dirty[String(id)] = Boolean(entry.done);
    }
  });
  return dirty;
}

function persistMergedDoneIds(
  doneStorageKey,
  doneMapKey,
  nextIds,
  toggledId = null,
  isDone = null,
  markDirty = false
) {
  const cleanIds = Array.from(
    new Set(
      (Array.isArray(nextIds) ? nextIds : [])
        .map((id) => String(id ?? '').trim())
        .filter((id) => id && !FORBIDDEN_KEYS.has(id))
    )
  );
  const nowIso = new Date().toISOString();

  writeStorageJson(doneStorageKey, cleanIds);

  const existingMap = readStorageJson(doneMapKey, null);
  const nextMap = {};
  if (existingMap && typeof existingMap === 'object' && !Array.isArray(existingMap)) {
    Object.entries(existingMap).forEach(([k, val]) => {
      if (!k || FORBIDDEN_KEYS.has(k)) return;
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        nextMap[k] = {
          done: cleanIds.includes(k),
          updatedAt: typeof val.updatedAt === 'string' ? val.updatedAt : nowIso,
          ...(markDirty === false ? {} : val.dirty ? { dirty: true } : {}),
        };
      }
    });
  }

  cleanIds.forEach((id) => {
    if (!nextMap[id] || !nextMap[id].done) {
      nextMap[id] = { done: true, updatedAt: nowIso };
    }
  });

  if (toggledId && !FORBIDDEN_KEYS.has(String(toggledId))) {
    nextMap[String(toggledId)] = {
      done: Boolean(isDone),
      updatedAt: nowIso,
      ...(markDirty ? { dirty: true } : {}),
    };
  }

  writeStorageJson(doneMapKey, nextMap);
  return cleanIds;
}

function resolveSubmissionButton(tugasItem) {
  if (!tugasItem || typeof tugasItem !== 'object') return null;

  const rawUrl =
    tugasItem.link_kumpul ||
    tugasItem.link_pengumpulan ||
    tugasItem.link ||
    tugasItem.url ||
    tugasItem.tautan ||
    '';
  const cleanUrl = sanitizeHttpUrl(rawUrl, { httpsOnly: true });
  const rawLabel = sanitizePlainText(tugasItem.label || '', { maxLen: 32 });
  const cleanLabel = rawLabel && rawLabel.toUpperCase() !== 'MENTARI' ? rawLabel : '';
  const kategoriUpper = String(tugasItem.kategori || 'MENTARI')
    .trim()
    .toUpperCase();
  const jenisKumpulLower = String(tugasItem.jenis_kumpul || '').trim().toLowerCase();

  if (cleanUrl) {
    if (cleanUrl.toLowerCase().includes('mentari.unpam.ac.id')) {
      return {
        href: cleanUrl,
        label: cleanLabel || 'Mentari',
        icon: BookOpen,
      };
    }
    return {
      href: cleanUrl,
      label: cleanLabel || 'Kumpul',
      icon: ExternalLink,
    };
  }

  if (kategoriUpper === 'MENTARI' || jenisKumpulLower === 'mentari') {
    return {
      href: 'https://mentari.unpam.ac.id/',
      label: 'Mentari',
      icon: BookOpen,
    };
  }

  return null;
}

function sanitizeRandomListForStorage(list, isGuest, ownNim = '') {
  if (!Array.isArray(list)) return [];
  const cleanOwnNim = String(ownNim || '').trim();
  return list.slice(0, 15).map((item) => ({
    id: String(item?.id ?? ''),
    judul: sanitizePlainText(item?.judul || 'Kelompok', { maxLen: 120 }),
    created_at: item?.created_at || null,
    groups: Array.isArray(item?.groups)
      ? item.groups.map((g, idx) => ({
          nomor: Number(g?.nomor) || idx + 1,
          namaKelompok: sanitizePlainText(
            g?.namaKelompok || `Kelompok ${Number(g?.nomor) || idx + 1}`,
            { maxLen: 80 }
          ),
          anggota: Array.isArray(g?.anggota)
            ? g.anggota.map((a) => {
                const rawNim = String(a?.nim || '').trim();
                const safeNim = !rawNim
                  ? ''
                  : !isGuest || (cleanOwnNim && rawNim === cleanOwnNim)
                  ? rawNim
                  : maskNim(rawNim);
                return {
                  nama: sanitizePlainText(a?.nama || '', { maxLen: 100 }),
                  nim: safeNim,
                  isLeader: Boolean(a?.isLeader),
                };
              })
            : [],
        }))
      : [],
  }));
}

function getViewportSize() {
  if (typeof window === 'undefined') return { width: 1280, height: 800 };
  const width = document.documentElement?.clientWidth || window.innerWidth;
  const height = document.documentElement?.clientHeight || window.innerHeight;
  return { width, height };
}

function getDefaultWidgetPos(viewport = null, pwaVisible = false) {
  const { width, height } = viewport || getViewportSize();
  const isMobile = width < 768;
  const marginX = width < 640 ? 18 : 28;
  const marginBottom = isMobile ? (pwaVisible ? 188 : 104) : 28;
  return {
    x: Math.max(16, width - WIDGET_BTN_SIZE - marginX),
    y: Math.max(76, height - WIDGET_BTN_SIZE - marginBottom),
  };
}

function clampWidgetPos(x, y, viewport = null) {
  const { width, height } = viewport || getViewportSize();
  const isMobile = width < 768;
  const minX = 16;
  const maxX = Math.max(minX, width - WIDGET_BTN_SIZE - 16);
  const minY = 76;
  const maxY = Math.max(minY, height - WIDGET_BTN_SIZE - (isMobile ? 100 : 24));
  return {
    x: Math.min(Math.max(minX, Math.round(x)), maxX),
    y: Math.min(Math.max(minY, Math.round(y)), maxY),
  };
}

function readSavedWidgetPos() {
  const raw = readStorageJson(QUICK_WIDGET_POS_KEY, null);
  if (raw && typeof raw.x === 'number' && typeof raw.y === 'number') {
    return clampWidgetPos(raw.x, raw.y);
  }
  return null;
}

function parseStartMinutes(jamStr) {
  if (!jamStr || !String(jamStr).includes('-')) return null;
  const startPart = String(jamStr).split('-')[0]?.trim();
  if (!startPart) return null;
  const match = startPart.match(/(\d{1,2})[:.](\d{2})/);
  if (!match) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

function parseEndMinutes(jamStr) {
  if (!jamStr || !String(jamStr).includes('-')) return null;
  const endPart = String(jamStr).split('-')[1]?.trim();
  if (!endPart) return null;
  const match = endPart.match(/(\d{1,2})[:.](\d{2})/);
  if (!match) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

function buildJadwalIcsContent(jadwalItems, kodeKelas, aktifSmt) {
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const dtStamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(
    now.getUTCDate()
  )}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//Portal ${escapeIcsText(kodeKelas)}//Jadwal Kuliah//ID`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(`Jadwal ${kodeKelas} SMT ${aktifSmt}`)}`,
    'X-WR-TIMEZONE:Asia/Jakarta',
  ];

  (Array.isArray(jadwalItems) ? jadwalItems : []).forEach((item, idx) => {
    const dayMeta = HARI_TO_ICS[normalizeDayName(item.hari)];
    const startMin = parseStartMinutes(item.jam);
    const endMin = parseEndMinutes(item.jam);
    if (!dayMeta || startMin === null) return;

    const resolvedEnd = endMin !== null && endMin > startMin ? endMin : startMin + 100;
    const baseDate = new Date();
    const diffDays = (dayMeta.jsDay - baseDate.getDay() + 7) % 7;
    baseDate.setDate(baseDate.getDate() + diffDays);

    const y = baseDate.getFullYear();
    const m = pad(baseDate.getMonth() + 1);
    const d = pad(baseDate.getDate());
    const sh = pad(Math.floor(startMin / 60));
    const sm = pad(startMin % 60);
    const eh = pad(Math.floor(resolvedEnd / 60));
    const em = pad(resolvedEnd % 60);

    const descParts = [
      item.dosen ? `Dosen: ${item.dosen}` : null,
      item.status_kelas ? `Status: ${item.status_kelas}` : null,
      item.catatan_kelas ? `Catatan: ${item.catatan_kelas}` : null,
    ].filter(Boolean);

    lines.push(
      'BEGIN:VEVENT',
      `UID:jadwal-${escapeIcsText(String(item.id || idx))}@sysverse.site`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART;TZID=Asia/Jakarta:${y}${m}${d}T${sh}${sm}00`,
      `DTEND;TZID=Asia/Jakarta:${y}${m}${d}T${eh}${em}00`,
      `RRULE:FREQ=WEEKLY;BYDAY=${dayMeta.byday};COUNT=16`,
      `SUMMARY:${escapeIcsText(item.matkul || 'Kuliah')}`,
      `LOCATION:${escapeIcsText(item.ruang ? `Ruang ${item.ruang}` : 'Kampus UNPAM')}`,
      `DESCRIPTION:${escapeIcsText(descParts.join(' | '))}`,
      'END:VEVENT'
    );
  });

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function normalizeStatus(status) {
  if (status === 'Sedang Aktif') return 'On Progress';
  if (status === 'Akan Datang') return 'Coming Soon';
  if (status === 'Dibatalkan') return 'Cancelled';
  return status || 'On Progress';
}

function normalizeBentukLabel(rawLabel) {
  const clean = (rawLabel || '').trim();
  if (!clean || clean.toUpperCase() === 'MENTARI') return 'Digital/Online';
  return clean;
}

function getDeadlineBadge(deadlineStr) {
  if (!deadlineStr) {
    return {
      text: 'Terjadwal',
      tone: 'normal',
      cls: 'bg-[var(--bg-muted)] text-[var(--text-primary)] border border-[var(--border-solid)]',
    };
  }
  const now = new Date();
  const target = new Date(deadlineStr);
  if (Number.isNaN(target.getTime())) {
    return {
      text: 'Terjadwal',
      tone: 'normal',
      cls: 'bg-[var(--bg-muted)] text-[var(--text-primary)] border border-[var(--border-solid)]',
    };
  }
  const diffMs = target - now;
  if (diffMs < 0) {
    return { text: 'Terlewat', tone: 'overdue', cls: 'badge-danger glow-badge-urgent-rose' };
  }
  const diffHours = diffMs / (1000 * 60 * 60);
  if (diffHours <= 24) {
    return {
      text: diffHours <= 6 ? 'Mendesak' : 'Hari Ini',
      tone: 'urgent',
      cls: 'badge-warning glow-badge-urgent-amber',
    };
  }
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays === 1) {
    return { text: 'Besok', tone: 'soon', cls: 'badge-warning' };
  }
  return {
    text: `H-${diffDays}`,
    tone: 'normal',
    cls: 'badge-royal',
  };
}

function getTugasScheduleBadge(tugasItem) {
  const now = new Date();
  if (tugasItem?.tanggal_mulai) {
    const startDate = new Date(tugasItem.tanggal_mulai);
    if (!Number.isNaN(startDate.getTime()) && startDate > now) {
      return {
        text: `Mulai ${startDate.toLocaleDateString('id-ID', {
          day: 'numeric',
          month: 'short',
          timeZone: 'Asia/Jakarta',
        })}`,
        tone: 'future',
        cls: 'badge-indigo',
      };
    }
  }
  return getDeadlineBadge(tugasItem?.deadline);
}

function formatCompactDeadline(deadlineStr) {
  if (!deadlineStr) return '';
  const d = new Date(deadlineStr);
  if (Number.isNaN(d.getTime())) return '';
  try {
    const tanggal = new Intl.DateTimeFormat('id-ID', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'Asia/Jakarta',
    }).format(d);
    const jam = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Jakarta',
    }).format(d);
    return `${tanggal} · ${jam} WIB`;
  } catch {
    const tanggal = d.toLocaleDateString('id-ID', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
    const jam = d.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return `${tanggal} · ${jam} WIB`;
  }
}

function formatWibDateTimeShort(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Jakarta',
    }).format(d);
  } catch {
    return d.toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}

// Prioritas otomatis tugas paling mendesak: overdue -> <24j -> mendatang
function selectUpcomingTugasList(allTugas, targetSmt, doneIds) {
  const nowMs = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const doneSet = new Set((doneIds || []).map(String));
  const undoneSmt = (allTugas || []).filter(
    (t) => Number(t.semester) === Number(targetSmt) && !doneSet.has(String(t.id))
  );

  const overdue = [];
  const urgent24h = [];
  const upcoming = [];

  for (const item of undoneSmt) {
    const deadlineMs = item.deadline ? new Date(item.deadline).getTime() : Number.NaN;
    if (!Number.isNaN(deadlineMs)) {
      if (deadlineMs < nowMs) {
        overdue.push(item);
      } else if (deadlineMs - nowMs <= dayMs) {
        urgent24h.push(item);
      } else {
        upcoming.push(item);
      }
    } else {
      upcoming.push(item);
    }
  }

  return [...overdue, ...urgent24h, ...upcoming].slice(0, 6);
}

function getKelasStatusBadge(statusKelas) {
  if (statusKelas === 'Online') {
    return {
      label: 'Online',
      cls: 'badge-info',
      icon: <Wifi className="w-3 h-3" />,
    };
  }
  if (statusKelas === 'Diliburkan') {
    return {
      label: 'Diliburkan',
      cls: 'badge-danger',
      icon: <Ban className="w-3 h-3" />,
    };
  }
  return null;
}

function readBerandaCache() {
  const raw = readSecureStorageJson(BERANDA_CACHE_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const rawAnn = raw.pengumumanRaw || raw.pengumuman || null;
  const parsedAnn = normalizePengumumanPayload(rawAnn);

  return {
    totalMahasiswa: typeof raw.totalMahasiswa === 'number' ? raw.totalMahasiswa : 0,
    aktifSmt: Number(raw.aktifSmt) || PORTAL_IDENTITY.activeSemester,
    jadwalList: Array.isArray(raw.jadwalList) ? raw.jadwalList : [],
    onProgressKegiatan: Array.isArray(raw.onProgressKegiatan) ? raw.onProgressKegiatan : [],
    makrabStats:
      raw.makrabStats && typeof raw.makrabStats === 'object'
        ? {
            total: Number(raw.makrabStats.total) || 0,
            lunas: Number(raw.makrabStats.lunas) || 0,
            dp: Number(raw.makrabStats.dp) || 0,
          }
        : { total: 0, lunas: 0, dp: 0 },
    makrabStatus: raw.makrabStatus ? normalizeStatus(raw.makrabStatus) : 'On Progress',
    randomList: Array.isArray(raw.randomList)
      ? raw.randomList
      : raw.latestRandom
      ? [raw.latestRandom]
      : [],
    allTugasList: Array.isArray(raw.allTugasList) ? raw.allTugasList : [],
    upcomingTugas: Array.isArray(raw.upcomingTugas) ? raw.upcomingTugas : [],
    pengumuman: parsedAnn.primary,
    pengumumanItems: parsedAnn.items,
    pengumumanRaw: rawAnn,
  };
}

function findUserGroupInSession(sessionItem, profilMhs) {
  if (!sessionItem || !profilMhs) return null;
  return (sessionItem.groups || []).find((g) =>
    (g.anggota || []).some(
      (a) =>
        (a.nim && a.nim === profilMhs.nim) ||
        a.nama?.trim().toLowerCase() === profilMhs.nama?.trim().toLowerCase()
    )
  );
}

function getOrCreatePresenceKey(userId, userEmail) {
  if (userId) return `user:${userId}`;
  const cleanEmail = normalizeEmail(userEmail);
  if (cleanEmail) return `email:${cleanEmail}`;
  try {
    let tabKey = sessionStorage.getItem('sifp013_presence_tab_key');
    if (!tabKey) {
      tabKey = `guest:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem('sifp013_presence_tab_key', tabKey);
    }
    return tabKey;
  } catch {
    return `guest:${Math.random().toString(36).slice(2, 8)}`;
  }
}

/**
 * Wrapper baris tugas dengan gestur Swipe-to-Complete (geser kanan) untuk layar sentuh mobile.
 * Menggerakkan DOM via transform: translate3d(...) & opacity tanpa useState di touchmove.
 */
const SwipeableTugasRow = memo(function SwipeableTugasRow({
  disabled = false,
  isDone = false,
  onSwipeComplete,
  onHorizontalSwipeChange,
  children,
}) {
  const contentRef = useRef(null);
  const revealRef = useRef(null);
  const gestureRef = useRef({
    active: false,
    lockedHorizontal: false,
    cancelled: false,
    startX: 0,
    startY: 0,
    dx: 0,
  });

  const resetVisuals = useCallback(() => {
    if (contentRef.current) {
      contentRef.current.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      contentRef.current.style.transform = 'translate3d(0, 0, 0)';
    }
    if (revealRef.current) {
      revealRef.current.style.transition = 'opacity 160ms ease';
      revealRef.current.style.opacity = '0';
    }
  }, []);

  const handleTouchStart = (e) => {
    if (disabled || isDone || e.touches.length !== 1) return;
    gestureRef.current = {
      active: true,
      lockedHorizontal: false,
      cancelled: false,
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      dx: 0,
    };
  };

  const handleTouchMove = (e) => {
    const g = gestureRef.current;
    if (!g.active || g.cancelled || e.touches.length !== 1) return;

    const dx = e.touches[0].clientX - g.startX;
    const dy = e.touches[0].clientY - g.startY;

    if (!g.lockedHorizontal) {
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
        g.cancelled = true;
        return;
      }
      if (dx > 12 && dx > Math.abs(dy) * 1.25) {
        g.lockedHorizontal = true;
        onHorizontalSwipeChange?.(true);
        if (contentRef.current) contentRef.current.style.transition = 'none';
        if (revealRef.current) revealRef.current.style.transition = 'none';
      } else {
        return;
      }
    }

    const clampedDx = Math.max(0, Math.min(132, dx));
    g.dx = clampedDx;
    const progress = Math.min(1, clampedDx / SWIPE_COMPLETE_THRESHOLD_PX);

    if (contentRef.current) {
      contentRef.current.style.transform = `translate3d(${Math.round(clampedDx)}px, 0, 0)`;
    }
    if (revealRef.current) {
      revealRef.current.style.opacity = `${progress.toFixed(2)}`;
    }
  };

  const handleTouchEnd = () => {
    const g = gestureRef.current;
    if (!g.active) return;
    const shouldTrigger = g.lockedHorizontal && !g.cancelled && g.dx >= SWIPE_COMPLETE_THRESHOLD_PX;
    const wasLocked = g.lockedHorizontal;

    g.active = false;
    g.lockedHorizontal = false;
    g.cancelled = false;
    g.dx = 0;

    if (wasLocked) {
      onHorizontalSwipeChange?.(false);
    }
    resetVisuals();

    if (shouldTrigger) {
      onSwipeComplete?.();
    }
  };

  return (
    <div
      className="swipe-task-shell rounded-xl"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      {!disabled && !isDone && (
        <div ref={revealRef} aria-hidden="true" className="swipe-task-reveal-emerald rounded-xl">
          <span className="inline-flex items-center gap-1.5 text-xs font-extrabold">
            <Check className="w-4 h-4" />
            <span>Selesai</span>
          </span>
        </div>
      )}
      <div ref={contentRef} className="relative z-10">
        {children}
      </div>
    </div>
  );
});

export default function Beranda({
  userEmail,
  userId,
  isAdmin,
  profilMhs = null,
  authMeta = {},
  setActiveTab,
  onOpenThread,
  showConfirm = null,
  showAlert = null,
}) {
  const portalCtx = usePortalData();
  const ctxRandomizerHistory = portalCtx?.randomizerHistory;
  const ctxRandomizerStatus = portalCtx?.randomizerRealtimeStatus;
  const ctxRefreshRandomizerData = portalCtx?.refreshRandomizerData;
  const ctxDoneTugasIds = portalCtx?.doneTugasIds;
  const semesterLifecycle = portalCtx?.semesterLifecycle || { isHolidayMode: false };
  const activeNotices = portalCtx?.activeNotices || [];
  const academicMilestones = portalCtx?.academicMilestones || [];
  const hasPortalRandomizerSync = Array.isArray(ctxRandomizerHistory);
  const showAlertRef = useRef(showAlert);
  showAlertRef.current = showAlert;
  const isGuest = !userEmail;
  const validUserId =
    userId && UUID_PATTERN.test(String(userId).trim()) ? String(userId).trim() : null;
  const annReadScope = validUserId || normalizeEmail(userEmail) || 'guest';
  const initialCache = useMemo(() => readBerandaCache(), []);
  const cacheMemoryRef = useRef(initialCache || {});
  const infoRateLimiterRef = useRef(createActionRateLimiter(1500));
  const isMountedRef = useRef(true);
  const modalBackdropRef = useRef(null);
  const modalBackdropMouseDownRef = useRef(false);
  const prevModalFocusRef = useRef(null);
  const modalCardRef = useRef(null);
  const modalSwipeRef = useRef({ active: false, startY: 0, startX: 0, deltaY: 0 });
  const taskHorizontalSwipeRef = useRef(false);
  const overlayHistoryPushedRef = useRef(false);
  const annMenuRef = useRef(null);
  const annShareTimerRef = useRef(null);

  const [hasVisibleSeminar, setHasVisibleSeminar] = useState(true);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [pwaBannerVisible, setPwaBannerVisible] = useState(false);

  // Deteksi banner Install PWA agar FAB Menu Cepat otomatis naik bebas tabrakan di mobile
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

  const [jadwalCollapseExpanded, setJadwalCollapseExpanded] = useState(false);

  const [loading, setLoading] = useState(!initialCache && isSupabaseConfigured);
  const [nowTimestamp, setNowTimestamp] = useState(() => Date.now());
  const [onlineCount, setOnlineCount] = useState(1);
  const [totalMahasiswa, setTotalMahasiswa] = useState(initialCache?.totalMahasiswa || 0);
  const [aktifSmt, setAktifSmt] = useState(
    () =>
      Number(portalCtx?.aktifSmt) ||
      initialCache?.aktifSmt ||
      PORTAL_IDENTITY.activeSemester
  );
  const [jadwalList, setJadwalList] = useState(initialCache?.jadwalList || []);
  const [scheduleTab, setScheduleTab] = useState('auto');
  const [onProgressKegiatan, setOnProgressKegiatan] = useState(
    initialCache?.onProgressKegiatan || []
  );
  const [makrabStats, setMakrabStats] = useState(
    initialCache?.makrabStats || { total: 0, lunas: 0, dp: 0 }
  );
  const [makrabStatus, setMakrabStatus] = useState(() => {
    try {
      const cached = localStorage.getItem(MAKRAB_STATUS_CACHE_KEY);
      return cached ? normalizeStatus(cached) : initialCache?.makrabStatus || 'On Progress';
    } catch {
      return initialCache?.makrabStatus || 'On Progress';
    }
  });
  const [fallbackRandomList, setFallbackRandomList] = useState(() =>
    sanitizeRandomListForStorage(
      initialCache?.randomList || [],
      isGuest,
      profilMhs?.nim || ''
    )
  );
  const [freshKelompokId, setFreshKelompokId] = useState('');
  const [refreshingKelompok, setRefreshingKelompok] = useState(false);
  const freshKelompokTimerRef = useRef(null);

  const randomList = useMemo(() => {
    const source = hasPortalRandomizerSync ? ctxRandomizerHistory : fallbackRandomList;
    return sanitizeRandomListForStorage(source, isGuest, profilMhs?.nim || '');
  }, [hasPortalRandomizerSync, ctxRandomizerHistory, fallbackRandomList, isGuest, profilMhs?.nim]);
  const [allTugasList, setAllTugasList] = useState(initialCache?.allTugasList || []);
  const [upcomingTugas, setUpcomingTugas] = useState(initialCache?.upcomingTugas || []);

  // State Time-Bounded Notice dismissal tick
  const [noticeDismissTick, setNoticeDismissTick] = useState(0);

  const { doneStorageKey, doneMapKey } = useMemo(
    () => getScopedDoneStorageKeys(userEmail),
    [userEmail]
  );

  const [doneTugasIds, setDoneTugasIds] = useState(() =>
    readMergedDoneIds(doneStorageKey, doneMapKey)
  );
  const latestDoneIdsRef = useRef(doneTugasIds);
  latestDoneIdsRef.current = doneTugasIds;
  const tugasSyncSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (freshKelompokTimerRef.current) {
        window.clearTimeout(freshKelompokTimerRef.current);
      }
      if (annShareTimerRef.current) {
        window.clearTimeout(annShareTimerRef.current);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('sifp013-fab-state', { detail: { open: false } }));
      }
    };
  }, []);

  // Pantau status online/offline untuk menonaktifkan mutasi tanpa menghapus teks draf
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

  // Deteksi keyboard virtual di mobile agar FAB Akses Cepat tidak menutupi input/tombol Kirim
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

  // Sinkronisasi checklist tugas dari storage scoped maupun PortalContext
  useEffect(() => {
    const nextIds = readMergedDoneIds(doneStorageKey, doneMapKey);
    if (Array.isArray(ctxDoneTugasIds) && ctxDoneTugasIds.length > 0 && !isGuest) {
      const merged = Array.from(new Set([...nextIds, ...ctxDoneTugasIds.map(String)]));
      setDoneTugasIds(merged);
      latestDoneIdsRef.current = merged;
      return;
    }
    setDoneTugasIds(nextIds);
    latestDoneIdsRef.current = nextIds;
  }, [doneStorageKey, doneMapKey, ctxDoneTugasIds, isGuest]);

  useEffect(() => {
    setUpcomingTugas(selectUpcomingTugasList(allTugasList, aktifSmt, doneTugasIds));
  }, [allTugasList, aktifSmt, doneTugasIds]);

  // State Papan Pengumuman (judul default "Pengumuman SIFP013" utuh tanpa prefiks 04)
  const [rawPengumumanData, setRawPengumumanData] = useState(
    () => initialCache?.pengumumanRaw || null
  );
  const rawPengumumanRef = useRef(rawPengumumanData);
  rawPengumumanRef.current = rawPengumumanData;

  const [pengumuman, setPengumuman] = useState(
    initialCache?.pengumuman || {
      id: 'ann-primary',
      judul: 'Pengumuman SIFP013',
      isi: 'Belum ada pengumuman.',
      prioritas: 'Info',
      link_tautan: '',
      updatedAt: null,
    }
  );
  const [pengumumanItems, setPengumumanItems] = useState(
    () => initialCache?.pengumumanItems || []
  );
  const [activeAnnIndex, setActiveAnnIndex] = useState(0);
  const [readAnnIds, setReadAnnIds] = useState(() => readReadAnnouncementIds(annReadScope));
  const [annMenuOpen, setAnnMenuOpen] = useState(false);
  const [annSharedDone, setAnnSharedDone] = useState(false);
  const [isEditingInfo, setIsEditingInfo] = useState(false);
  const [editJudul, setEditJudul] = useState('');
  const [editIsi, setEditIsi] = useState('');
  const [savingInfo, setSavingInfo] = useState(false);

  // Evaluasi ulang jadwal tayang/kedaluwarsa pengumuman tiap ticker WIB (60 detik)
  useEffect(() => {
    if (!rawPengumumanData) return;
    const parsed = normalizePengumumanPayload(rawPengumumanData, nowTimestamp);
    setPengumuman(parsed.primary);
    setPengumumanItems(parsed.items);
  }, [rawPengumumanData, nowTimestamp]);

  useEffect(() => {
    setReadAnnIds(readReadAnnouncementIds(annReadScope));
  }, [annReadScope]);

  useEffect(() => {
    if (!annMenuOpen) return undefined;
    const handleOutside = (e) => {
      if (annMenuRef.current && !annMenuRef.current.contains(e.target)) {
        setAnnMenuOpen(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setAnnMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [annMenuOpen]);

  const safeAnnIndex =
    pengumumanItems.length > 0 ? Math.min(activeAnnIndex, pengumumanItems.length - 1) : 0;
  const activeAnn = pengumumanItems[safeAnnIndex] || pengumuman;
  const isActiveAnnUnread = Boolean(
    pengumumanItems.length > 0 && activeAnn?.id && !readAnnIds.includes(String(activeAnn.id))
  );

  // Time-Bounded Notice aktif (pisahkan modal 1x vs strip tipis)
  const { visibleModalNotice, visibleStripNotice } = useMemo(() => {
    void noticeDismissTick;
    const unDismissed = (Array.isArray(activeNotices) ? activeNotices : []).filter(
      (n) => !isNoticeDismissed(n.id, nowTimestamp)
    );
    const modal = unDismissed.find((n) => n.tipe === 'modal') || null;
    const strip = unDismissed.find((n) => n.tipe !== 'modal') || null;
    return { visibleModalNotice: modal, visibleStripNotice: strip };
  }, [activeNotices, nowTimestamp, noticeDismissTick]);

  // 1 Agenda Akademik terdekat untuk Open Canvas Beranda
  const nearestMilestone = useMemo(() => {
    const list = Array.isArray(academicMilestones) ? academicMilestones : [];
    const liveOrUpcoming = list.filter((m) => m.status !== 'ended');
    return liveOrUpcoming[0] || null;
  }, [academicMilestones]);

  // State Draggable Floating Akses Cepat
  const [floatingOpen, setFloatingOpen] = useState(false);
  const [floatingTab, setFloatingTab] = useState('polling');
  const [viewportSize, setViewportSize] = useState(() => getViewportSize());
  const [savedWidgetPos, setSavedWidgetPos] = useState(() => readSavedWidgetPos());
  const [isDraggingWidget, setIsDraggingWidget] = useState(false);
  const floatingRef = useRef(null);
  const dragInfoRef = useRef({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    latestPos: null,
  });

  // Beri tahu App.jsx saat panel FAB terbuka agar Pop-Up Install PWA tersembunyi sementara
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('sifp013-fab-state', { detail: { open: floatingOpen } }));
  }, [floatingOpen]);

  const resolvedWidgetPos = useMemo(
    () =>
      savedWidgetPos
        ? clampWidgetPos(savedWidgetPos.x, savedWidgetPos.y, viewportSize)
        : getDefaultWidgetPos(viewportSize, pwaBannerVisible),
    [savedWidgetPos, viewportSize, pwaBannerVisible]
  );

  // State Gallery Kelompok di Akses Cepat
  const [activeKelompokIndex, setActiveKelompokIndex] = useState(0);
  const kelompokSwipeRef = useRef({
    startX: null,
    moved: false,
  });

  // State Pop-up Modal Detail
  const [quickDetailModal, setQuickDetailModal] = useState(null);
  const [modalKelompokIndex, setModalKelompokIndex] = useState(0);
  const [kelompokSearch, setKelompokSearch] = useState('');
  const deferredKelompokSearch = useDeferredValue(kelompokSearch);
  const [modalJadwalHari, setModalJadwalHari] = useState('Semua');
  const [modalTugasKategori, setModalTugasKategori] = useState('Semua');
  const [modalTugasStatusFilter, setModalTugasStatusFilter] = useState('Semua');

  const aktifSmtRef = useRef(aktifSmt);
  aktifSmtRef.current = aktifSmt;
  const lastFetchRef = useRef(0);
  const isRefreshingRef = useRef(false);
  const presenceChannelRef = useRef(null);

  useEffect(() => {
    if (portalCtx?.aktifSmt && Number(portalCtx.aktifSmt) !== Number(aktifSmt)) {
      setAktifSmt(Number(portalCtx.aktifSmt));
    }
  }, [portalCtx?.aktifSmt, aktifSmt]);

  const showForumWidget =
    isAdmin ||
    (typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('modul_forum')
      : true);

  const showSeminarWidget =
    isAdmin ||
    (typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('modul_seminar')
      : true);

  const showKegiatanWidget =
    isAdmin ||
    (typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('modul_kegiatan')
      : true);

  const showRandomizerWidget =
    isAdmin ||
    (typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('modul_randomizer')
      : true);

  const showKnowledgeHub = Boolean(
    typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('knowledge_hub')
      : false
  );

  const visibleFloatingTabs = useMemo(
    () =>
      FLOATING_TABS.filter((tab) => {
        if (tab.id === 'event') return showKegiatanWidget;
        if (tab.id === 'kelompok') return showRandomizerWidget;
        return true;
      }),
    [showKegiatanWidget, showRandomizerWidget]
  );

  useEffect(() => {
    if (!visibleFloatingTabs.some((t) => t.id === floatingTab)) {
      setFloatingTab(visibleFloatingTabs[0]?.id || 'polling');
    }
  }, [visibleFloatingTabs, floatingTab]);

  const kodeKelasDinamis = PORTAL_IDENTITY.formatClassCode(aktifSmt);
  const customAvatar = profilMhs?.avatar_url || authMeta?.avatar_url || '';

  // Satu sumber kapitalisasi display_name lintas-komponen (identik dengan Navbar & Forum)
  const displayName = useMemo(() => {
    if (isGuest) return `Tamu ${kodeKelasDinamis}`;
    return resolveCanonicalDisplayName(
      profilMhs,
      authMeta,
      userEmail,
      isAdmin ? 'Administrator' : 'Mahasiswa',
      { maxLen: 60 }
    );
  }, [isGuest, kodeKelasDinamis, profilMhs, authMeta, userEmail, isAdmin]);

  const heroTimeTheme = useMemo(
    () => getHeroTimeOfDayTheme(nowTimestamp),
    [nowTimestamp]
  );

  const presenceTrackPayloadRef = useRef({
    user: displayName,
    role: isAdmin ? 'admin' : isGuest ? 'guest' : 'mhs',
  });
  presenceTrackPayloadRef.current = {
    user: displayName,
    role: isAdmin ? 'admin' : isGuest ? 'guest' : 'mhs',
  };

  // Sinkronisasi waktu berjalan per menit (paused saat tab tersembunyi)
  useEffect(() => {
    const syncNow = () => {
      if (!document.hidden) {
        setNowTimestamp(Date.now());
      }
    };
    const timer = window.setInterval(syncNow, 60000);
    document.addEventListener('visibilitychange', syncNow, { passive: true });
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', syncNow);
    };
  }, []);

  // Supabase Realtime Presence untuk hitung user online (jeda 60ms StrictMode guard)
  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;

    let cancelled = false;
    let presenceChannel = null;

    const joinTimer = window.setTimeout(() => {
      if (cancelled || !isMountedRef.current) return;
      const presenceKey = getOrCreatePresenceKey(validUserId, userEmail);
      presenceChannel = supabase.channel('online-kelas-sifp013', {
        config: {
          presence: { key: presenceKey },
        },
      });
      presenceChannelRef.current = presenceChannel;

      presenceChannel
        .on('presence', { event: 'sync' }, () => {
          if (!isMountedRef.current || cancelled || !presenceChannel) return;
          const state = presenceChannel.presenceState();
          const count = Object.keys(state).length;
          setOnlineCount(Math.max(1, count));
        })
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED' && !cancelled && presenceChannel) {
            await presenceChannel
              .track({
                ...presenceTrackPayloadRef.current,
                online_at: new Date().toISOString(),
              })
              .catch(() => {});
          }
        });
    }, STRICT_MODE_JOIN_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      if (presenceChannelRef.current === presenceChannel) {
        presenceChannelRef.current = null;
      }
      if (presenceChannel) {
        supabase.removeChannel(presenceChannel);
      }
    };
  }, [validUserId, userEmail]);

  useEffect(() => {
    const channel = presenceChannelRef.current;
    if (channel && channel.state === 'joined') {
      channel
        .track({
          ...presenceTrackPayloadRef.current,
          online_at: new Date().toISOString(),
        })
        .catch(() => {});
    }
  }, [displayName, isAdmin, isGuest]);

  // Auto-clamp posisi floating widget saat ukuran layar berubah
  useEffect(() => {
    const handleViewportResize = createThrottledFn(() => {
      const nextViewport = getViewportSize();
      setViewportSize(nextViewport);
      setSavedWidgetPos((prev) =>
        prev ? clampWidgetPos(prev.x, prev.y, nextViewport) : null
      );
    }, 120);

    window.addEventListener('resize', handleViewportResize, { passive: true });
    window.addEventListener('orientationchange', handleViewportResize, { passive: true });
    return () => {
      handleViewportResize.cancel();
      window.removeEventListener('resize', handleViewportResize);
      window.removeEventListener('orientationchange', handleViewportResize);
    };
  }, []);

  // Tutup panel floating widget saat klik di luar atau tekan Escape
  useEffect(() => {
    if (!floatingOpen) return undefined;
    const handleOutsideClick = (e) => {
      if (floatingRef.current && !floatingRef.current.contains(e.target)) {
        setFloatingOpen(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape' && !quickDetailModal) {
        setFloatingOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [floatingOpen, quickDetailModal]);

  // Handler Drag & Tap untuk Floating Widget Button
  const handleWidgetPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Abaikan jika browser menolak pointer capture
    }
    dragInfoRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      originX: resolvedWidgetPos.x,
      originY: resolvedWidgetPos.y,
      latestPos: resolvedWidgetPos,
    };
  };

  const handleWidgetPointerMove = (e) => {
    const info = dragInfoRef.current;
    if (!info.active) return;

    const dx = e.clientX - info.startX;
    const dy = e.clientY - info.startY;

    if (!info.moved && Math.hypot(dx, dy) > 6) {
      info.moved = true;
      setIsDraggingWidget(true);
      setFloatingOpen(false);
    }

    if (info.moved) {
      const clamped = clampWidgetPos(info.originX + dx, info.originY + dy, viewportSize);
      info.latestPos = clamped;
      if (floatingRef.current) {
        floatingRef.current.style.left = `${clamped.x}px`;
        floatingRef.current.style.top = `${clamped.y}px`;
      }
    }
  };

  const handleWidgetPointerUp = (e) => {
    const info = dragInfoRef.current;
    if (!info.active) return;

    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Abaikan jika pointer sudah dilepas
    }

    const wasDragged = info.moved;
    const finalPos = info.latestPos;
    info.active = false;
    info.moved = false;
    setIsDraggingWidget(false);

    if (wasDragged && finalPos) {
      setSavedWidgetPos(finalPos);
      writeStorageJson(QUICK_WIDGET_POS_KEY, finalPos);
    } else {
      setFloatingOpen((prev) => !prev);
    }
  };

  const handleResetWidgetPos = () => {
    setSavedWidgetPos(null);
    removeStorageKey(QUICK_WIDGET_POS_KEY);
    showAlert?.('Posisi tombol direset.', 'info');
  };

  // Kontrak Event Quick Modal dari NotificationBell & Navbar
  const consumePendingQuickModal = useCallback(
    (explicitPayload = null) => {
      let payload = explicitPayload;
      if (!payload && typeof window !== 'undefined') {
        try {
          const raw = window.sessionStorage.getItem(PENDING_QUICK_MODAL_KEY);
          if (raw) {
            payload = JSON.parse(raw);
          }
        } catch {
          payload = null;
        }
      }

      if (typeof window !== 'undefined') {
        try {
          window.sessionStorage.removeItem(PENDING_QUICK_MODAL_KEY);
        } catch {
          // Abaikan
        }
      }

      if (!payload || typeof payload !== 'object') return;

      const rawType = String(payload.type || payload.kategori || '')
        .trim()
        .toLowerCase();

      setFloatingOpen(false);

      if (rawType === 'jadwal') {
        setModalJadwalHari(payload.hari || 'Semua');
        setQuickDetailModal({ type: 'jadwal' });
      } else if (rawType === 'tugas') {
        setModalTugasKategori(payload.subKategori || 'Semua');
        setModalTugasStatusFilter('Semua');
        setQuickDetailModal({ type: 'tugas' });
      } else if (rawType === 'kegiatan' || rawType === 'event') {
        setQuickDetailModal({ type: 'event' });
      } else if (rawType === 'kelompok' && showRandomizerWidget) {
        setModalKelompokIndex(0);
        setKelompokSearch(payload.query || '');
        setQuickDetailModal({ type: 'kelompok' });
      }
    },
    [showRandomizerWidget]
  );

  useEffect(() => {
    consumePendingQuickModal();

    const handleQuickModalEvent = (e) => {
      consumePendingQuickModal(e?.detail || null);
    };

    window.addEventListener('sifp013-open-quick-modal', handleQuickModalEvent);
    return () => {
      window.removeEventListener('sifp013-open-quick-modal', handleQuickModalEvent);
    };
  }, [consumePendingQuickModal]);

  // Sinkronisasi 1 entri history ringan + Back Android handler untuk quickDetailModal (pertahankan URL bersih History API)
  useEffect(() => {
    if (!quickDetailModal || typeof window === 'undefined') return undefined;

    const currentUrl = `${window.location.pathname}${window.location.search}` || '/';

    if (!overlayHistoryPushedRef.current) {
      overlayHistoryPushedRef.current = true;
      window.history.pushState(
        { route: 'beranda', overlay: 'beranda-detail' },
        '',
        currentUrl
      );
    }

    const handlePopState = () => {
      if (document.querySelector('[data-confirm-modal="true"]')) return;
      overlayHistoryPushedRef.current = false;
      setQuickDetailModal(null);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (overlayHistoryPushedRef.current) {
        overlayHistoryPushedRef.current = false;
        if (window.history.state?.overlay === 'beranda-detail') {
          window.history.replaceState({ route: 'beranda' }, '', currentUrl);
        }
      }
    };
  }, [quickDetailModal]);

  // Focus trap WCAG AA+, fokus awal, Escape, & cleanup scroll lock deterministik
  useEffect(() => {
    if (!quickDetailModal || typeof document === 'undefined') return undefined;

    const currentBackdrop = modalBackdropRef.current;
    prevModalFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      const card = modalCardRef.current;
      if (!card) return;
      const firstFocusable = card.querySelector(MODAL_FOCUSABLE_SELECTOR);
      if (firstFocusable instanceof HTMLElement) {
        firstFocusable.focus();
      } else {
        card.focus();
      }
    }, 30);

    const handleKeyDown = (e) => {
      if (
        document.querySelector(
          '[data-confirm-modal="true"], [data-avatar-lightbox="true"], [data-forum-lightbox="true"]'
        )
      ) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setQuickDetailModal(null);
        return;
      }

      if (e.key === 'Tab' && modalCardRef.current) {
        const focusables = modalCardRef.current.querySelectorAll(MODAL_FOCUSABLE_SELECTOR);
        if (focusables.length === 0) return;

        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);

      const otherActiveModals = Array.from(
        document.querySelectorAll('[data-portal-modal="true"], [data-confirm-modal="true"]')
      ).filter((el) => el !== currentBackdrop);

      if (otherActiveModals.length === 0) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      }

      if (
        prevModalFocusRef.current &&
        document.contains(prevModalFocusRef.current) &&
        typeof prevModalFocusRef.current.focus === 'function'
      ) {
        prevModalFocusRef.current.focus();
      }
    };
  }, [quickDetailModal]);

  // Gestur swipe-down pada header Bottom Sheet mobile (< md)
  const handleModalHeaderTouchStart = (e) => {
    if (typeof window === 'undefined' || window.innerWidth >= 768) return;
    if (taskHorizontalSwipeRef.current || e.touches.length !== 1) return;
    modalSwipeRef.current = {
      active: true,
      startY: e.touches[0].clientY,
      startX: e.touches[0].clientX,
      deltaY: 0,
    };
    if (modalCardRef.current) {
      modalCardRef.current.style.transition = 'none';
    }
  };

  const handleModalHeaderTouchMove = (e) => {
    const st = modalSwipeRef.current;
    if (!st.active || taskHorizontalSwipeRef.current || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - st.startY;
    const dx = Math.abs(e.touches[0].clientX - st.startX);
    if (dy <= 0 || dx > dy * 1.2) {
      st.deltaY = 0;
      if (modalCardRef.current) modalCardRef.current.style.transform = 'translate3d(0,0,0)';
      return;
    }
    st.deltaY = dy;
    if (modalCardRef.current) {
      modalCardRef.current.style.transform = `translate3d(0,${Math.min(240, dy)}px,0)`;
    }
  };

  const handleModalHeaderTouchEnd = () => {
    const st = modalSwipeRef.current;
    if (!st.active) return;
    const finalDy = st.deltaY;
    st.active = false;
    st.deltaY = 0;
    if (modalCardRef.current) {
      modalCardRef.current.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      modalCardRef.current.style.transform = 'translate3d(0,0,0)';
    }
    if (finalDy >= SWIPE_SHEET_THRESHOLD_PX) {
      triggerHaptic(10);
      setQuickDetailModal(null);
    }
  };

  const handleTaskHorizontalSwipeChange = useCallback((isSwiping) => {
    taskHorizontalSwipeRef.current = Boolean(isSwiping);
  }, []);

  const safeKelompokIndex =
    randomList.length > 0 ? Math.min(activeKelompokIndex, randomList.length - 1) : 0;

  useEffect(() => {
    if (activeKelompokIndex !== safeKelompokIndex) {
      setActiveKelompokIndex(safeKelompokIndex);
    }
  }, [activeKelompokIndex, safeKelompokIndex]);

  const goToKelompokSlide = (index) => {
    if (randomList.length === 0) return;
    const targetIdx = (index + randomList.length) % randomList.length;
    setActiveKelompokIndex(targetIdx);
  };

  const handleKelompokPointerDown = (e) => {
    if (randomList.length <= 1) return;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    kelompokSwipeRef.current = { startX: clientX, moved: false };
  };

  const handleKelompokPointerMove = (e) => {
    if (kelompokSwipeRef.current.startX === null) return;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    if (Math.abs(clientX - kelompokSwipeRef.current.startX) > 10) {
      kelompokSwipeRef.current.moved = true;
    }
  };

  const handleKelompokPointerUp = (e) => {
    if (kelompokSwipeRef.current.startX === null) return;
    const clientX = e.changedTouches ? e.changedTouches[0].clientX : e.clientX;
    const diff = clientX - kelompokSwipeRef.current.startX;
    kelompokSwipeRef.current.startX = null;

    if (Math.abs(diff) >= 40) {
      triggerHaptic(8);
      if (diff < 0) {
        goToKelompokSlide(safeKelompokIndex + 1);
      } else {
        goToKelompokSlide(safeKelompokIndex - 1);
      }
    }
  };

  const handleKelompokClickCapture = (e) => {
    if (kelompokSwipeRef.current.moved) {
      e.preventDefault();
      e.stopPropagation();
      kelompokSwipeRef.current.moved = false;
    }
  };

  const writeCachePatch = useCallback((patch) => {
    cacheMemoryRef.current = { ...cacheMemoryRef.current, ...patch };
    writeSecureStorageJson(BERANDA_CACHE_KEY, cacheMemoryRef.current);
  }, []);

  const fetchScheduleAndSettings = useCallback(async () => {
    if (!isSupabaseConfigured) {
      return Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
    }

    try {
      const [pengaturanRes, jadwalRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('pengaturan')
            .select('id, data')
            .in('id', ['semester_jadwal', 'pengumuman_kelas', 'makrab_info'])
        ),
        withTransientRetry(() =>
          supabase.from('jadwal_kuliah').select(JADWAL_SELECT_COLUMNS)
        ),
      ]);

      if (!isMountedRef.current) {
        return Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
      }

      const pengaturanRows =
        !pengaturanRes.error && Array.isArray(pengaturanRes.data) ? pengaturanRes.data : [];
      const setSmtData = pengaturanRows.find((r) => r?.id === 'semester_jadwal')?.data;
      const setInfoData = pengaturanRows.find((r) => r?.id === 'pengumuman_kelas')?.data;
      const setMakrabData = pengaturanRows.find((r) => r?.id === 'makrab_info')?.data;

      const currentSmt =
        Number(setSmtData?.aktif) ||
        Number(portalCtx?.aktifSmt) ||
        aktifSmtRef.current ||
        PORTAL_IDENTITY.activeSemester;
      setAktifSmt(currentSmt);

      const patch = { aktifSmt: currentSmt };

      if (setInfoData) {
        const parsedAnn = normalizePengumumanPayload(setInfoData);
        setRawPengumumanData(setInfoData);
        rawPengumumanRef.current = setInfoData;
        setPengumuman(parsedAnn.primary);
        setPengumumanItems(parsedAnn.items);
        patch.pengumuman = parsedAnn.primary;
        patch.pengumumanRaw = setInfoData;
      }

      if (setMakrabData) {
        patch.makrabInfo = setMakrabData;
        if (setMakrabData.status) {
          const norm = normalizeStatus(setMakrabData.status);
          setMakrabStatus(norm);
          patch.makrabStatus = norm;
          try {
            localStorage.setItem(MAKRAB_STATUS_CACHE_KEY, norm);
          } catch {
            // Abaikan
          }
        }
      }

      if (!jadwalRes.error && Array.isArray(jadwalRes.data)) {
        setJadwalList(jadwalRes.data);
        patch.jadwalList = jadwalRes.data;
      }

      writeCachePatch(patch);
      return currentSmt;
    } catch {
      return (
        Number(portalCtx?.aktifSmt) ||
        aktifSmtRef.current ||
        PORTAL_IDENTITY.activeSemester
      );
    }
  }, [portalCtx?.aktifSmt, writeCachePatch]);

  const fetchMhsCountAndRandom = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    try {
      const [mhsCountRes, randRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('mahasiswa')
            .select('nim', { count: 'exact', head: true })
            .not('nim', 'ilike', 'EXT-%')
        ),
        !hasPortalRandomizerSync
          ? withTransientRetry(() =>
              supabase
                .from('riwayat_randomizer')
                .select('id, judul, groups, created_at')
                .order('created_at', { ascending: false })
                .limit(15)
            )
          : Promise.resolve({ data: null, error: null }),
      ]);

      if (!isMountedRef.current) return;

      const patch = {};
      if (!mhsCountRes.error && typeof mhsCountRes.count === 'number') {
        setTotalMahasiswa(mhsCountRes.count);
        patch.totalMahasiswa = mhsCountRes.count;
      }

      if (!hasPortalRandomizerSync && !randRes.error && Array.isArray(randRes.data)) {
        const sanitizedList = sanitizeRandomListForStorage(
          randRes.data,
          isGuest,
          profilMhs?.nim || ''
        );
        setFallbackRandomList(sanitizedList);
        patch.randomList = sanitizedList;
      }

      if (Object.keys(patch).length > 0) {
        writeCachePatch(patch);
      }
    } catch {
      // Pertahankan cache terakhir saat offline
    }
  }, [hasPortalRandomizerSync, isGuest, profilMhs?.nim, writeCachePatch]);

  const handleRefreshKelompok = useCallback(async () => {
    if (!isSupabaseConfigured || refreshingKelompok) return;
    setRefreshingKelompok(true);
    try {
      if (typeof ctxRefreshRandomizerData === 'function') {
        await ctxRefreshRandomizerData({ emitDiff: true });
      } else {
        await fetchMhsCountAndRandom();
      }
    } finally {
      if (isMountedRef.current) setRefreshingKelompok(false);
    }
  }, [refreshingKelompok, ctxRefreshRandomizerData, fetchMhsCountAndRandom]);

  const fetchEventsAndMakrab = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    try {
      const [kegRes, makrabRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('kegiatan')
            .select(KEGIATAN_SELECT_COLUMNS)
            .order('nama', { ascending: true })
        ),
        withTransientRetry(() => supabase.from('makrab').select('id, status')),
      ]);

      if (!isMountedRef.current) return;

      const patch = {};
      if (!kegRes.error && Array.isArray(kegRes.data)) {
        const activeKeg = kegRes.data.filter((k) => normalizeStatus(k.status) === 'On Progress');
        setOnProgressKegiatan(activeKeg);
        patch.onProgressKegiatan = activeKeg;
      }
      if (!makrabRes.error && Array.isArray(makrabRes.data)) {
        const stats = {
          total: makrabRes.data.length,
          lunas: makrabRes.data.filter((m) => m.status === 'LUNAS').length,
          dp: makrabRes.data.filter((m) => m.status === 'DP 50%').length,
        };
        setMakrabStats(stats);
        patch.makrabStats = stats;
      }
      if (Object.keys(patch).length > 0) {
        writeCachePatch(patch);
      }
    } catch {
      // Pertahankan cache terakhir saat offline
    }
  }, [writeCachePatch]);

  const fetchTugas = useCallback(
    async (overrideSmt) => {
      if (!isSupabaseConfigured) return;

      const targetSmt =
        Number(overrideSmt || aktifSmtRef.current) || PORTAL_IDENTITY.activeSemester;

      try {
        const [tugasRes, cloudDoneRes] = await Promise.all([
          withTransientRetry(() =>
            supabase
              .from('tugas_kuliah')
              .select(TUGAS_SELECT_COLUMNS)
              .order('deadline', { ascending: true })
          ),
          validUserId
            ? withTransientRetry(() =>
                supabase
                  .from('tugas_mahasiswa')
                  .select('done_ids')
                  .eq('user_id', validUserId)
                  .maybeSingle()
              )
            : Promise.resolve({ data: null, error: null }),
        ]);

        if (!isMountedRef.current) return;

        if (!tugasRes.error && Array.isArray(tugasRes.data)) {
          const sortedList = [...tugasRes.data].sort((a, b) => {
            if (!a.deadline) return 1;
            if (!b.deadline) return -1;
            return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
          });

          const localDoneIds = readMergedDoneIds(doneStorageKey, doneMapKey);
          const dirtyEntries = readDirtyDoneEntries(doneMapKey);
          const dirtyKeys = Object.keys(dirtyEntries);

          let doneIds =
            !cloudDoneRes.error && Array.isArray(cloudDoneRes.data?.done_ids)
              ? cloudDoneRes.data.done_ids.map(String)
              : localDoneIds;

          if (dirtyKeys.length > 0) {
            const mergedSet = new Set(doneIds);
            dirtyKeys.forEach((taskId) => {
              if (dirtyEntries[taskId]) mergedSet.add(taskId);
              else mergedSet.delete(taskId);
            });
            doneIds = Array.from(mergedSet);
            persistMergedDoneIds(doneStorageKey, doneMapKey, doneIds, null, null, false);

            if (validUserId && navigator.onLine) {
              supabase
                .from('tugas_mahasiswa')
                .upsert(
                  {
                    user_id: validUserId,
                    user_email: normalizeEmail(userEmail) || null,
                    done_ids: doneIds,
                    updated_at: new Date().toISOString(),
                  },
                  { onConflict: 'user_id' }
                )
                .catch(() => {});
            }
          } else if (!cloudDoneRes.error && Array.isArray(cloudDoneRes.data?.done_ids)) {
            persistMergedDoneIds(doneStorageKey, doneMapKey, doneIds, null, null, false);
          }

          setDoneTugasIds(doneIds);
          latestDoneIdsRef.current = doneIds;
          setAllTugasList(sortedList);

          const filteredTugas = selectUpcomingTugasList(sortedList, targetSmt, doneIds);
          setUpcomingTugas(filteredTugas);
          writeCachePatch({ allTugasList: sortedList, upcomingTugas: filteredTugas });
        }
      } catch {
        // Pertahankan cache terakhir saat offline
      }
    },
    [validUserId, userEmail, doneStorageKey, doneMapKey, writeCachePatch]
  );

  const fetchAllInitial = useCallback(async () => {
    if (!isSupabaseConfigured) {
      if (isMountedRef.current) setLoading(false);
      return;
    }
    if (isRefreshingRef.current) return;
    isRefreshingRef.current = true;
    lastFetchRef.current = Date.now();
    try {
      const currentSmt = await fetchScheduleAndSettings();
      await Promise.all([
        fetchMhsCountAndRandom(),
        fetchEventsAndMakrab(),
        fetchTugas(currentSmt),
      ]);
    } finally {
      isRefreshingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  }, [
    fetchScheduleAndSettings,
    fetchMhsCountAndRandom,
    fetchEventsAndMakrab,
    fetchTugas,
  ]);

useEffect(() => {
    fetchAllInitial();

    const debouncedSchedule = createDebouncedFn(() => {
      lastFetchRef.current = Date.now();
      fetchScheduleAndSettings();
    }, 350);
    const debouncedSettings = createDebouncedFn(async () => {
      lastFetchRef.current = Date.now();
      const smt = await fetchScheduleAndSettings();
      fetchTugas(smt);
    }, 350);
    const debouncedEvents = createDebouncedFn(() => {
      lastFetchRef.current = Date.now();
      fetchEventsAndMakrab();
    }, 350);
    const debouncedMhsRandom = createDebouncedFn(() => {
      lastFetchRef.current = Date.now();
      fetchMhsCountAndRandom();
    }, 350);
    const debouncedTugas = createDebouncedFn(() => {
      lastFetchRef.current = Date.now();
      fetchTugas();
    }, 350);
    const debouncedDoneLocal = createDebouncedFn(() => {
      if (!isMountedRef.current) return;
      const nextIds = readMergedDoneIds(doneStorageKey, doneMapKey);
      setDoneTugasIds(nextIds);
      latestDoneIdsRef.current = nextIds;
    }, 150);

    let cancelled = false;
    let publicChannel = null;

    const setupChannels = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      let pub = supabase
        .channel(`public-beranda-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'jadwal_kuliah' },
          debouncedSchedule
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'pengaturan' },
          debouncedSettings
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'kegiatan' },
          debouncedEvents
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'makrab' },
          debouncedEvents
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'tugas_kuliah' },
          debouncedTugas
        );

      if (!hasPortalRandomizerSync) {
        pub = pub.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'riwayat_randomizer' },
          debouncedMhsRandom
        );
      }

      publicChannel = pub.subscribe();
    };

    const joinTimer = window.setTimeout(setupChannels, STRICT_MODE_JOIN_DELAY_MS);

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        const elapsed = Date.now() - lastFetchRef.current;
        if (elapsed > 20000 && !isRefreshingRef.current) {
          fetchAllInitial();
          if (typeof ctxRefreshRandomizerData === 'function') {
            ctxRefreshRandomizerData({ emitDiff: true });
          }
          if (publicChannel) {
            supabase.removeChannel(publicChannel);
            publicChannel = null;
          }
          setupChannels();
        }
      }
    };

    const handleTugasBus = (detail) => {
      if (detail && typeof detail === 'object' && detail.tugasId) {
        debouncedDoneLocal();
      } else {
        debouncedTugas();
      }
    };

    const handleRandomizerUpdated = (detail) => {
      if (!isMountedRef.current || !detail || typeof detail !== 'object') return;
      const eventType = String(detail.type || '').toUpperCase();
      const source = String(detail.source || 'realtime');
      const targetId = String(detail.id || detail.record?.id || '');

      if (eventType === 'INSERT' || eventType === 'DELETE') {
        setActiveKelompokIndex(0);
        setModalKelompokIndex(0);
      }

      if (source === 'local') return;

      if (eventType === 'INSERT' || eventType === 'UPDATE') {
        setFreshKelompokId(targetId || 'fresh');
        if (freshKelompokTimerRef.current) {
          window.clearTimeout(freshKelompokTimerRef.current);
        }
        freshKelompokTimerRef.current = window.setTimeout(() => {
          if (isMountedRef.current) setFreshKelompokId('');
        }, 12000);

        const judulBaru = sanitizePlainText(detail.record?.judul || '', { maxLen: 80 });
        if (eventType === 'INSERT') {
          showAlertRef.current?.(
            judulBaru ? `Kelompok baru: ${judulBaru}` : 'Hasil kelompok baru tersedia.',
            'info'
          );
        } else if (judulBaru) {
          showAlertRef.current?.(`Kelompok diperbarui: ${judulBaru}`, 'info');
        }
      }
    };

    const handlePullRefresh = () => {
      if (!isRefreshingRef.current) {
        lastFetchRef.current = 0;
        void fetchAllInitial();
      }
    };

    const unsubPengumuman = onPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED, debouncedSettings);
    const unsubTugasEvent = onPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED, handleTugasBus);
    const unsubJadwalEvent = onPortalEvent(PORTAL_EVENTS.JADWAL_UPDATED, debouncedSchedule);
    const unsubAkademikEvent = onPortalEvent(
      PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated',
      debouncedSettings
    );
    const unsubKegiatanEvent = onPortalEvent(PORTAL_EVENTS.KEGIATAN_UPDATED, debouncedEvents);
    const unsubAnggotaEvent = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedMhsRandom);
    const unsubRandomizerEvent = onPortalEvent(
      PORTAL_EVENTS.RANDOMIZER_UPDATED,
      handleRandomizerUpdated
    );

    const handleStorageSync = (e) => {
      if (e.key === BERANDA_CACHE_KEY) {
        const synced = readBerandaCache();
        if (!synced || !isMountedRef.current) return;
        cacheMemoryRef.current = synced;
        if (typeof synced.totalMahasiswa === 'number') setTotalMahasiswa(synced.totalMahasiswa);
        if (synced.aktifSmt) setAktifSmt(synced.aktifSmt);
        if (Array.isArray(synced.jadwalList)) setJadwalList(synced.jadwalList);
        if (Array.isArray(synced.onProgressKegiatan)) {
          setOnProgressKegiatan(synced.onProgressKegiatan);
        }
        if (synced.makrabStats) setMakrabStats(synced.makrabStats);
        if (synced.makrabStatus) setMakrabStatus(normalizeStatus(synced.makrabStatus));
        if (!hasPortalRandomizerSync && Array.isArray(synced.randomList)) {
          setFallbackRandomList(
            sanitizeRandomListForStorage(synced.randomList, isGuest, profilMhs?.nim || '')
          );
        }
        if (Array.isArray(synced.allTugasList)) setAllTugasList(synced.allTugasList);
        if (Array.isArray(synced.upcomingTugas)) setUpcomingTugas(synced.upcomingTugas);
        if (synced.pengumumanRaw) {
          setRawPengumumanData(synced.pengumumanRaw);
          rawPengumumanRef.current = synced.pengumumanRaw;
        }
        if (synced.pengumuman) setPengumuman(synced.pengumuman);
        if (Array.isArray(synced.pengumumanItems)) setPengumumanItems(synced.pengumumanItems);
      } else if (e.key === MAKRAB_STATUS_CACHE_KEY && e.newValue) {
        setMakrabStatus(normalizeStatus(e.newValue));
      } else if (e.key === doneStorageKey || e.key === doneMapKey) {
        debouncedDoneLocal();
      }
    };

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);
    window.addEventListener('tugas-status-changed', debouncedDoneLocal);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedSchedule.cancel();
      debouncedSettings.cancel();
      debouncedEvents.cancel();
      debouncedMhsRandom.cancel();
      debouncedTugas.cancel();
      debouncedDoneLocal.cancel();
      unsubPengumuman();
      unsubTugasEvent();
      unsubJadwalEvent();
      unsubAkademikEvent();
      unsubKegiatanEvent();
      unsubAnggotaEvent();
      unsubRandomizerEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
      window.removeEventListener('tugas-status-changed', debouncedDoneLocal);
      window.removeEventListener('storage', handleStorageSync);
      if (publicChannel) supabase.removeChannel(publicChannel);
    };
  }, [
    fetchAllInitial,
    fetchScheduleAndSettings,
    fetchEventsAndMakrab,
    fetchMhsCountAndRandom,
    fetchTugas,
    hasPortalRandomizerSync,
    ctxRefreshRandomizerData,
    doneStorageKey,
    doneMapKey,
    isGuest,
    profilMhs?.nim,
  ]);

  const handleStartEditInfo = () => {
    setAnnMenuOpen(false);
    setEditJudul(activeAnn.judul || 'Pengumuman SIFP013');
    setEditIsi(activeAnn.isi || '');
    setIsEditingInfo(true);
  };

  const handleSaveInfo = async () => {
    if (!isAdmin || savingInfo || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan saat koneksi aktif.', 'warning');
      return;
    }
    if (!infoRateLimiterRef.current.tryAcquire()) return;

    setSavingInfo(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin ditolak.', 'error');
        return;
      }

      const nowIso = new Date().toISOString();
      const cleanJudul = sanitizeAnnouncementText(editJudul, 120) || 'Pengumuman SIFP013';
      const cleanIsi = sanitizeAnnouncementText(editIsi, 500, true) || 'Belum ada pengumuman.';

      const rawBase =
        rawPengumumanRef.current &&
        typeof rawPengumumanRef.current === 'object' &&
        !Array.isArray(rawPengumumanRef.current)
          ? rawPengumumanRef.current
          : {};
      const rawItems = Array.isArray(rawBase.items) ? rawBase.items : [];
      const targetId = activeAnn?.id || 'ann-primary';

      let mergedItems;
      if (rawItems.length > 0) {
        let matched = false;
        mergedItems = rawItems.map((item) => {
          if (String(item?.id || '') === String(targetId)) {
            matched = true;
            return {
              ...item,
              judul: cleanJudul,
              isi: cleanIsi,
              updatedAt: nowIso,
              updated_at: nowIso,
            };
          }
          return item;
        });
        if (!matched) {
          mergedItems = [
            {
              id: targetId,
              judul: cleanJudul,
              isi: cleanIsi,
              prioritas: activeAnn?.prioritas || 'Info',
              link_tautan: activeAnn?.link_tautan || '',
              aktif: true,
              pinned: Boolean(activeAnn?.pinned),
              created_at: nowIso,
              updatedAt: nowIso,
            },
            ...mergedItems,
          ];
        }
      } else {
        mergedItems = [
          {
            id: 'ann-primary',
            judul: cleanJudul,
            isi: cleanIsi,
            prioritas: rawBase.prioritas || activeAnn?.prioritas || 'Info',
            link_tautan: rawBase.link_tautan || activeAnn?.link_tautan || '',
            aktif: true,
            pinned: Boolean(rawBase.prioritas === 'Penting' || activeAnn?.pinned),
            created_at: rawBase.created_at || nowIso,
            updatedAt: nowIso,
          },
        ];
      }

      const payload = {
        ...rawBase,
        judul: mergedItems[0].judul,
        isi: mergedItems[0].isi,
        prioritas: mergedItems[0].prioritas || 'Info',
        link_tautan: mergedItems[0].link_tautan || '',
        aktif: true,
        updatedAt: nowIso,
        items: mergedItems,
      };

      const { error } = await supabase
        .from('pengaturan')
        .upsert({ id: 'pengumuman_kelas', data: payload }, { onConflict: 'id' });

      if (!isMountedRef.current) return;

      if (!error) {
        const parsed = normalizePengumumanPayload(payload, Date.now());
        setRawPengumumanData(payload);
        rawPengumumanRef.current = payload;
        setPengumuman(parsed.primary);
        setPengumumanItems(parsed.items);
        writeCachePatch({ pengumuman: parsed.primary, pengumumanRaw: payload });
        setIsEditingInfo(false);
        emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED, payload);
        showAlert?.('Pengumuman disimpan.', 'sukses');
      } else {
        showAlert?.(mapSupabaseError(error, 'Gagal menyimpan pengumuman.'), 'error');
      }
    } catch (err) {
      if (isMountedRef.current) {
        showAlert?.(mapSupabaseError(err, 'Gagal menyimpan pengumuman.'), 'error');
      }
    } finally {
      if (isMountedRef.current) setSavingInfo(false);
    }
  };

  const handleMarkAnnRead = useCallback(
    (annId) => {
      if (!annId) return;
      const next = markAnnouncementRead(annId, annReadScope);
      setReadAnnIds(next);
    },
    [annReadScope]
  );

  const handleOpenJadwalModal = useCallback((hari = 'Semua') => {
    setModalJadwalHari(hari || 'Semua');
    setQuickDetailModal({ type: 'jadwal' });
  }, []);

  const handleOpenTugasModal = useCallback(() => {
    setModalTugasKategori('Semua');
    setModalTugasStatusFilter('Semua');
    setQuickDetailModal({ type: 'tugas' });
  }, []);

  const handleOpenPengumumanModal = useCallback(() => {
    if (activeAnn?.id) {
      handleMarkAnnRead(activeAnn.id);
    }
    setQuickDetailModal({ type: 'pengumuman' });
  }, [activeAnn?.id, handleMarkAnnRead]);

  const handleOpenKalenderModal = useCallback(() => {
    setQuickDetailModal({ type: 'kalender' });
  }, []);

  const handleOpenPanduanModal = useCallback(() => {
    setQuickDetailModal({ type: 'panduan' });
  }, []);

  const handleOpenEventDetail = () => {
    setFloatingOpen(false);
    setQuickDetailModal({ type: 'event' });
  };

  const handleOpenKelompokDetail = (targetIndex = safeKelompokIndex) => {
    setFloatingOpen(false);
    if (isAdmin) {
      setActiveTab('randomizer');
    } else {
      setModalKelompokIndex(targetIndex);
      setKelompokSearch('');
      setQuickDetailModal({ type: 'kelompok' });
    }
  };

  const handleShareNonPii = useCallback(
    async ({ title, text, toastMsg }) => {
      triggerHaptic(10);
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const res = await shareContent({ title, text, url: origin });
      if (res.method === 'clipboard' && res.ok) {
        showAlert?.(toastMsg || 'Tersalin.', 'sukses');
      } else if (res.method === 'failed') {
        showAlert?.('Gagal membagikan.', 'error');
      }
      return res.ok;
    },
    [showAlert]
  );

  const handleShareActiveAnn = useCallback(async () => {
    const safeUrl = sanitizeHttpUrl(activeAnn?.link_tautan, { httpsOnly: true });
    const text = [
      `*${activeAnn?.judul || 'Pengumuman SIFP013'}*`,
      activeAnn?.isi || '',
      safeUrl ? `Tautan: ${safeUrl}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    const ok = await handleShareNonPii({
      title: activeAnn?.judul || 'Pengumuman SIFP013',
      text,
      toastMsg: 'Pengumuman tersalin.',
    });
    if (ok && isMountedRef.current) {
      setAnnSharedDone(true);
      if (annShareTimerRef.current) window.clearTimeout(annShareTimerRef.current);
      annShareTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setAnnSharedDone(false);
      }, 1200);
    }
  }, [activeAnn, handleShareNonPii]);

  const handleDismissTimeNotice = useCallback((noticeId, mode = 'ack') => {
    triggerHaptic(8);
    dismissNotice(noticeId, mode, Date.now());
    setNoticeDismissTick((prev) => prev + 1);
  }, []);

  const handleGoForumLogin = useCallback(() => {
    savePendingPostLoginRoute('forum');
    showAlertRef.current?.('Masuk untuk mengakses forum.', 'info');
    setActiveTab('login');
  }, [setActiveTab]);

  const handleOpenForumSafe = useCallback(() => {
    if (isGuest) {
      handleGoForumLogin();
      return;
    }
    setActiveTab('forum');
  }, [isGuest, handleGoForumLogin, setActiveTab]);

  const handleOpenThreadSafe = useCallback(
    (threadId) => {
      if (isGuest) {
        handleGoForumLogin();
        return;
      }
      onOpenThread?.(threadId);
    },
    [isGuest, handleGoForumLogin, onOpenThread]
  );

  const commitTugasToggleInModal = useCallback(
    async (cleanTaskId, targetDone) => {
      const currentList = latestDoneIdsRef.current.map(String);
      const next = targetDone
        ? Array.from(new Set([...currentList, cleanTaskId]))
        : currentList.filter((id) => id !== cleanTaskId);

      latestDoneIdsRef.current = next;
      setDoneTugasIds(next);

      const isOfflineMutation =
        isGuest || !validUserId || !isSupabaseConfigured || !navigator.onLine;

      const persistedIds = persistMergedDoneIds(
        doneStorageKey,
        doneMapKey,
        next,
        cleanTaskId,
        targetDone,
        isOfflineMutation
      );
      window.dispatchEvent(new Event('tugas-status-changed'));
      emitPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED, { tugasId: cleanTaskId, done: targetDone });

      const filtered = selectUpcomingTugasList(allTugasList, aktifSmt, persistedIds);
      setUpcomingTugas(filtered);
      writeCachePatch({ upcomingTugas: filtered });

      if (!isGuest && validUserId && isSupabaseConfigured && navigator.onLine) {
        const seq = ++tugasSyncSeqRef.current;
        try {
          const { data: sessionRes } = await supabase.auth.getSession();
          const sessionUid = sessionRes?.session?.user?.id;
          if (!sessionUid || sessionUid !== validUserId || seq !== tugasSyncSeqRef.current) return;

          const { error } = await supabase.from('tugas_mahasiswa').upsert(
            {
              user_id: validUserId,
              user_email: normalizeEmail(userEmail) || null,
              done_ids: persistedIds,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'user_id' }
          );
          if (!error) {
            persistMergedDoneIds(doneStorageKey, doneMapKey, persistedIds, null, null, false);
          }
        } catch {
          persistMergedDoneIds(doneStorageKey, doneMapKey, persistedIds, cleanTaskId, targetDone, true);
        }
      }
    },
    [
      doneStorageKey,
      doneMapKey,
      allTugasList,
      aktifSmt,
      writeCachePatch,
      isGuest,
      validUserId,
      userEmail,
    ]
  );

  const handleToggleTugasInModal = useCallback(
    (tugasId) => {
      if (isGuest) {
        showAlert?.('Masuk untuk menandai tugas selesai.', 'info');
        return;
      }
      const cleanTaskId = String(tugasId ?? '').trim();
      if (!cleanTaskId || FORBIDDEN_KEYS.has(cleanTaskId)) return;
      triggerHaptic(10);

      const prevDone = latestDoneIdsRef.current.map(String).includes(cleanTaskId);
      const nextDone = !prevDone;

      void commitTugasToggleInModal(cleanTaskId, nextDone);

      showAlert?.(
        nextDone ? 'Tugas selesai' : 'Tugas belum selesai',
        nextDone ? 'sukses' : 'info',
        {
          duration: 4000,
          action: {
            label: 'Urungkan',
            onClick: () => {
              void commitTugasToggleInModal(cleanTaskId, prevDone);
            },
          },
        }
      );
    },
    [isGuest, commitTugasToggleInModal, showAlert]
  );

  const { todayIdx, todayName, tomorrowName, currentMinutes, formattedDate, compactDate } = useMemo(
    () => getWibTimeSnapshot(nowTimestamp),
    [nowTimestamp]
  );

  const jadwalSemesterIni = useMemo(
    () => jadwalList.filter((j) => Number(j.semester) === Number(aktifSmt)),
    [jadwalList, aktifSmt]
  );

  const handleExportJadwalIcs = useCallback(() => {
    if (jadwalSemesterIni.length === 0) {
      showAlert?.('Belum ada jadwal untuk diekspor.', 'info');
      return;
    }
    try {
      triggerHaptic(10);
      const icsContent = buildJadwalIcsContent(jadwalSemesterIni, kodeKelasDinamis, aktifSmt);
      const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = `Jadwal-${kodeKelasDinamis}-SMT${aktifSmt}.ics`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      showAlert?.('Kalender jadwal (.ics) diunduh.', 'sukses');
    } catch {
      showAlert?.('Gagal mengekspor kalender jadwal.', 'error');
    }
  }, [jadwalSemesterIni, kodeKelasDinamis, aktifSmt, showAlert]);

  const jadwalToday = useMemo(() => {
    const todayNorm = normalizeDayName(todayName);
    return jadwalSemesterIni
      .filter((j) => normalizeDayName(j.hari) === todayNorm)
      .sort((a, b) => (a.jam || '').localeCompare(b.jam || ''));
  }, [jadwalSemesterIni, todayName]);

  const jadwalTomorrow = useMemo(() => {
    const tomorrowNorm = normalizeDayName(tomorrowName);
    return jadwalSemesterIni
      .filter((j) => normalizeDayName(j.hari) === tomorrowNorm)
      .sort((a, b) => (a.jam || '').localeCompare(b.jam || ''));
  }, [jadwalSemesterIni, tomorrowName]);

  const { reminderEnabled, toggleReminder } = useLocalReminder({
    jadwalToday,
    upcomingTugas,
  });

  const {
    autoMode,
    effectiveMode,
    targetDayName,
    displayedSchedule,
    nearestUpcomingDay,
    emptyOffDaysNote,
  } = useMemo(() => {
    const hasUpcomingToday =
      todayIdx !== 0 &&
      jadwalToday.some((item) => {
        const endMin = parseEndMinutes(item.jam);
        return endMin === null || endMin > currentMinutes;
      });

    let foundNearest = null;
    const skippedDays = [];
    for (let offset = 1; offset <= 7; offset += 1) {
      const candidateIdx = (todayIdx + offset) % 7;
      const candidateDay = NAMA_HARI[candidateIdx];
      const candidateNorm = normalizeDayName(candidateDay);
      const matches = jadwalSemesterIni
        .filter((j) => normalizeDayName(j.hari) === candidateNorm)
        .sort((a, b) => (a.jam || '').localeCompare(b.jam || ''));
      if (matches.length > 0) {
        foundNearest = { dayName: candidateDay, items: matches, offset };
        break;
      }
      skippedDays.push(candidateDay);
    }

    const computedAutoMode = hasUpcomingToday
      ? 'today'
      : jadwalTomorrow.length > 0
      ? 'tomorrow'
      : foundNearest
      ? 'upcoming'
      : 'tomorrow';

    const resolvedMode = scheduleTab === 'auto' ? computedAutoMode : scheduleTab;

    if (resolvedMode === 'today') {
      return {
        autoMode: computedAutoMode,
        effectiveMode: 'today',
        targetDayName: todayName,
        displayedSchedule: jadwalToday,
        nearestUpcomingDay: foundNearest?.dayName || null,
        emptyOffDaysNote: '',
      };
    }

    if (resolvedMode === 'tomorrow') {
      return {
        autoMode: computedAutoMode,
        effectiveMode: 'tomorrow',
        targetDayName: tomorrowName,
        displayedSchedule: jadwalTomorrow,
        nearestUpcomingDay: foundNearest?.dayName || null,
        emptyOffDaysNote: '',
      };
    }

    const offNote = skippedDays.length > 0 ? `Libur ${skippedDays.join(' & ')}` : '';

    return {
      autoMode: computedAutoMode,
      effectiveMode: 'upcoming',
      targetDayName: foundNearest?.dayName || tomorrowName,
      displayedSchedule: foundNearest?.items || [],
      nearestUpcomingDay: foundNearest?.dayName || null,
      emptyOffDaysNote: offNote,
    };
  }, [
    todayIdx,
    todayName,
    tomorrowName,
    currentMinutes,
    jadwalToday,
    jadwalTomorrow,
    jadwalSemesterIni,
    scheduleTab,
  ]);

  const scheduleFilterTabs = useMemo(() => {
    const tabs = [
      { id: 'today', label: 'Hari Ini' },
      { id: 'tomorrow', label: 'Besok' },
    ];
    if (
      nearestUpcomingDay &&
      nearestUpcomingDay !== todayName &&
      nearestUpcomingDay !== tomorrowName
    ) {
      tabs.push({ id: 'upcoming', label: nearestUpcomingDay });
    }
    return tabs;
  }, [nearestUpcomingDay, todayName, tomorrowName]);

  const nextUpcomingClassInfo = useMemo(() => {
    if (effectiveMode !== 'today') return { id: null, startsInMins: 0 };
    for (let i = 0; i < displayedSchedule.length; i += 1) {
      const item = displayedSchedule[i];
      if (resolveEffectiveJadwalStatus(item, nowTimestamp) === 'Diliburkan') continue;
      const startMin = parseStartMinutes(item.jam);
      if (startMin !== null && startMin > currentMinutes) {
        return { id: item.id, startsInMins: startMin - currentMinutes };
      }
    }
    return { id: null, startsInMins: 0 };
  }, [effectiveMode, displayedSchedule, currentMinutes, nowTimestamp]);

  const makrabPersen =
    makrabStats.total > 0
      ? Math.round(((makrabStats.lunas + makrabStats.dp) / makrabStats.total) * 100)
      : 0;

  const isMakrabOnProgress = makrabStatus === 'On Progress';
  const hasActiveEvents = isMakrabOnProgress || onProgressKegiatan.length > 0;
  const hasMultipleKelompok = randomList.length > 1;
  const activeRandomItem = randomList[safeKelompokIndex] || null;
  const activeMyGroup = useMemo(
    () => findUserGroupInSession(activeRandomItem, profilMhs),
    [activeRandomItem, profilMhs]
  );

  // Kalkulasi dimensi & offset popover agar tetap berada di dalam viewport
  const viewportW = viewportSize.width;
  const viewportH = viewportSize.height;
  const isMobileViewport = viewportW < 768;
  const openPopoverUpward = resolvedWidgetPos.y > viewportH * 0.48;
  const popoverWidth = Math.min(380, Math.max(280, viewportW - 32));
  const alignPopoverRight = resolvedWidgetPos.x + WIDGET_BTN_SIZE / 2 > viewportW / 2;
  const idealPopoverLeft = alignPopoverRight
    ? resolvedWidgetPos.x + WIDGET_BTN_SIZE - popoverWidth
    : resolvedWidgetPos.x;
  const clampedPopoverLeft = Math.min(
    Math.max(16, idealPopoverLeft),
    Math.max(16, viewportW - popoverWidth - 16)
  );
  const popoverRelativeLeft = clampedPopoverLeft - resolvedWidgetPos.x;
  const popoverMaxHeight = openPopoverUpward
    ? Math.min(520, Math.max(240, resolvedWidgetPos.y - 88))
    : Math.min(
        520,
        Math.max(
          240,
          viewportH - (resolvedWidgetPos.y + WIDGET_BTN_SIZE) - (isMobileViewport ? 120 : 48)
        )
      );

  const safeModalKelompokIdx =
    randomList.length > 0 ? Math.min(modalKelompokIndex, randomList.length - 1) : 0;
  const modalSelectedRandom = randomList[safeModalKelompokIdx] || null;
  const trimmedSearch = deferredKelompokSearch.trim().toLowerCase();

  const modalJadwalFiltered = useMemo(() => {
    const selectedNorm = normalizeDayName(modalJadwalHari);
    return jadwalSemesterIni
      .filter((j) => modalJadwalHari === 'Semua' || normalizeDayName(j.hari) === selectedNorm)
      .sort((a, b) => {
        const idxA = HARI_KULIAH.findIndex((h) => normalizeDayName(h) === normalizeDayName(a.hari));
        const idxB = HARI_KULIAH.findIndex((h) => normalizeDayName(h) === normalizeDayName(b.hari));
        if (idxA !== idxB) return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
        return (a.jam || '').localeCompare(b.jam || '');
      });
  }, [jadwalSemesterIni, modalJadwalHari]);

  const modalTugasSemester = useMemo(
    () => allTugasList.filter((t) => Number(t.semester) === Number(aktifSmt)),
    [allTugasList, aktifSmt]
  );

  const doneIdSet = useMemo(() => new Set(doneTugasIds.map(String)), [doneTugasIds]);

  const modalTugasDoneCount = useMemo(
    () => modalTugasSemester.filter((t) => doneIdSet.has(String(t.id))).length,
    [modalTugasSemester, doneIdSet]
  );

  const modalTugasProgressPct = useMemo(
    () =>
      modalTugasSemester.length > 0
        ? Math.round((modalTugasDoneCount / modalTugasSemester.length) * 100)
        : 0,
    [modalTugasDoneCount, modalTugasSemester.length]
  );

  const modalTugasFiltered = useMemo(
    () =>
      modalTugasSemester.filter((t) => {
        const katMatch =
          modalTugasKategori === 'Semua' ||
          (t.kategori || 'MENTARI').toLowerCase() === modalTugasKategori.toLowerCase();
        if (!katMatch) return false;
        const isDone = doneIdSet.has(String(t.id));
        if (modalTugasStatusFilter === 'Aktif') return !isDone;
        if (modalTugasStatusFilter === 'Selesai') return isDone;
        return true;
      }),
    [modalTugasSemester, modalTugasKategori, modalTugasStatusFilter, doneIdSet]
  );

  const modalMeta = useMemo(() => {
    if (!quickDetailModal) return null;
    switch (quickDetailModal.type) {
      case 'jadwal':
        return {
          title: `Jadwal • SMT ${aktifSmt}`,
          subtitle: `${jadwalSemesterIni.length} Mata Kuliah`,
          icon: <Calendar className="w-4 h-4" />,
          maxWidthClass: 'max-w-2xl',
        };
      case 'tugas':
        return {
          title: `Tugas • SMT ${aktifSmt}`,
          subtitle: `${modalTugasDoneCount}/${modalTugasSemester.length} Selesai (${modalTugasProgressPct}%)`,
          icon: <CheckSquare className="w-4 h-4" />,
          maxWidthClass: 'max-w-2xl',
        };
      case 'kelompok':
        return {
          title: modalSelectedRandom?.judul || 'Kelompok',
          subtitle: `${modalSelectedRandom?.groups?.length || 0} Kelompok`,
          icon: <Dices className="w-4 h-4" />,
          maxWidthClass: 'max-w-2xl',
        };
      case 'pengumuman':
        return {
          title: activeAnn?.judul || 'Pengumuman SIFP013',
          subtitle: activeAnn?.updatedAt
            ? `${formatWibDateTimeShort(activeAnn.updatedAt)} WIB`
            : kodeKelasDinamis,
          icon: <Megaphone className="w-4 h-4" />,
          maxWidthClass: 'max-w-lg',
        };
      case 'kalender':
        return {
          title: 'Kalender Akademik',
          subtitle: portalCtx?.kalenderAkademik?.tahun_ajaran
            ? `TA ${portalCtx.kalenderAkademik.tahun_ajaran} · SMT ${aktifSmt}`
            : `Semester ${aktifSmt}`,
          icon: <CalendarDays className="w-4 h-4" />,
          maxWidthClass: 'max-w-xl',
        };
      case 'panduan':
        return {
          title: `Panduan ${kodeKelasDinamis}`,
          subtitle: 'Fitur utama',
          icon: <HelpCircle className="w-4 h-4" />,
          maxWidthClass: 'max-w-xl',
        };
      case 'event':
      default:
        return {
          title: 'Event & Agenda',
          subtitle: kodeKelasDinamis,
          icon: <Tent className="w-4 h-4" />,
          maxWidthClass: 'max-w-3xl',
        };
    }
  }, [
    quickDetailModal,
    aktifSmt,
    jadwalSemesterIni.length,
    modalTugasDoneCount,
    modalTugasSemester.length,
    modalTugasProgressPct,
    modalSelectedRandom,
    activeAnn?.judul,
    activeAnn?.updatedAt,
    portalCtx?.kalenderAkademik?.tahun_ajaran,
    kodeKelasDinamis,
  ]);

  const showSeminarColumn = showSeminarWidget && hasVisibleSeminar;

  // Kondisi Split-View & Adaptive Collapse (sadar Mode Libur Otomatis)
  const isHolidayCollapsed = Boolean(semesterLifecycle?.isHolidayMode && scheduleTab === 'auto');
  const hasActiveJadwal = !loading && !isHolidayCollapsed && displayedSchedule.length > 0;
  const hasActiveTugas = !loading && upcomingTugas.length > 0;
  const useSplitViewDesktop = hasActiveJadwal && hasActiveTugas;

  // Blok Jadwal Kuliah (Open Canvas / Adaptive Collapse + Auto-Libur Semester)
  const renderJadwalSection = () => {
    if (loading) {
      return (
        <section className="open-canvas-section space-y-2.5" aria-hidden="true">
          <div className="flex items-center justify-between gap-2">
            <div className="h-4 w-32 rounded skeleton-shimmer" />
            <div className="h-4 w-16 rounded skeleton-shimmer" />
          </div>
          <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
          <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
        </section>
      );
    }

    if (isHolidayCollapsed) {
      return (
        <section className="open-canvas-collapse-row skeleton-handoff">
          <div className="flex items-center gap-2 min-w-0">
            <Sun className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
            <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
              {semesterLifecycle.label || `Masa Libur Semester ${aktifSmt}`}
            </span>
            {semesterLifecycle.detail && (
              <span className="hidden sm:inline text-xs text-[var(--text-muted)] truncate">
                · {semesterLifecycle.detail}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => handleOpenJadwalModal('Semua')}
            className="group inline-flex items-center gap-1 min-h-[36px] text-xs font-bold text-[var(--accent-royal)] hover:underline px-2 py-1 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <span>Jadwal</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
          </button>
        </section>
      );
    }

    if (displayedSchedule.length === 0) {
      return (
        <section className="space-y-2 skeleton-handoff">
          <div className="open-canvas-collapse-row">
            <div className="flex items-center gap-2 min-w-0">
              <Calendar className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
              <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
                Jadwal
              </span>
              <span className="text-xs text-[var(--text-muted)] truncate">
                · {targetDayName} kosong
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {nearestUpcomingDay && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic(8);
                    setScheduleTab('upcoming');
                  }}
                  className="min-h-[36px] px-2.5 py-1 rounded-lg text-[11px] font-bold text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer"
                >
                  {nearestUpcomingDay}
                </button>
              )}
              <button
                type="button"
                aria-expanded={jadwalCollapseExpanded}
                aria-label="Pilih hari jadwal"
                onClick={() => setJadwalCollapseExpanded((prev) => !prev)}
                className="w-9 h-9 rounded-full hover:bg-[var(--surface-sub)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 cursor-pointer"
              >
                <ChevronDown
                  className={`w-4 h-4 transition-transform duration-150 ${
                    jadwalCollapseExpanded ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>
          </div>

          {jadwalCollapseExpanded && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-0.5 animate-fade-in">
              <div className="segmented-control" role="group" aria-label="Filter hari kuliah">
                {scheduleFilterTabs.map((tab) => {
                  const isSelected = effectiveMode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        triggerHaptic(8);
                        setScheduleTab(tab.id === autoMode ? 'auto' : tab.id);
                      }}
                      className={`min-h-[36px] px-3 py-1 rounded-lg text-[11px] font-bold transition-colors duration-150 cursor-pointer ${
                        isSelected
                          ? 'bg-[var(--accent-royal)] text-white'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => handleOpenJadwalModal('Semua')}
                className="group inline-flex items-center gap-1 min-h-[36px] text-xs font-bold text-[var(--accent-royal)] hover:underline px-2 py-1 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer"
              >
                <span>Semua</span>
                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
              </button>
            </div>
          )}
        </section>
      );
    }

    return (
      <section className="open-canvas-section flex flex-col skeleton-handoff">
        <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3">
          <div className="flex items-center gap-2 min-w-0">
            <Calendar className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
            <h2 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)]">
              Jadwal Kuliah
            </h2>
            <span className="text-xs font-semibold text-[var(--text-muted)] truncate">
              ·{' '}
              {effectiveMode === 'today'
                ? targetDayName
                : effectiveMode === 'tomorrow'
                ? `Besok (${targetDayName})`
                : targetDayName}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="segmented-control" role="group" aria-label="Filter hari kuliah">
              {scheduleFilterTabs.map((tab) => {
                const isSelected = effectiveMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      triggerHaptic(8);
                      setScheduleTab(tab.id === autoMode ? 'auto' : tab.id);
                    }}
                    className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors duration-150 cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--accent-royal)] text-white'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => handleOpenJadwalModal('Semua')}
              className="group inline-flex items-center gap-1 min-h-[36px] text-xs font-bold text-[var(--accent-royal)] hover:underline px-2 py-1 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer shrink-0"
            >
              <span>Semua</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>
        </div>

        {effectiveMode === 'upcoming' && emptyOffDaysNote && (
          <p className="mb-2 text-[11px] font-semibold text-[var(--status-warning-text)]">
            {emptyOffDaysNote} · Berikutnya: {targetDayName}
          </p>
        )}

        <div
          key={effectiveMode}
          className={`hover-dim-list animate-fade-in ${
            useSplitViewDesktop ? 'split-scroll-pane' : ''
          } ${useSplitViewDesktop && displayedSchedule.length > 3 ? 'split-scroll-fade' : ''}`}
        >
          {displayedSchedule.map((item) => {
            const effectiveStatus = resolveEffectiveJadwalStatus(item, nowTimestamp);
            const statusBadge = getKelasStatusBadge(effectiveStatus);
            const cleanLinkCatatan = sanitizeHttpUrl(item.catatan_kelas, { httpsOnly: true });
            const safeTextCatatan = !cleanLinkCatatan
              ? sanitizePlainText(item.catatan_kelas, { maxLen: 250 })
              : '';

            const startMin = parseStartMinutes(item.jam);
            const endMin = parseEndMinutes(item.jam);
            const isOngoing =
              effectiveMode === 'today' &&
              effectiveStatus !== 'Diliburkan' &&
              startMin !== null &&
              endMin !== null &&
              currentMinutes >= startMin &&
              currentMinutes < endMin;
            const ongoingRemainingMins = isOngoing ? endMin - currentMinutes : 0;
            const isNextClass =
              !isOngoing &&
              effectiveMode === 'today' &&
              item.id === nextUpcomingClassInfo.id;

            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => handleOpenJadwalModal(item.hari || targetDayName)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenJadwalModal(item.hari || targetDayName);
                  }
                }}
                className={`hover-dim-item open-canvas-item group py-3 px-2.5 -mx-1 rounded-xl cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] ${
                  effectiveStatus === 'Diliburkan'
                    ? 'opacity-70'
                    : isOngoing
                    ? 'glow-status-live bg-[var(--status-success-bg)]/60 pl-3'
                    : isNextClass
                    ? 'border-l-[3px] border-l-[var(--accent-royal)] pl-3'
                    : 'hover:bg-[var(--surface-sub)]/60'
                }`}
              >
                <div className="space-y-1 flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3
                      className={`font-extrabold text-sm transition-colors duration-150 ${
                        effectiveStatus === 'Diliburkan'
                          ? 'line-through text-[var(--text-muted)]'
                          : 'text-[var(--text-primary)] group-hover:text-[var(--accent-royal)]'
                      }`}
                    >
                      {item.matkul}
                    </h3>

                    {isOngoing && (
                      <span className="badge-success text-[10px] font-extrabold px-2 py-0.5 rounded-full inline-flex items-center gap-1 tabular-nums">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-success-text)] glow-dot-emerald" />
                        <span>Berlangsung · {formatDurationMinutes(ongoingRemainingMins)}</span>
                      </span>
                    )}

                    {isNextClass && (
                      <span className="badge-royal text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                        {formatDurationMinutes(nextUpcomingClassInfo.startsInMins)} lagi
                      </span>
                    )}

                    {statusBadge && (
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${statusBadge.cls}`}
                      >
                        {statusBadge.icon}
                        <span>{statusBadge.label}</span>
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-[var(--text-muted)] truncate tabular-nums">
                    {item.dosen || '-'} · R.{item.ruang || '-'}
                  </p>

                  {item.catatan_kelas && (
                    <div className="pt-0.5">
                      {cleanLinkCatatan ? (
                        <a
                          href={cleanLinkCatatan}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--accent-royal)] hover:underline"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Link Kelas</span>
                        </a>
                      ) : (
                        <p className="text-[11px] text-[var(--text-secondary)] truncate">
                          {safeTextCatatan}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs font-extrabold text-[var(--accent-royal)] tabular-nums whitespace-nowrap inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.jam}</span>
                  </span>
                  <ChevronRight className="hidden sm:block w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-transform duration-150 shrink-0" />
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  // Blok Deadline Tugas (Open Canvas / Adaptive Collapse + Quick Action Hover ✓)
  const renderTugasSection = () => {
    if (loading) {
      return (
        <section className="open-canvas-section space-y-2.5" aria-hidden="true">
          <div className="flex items-center justify-between gap-2">
            <div className="h-4 w-28 rounded skeleton-shimmer" />
            <div className="h-4 w-14 rounded skeleton-shimmer" />
          </div>
          <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
        </section>
      );
    }

    if (upcomingTugas.length === 0) {
      return (
        <section className="open-canvas-collapse-row skeleton-handoff">
          <div className="flex items-center gap-2 min-w-0">
            <CheckSquare className="w-4 h-4 text-[var(--status-success-text)] shrink-0" />
            <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
              Tugas
            </span>
            <span className="text-xs text-[var(--text-muted)] truncate tabular-nums">
              ·{' '}
              {modalTugasSemester.length === 0
                ? 'Tidak ada tenggat aktif'
                : `${modalTugasDoneCount}/${modalTugasSemester.length} selesai`}
            </span>
          </div>

          <button
            type="button"
            onClick={handleOpenTugasModal}
            className="group inline-flex items-center gap-1 min-h-[36px] text-xs font-bold text-[var(--accent-royal)] hover:underline px-2 py-1 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <span>Semua</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
          </button>
        </section>
      );
    }

    return (
      <section className="open-canvas-section flex flex-col skeleton-handoff">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2 min-w-0">
            <CheckSquare className="w-4 h-4 text-[var(--status-warning-text)] shrink-0" />
            <h2 className="font-extrabold text-[var(--text-primary)] text-sm sm:text-base">
              Deadline Tugas
            </h2>
            <span className="badge-warning text-[10.5px] font-extrabold px-2 py-0.5 rounded-full tabular-nums">
              {upcomingTugas.length}
            </span>
          </div>

          <button
            type="button"
            onClick={handleOpenTugasModal}
            className="group inline-flex items-center gap-1 min-h-[36px] text-xs font-bold text-[var(--accent-royal)] hover:underline px-2 py-1 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <span>Semua</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
          </button>
        </div>

        <div
          className={`hover-dim-list ${useSplitViewDesktop ? 'split-scroll-pane' : ''} ${
            useSplitViewDesktop && upcomingTugas.length > 3 ? 'split-scroll-fade' : ''
          }`}
        >
          {upcomingTugas.map((t) => {
            const badge = getTugasScheduleBadge(t);
            const submitBtn = resolveSubmissionButton(t);
            const safeSubmitHref = submitBtn
              ? sanitizeHttpUrl(submitBtn.href, { httpsOnly: true })
              : null;
            const SubmitIcon = submitBtn?.icon || ExternalLink;
            const deadlineText = formatCompactDeadline(t.deadline);

            return (
              <div
                key={t.id}
                role="button"
                tabIndex={0}
                onClick={handleOpenTugasModal}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenTugasModal();
                  }
                }}
                className="hover-dim-item open-canvas-item group py-3 px-2.5 -mx-1 rounded-xl hover:bg-[var(--surface-sub)]/60 cursor-pointer space-y-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 text-xs sm:text-sm leading-snug line-clamp-1">
                    {t.matkul}
                  </h3>
                  <span
                    className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full whitespace-nowrap shrink-0 ${badge.cls}`}
                  >
                    {badge.text}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11.5px] text-[var(--text-muted)] truncate tabular-nums">
                    <span className="font-semibold text-[var(--text-secondary)]">{t.judul}</span>
                    {deadlineText ? ` · ${deadlineText}` : ''}
                  </p>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isGuest && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleTugasInModal(t.id);
                        }}
                        aria-label={`Tandai tugas ${t.judul} selesai`}
                        title="Tandai Selesai"
                        className="glow-quick-check hidden [@media(hover:hover)_and_(pointer:fine)]:inline-flex w-8 h-8 rounded-lg badge-success items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 active:scale-95 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {submitBtn && safeSubmitHref && (
                      <a
                        href={safeSubmitHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="btn-primary min-h-[32px] text-[10.5px] px-2.5 py-1 shrink-0"
                      >
                        <SubmitIcon className="w-3 h-3" />
                        <span>{submitBtn.label}</span>
                      </a>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  const activeAnnSafeLink = sanitizeHttpUrl(activeAnn?.link_tautan, { httpsOnly: true });
  const activeAnnIsEdited = Boolean(
    activeAnn?.updatedAt &&
      activeAnn?.created_at &&
      new Date(activeAnn.updatedAt).getTime() - new Date(activeAnn.created_at).getTime() > 60000
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* 0. TOP NOTICE STRIP TIPIS (Time-Bounded Notice Info Umum / Masa Libur, z-10 non-blocking) */}
      {visibleStripNotice && (
        <aside
          aria-label="Informasi Sementara"
          className="top-notice-strip px-3.5 py-2.5 flex items-center justify-between gap-2.5 animate-fade-in"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 ${
                visibleStripNotice.prioritas === 'Penting'
                  ? 'badge-danger'
                  : visibleStripNotice.prioritas === 'Akademik'
                  ? 'badge-indigo'
                  : 'badge-info'
              }`}
            >
              {visibleStripNotice.prioritas}
            </span>
            <p className="text-xs font-bold text-[var(--text-primary)] truncate">
              {visibleStripNotice.judul}
              {visibleStripNotice.isi && (
                <span className="font-normal text-[var(--text-secondary)]">
                  {' '}
                  · {visibleStripNotice.isi}
                </span>
              )}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {visibleStripNotice.link && (
              <a
                href={visibleStripNotice.link}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] font-extrabold text-[var(--accent-royal)] hover:underline inline-flex items-center gap-1 px-2 py-1"
              >
                <span>{visibleStripNotice.linkLabel || 'Buka'}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            <button
              type="button"
              onClick={() => handleDismissTimeNotice(visibleStripNotice.id, 'ack')}
              aria-label="Tutup pemberitahuan"
              className="w-8 h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-150 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </aside>
      )}

      {/* 1. HERO HEADER */}
      <div
        className={`hero-pattern ${heroTimeTheme.cls} hero-glow-border rounded-2xl p-4 sm:p-6 text-white relative overflow-hidden`}
      >
        <div className="sm:hidden relative z-10 space-y-3">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              {!isGuest && (
                <SafeAvatar
                  src={customAvatar}
                  alt={displayName}
                  className="w-9 h-9 rounded-full object-cover border-2 border-[#38BDF8] shrink-0 bg-[#0F172A]"
                  fallback={
                    <div className="w-9 h-9 rounded-full bg-[#162033] border border-[#25468A] flex items-center justify-center font-black text-xs text-[#38BDF8] shrink-0">
                      {displayName.charAt(0).toUpperCase()}
                    </div>
                  }
                />
              )}
              <h1 className="text-base font-extrabold tracking-tight text-white truncate">
                {heroTimeTheme.greeting}, {displayName}
              </h1>
            </div>

            <span className="bg-gradient-to-r from-[#38BDF8] to-[#0284C7] text-white text-[10px] px-2 py-0.5 rounded-full font-extrabold tracking-wide shrink-0">
              {kodeKelasDinamis}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] text-[#CBD5E1] min-w-0">
              <span className="truncate">{compactDate}</span>
              <span className="text-[#475569]">·</span>
              <span className="inline-flex items-center gap-1 text-[#34D399] font-semibold tabular-nums shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-[#34D399] glow-dot-emerald" />
                <span>{onlineCount}</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                aria-pressed={reminderEnabled}
                aria-label="Pengingat"
                title="Pengingat"
                onClick={toggleReminder}
                className={`w-10 h-10 rounded-full flex items-center justify-center cursor-pointer transition-colors duration-150 active:scale-95 ${
                  reminderEnabled
                    ? 'bg-[#0B2A24] border border-[#145343] text-[#34D399]'
                    : 'btn-hero-solid text-slate-100'
                }`}
              >
                {reminderEnabled ? (
                  <Bell className="w-4 h-4 text-[#34D399]" />
                ) : (
                  <BellOff className="w-4 h-4 text-slate-300" />
                )}
              </button>

              {isGuest ? (
                <button
                  type="button"
                  onClick={() => handleOpenJadwalModal('Semua')}
                  className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs whitespace-nowrap"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Jadwal</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleOpenTugasModal}
                  className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs whitespace-nowrap"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>Tugas</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="hidden sm:flex relative z-10 flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            {!isGuest && (
              <SafeAvatar
                src={customAvatar}
                alt={displayName}
                className="w-14 h-14 rounded-full object-cover border-2 border-[#38BDF8] shrink-0 bg-[#0F172A]"
                fallback={
                  <div className="w-14 h-14 rounded-full bg-[#162033] border border-[#25468A] flex items-center justify-center font-black text-xl text-[#38BDF8] shrink-0">
                    {displayName.charAt(0).toUpperCase()}
                  </div>
                }
              />
            )}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 mb-1">
                <span className="bg-gradient-to-r from-[#38BDF8] to-[#0284C7] text-white text-[10.5px] px-2.5 py-0.5 rounded-full font-extrabold tracking-wide">
                  {kodeKelasDinamis}
                </span>
                {isAdmin && (
                  <span className="bg-[#E11D48] text-white text-[10.5px] px-2.5 py-0.5 rounded-full font-extrabold">
                    ADMIN
                  </span>
                )}
              </div>

              <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white truncate">
                {heroTimeTheme.greeting}, {displayName}!
              </h1>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#CBD5E1] mt-1">
                <span>{formattedDate}</span>
                <span className="text-[#475569]">·</span>
                <span className="inline-flex items-center gap-1.5 text-[#34D399] font-semibold tabular-nums">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#34D399] glow-dot-emerald" />
                  <span>{onlineCount} Online</span>
                </span>
                {totalMahasiswa > 0 && (
                  <>
                    <span className="text-[#475569]">·</span>
                    {isAdmin ? (
                      <button
                        type="button"
                        onClick={() => setActiveTab('anggota')}
                        className="inline-flex items-center gap-1 text-[#38BDF8] hover:underline font-semibold cursor-pointer tabular-nums"
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span>{totalMahasiswa} Mahasiswa</span>
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[#CBD5E1] font-medium tabular-nums">
                        <Users className="w-3.5 h-3.5 text-[#38BDF8]" />
                        <span>{totalMahasiswa} Mahasiswa</span>
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              aria-pressed={reminderEnabled}
              onClick={toggleReminder}
              className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors duration-150 active:scale-95 ${
                reminderEnabled
                  ? 'bg-[#0B2A24] border border-[#145343] text-[#34D399]'
                  : 'btn-hero-solid text-slate-100'
              }`}
            >
              {reminderEnabled ? (
                <Bell className="w-3.5 h-3.5 text-[#34D399]" />
              ) : (
                <BellOff className="w-3.5 h-3.5 text-slate-300" />
              )}
              <span>Pengingat</span>
            </button>

            {isGuest ? (
              <>
                <button
                  type="button"
                  onClick={() => handleOpenJadwalModal('Semua')}
                  className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs whitespace-nowrap"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Jadwal</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenPanduanModal}
                  className="btn-hero-solid min-h-[40px] font-bold px-3.5 py-2 rounded-xl inline-flex items-center gap-1.5 text-xs whitespace-nowrap cursor-pointer"
                >
                  <HelpCircle className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Panduan</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleOpenTugasModal}
                  className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs whitespace-nowrap"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>Tugas</span>
                </button>

                {showForumWidget && (
                  <button
                    type="button"
                    onClick={handleOpenForumSafe}
                    className="btn-hero-solid min-h-[40px] font-bold px-3.5 py-2 rounded-xl inline-flex items-center gap-1.5 text-xs whitespace-nowrap cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-[#38BDF8]" />
                    <span>Forum</span>
                  </button>
                )}

                {showKnowledgeHub && isAdmin && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('matkul')}
                    className="btn-hero-solid min-h-[40px] font-bold px-3.5 py-2 rounded-xl inline-flex items-center gap-1.5 text-xs whitespace-nowrap cursor-pointer"
                  >
                    <FolderKanban className="w-3.5 h-3.5 text-[#38BDF8]" />
                    <span>Materi</span>
                  </button>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('admin-panel')}
                    className="btn-danger min-h-[40px] px-3.5 py-2 text-xs whitespace-nowrap"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Panel</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* 2. PENGUMUMAN SIFP013 */}
      <section className="py-2.5 border-y open-canvas-divider">
        <div className="flex items-start sm:items-center justify-between gap-2.5">
          <div className="flex items-start gap-2.5 flex-1 min-w-0">
            <div className="relative shrink-0 mt-0.5">
              <Megaphone className="w-4 h-4 text-[var(--accent-indigo)]" />
              {isActiveAnnUnread && (
                <span
                  title="Belum dibaca"
                  className="w-2 h-2 rounded-full bg-[var(--accent-royal)] absolute -top-0.5 -right-0.5"
                />
              )}
            </div>

            {!isEditingInfo ? (
              <div
                role="button"
                tabIndex={0}
                onClick={handleOpenPengumumanModal}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenPengumumanModal();
                  }
                }}
                className="group flex-1 min-w-0 cursor-pointer rounded-lg flex items-center justify-between gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <h2 className="font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 text-xs sm:text-sm">
                      {activeAnn?.judul || 'Pengumuman SIFP013'}
                    </h2>

                    {activeAnn?.pinned && (
                      <span className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full">
                        <Pin className="w-2.5 h-2.5" />
                        <span>Prioritas</span>
                      </span>
                    )}

                    {pengumumanItems.length > 1 && (
                      <span className="text-[10.5px] font-bold text-[var(--text-muted)] tabular-nums">
                        · {safeAnnIndex + 1}/{pengumumanItems.length}
                      </span>
                    )}

                    {activeAnn?.updatedAt && (
                      <span className="text-[11px] text-[var(--text-muted)] font-medium tabular-nums">
                        · {formatWibDateTimeShort(activeAnn.updatedAt)}
                        {activeAnnIsEdited ? ' · diedit' : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-xs sm:text-[13px] text-[var(--text-secondary)] mt-0.5 line-clamp-1 sm:line-clamp-2 whitespace-pre-line leading-relaxed">
                    {activeAnn?.isi || 'Belum ada pengumuman.'}
                  </p>
                </div>

                <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-transform duration-150 shrink-0" />
              </div>
            ) : (
              <div className="flex-1 space-y-2.5 animate-fade-in">
                {!isOnline && (
                  <div className="badge-warning px-3 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1.5">
                    <WifiOff className="w-3.5 h-3.5 shrink-0" />
                    <span>Offline. Draf tetap aman, simpan saat online.</span>
                  </div>
                )}
                <input
                  type="text"
                  maxLength={120}
                  value={editJudul}
                  onChange={(e) => setEditJudul(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setIsEditingInfo(false);
                  }}
                  aria-label="Judul pengumuman"
                  className="w-full px-3 py-2 bg-[var(--surface-widget)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                  placeholder="Pengumuman SIFP013"
                />
                <textarea
                  rows="2"
                  maxLength={500}
                  value={editIsi}
                  onChange={(e) => setEditIsi(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setIsEditingInfo(false);
                  }}
                  aria-label="Isi pengumuman"
                  className="w-full px-3 py-2 bg-[var(--surface-widget)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                  placeholder="Isi pengumuman..."
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleSaveInfo}
                    disabled={savingInfo || !isOnline}
                    className="btn-success min-h-[40px] text-xs px-3.5 py-1.5"
                  >
                    {savingInfo ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>{savingInfo ? 'Menyimpan...' : 'Simpan'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingInfo(false)}
                    className="btn-ghost min-h-[40px] text-xs px-3.5 py-1.5"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Batal</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {!isEditingInfo && (
            <div className="flex items-center gap-1 shrink-0">
              {pengumumanItems.length > 1 && (
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setActiveAnnIndex(
                        (safeAnnIndex - 1 + pengumumanItems.length) % pengumumanItems.length
                      )
                    }
                    aria-label="Pengumuman sebelumnya"
                    className="w-8 h-8 rounded-full hover:bg-[var(--surface-sub)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveAnnIndex((safeAnnIndex + 1) % pengumumanItems.length)
                    }
                    aria-label="Pengumuman berikutnya"
                    className="w-8 h-8 rounded-full hover:bg-[var(--surface-sub)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div ref={annMenuRef} className="relative">
                <button
                  type="button"
                  aria-expanded={annMenuOpen}
                  aria-haspopup="menu"
                  aria-label="Opsi pengumuman"
                  onClick={() => setAnnMenuOpen((prev) => !prev)}
                  className="w-9 h-9 rounded-full hover:bg-[var(--surface-sub)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>

                {annMenuOpen && (
                  <div
                    role="menu"
                    className="surface-overlay absolute right-0 mt-1.5 w-44 rounded-2xl p-1.5 z-[40] menu-origin-tr"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAnnMenuOpen(false);
                        void handleShareActiveAnn();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                    >
                      {annSharedDone ? (
                        <Check className="w-3.5 h-3.5 text-[var(--status-success-text)] btn-morph-check" />
                      ) : (
                        <Share2 className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                      )}
                      <span>{annSharedDone ? 'Tersalin' : 'Bagikan / Salin'}</span>
                    </button>

                    {isActiveAnnUnread && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAnnMenuOpen(false);
                          handleMarkAnnRead(activeAnn.id);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5 text-[var(--status-success-text)]" />
                        <span>Tandai Dibaca</span>
                      </button>
                    )}

                    {activeAnnSafeLink && (
                      <a
                        href={activeAnnSafeLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        role="menuitem"
                        onClick={() => setAnnMenuOpen(false)}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--accent-royal)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Buka Lampiran</span>
                      </a>
                    )}

                    {isAdmin && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleStartEditInfo}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--status-warning-text)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 2B. KALENDER AKADEMIK */}
      {nearestMilestone && (
        <section
          role="button"
          tabIndex={0}
          onClick={handleOpenKalenderModal}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleOpenKalenderModal();
            }
          }}
          className="open-canvas-collapse-row group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] rounded-lg"
        >
          <div className="flex items-center gap-2 min-w-0">
            <CalendarDays className="w-4 h-4 text-[var(--accent-indigo)] shrink-0" />
            <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors truncate">
              {nearestMilestone.judul}
            </span>
            <span className="hidden sm:inline text-xs text-[var(--text-muted)] tabular-nums truncate">
              · {formatTanggalIndo(`${nearestMilestone.mulai}T00:00:00+07:00`)}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums ${
                nearestMilestone.status === 'live' ? 'badge-success' : 'badge-indigo'
              }`}
            >
              {nearestMilestone.statusLabel}
            </span>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-transform" />
          </div>
        </section>
      )}

      {/* 3. TATA LETAK ADAPTIF */}
      {isGuest ? (
        <div className="space-y-5">
          {showSeminarWidget && (
            <SeminarBerandaWidget
              showAlert={showAlert}
              onHasItemsChange={setHasVisibleSeminar}
            />
          )}

          <div className="space-y-4">
            {renderJadwalSection()}
            {renderTugasSection()}
            {showForumWidget && (
              <ForumHotWidget
                openCanvas
                isGuest
                onOpenForum={handleOpenForumSafe}
                onOpenThread={handleOpenThreadSafe}
                onOpenLogin={handleGoForumLogin}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {useSplitViewDesktop ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-7 min-w-0">{renderJadwalSection()}</div>
              <div className="lg:col-span-5 min-w-0">{renderTugasSection()}</div>
            </div>
          ) : (
            <div className="space-y-4">
              {renderJadwalSection()}
              {renderTugasSection()}
            </div>
          )}

          {(showForumWidget || showSeminarColumn) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {showForumWidget && (
                <div
                  className={`order-2 lg:order-1 min-w-0 ${
                    showSeminarColumn ? 'lg:col-span-7' : 'lg:col-span-12'
                  }`}
                >
                  <ForumHotWidget
                    openCanvas
                    isGuest={false}
                    onOpenForum={handleOpenForumSafe}
                    onOpenThread={handleOpenThreadSafe}
                    onOpenLogin={handleGoForumLogin}
                  />
                </div>
              )}
              {showSeminarWidget && (
                <div
                  className={`order-1 lg:order-2 min-w-0 ${
                    showForumWidget ? 'lg:col-span-5' : 'lg:col-span-12'
                  }`}
                >
                  <SeminarBerandaWidget
                    showAlert={showAlert}
                    onHasItemsChange={setHasVisibleSeminar}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 3B. MODAL TIME-BOUNDED NOTICE 1X */}
      {visibleModalNotice &&
        !quickDetailModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={visibleModalNotice.judul}
            data-portal-modal="true"
            className="fixed inset-0 z-50 portal-modal-backdrop flex items-end md:items-center justify-center p-0 md:p-6 animate-fade-in"
          >
            <div className="mobile-bottom-sheet md:surface-overlay md:rounded-2xl md:border md:border-[var(--border-strong)] md:shadow-[var(--floating-shadow)] w-full max-w-md overflow-hidden animate-sheet-up md:animate-card-enter">
              <div
                aria-hidden="true"
                className="h-[3px] w-full bg-gradient-to-r from-[#E11D48] via-[#F59E0B] to-[#2563EB]"
              />
              <div className="p-5 space-y-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <span
                      className={`text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full inline-block ${
                        visibleModalNotice.prioritas === 'Penting'
                          ? 'badge-danger'
                          : visibleModalNotice.prioritas === 'Akademik'
                          ? 'badge-indigo'
                          : 'badge-royal'
                      }`}
                    >
                      {visibleModalNotice.prioritas}
                    </span>
                    <h3 className="text-base font-extrabold text-[var(--text-primary)] leading-snug">
                      {visibleModalNotice.judul}
                    </h3>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDismissTimeNotice(visibleModalNotice.id, 'tomorrow')}
                    aria-label="Tutup pemberitahuan"
                    className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {visibleModalNotice.isi && (
                  <p className="text-xs sm:text-sm text-[var(--text-secondary)] whitespace-pre-line leading-relaxed">
                    {visibleModalNotice.isi}
                  </p>
                )}

                {visibleModalNotice.link && (
                  <a
                    href={visibleModalNotice.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-outline w-full min-h-[40px] py-2 px-3.5 text-xs"
                  >
                    <span>{visibleModalNotice.linkLabel || 'Buka Tautan'}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-widget)]">
                  <button
                    type="button"
                    onClick={() => handleDismissTimeNotice(visibleModalNotice.id, 'tomorrow')}
                    className="btn-ghost min-h-[40px] px-3.5 py-2 text-xs"
                  >
                    Ingatkan Besok
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDismissTimeNotice(visibleModalNotice.id, 'ack')}
                    className="btn-primary tactile-btn min-h-[40px] px-4 py-2 text-xs"
                  >
                    Saya Mengerti
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* 4. DRAGGABLE FLOATING AKSES CEPAT */}
      {typeof document !== 'undefined' &&
        !keyboardOpen &&
        createPortal(
          <div
            ref={floatingRef}
            style={{
              left: `${resolvedWidgetPos.x}px`,
              top: `${resolvedWidgetPos.y}px`,
            }}
            className={`portal-floating-layer fixed z-[36] select-none ${
              isDraggingWidget ? '' : 'transition-[left,top] duration-150 ease-out'
            }`}
          >
            {floatingOpen && (
              <div
                style={{
                  left: `${popoverRelativeLeft}px`,
                  width: `${popoverWidth}px`,
                  maxHeight: `${popoverMaxHeight}px`,
                }}
                className={`surface-overlay absolute rounded-2xl overflow-hidden flex flex-col animate-scale-fade ${
                  openPopoverUpward ? 'bottom-full mb-3' : 'top-full mt-3'
                }`}
              >
                <div
                  aria-hidden="true"
                  className="h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8] shrink-0"
                />

                <div className="px-3.5 pt-3 pb-2.5 border-b border-[var(--border-solid)] shrink-0 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-[var(--text-primary)] tracking-wide uppercase truncate">
                      Menu Cepat
                    </span>

                    <div className="flex items-center gap-1 shrink-0">
                      {savedWidgetPos && (
                        <button
                          type="button"
                          onClick={handleResetWidgetPos}
                          aria-label="Reset posisi tombol"
                          className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setFloatingOpen(false)}
                        aria-label="Tutup Menu Cepat"
                        className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div
                    className={`neu-inset grid ${
                      visibleFloatingTabs.length === 4
                        ? 'grid-cols-4'
                        : visibleFloatingTabs.length === 3
                        ? 'grid-cols-3'
                        : 'grid-cols-2'
                    } gap-1 p-1 rounded-xl`}
                  >
                    {visibleFloatingTabs.map((tab) => {
                      const IconComp = tab.icon;
                      const isActive = floatingTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => setFloatingTab(tab.id)}
                          className={`min-h-[38px] py-1.5 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-colors duration-150 active:scale-95 cursor-pointer ${
                            isActive
                              ? 'bg-[var(--accent-royal)] text-white'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <IconComp className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="p-3.5 overflow-y-auto overscroll-contain flex-1">
                  {floatingTab === 'polling' && (
                    <PollingWidget
                      userId={validUserId}
                      userEmail={userEmail}
                      isAdmin={isAdmin}
                      showAlert={showAlert}
                      setActiveTab={(tab) => {
                        setFloatingOpen(false);
                        if (tab === 'login') {
                          setActiveTab('login');
                        } else if (isAdmin) {
                          setActiveTab(tab);
                        }
                      }}
                    />
                  )}

                  {floatingTab === 'event' && showKegiatanWidget && (
                    <div className="surface-sub rounded-xl p-4 space-y-3 animate-fade-in">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-lg badge-info flex items-center justify-center">
                            <Tent className="w-4 h-4" />
                          </div>
                          <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
                            Event
                          </h3>
                        </div>
                        <button
                          type="button"
                          onClick={handleOpenEventDetail}
                          className="group text-xs font-bold text-[var(--accent-royal)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>Semua</span>
                          <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                        </button>
                      </div>

                      {!hasActiveEvents ? (
                        <div className="empty-line-compact px-2">
                          <span className="inline-flex items-center gap-1.5">
                            <Tent className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                            <span>Tidak ada event aktif.</span>
                          </span>
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {isMakrabOnProgress && (
                            <div
                              onClick={handleOpenEventDetail}
                              className="p-3.5 bg-[var(--surface-1)] hover:border-[var(--accent-royal-border)] border border-[var(--border-solid)] rounded-xl cursor-pointer transition-colors duration-150"
                            >
                              <div className="flex justify-between items-center text-xs font-bold text-[var(--text-primary)] mb-1.5">
                                <span>Malam Keakraban</span>
                                <span className="tabular-nums text-[var(--accent-royal)]">
                                  {makrabPersen}%
                                </span>
                              </div>
                              <div className="w-full neu-track rounded-full h-2 mb-1.5">
                                <div
                                  className="bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8] h-2 rounded-full transition-[width] duration-500 ease-out"
                                  style={{ width: `${makrabPersen}%` }}
                                />
                              </div>
                              <p className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                                <b className="text-[var(--text-primary)]">{makrabStats.lunas}</b>{' '}
                                Lunas ·{' '}
                                <b className="text-[var(--text-primary)]">{makrabStats.dp}</b> DP
                                50%
                              </p>
                            </div>
                          )}

                          {onProgressKegiatan.map((keg) => (
                            <div
                              key={keg.id}
                              onClick={handleOpenEventDetail}
                              className="p-3 bg-[var(--surface-1)] rounded-xl border border-[var(--border-solid)] hover:border-[var(--accent-royal-border)] flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors duration-150"
                            >
                              <span className="font-bold text-[var(--text-primary)] truncate">
                                {keg.ikon || '📌'} {keg.nama}
                              </span>
                              <span className="badge-success font-bold px-2.5 py-0.5 rounded-full shrink-0 text-[10px]">
                                Aktif
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {floatingTab === 'kelompok' && showRandomizerWidget && (
                    <div
                      className={`surface-sub rounded-xl p-4 space-y-3 animate-fade-in ${
                        freshKelompokId ? 'ring-2 ring-[var(--accent-royal-border)]' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-8 h-8 rounded-lg badge-info flex items-center justify-center shrink-0">
                            <Dices className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <h3 className="font-extrabold text-[var(--text-primary)] text-sm truncate">
                                {activeRandomItem ? activeRandomItem.judul : 'Kelompok'}
                              </h3>
                              {freshKelompokId &&
                                activeRandomItem &&
                                (freshKelompokId === activeRandomItem.id ||
                                  freshKelompokId === 'fresh') && (
                                  <span className="badge-royal inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.5 rounded-full shrink-0">
                                    <Sparkles className="w-2.5 h-2.5" />
                                    <span>Baru</span>
                                  </span>
                                )}
                            </div>
                            {ctxRandomizerStatus === 'live' && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[var(--status-success-text)]">
                                <Radio className="w-2.5 h-2.5" />
                                <span>Live</span>
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {ctxRandomizerStatus !== 'live' && (
                            <button
                              type="button"
                              disabled={refreshingKelompok}
                              onClick={handleRefreshKelompok}
                              aria-label="Segarkan kelompok"
                              className="btn-ghost w-8 h-8 p-0"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${refreshingKelompok ? 'animate-spin' : ''}`}
                              />
                            </button>
                          )}

                          {hasMultipleKelompok && (
                            <>
                              <span className="text-[10.5px] font-bold text-[var(--text-muted)] tabular-nums">
                                {safeKelompokIndex + 1}/{randomList.length}
                              </span>
                              <button
                                type="button"
                                onClick={() => goToKelompokSlide(safeKelompokIndex - 1)}
                                aria-label="Kelompok sebelumnya"
                                className="btn-ghost w-8 h-8 p-0"
                              >
                                <ChevronLeft className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => goToKelompokSlide(safeKelompokIndex + 1)}
                                aria-label="Kelompok berikutnya"
                                className="btn-ghost w-8 h-8 p-0"
                              >
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => handleOpenKelompokDetail(safeKelompokIndex)}
                            className="group text-xs font-bold text-[var(--accent-royal)] hover:underline inline-flex items-center gap-1 ml-1 cursor-pointer"
                          >
                            <span>Semua</span>
                            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                          </button>
                        </div>
                      </div>

                      {!activeRandomItem ? (
                        <div className="empty-line-compact px-2">
                          <span className="inline-flex items-center gap-1.5">
                            <Dices className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                            <span>Belum ada kelompok.</span>
                          </span>
                        </div>
                      ) : (
                        <>
                          <div
                            onMouseDown={handleKelompokPointerDown}
                            onMouseMove={handleKelompokPointerMove}
                            onMouseUp={handleKelompokPointerUp}
                            onMouseLeave={() => {
                              kelompokSwipeRef.current.startX = null;
                            }}
                            onTouchStart={handleKelompokPointerDown}
                            onTouchMove={handleKelompokPointerMove}
                            onTouchEnd={handleKelompokPointerUp}
                            onClickCapture={handleKelompokClickCapture}
                            className={
                              hasMultipleKelompok
                                ? 'cursor-grab active:cursor-grabbing select-none'
                                : ''
                            }
                          >
                            {activeMyGroup ? (
                              <div
                                onClick={() => handleOpenKelompokDetail(safeKelompokIndex)}
                                className="badge-royal rounded-xl p-3.5 cursor-pointer transition-colors"
                              >
                                <div className="flex items-center justify-between mb-2">
                                  <span className="font-extrabold text-[var(--text-primary)] text-xs">
                                    {activeMyGroup.namaKelompok}
                                  </span>
                                  <span className="bg-[var(--accent-royal)] text-white text-[10px] px-2 py-0.5 rounded-full font-bold">
                                    Kelompokmu
                                  </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {(activeMyGroup.anggota || []).map((anggota, idx) => {
                                    const isMe =
                                      profilMhs &&
                                      ((anggota.nim && anggota.nim === profilMhs.nim) ||
                                        anggota.nama?.trim().toLowerCase() ===
                                          profilMhs.nama?.trim().toLowerCase());
                                    return (
                                      <span
                                        key={idx}
                                        className={`text-[11px] px-2 py-0.5 rounded-md border ${
                                          isMe
                                            ? 'bg-[#0F172A] text-white border-[#38BDF8] font-bold'
                                            : 'bg-[var(--surface-1)] text-[var(--text-secondary)] border-[var(--border-solid)]'
                                        }`}
                                      >
                                        {idx + 1}. {anggota.nama}
                                      </span>
                                    );
                                  })}
                                </div>
                              </div>
                            ) : (
                              <div
                                onClick={() => handleOpenKelompokDetail(safeKelompokIndex)}
                                className="grid grid-cols-2 gap-2 cursor-pointer"
                              >
                                {(activeRandomItem.groups || []).slice(0, 4).map((g, idx) => (
                                  <div
                                    key={idx}
                                    className="p-2.5 bg-[var(--surface-1)] border border-[var(--border-solid)] hover:border-[var(--accent-royal-border)] rounded-xl text-center transition-colors duration-150"
                                  >
                                    <span className="font-bold text-[var(--text-primary)] text-xs block truncate">
                                      {g.namaKelompok}
                                    </span>
                                    <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                                      {g.anggota?.length || 0} Anggota
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {hasMultipleKelompok && (
                            <div className="flex items-center justify-center gap-1.5 pt-1">
                              {randomList.map((item, idx) => (
                                <button
                                  key={item.id || idx}
                                  type="button"
                                  onClick={() => goToKelompokSlide(idx)}
                                  aria-label={`Pilih kelompok ${idx + 1}`}
                                  className={`h-1.5 rounded-full transition-all duration-150 cursor-pointer ${
                                    idx === safeKelompokIndex
                                      ? 'w-5 bg-[var(--accent-royal)]'
                                      : 'w-1.5 bg-[var(--border-strong)] hover:bg-[var(--text-muted)]'
                                  }`}
                                />
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {floatingTab === 'portal' && (
                    <div className="surface-sub rounded-xl p-4 space-y-3 animate-fade-in">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-lg badge-info flex items-center justify-center shrink-0">
                            <Compass className="w-4 h-4" />
                          </div>
                          <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
                            Portal UNPAM
                          </h3>
                        </div>
                        <span className="text-[10.5px] font-bold text-[var(--text-muted)]">
                          Kampus
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        {PORTAL_LINKS.map((portal) => {
                          const PortalIcon = portal.icon;
                          return (
                            <a
                              key={portal.id}
                              href={portal.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="group p-3 rounded-xl border border-[var(--border-solid)] bg-[var(--surface-1)] hover:border-[var(--accent-royal-border)] hover:-translate-y-0.5 active:scale-95 transition-transform duration-150 flex flex-col justify-between gap-2.5"
                            >
                              <div className="flex items-center justify-between">
                                <span className="w-8 h-8 rounded-lg badge-info flex items-center justify-center">
                                  <PortalIcon className="w-4 h-4" />
                                </span>
                                <ArrowUpRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform duration-150" />
                              </div>

                              <div>
                                <span className="block font-extrabold text-xs sm:text-sm text-[var(--text-primary)]">
                                  {portal.title}
                                </span>
                                <span className="block text-[10px] font-medium text-[var(--text-muted)] mt-0.5">
                                  {portal.subtitle}
                                </span>
                              </div>
                            </a>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="relative group">
              {!floatingOpen && !isDraggingWidget && (
                <span
                  role="tooltip"
                  className={`portal-tooltip pointer-events-none absolute top-1/2 -translate-y-1/2 px-2.5 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 ${
                    alignPopoverRight ? 'right-full mr-2.5' : 'left-full ml-2.5'
                  }`}
                >
                  Menu Cepat
                </span>
              )}

              <button
                type="button"
                onPointerDown={handleWidgetPointerDown}
                onPointerMove={handleWidgetPointerMove}
                onPointerUp={handleWidgetPointerUp}
                onPointerCancel={handleWidgetPointerUp}
                aria-expanded={floatingOpen}
                aria-label="Buka Menu Cepat"
                style={{
                  width: `${WIDGET_BTN_SIZE}px`,
                  height: `${WIDGET_BTN_SIZE}px`,
                  touchAction: 'none',
                }}
                className={`fab-adaptive tactile-btn relative rounded-2xl !bg-gradient-to-br !from-[#2563EB] !to-[#1D4ED8] dark:!from-[#3B82F6] dark:!to-[#2563EB] !text-white flex items-center justify-center transition-transform duration-150 ${
                  isDraggingWidget
                    ? 'scale-110 cursor-grabbing ring-4 ring-[var(--accent-royal-border)]'
                    : floatingOpen
                    ? 'cursor-pointer'
                    : 'hover:scale-105 cursor-grab'
                }`}
              >
                {floatingOpen ? <X className="w-5 h-5" /> : <LayoutGrid className="w-5 h-5" />}
                {!floatingOpen && (hasActiveEvents || Boolean(freshKelompokId)) && (
                  <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-[#38BDF8] ring-2 ring-[var(--canvas-bg)]" />
                )}
              </button>
            </div>
          </div>,
          document.body
        )}

      {/* 5. POP-UP MODAL DETAIL */}
      {quickDetailModal &&
        modalMeta &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={modalBackdropRef}
            role="dialog"
            aria-modal="true"
            aria-label={modalMeta.title}
            data-portal-modal="true"
            onMouseDown={(e) => {
              modalBackdropMouseDownRef.current = e.target === e.currentTarget;
            }}
            onClick={(e) => {
              const startedOnBackdrop = modalBackdropMouseDownRef.current;
              modalBackdropMouseDownRef.current = false;
              if (startedOnBackdrop && e.target === e.currentTarget) {
                setQuickDetailModal(null);
              }
            }}
            className="fixed inset-0 z-50 portal-modal-backdrop flex items-end md:items-center justify-center p-0 md:p-6 overflow-y-auto overscroll-contain animate-fade-in"
          >
            <div
              ref={modalCardRef}
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
              className={`mobile-bottom-sheet md:surface-overlay md:rounded-2xl md:border md:border-[var(--border-strong)] md:shadow-[var(--floating-shadow)] glow-rim-modal w-full ${modalMeta.maxWidthClass} max-h-[88dvh] md:max-h-[88vh] flex flex-col overflow-hidden my-auto animate-sheet-up md:animate-card-enter focus:outline-none`}
            >
              <div
                aria-hidden="true"
                className="hidden md:block h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8] shrink-0"
              />

              <div
                onTouchStart={handleModalHeaderTouchStart}
                onTouchMove={handleModalHeaderTouchMove}
                onTouchEnd={handleModalHeaderTouchEnd}
                onTouchCancel={handleModalHeaderTouchEnd}
                className="shrink-0"
              >
                <div aria-hidden="true" className="sheet-drag-handle md:hidden" />

                <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--border-solid)] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl badge-info flex items-center justify-center shrink-0">
                      {modalMeta.icon}
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-extrabold text-[var(--text-primary)] text-sm sm:text-base truncate">
                        {modalMeta.title}
                      </h3>
                      <p className="text-[11px] text-[var(--text-muted)] truncate tabular-nums">
                        {modalMeta.subtitle}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {quickDetailModal.type === 'pengumuman' && (
                      <button
                        type="button"
                        onClick={() => void handleShareActiveAnn()}
                        aria-label="Bagikan pengumuman"
                        className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                      >
                        {annSharedDone ? (
                          <Check className="w-4 h-4 text-[var(--status-success-text)] btn-morph-check" />
                        ) : (
                          <Share2 className="w-4 h-4" />
                        )}
                      </button>
                    )}

                    {quickDetailModal.type === 'kelompok' && modalSelectedRandom && (
                      <button
                        type="button"
                        onClick={() => {
                          const summary = (modalSelectedRandom.groups || [])
                            .map(
                              (g) =>
                                `${g.namaKelompok}: ${(g.anggota || [])
                                  .map((a) => a.nama)
                                  .filter(Boolean)
                                  .join(', ')}`
                            )
                            .join('\n');
                          void handleShareNonPii({
                            title: modalSelectedRandom.judul || 'Pembagian Kelompok',
                            text: `${modalSelectedRandom.judul || 'Kelompok'}\n${summary}`,
                            toastMsg: 'Daftar kelompok tersalin.',
                          });
                        }}
                        aria-label="Bagikan daftar kelompok"
                        className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                      >
                        <Share2 className="w-4 h-4" />
                      </button>
                    )}

                    {quickDetailModal.type === 'jadwal' && jadwalSemesterIni.length > 0 && (
                      <button
                        type="button"
                        onClick={handleExportJadwalIcs}
                        title="Ekspor ke kalender (.ics)"
                        aria-label="Ekspor jadwal ke kalender .ics"
                        className="btn-ghost min-h-[40px] px-3 py-1.5 text-xs"
                      >
                        <Download className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                        <span>.ics</span>
                      </button>
                    )}

                    {quickDetailModal.type === 'jadwal' && isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuickDetailModal(null);
                          setActiveTab('jadwal');
                        }}
                        className="btn-primary tactile-btn min-h-[40px] px-3 py-1.5 text-xs"
                      >
                        <span>Kelola</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {quickDetailModal.type === 'tugas' && isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuickDetailModal(null);
                          setActiveTab('tugas');
                        }}
                        className="btn-primary tactile-btn min-h-[40px] px-3 py-1.5 text-xs"
                      >
                        <span>Kelola</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setQuickDetailModal(null)}
                      aria-label="Tutup dialog"
                      className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="p-4 sm:p-5 overflow-y-auto overscroll-contain flex-1 space-y-4">
                {quickDetailModal.type === 'pengumuman' && (
                  <div className="space-y-3">
                    {pengumumanItems.length > 1 ? (
                      <div className="space-y-2.5">
                        {pengumumanItems.map((ann) => {
                          const linkSafe = sanitizeHttpUrl(ann.link_tautan, { httpsOnly: true });
                          return (
                            <div key={ann.id} className="surface-sub rounded-xl p-4 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full ${
                                    ann.prioritas === 'Penting'
                                      ? 'badge-danger'
                                      : ann.prioritas === 'Akademik'
                                      ? 'badge-indigo'
                                      : 'badge-royal'
                                  }`}
                                >
                                  {ann.prioritas || 'Info'}
                                </span>
                                {ann.updatedAt && (
                                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                    {formatWibDateTimeShort(ann.updatedAt)} WIB
                                  </span>
                                )}
                              </div>
                              <h4 className="text-sm font-extrabold text-[var(--text-primary)]">
                                {ann.judul}
                              </h4>
                              <p className="text-xs sm:text-sm text-[var(--text-secondary)] whitespace-pre-line leading-relaxed">
                                {ann.isi}
                              </p>
                              {linkSafe && (
                                <a
                                  href={linkSafe}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent-royal)] hover:underline pt-1"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  <span>Buka Lampiran</span>
                                </a>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2">
                          <span className="badge-indigo text-[10.5px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full">
                            {activeAnn?.prioritas || 'Pengumuman'}
                          </span>
                          <span className="text-xs font-bold text-[var(--text-muted)]">
                            · {kodeKelasDinamis}
                          </span>
                        </div>
                        <div className="surface-sub rounded-xl p-4 space-y-2.5">
                          <p className="text-xs sm:text-sm text-[var(--text-secondary)] whitespace-pre-line leading-relaxed">
                            {activeAnn?.isi || 'Belum ada pengumuman.'}
                          </p>
                          {activeAnnSafeLink && (
                            <a
                              href={activeAnnSafeLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn-outline min-h-[38px] px-3 py-1.5 text-xs"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>Buka Lampiran</span>
                            </a>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {quickDetailModal.type === 'kalender' && (
                  <div className="space-y-2.5">
                    {academicMilestones.length === 0 ? (
                      <div className="empty-line-compact px-2">
                        <span>Belum ada agenda kalender akademik.</span>
                      </div>
                    ) : (
                      academicMilestones.map((m) => (
                        <div
                          key={m.id}
                          className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                            m.status === 'live'
                              ? 'glow-status-live bg-[var(--status-success-bg)]/60 border-[var(--status-success-border)]'
                              : m.status === 'ended'
                              ? 'bg-[var(--bg-muted)] border-[var(--border-widget)] opacity-75'
                              : 'surface-sub'
                          }`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                              {m.judul}
                            </p>
                            <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                              {formatTanggalIndo(`${m.mulai}T00:00:00+07:00`)}
                              {m.endDate && m.endDate !== m.mulai
                                ? ` – ${formatTanggalIndo(`${m.endDate}T00:00:00+07:00`)}`
                                : ''}
                              {m.kategori ? ` · ${m.kategori}` : ''}
                            </p>
                          </div>
                          <span
                            className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full shrink-0 tabular-nums ${
                              m.status === 'live'
                                ? 'badge-success'
                                : m.status === 'ended'
                                ? 'bg-[var(--surface-1)] text-[var(--text-muted)] border border-[var(--border-widget)]'
                                : 'badge-indigo'
                            }`}
                          >
                            {m.statusLabel}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {quickDetailModal.type === 'panduan' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {PANDUAN_ITEMS.map((item) => {
                      const GuideIcon = item.icon;
                      return (
                        <div key={item.title} className="surface-sub rounded-xl p-4 space-y-2">
                          <div className="w-8 h-8 rounded-lg badge-info flex items-center justify-center">
                            <GuideIcon className="w-4 h-4" />
                          </div>
                          <h4 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)]">
                            {item.title}
                          </h4>
                          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                            {item.desc}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}

                {quickDetailModal.type === 'jadwal' && (
                  <>
                    <div className="scroll-fade-x flex gap-1.5 overflow-x-auto pb-1 px-1 no-scrollbar">
                      {['Semua', ...HARI_KULIAH].map((hari) => {
                        const active = modalJadwalHari === hari;
                        return (
                          <button
                            key={hari}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setModalJadwalHari(hari)}
                            className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-colors duration-150 active:scale-95 cursor-pointer ${
                              active
                                ? 'bg-[var(--accent-royal)] text-white'
                                : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)] hover:border-[var(--accent-royal-border)]'
                            }`}
                          >
                            {hari}
                          </button>
                        );
                      })}
                    </div>

                    <span className="sr-only" aria-live="polite">
                      {modalJadwalFiltered.length} jadwal ditampilkan
                    </span>

                    {modalJadwalFiltered.length === 0 ? (
                      <div className="empty-line-compact px-2">
                        <span>Kosong pada hari {modalJadwalHari}.</span>
                        <button
                          type="button"
                          onClick={() => setModalJadwalHari('Semua')}
                          className="text-xs font-bold text-[var(--accent-royal)] hover:underline cursor-pointer"
                        >
                          Semua Hari
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {modalJadwalFiltered.map((item) => {
                          const effectiveStatus = resolveEffectiveJadwalStatus(item, nowTimestamp);
                          const statusBadge = getKelasStatusBadge(effectiveStatus);
                          const cleanLinkCatatan = sanitizeHttpUrl(item.catatan_kelas, {
                            httpsOnly: true,
                          });
                          const safeTextCatatan = !cleanLinkCatatan
                            ? sanitizePlainText(item.catatan_kelas, { maxLen: 250 })
                            : '';

                          return (
                            <div
                              key={item.id}
                              className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors duration-150 ${
                                effectiveStatus === 'Diliburkan'
                                  ? 'badge-danger'
                                  : 'surface-sub hover:border-[var(--accent-royal-border)]'
                              }`}
                            >
                              <div className="space-y-1 min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                                    {item.hari}
                                  </span>
                                  {statusBadge && (
                                    <span
                                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${statusBadge.cls}`}
                                    >
                                      {statusBadge.icon}
                                      <span>{statusBadge.label}</span>
                                    </span>
                                  )}
                                </div>

                                <h4
                                  className={`font-extrabold text-sm ${
                                    effectiveStatus === 'Diliburkan'
                                      ? 'line-through opacity-75'
                                      : 'text-[var(--text-primary)]'
                                  }`}
                                >
                                  {item.matkul}
                                </h4>

                                <p className="text-xs text-[var(--text-muted)] flex flex-wrap items-center gap-1.5 tabular-nums">
                                  <span className="inline-flex items-center gap-1">
                                    <User className="w-3.5 h-3.5 shrink-0" />
                                    <span>{item.dosen || '-'}</span>
                                  </span>
                                  <span>·</span>
                                  <span className="inline-flex items-center gap-1">
                                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                                    <span>R.{item.ruang || '-'}</span>
                                  </span>
                                </p>

                                {item.catatan_kelas && (
                                  <div className="pt-0.5">
                                    {cleanLinkCatatan ? (
                                      <a
                                        href={cleanLinkCatatan}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="btn-ghost text-xs px-2.5 py-1"
                                      >
                                        <ExternalLink className="w-3 h-3 text-[var(--accent-royal)]" />
                                        <span>Link Kelas</span>
                                      </a>
                                    ) : (
                                      <p className="text-xs text-[var(--text-secondary)]">
                                        {safeTextCatatan}
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>

                              <div className="pill-time px-3 py-1.5 rounded-xl font-bold text-xs whitespace-nowrap flex items-center gap-1.5 self-start sm:self-center shrink-0">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>{item.jam}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}

                {quickDetailModal.type === 'tugas' && (
                  <>
                    {modalTugasSemester.length > 0 && (
                      <div className="surface-sub rounded-xl p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-[var(--text-secondary)]">
                            Progres Tugas SMT {aktifSmt}
                          </span>
                          <span className="font-extrabold text-[var(--accent-royal)] tabular-nums">
                            {modalTugasDoneCount}/{modalTugasSemester.length} ({modalTugasProgressPct}
                            %)
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-valuenow={modalTugasProgressPct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={`Progres penyelesaian tugas ${modalTugasProgressPct} persen`}
                          className="w-full neu-track rounded-full h-2"
                        >
                          <div
                            className="bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#10B981] h-2 rounded-full transition-[width] duration-300 ease-out"
                            style={{ width: `${modalTugasProgressPct}%` }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                        {['Semua', 'MENTARI', 'Mandiri', 'Kelompok'].map((kat) => {
                          const active = modalTugasKategori === kat;
                          return (
                            <button
                              key={kat}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setModalTugasKategori(kat)}
                              className={`min-h-[36px] px-3 py-1 rounded-xl text-xs font-bold whitespace-nowrap transition-colors duration-150 active:scale-95 cursor-pointer ${
                                active
                                  ? 'bg-[var(--accent-royal)] text-white'
                                  : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)] hover:border-[var(--accent-royal-border)]'
                              }`}
                            >
                              {kat}
                            </button>
                          );
                        })}
                      </div>

                      <div className="segmented-control" role="group" aria-label="Filter status tugas">
                        {['Semua', 'Aktif', 'Selesai'].map((st) => {
                          const active = modalTugasStatusFilter === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setModalTugasStatusFilter(st)}
                              className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors duration-150 cursor-pointer ${
                                active
                                  ? 'bg-[var(--accent-royal)] text-white'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {st}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <span className="sr-only" aria-live="polite">
                      {modalTugasFiltered.length} tugas ditampilkan
                    </span>

                    {modalTugasFiltered.length === 0 ? (
                      <div className="empty-line-compact px-2">
                        <span>
                          Tidak ada tugas ({modalTugasKategori} · {modalTugasStatusFilter}).
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setModalTugasKategori('Semua');
                            setModalTugasStatusFilter('Semua');
                          }}
                          className="text-xs font-bold text-[var(--accent-royal)] hover:underline cursor-pointer"
                        >
                          Reset
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {modalTugasFiltered.map((t) => {
                          const isDone = doneIdSet.has(String(t.id));
                          const badge = getTugasScheduleBadge(t);
                          const submitBtn = resolveSubmissionButton(t);
                          const safeSubmitHref = submitBtn
                            ? sanitizeHttpUrl(submitBtn.href, { httpsOnly: true })
                            : null;
                          const SubmitIcon = submitBtn?.icon || ExternalLink;
                          const startDateObj = t.tanggal_mulai ? new Date(t.tanggal_mulai) : null;
                          const hasValidStart =
                            startDateObj && !Number.isNaN(startDateObj.getTime());
                          const kategoriUpper = (t.kategori || 'MENTARI').toUpperCase();
                          const bentukText = normalizeBentukLabel(t.label);
                          const showBentukMeta =
                            kategoriUpper !== 'MENTARI' || bentukText !== 'Digital/Online';

                          const deadlineFormatted =
                            formatCompactDeadline(t.deadline) || 'Tanpa tenggat';

                          return (
                            <SwipeableTugasRow
                              key={t.id}
                              disabled={isGuest}
                              isDone={isDone}
                              onSwipeComplete={() => handleToggleTugasInModal(t.id)}
                              onHorizontalSwipeChange={handleTaskHorizontalSwipeChange}
                            >
                              <div
                                className={`p-3.5 rounded-xl border transition-colors duration-150 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                                  isDone
                                    ? 'bg-[var(--bg-muted)] border-[var(--border-solid)]'
                                    : 'surface-sub hover:border-[var(--accent-royal-border)]'
                                }`}
                              >
                                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                  <button
                                    type="button"
                                    aria-pressed={isDone}
                                    onClick={() => handleToggleTugasInModal(t.id)}
                                    className="w-10 h-10 -ml-2 -mt-1.5 rounded-full flex items-center justify-center hover:bg-[var(--bg-muted)] active:scale-95 transition-transform cursor-pointer shrink-0"
                                    aria-label={isDone ? 'Tandai belum selesai' : 'Tandai selesai'}
                                  >
                                    {isDone ? (
                                      <CheckSquare className="w-5 h-5 text-[var(--status-success-text)]" />
                                    ) : (
                                      <Square className="w-5 h-5 text-[var(--text-muted)] hover:text-[var(--accent-royal)]" />
                                    )}
                                  </button>

                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="badge-indigo text-[10px] font-bold px-2 py-0.5 rounded-full">
                                        {t.kategori || 'MENTARI'}
                                      </span>
                                      <span
                                        className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                                          isDone ? 'badge-success' : badge.cls
                                        }`}
                                      >
                                        {isDone ? 'Selesai' : badge.text}
                                      </span>
                                      <span className="text-[11px] font-bold text-[var(--text-muted)] truncate">
                                        · {t.matkul}
                                        {showBentukMeta ? ` · ${bentukText}` : ''}
                                      </span>
                                    </div>

                                    <h4
                                      className={`font-bold text-sm mt-1 ${
                                        isDone
                                          ? 'line-through text-[var(--text-muted)]'
                                          : 'text-[var(--text-primary)]'
                                      }`}
                                    >
                                      {t.judul}
                                    </h4>

                                    {t.deskripsi && (
                                      <p className="text-xs text-[var(--text-secondary)] mt-1 whitespace-pre-line">
                                        {t.deskripsi}
                                      </p>
                                    )}

                                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[var(--text-muted)] mt-1.5 tabular-nums">
                                      {hasValidStart && (
                                        <span className="inline-flex items-center gap-1">
                                          <CalendarRange className="w-3 h-3" />
                                          <span>Mulai {formatWibDateTimeShort(t.tanggal_mulai)}</span>
                                        </span>
                                      )}
                                      <span className="inline-flex items-center gap-1">
                                        <Clock className="w-3 h-3 text-[var(--status-warning-text)]" />
                                        <span>Tenggat {deadlineFormatted}</span>
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                {submitBtn && safeSubmitHref && (
                                  <a
                                    href={safeSubmitHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="btn-primary min-h-[40px] text-xs px-3.5 py-2 whitespace-nowrap self-start sm:self-center shrink-0"
                                  >
                                    <SubmitIcon className="w-3.5 h-3.5" />
                                    <span>{submitBtn.label}</span>
                                  </a>
                                )}
                              </div>
                            </SwipeableTugasRow>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}

                {quickDetailModal.type === 'kelompok' && (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ctxRandomizerStatus === 'live' ? (
                          <span className="badge-success inline-flex items-center gap-1 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full">
                            <Radio className="w-3 h-3" />
                            <span>Live</span>
                          </span>
                        ) : (
                          <span className="badge-warning inline-flex items-center gap-1 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full">
                            <span>
                              {ctxRandomizerStatus === 'offline' ? 'Offline' : 'Sinkron...'}
                            </span>
                          </span>
                        )}

                        {freshKelompokId &&
                          modalSelectedRandom &&
                          (freshKelompokId === modalSelectedRandom.id ||
                            freshKelompokId === 'fresh') && (
                            <span className="badge-royal inline-flex items-center gap-1 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full">
                              <Sparkles className="w-3 h-3" />
                              <span>Baru</span>
                            </span>
                          )}
                      </div>

                      <button
                        type="button"
                        disabled={refreshingKelompok}
                        onClick={handleRefreshKelompok}
                        aria-label="Segarkan kelompok"
                        title="Segarkan kelompok"
                        className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-4 h-4 ${refreshingKelompok ? 'animate-spin' : ''}`}
                        />
                      </button>
                    </div>

                    {randomList.length === 0 ? (
                      <div className="empty-line-compact px-2">
                        <span>Belum ada kelompok.</span>
                      </div>
                    ) : (
                      <>
                        <div className="space-y-2.5">
                          {randomList.length > 1 && (
                            <div className="scroll-fade-x flex items-center gap-1.5 overflow-x-auto pb-1 px-1 no-scrollbar">
                              {randomList.map((item, idx) => (
                                <button
                                  key={item.id || idx}
                                  type="button"
                                  aria-pressed={idx === safeModalKelompokIdx}
                                  onClick={() => setModalKelompokIndex(idx)}
                                  className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap border transition-colors duration-150 active:scale-95 cursor-pointer ${
                                    idx === safeModalKelompokIdx
                                      ? 'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)]'
                                      : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border-[var(--border-widget)] hover:border-[var(--accent-royal-border)]'
                                  }`}
                                >
                                  {item.judul || `Sesi #${idx + 1}`}
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="relative">
                            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              type="search"
                              inputMode="search"
                              enterKeyHint="search"
                              maxLength={80}
                              value={kelompokSearch}
                              onChange={(e) => setKelompokSearch(e.target.value)}
                              placeholder={isGuest ? 'Cari nama...' : 'Cari nama / NIM...'}
                              aria-label="Cari anggota kelompok"
                              className="w-full pl-9 pr-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base md:text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {(modalSelectedRandom?.groups || [])
                            .filter((g) => {
                              if (!trimmedSearch) return true;
                              const matchTitle = g.namaKelompok
                                ?.toLowerCase()
                                .includes(trimmedSearch);
                              const matchMember = (g.anggota || []).some((a) => {
                                const visibleNim = isGuest ? maskNim(a.nim) : String(a.nim || '');
                                return (
                                  a.nama?.toLowerCase().includes(trimmedSearch) ||
                                  visibleNim.toLowerCase().includes(trimmedSearch)
                                );
                              });
                              return matchTitle || matchMember;
                            })
                            .map((g, gIdx) => {
                              const isMyGroupCard =
                                profilMhs &&
                                (g.anggota || []).some(
                                  (a) =>
                                    (a.nim && a.nim === profilMhs.nim) ||
                                    a.nama?.trim().toLowerCase() ===
                                      profilMhs.nama?.trim().toLowerCase()
                                );

                              return (
                                <div
                                  key={gIdx}
                                  className={`p-4 rounded-2xl border transition-colors duration-150 ${
                                    isMyGroupCard
                                      ? 'bg-[var(--accent-royal-soft)] border-[var(--accent-royal-border)]'
                                      : 'surface-sub hover:border-[var(--accent-royal-border)]'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[var(--border-solid)]">
                                    <span className="font-extrabold text-[var(--text-primary)] text-xs sm:text-sm">
                                      {g.namaKelompok}
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      {isMyGroupCard && (
                                        <span className="bg-[var(--accent-royal)] text-white text-[10px] px-2 py-0.5 rounded-full font-bold">
                                          Kelompokmu
                                        </span>
                                      )}
                                      <span className="text-[10.5px] font-bold text-[var(--text-muted)] tabular-nums">
                                        {g.anggota?.length || 0} org
                                      </span>
                                    </div>
                                  </div>

                                  <ul className="space-y-1.5">
                                    {(g.anggota || []).map((anggota, aIdx) => {
                                      const visibleNim = anggota.nim
                                        ? isGuest
                                          ? maskNim(anggota.nim)
                                          : String(anggota.nim)
                                        : '';
                                      const isMe =
                                        profilMhs &&
                                        ((anggota.nim && anggota.nim === profilMhs.nim) ||
                                          anggota.nama?.trim().toLowerCase() ===
                                            profilMhs.nama?.trim().toLowerCase());
                                      const isMatched =
                                        trimmedSearch &&
                                        (anggota.nama?.toLowerCase().includes(trimmedSearch) ||
                                          visibleNim.toLowerCase().includes(trimmedSearch));

                                      return (
                                        <li
                                          key={aIdx}
                                          className={`text-xs px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 ${
                                            isMe
                                              ? 'bg-[#0F172A] text-white font-bold border border-[#38BDF8]'
                                              : isMatched
                                              ? 'badge-royal font-bold'
                                              : 'bg-[var(--surface-1)] text-[var(--text-secondary)] border border-[var(--border-solid)]'
                                          }`}
                                        >
                                          <span className="truncate">
                                            {aIdx + 1}. {anggota.nama}
                                          </span>
                                          {visibleNim && (
                                            <span
                                              className={`text-[10px] font-mono shrink-0 tabular-nums ${
                                                isMe ? 'text-[#38BDF8]' : 'text-[var(--text-muted)]'
                                              }`}
                                            >
                                              {visibleNim}
                                            </span>
                                          )}
                                        </li>
                                      );
                                    })}
                                  </ul>
                                </div>
                              );
                            })}
                        </div>
                      </>
                    )}
                  </>
                )}

                {quickDetailModal.type === 'event' && (
                  <Kegiatan isModal showConfirm={showConfirm} showAlert={showAlert} />
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}