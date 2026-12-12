import {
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
  createActionRateLimiter,
  createDebouncedFn,
  createThrottledFn,
  emitPortalEvent,
  maskNim,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  readStorageJson,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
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
  GraduationCap,
  Dices,
  ShieldCheck,
  ArrowRight,
  Edit3,
  Check,
  X,
  CheckSquare,
  LogIn,
  Wifi,
  Ban,
  Bell,
  BellOff,
  Compass,
  LayoutGrid,
  BarChart2,
  ChevronLeft,
  ChevronRight,
  Search,
  Square,
  RotateCcw,
  Radio,
  RefreshCw,
  Sparkles,
} from 'lucide-react';

const NAMA_HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const HARI_KULIAH = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const BERANDA_CACHE_KEY = 'beranda_dashboard_cache_v4';
const MAKRAB_STATUS_CACHE_KEY = 'makrab_status_cache';
const QUICK_WIDGET_POS_KEY = 'sifp013_quick_widget_pos_v3';
const PENDING_QUICK_MODAL_KEY = 'sifp013_pending_quick_modal';
const WIDGET_BTN_SIZE = 52;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

function sanitizeAnnouncementText(val, maxLen = 400, multiline = false) {
  return sanitizePlainText(val, { maxLen, multiline });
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

function persistMergedDoneIds(doneStorageKey, doneMapKey, nextIds, toggledId = null, isDone = null) {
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
    nextMap[String(toggledId)] = { done: Boolean(isDone), updatedAt: nowIso };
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
  const cleanUrl = sanitizeHttpUrl(rawUrl);
  const rawLabel = sanitizePlainText(tugasItem.label || '', { maxLen: 32 });
  const cleanLabel =
    rawLabel && rawLabel.toUpperCase() !== 'MENTARI' ? rawLabel : '';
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

function getDefaultWidgetPos(viewport = null) {
  const { width, height } = viewport || getViewportSize();
  const isMobile = width < 768;
  const marginX = width < 640 ? 18 : 28;
  const marginBottom = isMobile ? 92 : 32;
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
  const maxY = Math.max(minY, height - WIDGET_BTN_SIZE - (isMobile ? 92 : 32));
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
  const now = new Date();
  const target = new Date(deadlineStr);
  if (Number.isNaN(target.getTime())) {
    return {
      text: 'Terjadwal',
      cls: 'bg-[#E8F0F8] text-[#0B1324] border border-[#D3E1F0]',
    };
  }
  const diffDays = Math.ceil((target - now) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) {
    return { text: 'Terlewat', cls: 'bg-red-50 text-red-700 border border-red-200' };
  }
  if (diffDays === 0) {
    return { text: 'Hari Ini', cls: 'bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/45' };
  }
  if (diffDays === 1) {
    return { text: 'Besok', cls: 'bg-[#111E38] text-white border border-[#1E3A8A]/60' };
  }
  return {
    text: `H-${diffDays}`,
    cls: 'bg-[#E8F0F8] text-[#0B1324] border border-[#D3E1F0]',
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
        })}`,
        cls: 'bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD]',
      };
    }
  }
  return getDeadlineBadge(tugasItem?.deadline);
}

function formatCompactDeadline(deadlineStr) {
  const d = new Date(deadlineStr);
  if (Number.isNaN(d.getTime())) return '';
  const tanggal = d.toLocaleDateString('id-ID', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  const jam = d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${tanggal} • ${jam} WIB`;
}

function selectUpcomingTugasList(allTugas, targetSmt, doneIds) {
  const nowMs = Date.now();
  const doneSet = new Set((doneIds || []).map(String));
  const undoneSmt = (allTugas || []).filter(
    (t) => Number(t.semester) === Number(targetSmt) && !doneSet.has(String(t.id))
  );

  const activeOrScheduled = [];
  const overdue = [];

  for (const item of undoneSmt) {
    const deadlineMs = new Date(item.deadline).getTime();
    if (!Number.isNaN(deadlineMs) && deadlineMs < nowMs) {
      overdue.push(item);
    } else {
      activeOrScheduled.push(item);
    }
  }

  return [...activeOrScheduled, ...overdue].slice(0, 4);
}

function getKelasStatusBadge(statusKelas) {
  if (statusKelas === 'Online') {
    return {
      label: 'Online',
      cls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]',
      icon: <Wifi className="w-3 h-3 text-[#0EA5E9]" />,
    };
  }
  if (statusKelas === 'Diliburkan') {
    return {
      label: 'Diliburkan',
      cls: 'bg-red-50 text-red-700 border-red-200',
      icon: <Ban className="w-3 h-3" />,
    };
  }
  return null;
}

function readBerandaCache() {
  const raw = readSecureStorageJson(BERANDA_CACHE_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const safePengumuman =
    raw.pengumuman && typeof raw.pengumuman === 'object'
      ? {
          judul: sanitizeAnnouncementText(raw.pengumuman.judul || 'Info Kelas', 120),
          isi: sanitizeAnnouncementText(
            raw.pengumuman.isi || 'Belum ada pengumuman.',
            500,
            true
          ),
          updatedAt: raw.pengumuman.updatedAt || null,
        }
      : null;

  return {
    totalMahasiswa: typeof raw.totalMahasiswa === 'number' ? raw.totalMahasiswa : 0,
    aktifSmt: Number(raw.aktifSmt) || 3,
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
    pengumuman: safePengumuman,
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
  const hasPortalRandomizerSync = Array.isArray(ctxRandomizerHistory);
  const showAlertRef = useRef(showAlert);
  showAlertRef.current = showAlert;
  const isGuest = !userEmail;
  const validUserId =
    userId && UUID_PATTERN.test(String(userId).trim()) ? String(userId).trim() : null;
  const initialCache = useMemo(() => readBerandaCache(), []);
  const cacheMemoryRef = useRef(initialCache || {});
  const infoRateLimiterRef = useRef(createActionRateLimiter(1500));
  const isMountedRef = useRef(true);
  const modalBackdropMouseDownRef = useRef(false);

  const [loading, setLoading] = useState(!initialCache && isSupabaseConfigured);
  const [nowTimestamp, setNowTimestamp] = useState(() => Date.now());
  const [onlineCount, setOnlineCount] = useState(1);
  const [totalMahasiswa, setTotalMahasiswa] = useState(initialCache?.totalMahasiswa || 0);
  const [aktifSmt, setAktifSmt] = useState(
    () => Number(portalCtx?.aktifSmt) || initialCache?.aktifSmt || 3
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
    };
  }, []);

  // Sinkronisasi state doneTugasIds saat akun / mode tamu berganti
  useEffect(() => {
    const nextIds = readMergedDoneIds(doneStorageKey, doneMapKey);
    setDoneTugasIds(nextIds);
    latestDoneIdsRef.current = nextIds;
  }, [doneStorageKey, doneMapKey]);

  // Sinkronisasi instan daftar tugas mendatang saat semester atau checklist berubah
  useEffect(() => {
    setUpcomingTugas(selectUpcomingTugasList(allTugasList, aktifSmt, doneTugasIds));
  }, [allTugasList, aktifSmt, doneTugasIds]);

  // State Papan Pengumuman
  const [pengumuman, setPengumuman] = useState(
    initialCache?.pengumuman || {
      judul: 'Info Kelas',
      isi: 'Belum ada pengumuman.',
      updatedAt: null,
    }
  );
  const [isEditingInfo, setIsEditingInfo] = useState(false);
  const [editJudul, setEditJudul] = useState('');
  const [editIsi, setEditIsi] = useState('');
  const [savingInfo, setSavingInfo] = useState(false);

  // State Draggable Floating Akses Cepat (Icon Only)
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

  const resolvedWidgetPos = useMemo(
    () =>
      savedWidgetPos
        ? clampWidgetPos(savedWidgetPos.x, savedWidgetPos.y, viewportSize)
        : getDefaultWidgetPos(viewportSize),
    [savedWidgetPos, viewportSize]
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

  const aktifSmtRef = useRef(aktifSmt);
  aktifSmtRef.current = aktifSmt;
  const lastFetchRef = useRef(0);
  const isRefreshingRef = useRef(false);
  const presenceChannelRef = useRef(null);

  // Sinkronisasi semester aktif dengan PortalContext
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

  const customNickname = profilMhs?.nickname || authMeta?.nickname || '';
  const customAvatar = profilMhs?.avatar_url || authMeta?.avatar_url || '';

  const displayName = sanitizePlainText(
    customNickname ||
      (isAdmin
        ? 'Administrator'
        : profilMhs?.nama || (userEmail ? userEmail.split('@')[0] : 'Tamu SIFP013')),
    { maxLen: 60 }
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
    document.addEventListener('visibilitychange', syncNow);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', syncNow);
    };
  }, []);

  // Supabase Realtime Presence untuk hitung user online
  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;

    const presenceKey = getOrCreatePresenceKey(validUserId, userEmail);
    const presenceChannel = supabase.channel('online-kelas-sifp013', {
      config: {
        presence: { key: presenceKey },
      },
    });
    presenceChannelRef.current = presenceChannel;

    presenceChannel
      .on('presence', { event: 'sync' }, () => {
        if (!isMountedRef.current) return;
        const state = presenceChannel.presenceState();
        const count = Object.keys(state).length;
        setOnlineCount(Math.max(1, count));
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await presenceChannel
            .track({
              ...presenceTrackPayloadRef.current,
              online_at: new Date().toISOString(),
            })
            .catch(() => {});
        }
      });

    return () => {
      presenceChannelRef.current = null;
      supabase.removeChannel(presenceChannel);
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

  // Auto-clamp posisi floating widget saat ukuran layar berubah / rotasi layar
  useEffect(() => {
    const handleViewportResize = createThrottledFn(() => {
      const nextViewport = getViewportSize();
      setViewportSize(nextViewport);
      setSavedWidgetPos((prev) =>
        prev ? clampWidgetPos(prev.x, prev.y, nextViewport) : null
      );
    }, 120);

    window.addEventListener('resize', handleViewportResize);
    window.addEventListener('orientationchange', handleViewportResize);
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

  // Kontrak Event Quick Modal dari NotificationBell & Navbar (sifp013-open-quick-modal)
  const consumePendingQuickModal = useCallback((explicitPayload = null) => {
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
        // Abaikan jika sessionStorage tidak tersedia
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
      setQuickDetailModal({ type: 'tugas' });
    } else if (rawType === 'kegiatan' || rawType === 'event') {
      setQuickDetailModal({ type: 'event' });
    } else if (rawType === 'kelompok' && showRandomizerWidget) {
      setModalKelompokIndex(0);
      setKelompokSearch(payload.query || '');
      setQuickDetailModal({ type: 'kelompok' });
    }
  }, [showRandomizerWidget]);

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

  useEffect(() => {
    if (!quickDetailModal) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e) => {
      if (document.querySelector('[data-confirm-modal="true"]')) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        setQuickDetailModal(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [quickDetailModal]);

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
    if (!isSupabaseConfigured) return Number(portalCtx?.aktifSmt) || 3;

    try {
      const [pengaturanRes, jadwalRes] = await Promise.all([
        supabase
          .from('pengaturan')
          .select('id, data')
          .in('id', ['semester_jadwal', 'pengumuman_kelas', 'makrab_info']),
        supabase.from('jadwal_kuliah').select(JADWAL_SELECT_COLUMNS),
      ]);

      if (!isMountedRef.current) return Number(portalCtx?.aktifSmt) || 3;

      const pengaturanRows =
        !pengaturanRes.error && Array.isArray(pengaturanRes.data) ? pengaturanRes.data : [];
      const setSmtData = pengaturanRows.find((r) => r?.id === 'semester_jadwal')?.data;
      const setInfoData = pengaturanRows.find((r) => r?.id === 'pengumuman_kelas')?.data;
      const setMakrabData = pengaturanRows.find((r) => r?.id === 'makrab_info')?.data;

      const currentSmt =
        Number(setSmtData?.aktif) || Number(portalCtx?.aktifSmt) || aktifSmtRef.current || 3;
      setAktifSmt(currentSmt);

      const patch = { aktifSmt: currentSmt };

      if (setInfoData) {
        const normalizedInfo = {
          judul: sanitizeAnnouncementText(setInfoData.judul || 'Info Kelas', 120),
          isi: sanitizeAnnouncementText(
            setInfoData.isi || 'Belum ada pengumuman.',
            500,
            true
          ),
          updatedAt: setInfoData.updatedAt || null,
        };
        setPengumuman(normalizedInfo);
        patch.pengumuman = normalizedInfo;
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
      return Number(portalCtx?.aktifSmt) || aktifSmtRef.current || 3;
    }
  }, [portalCtx?.aktifSmt, writeCachePatch]);

  const fetchMhsCountAndRandom = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    try {
      const [mhsCountRes, randRes] = await Promise.all([
        supabase
          .from('mahasiswa')
          .select('nim', { count: 'exact', head: true })
          .not('nim', 'ilike', 'EXT-%'),
        !hasPortalRandomizerSync
          ? supabase
              .from('riwayat_randomizer')
              .select('id, judul, groups, created_at')
              .order('created_at', { ascending: false })
              .limit(15)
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
        supabase
          .from('kegiatan')
          .select(KEGIATAN_SELECT_COLUMNS)
          .order('nama', { ascending: true }),
        supabase.from('makrab').select('id, status'),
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

      const targetSmt = Number(overrideSmt || aktifSmtRef.current) || 3;

      try {
        const [tugasRes, cloudDoneRes] = await Promise.all([
          supabase
            .from('tugas_kuliah')
            .select(TUGAS_SELECT_COLUMNS)
            .order('deadline', { ascending: true }),
          validUserId
            ? supabase
                .from('tugas_mahasiswa')
                .select('done_ids')
                .eq('user_id', validUserId)
                .maybeSingle()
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
          const doneIds =
            !cloudDoneRes.error && Array.isArray(cloudDoneRes.data?.done_ids)
              ? cloudDoneRes.data.done_ids.map(String)
              : localDoneIds;

          if (!cloudDoneRes.error && Array.isArray(cloudDoneRes.data?.done_ids)) {
            persistMergedDoneIds(doneStorageKey, doneMapKey, doneIds);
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
    [validUserId, doneStorageKey, doneMapKey, writeCachePatch]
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
    let personalTugasChannel = null;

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

      // Isolasi tugas_mahasiswa di channel terpisah agar tidak memengaruhi channel publik saat login
      if (validUserId) {
        personalTugasChannel = supabase
          .channel(`beranda-tugas-personal-${validUserId}-${uid}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'tugas_mahasiswa',
              filter: `user_id=eq.${validUserId}`,
            },
            debouncedTugas
          )
          .subscribe();
      }
    };

    const joinTimer = window.setTimeout(setupChannels, 60);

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
          if (personalTugasChannel) {
            supabase.removeChannel(personalTugasChannel);
            personalTugasChannel = null;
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
        if (synced.pengumuman) setPengumuman(synced.pengumuman);
      } else if (e.key === MAKRAB_STATUS_CACHE_KEY && e.newValue) {
        setMakrabStatus(normalizeStatus(e.newValue));
      } else if (e.key === doneStorageKey || e.key === doneMapKey) {
        debouncedDoneLocal();
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('tugas-status-changed', debouncedDoneLocal);
    window.addEventListener('sifp013-roster-updated', debouncedMhsRandom);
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
      window.removeEventListener('tugas-status-changed', debouncedDoneLocal);
      window.removeEventListener('sifp013-roster-updated', debouncedMhsRandom);
      window.removeEventListener('storage', handleStorageSync);
      if (publicChannel) supabase.removeChannel(publicChannel);
      if (personalTugasChannel) supabase.removeChannel(personalTugasChannel);
    };
  }, [
    fetchAllInitial,
    fetchScheduleAndSettings,
    fetchEventsAndMakrab,
    fetchMhsCountAndRandom,
    fetchTugas,
    hasPortalRandomizerSync,
    ctxRefreshRandomizerData,
    validUserId,
    doneStorageKey,
    doneMapKey,
    isGuest,
    profilMhs?.nim,
  ]);

  const handleStartEditInfo = () => {
    setEditJudul(pengumuman.judul || '');
    setEditIsi(pengumuman.isi || '');
    setIsEditingInfo(true);
  };

  const handleSaveInfo = async () => {
    if (!isAdmin || savingInfo || !isSupabaseConfigured) return;
    if (!infoRateLimiterRef.current.tryAcquire()) return;

    setSavingInfo(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin ditolak.', 'error');
        return;
      }

      const payload = {
        judul: sanitizeAnnouncementText(editJudul, 120) || 'Info Kelas',
        isi: sanitizeAnnouncementText(editIsi, 500, true) || 'Belum ada pengumuman.',
        updatedAt: new Date().toISOString(),
      };

      const { error } = await supabase
        .from('pengaturan')
        .upsert({ id: 'pengumuman_kelas', data: payload }, { onConflict: 'id' });

      if (!isMountedRef.current) return;

      if (!error) {
        setPengumuman(payload);
        writeCachePatch({ pengumuman: payload });
        setIsEditingInfo(false);
        emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED, payload);
        showAlert?.('Pengumuman disimpan.', 'sukses');
      } else {
        showAlert?.('Gagal menyimpan pengumuman.', 'error');
      }
    } catch {
      if (isMountedRef.current) showAlert?.('Gagal menyimpan pengumuman.', 'error');
    } finally {
      if (isMountedRef.current) setSavingInfo(false);
    }
  };

  const handleOpenJadwalModal = () => {
    setModalJadwalHari('Semua');
    setQuickDetailModal({ type: 'jadwal' });
  };

  const handleOpenTugasModal = () => {
    setModalTugasKategori('Semua');
    setQuickDetailModal({ type: 'tugas' });
  };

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

  const handleToggleTugasInModal = async (tugasId) => {
    const cleanTaskId = String(tugasId ?? '').trim();
    if (!cleanTaskId || FORBIDDEN_KEYS.has(cleanTaskId)) return;

    const currentList = latestDoneIdsRef.current.map(String);
    const isMarkingDone = !currentList.includes(cleanTaskId);
    const next = isMarkingDone
      ? [...currentList, cleanTaskId]
      : currentList.filter((id) => id !== cleanTaskId);

    latestDoneIdsRef.current = next;
    setDoneTugasIds(next);
    showAlert?.(
      isMarkingDone ? 'Tugas selesai.' : 'Tugas belum selesai.',
      isMarkingDone ? 'sukses' : 'info'
    );

    const persistedIds = persistMergedDoneIds(
      doneStorageKey,
      doneMapKey,
      next,
      cleanTaskId,
      isMarkingDone
    );
    window.dispatchEvent(new Event('tugas-status-changed'));
    emitPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED, { tugasId: cleanTaskId, done: isMarkingDone });

    const filtered = selectUpcomingTugasList(allTugasList, aktifSmt, persistedIds);
    setUpcomingTugas(filtered);
    writeCachePatch({ upcomingTugas: filtered });

    if (validUserId && isSupabaseConfigured) {
      const seq = ++tugasSyncSeqRef.current;
      try {
        const { data: sessionRes } = await supabase.auth.getSession();
        const sessionUid = sessionRes?.session?.user?.id;
        if (!sessionUid || sessionUid !== validUserId || seq !== tugasSyncSeqRef.current) return;

        await supabase.from('tugas_mahasiswa').upsert(
          {
            user_id: validUserId,
            user_email: normalizeEmail(userEmail) || null,
            done_ids: persistedIds,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_id' }
        );
      } catch {
        // Tetap tersimpan lokal jika sedang offline
      }
    }
  };

  const kodeKelasDinamis = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

  const { nowDate, todayIdx, todayName, tomorrowName, currentMinutes } = useMemo(() => {
    const d = new Date(nowTimestamp);
    const idx = d.getDay();
    const nextIdx = (idx + 1) % 7;
    return {
      nowDate: d,
      todayIdx: idx,
      todayName: NAMA_HARI[idx],
      tomorrowName: NAMA_HARI[nextIdx],
      currentMinutes: d.getHours() * 60 + d.getMinutes(),
    };
  }, [nowTimestamp]);

  const jadwalSemesterIni = useMemo(
    () => jadwalList.filter((j) => Number(j.semester) === Number(aktifSmt)),
    [jadwalList, aktifSmt]
  );

  const jadwalToday = useMemo(
    () =>
      jadwalSemesterIni
        .filter((j) => j.hari === todayName)
        .sort((a, b) => (a.jam || '').localeCompare(b.jam || '')),
    [jadwalSemesterIni, todayName]
  );

  const jadwalTomorrow = useMemo(
    () =>
      jadwalSemesterIni
        .filter((j) => j.hari === tomorrowName)
        .sort((a, b) => (a.jam || '').localeCompare(b.jam || '')),
    [jadwalSemesterIni, tomorrowName]
  );

  const { reminderEnabled, toggleReminder } = useLocalReminder({
    jadwalToday,
    upcomingTugas,
  });

  // Resolusi jadwal cerdas: Hari Ini -> Besok -> Kuliah Terdekat Berikutnya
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
      const matches = jadwalSemesterIni
        .filter((j) => j.hari === candidateDay)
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
          viewportH - (resolvedWidgetPos.y + WIDGET_BTN_SIZE) - (isMobileViewport ? 92 : 28)
        )
      );

  const safeModalKelompokIdx =
    randomList.length > 0 ? Math.min(modalKelompokIndex, randomList.length - 1) : 0;
  const modalSelectedRandom = randomList[safeModalKelompokIdx] || null;
  const trimmedSearch = deferredKelompokSearch.trim().toLowerCase();

  const modalJadwalFiltered = useMemo(
    () =>
      jadwalSemesterIni
        .filter((j) => modalJadwalHari === 'Semua' || j.hari === modalJadwalHari)
        .sort((a, b) => {
          const idxA = HARI_KULIAH.indexOf(a.hari);
          const idxB = HARI_KULIAH.indexOf(b.hari);
          if (idxA !== idxB) return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
          return (a.jam || '').localeCompare(b.jam || '');
        }),
    [jadwalSemesterIni, modalJadwalHari]
  );

  const modalTugasSemester = useMemo(
    () => allTugasList.filter((t) => Number(t.semester) === Number(aktifSmt)),
    [allTugasList, aktifSmt]
  );

  const modalTugasDoneCount = useMemo(() => {
    const doneSet = new Set(doneTugasIds.map(String));
    return modalTugasSemester.filter((t) => doneSet.has(String(t.id))).length;
  }, [modalTugasSemester, doneTugasIds]);

  const modalTugasFiltered = useMemo(
    () =>
      modalTugasSemester.filter((t) => {
        if (modalTugasKategori === 'Semua') return true;
        return (t.kategori || 'MENTARI').toLowerCase() === modalTugasKategori.toLowerCase();
      }),
    [modalTugasSemester, modalTugasKategori]
  );

  const modalMeta = useMemo(() => {
    if (!quickDetailModal) return null;
    switch (quickDetailModal.type) {
      case 'jadwal':
        return {
          title: `Jadwal Kuliah • Semester ${aktifSmt}`,
          subtitle: `${jadwalSemesterIni.length} Mata Kuliah`,
          icon: <Calendar className="w-4 h-4" />,
          maxWidthClass: 'max-w-2xl',
        };
      case 'tugas':
        return {
          title: `Tugas • Semester ${aktifSmt}`,
          subtitle: `${modalTugasDoneCount}/${modalTugasSemester.length} Selesai`,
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
    modalSelectedRandom,
    kodeKelasDinamis,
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

  const doneIdSet = useMemo(() => new Set(doneTugasIds.map(String)), [doneTugasIds]);

  return (
    <div className="space-y-5 animate-fade-in">
      {/* 1. HERO HEADER — SIF013 CYBER BLUE & OBSIDIAN */}
      <div className="bg-gradient-to-br from-[#060A14] via-[#0A1326] to-[#0E1E3D] hero-pattern rounded-2xl p-5 sm:p-6 text-white shadow-lg border border-[#1E3A8A]/60 border-b-4 border-b-[#38BDF8] relative overflow-hidden">
        <div className="pointer-events-none absolute -right-12 -top-12 w-56 h-56 rounded-full bg-[#38BDF8]/12 blur-2xl" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 sm:gap-4">
            {!isGuest && (
              <SafeAvatar
                src={customAvatar}
                alt={displayName}
                className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl object-cover border-2 border-[#38BDF8] shadow-[0_0_20px_rgba(56,189,248,0.28)] shrink-0 bg-[#0A1326]"
                fallback={
                  <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-[#111E38] border border-[#38BDF8]/45 flex items-center justify-center font-black text-xl text-[#7DD3FC] shrink-0">
                    {displayName.charAt(0).toUpperCase()}
                  </div>
                }
              />
            )}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <span className="bg-gradient-to-r from-[#38BDF8] to-[#0EA5E9] text-[#060A14] text-[11px] px-2.5 py-0.5 rounded-md font-extrabold tracking-wide shadow-2xs">
                  {kodeKelasDinamis}
                </span>
                {profilMhs?.nim && (
                  <span className="bg-black/45 border border-[#38BDF8]/35 text-[#E0F2FE] text-[11px] px-2.5 py-0.5 rounded-md font-mono">
                    {profilMhs.nim}
                  </span>
                )}
                {isAdmin && (
                  <span className="bg-red-600 text-white text-[11px] px-2.5 py-0.5 rounded-md font-bold">
                    ADMIN
                  </span>
                )}
              </div>

              <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white truncate">
                Halo, {displayName}!
              </h1>

              {/* Baris metadata pasif terpadu */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#B8CCE0] mt-1">
                <span>
                  {nowDate.toLocaleDateString('id-ID', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
                </span>
                <span className="text-white/25">•</span>
                <span className="inline-flex items-center gap-1.5 text-[#7DD3FC] font-semibold tabular-nums">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8] animate-pulse" />
                  <span>{onlineCount} Online</span>
                </span>
                <span className="text-white/25">•</span>
                {isAdmin ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('anggota')}
                    className="inline-flex items-center gap-1 text-[#7DD3FC] hover:underline font-semibold cursor-pointer tabular-nums"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>{totalMahasiswa} Mahasiswa</span>
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[#B8CCE0] font-medium tabular-nums">
                    <Users className="w-3.5 h-3.5 text-[#38BDF8]" />
                    <span>{totalMahasiswa} Mahasiswa</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Kelompok Tombol Aksi Utama */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              aria-pressed={reminderEnabled}
              onClick={toggleReminder}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98] inline-flex items-center gap-1.5 cursor-pointer ${
                reminderEnabled
                  ? 'bg-[#0EA5E9]/20 border-[#38BDF8]/55 text-[#7DD3FC]'
                  : 'bg-white/10 hover:bg-white/15 border-white/15 text-[#F3F7FC]'
              }`}
            >
              {reminderEnabled ? (
                <>
                  <Bell className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Pengingat Aktif</span>
                </>
              ) : (
                <>
                  <BellOff className="w-3.5 h-3.5 text-[#B8CCE0]" />
                  <span>Pengingat</span>
                </>
              )}
            </button>

            {isAdmin ? (
              <button
                type="button"
                onClick={() => setActiveTab('admin-panel')}
                className="bg-red-600 hover:bg-red-700 text-white font-bold px-3.5 py-2 rounded-xl shadow-sm transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98] flex items-center gap-1.5 text-xs whitespace-nowrap cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Admin Panel</span>
              </button>
            ) : isGuest ? (
              <button
                type="button"
                onClick={() => setActiveTab('login')}
                className="bg-gradient-to-r from-[#38BDF8] to-[#0EA5E9] hover:from-[#7DD3FC] hover:to-[#38BDF8] text-[#060A14] font-extrabold px-3.5 py-2 rounded-xl shadow-sm transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98] flex items-center gap-1.5 text-xs whitespace-nowrap cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>Masuk</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('profil')}
                className="bg-white/10 hover:bg-white/20 border border-white/20 text-white font-bold px-3.5 py-2 rounded-xl transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98] flex items-center gap-1.5 text-xs whitespace-nowrap cursor-pointer"
              >
                <User className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Profil</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. PENGUMUMAN KELAS */}
      <div className="card-elevated border-l-4 border-l-[#0EA5E9] rounded-2xl p-4 sm:px-5 sm:py-4">
        <div className="flex items-start sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 flex-1 min-w-0">
            <div className="p-2 bg-[#F0F9FF] text-[#0EA5E9] border border-[#BAE6FD] rounded-xl shrink-0 shadow-2xs">
              <Megaphone className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>

            {!isEditingInfo ? (
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider bg-[#0A1326] text-[#7DD3FC] px-2 py-0.5 rounded-md">
                    Pengumuman
                  </span>
                  <h2 className="font-extrabold text-[#0B1324] text-sm">
                    {pengumuman.judul}
                  </h2>
                  {pengumuman.updatedAt && (
                    <span className="text-[11px] text-[#64748B] font-semibold">
                      •{' '}
                      {new Date(pengumuman.updatedAt).toLocaleDateString('id-ID', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  )}
                </div>
                <p className="text-xs sm:text-sm text-[#334155] mt-1 whitespace-pre-line leading-relaxed">
                  {pengumuman.isi}
                </p>
              </div>
            ) : (
              <div className="flex-1 space-y-2.5 animate-fade-in">
                <input
                  type="text"
                  maxLength={120}
                  value={editJudul}
                  onChange={(e) => setEditJudul(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setIsEditingInfo(false);
                  }}
                  aria-label="Judul pengumuman"
                  className="w-full px-3 py-1.5 bg-[#F3F7FC] focus:bg-white border border-[#B8CCE0] rounded-xl text-sm font-bold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]/35 focus:border-[#0EA5E9] transition-all"
                  placeholder="Judul..."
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
                  className="w-full px-3 py-1.5 bg-[#F3F7FC] focus:bg-white border border-[#B8CCE0] rounded-xl text-sm text-[#334155] focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]/35 focus:border-[#0EA5E9] transition-all"
                  placeholder="Isi pengumuman..."
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleSaveInfo}
                    disabled={savingInfo}
                    className="bg-[#0A1326] hover:bg-[#111E38] text-white text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer transition-all active:scale-[0.98] disabled:opacity-60"
                  >
                    <Check className="w-3.5 h-3.5 text-[#38BDF8]" />
                    <span>{savingInfo ? 'Menyimpan...' : 'Simpan'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingInfo(false)}
                    className="bg-[#E8F0F8] border border-[#B8CCE0] text-[#334155] text-xs font-bold px-3 py-1.5 rounded-lg inline-flex items-center gap-1 hover:bg-[#D3E1F0] cursor-pointer transition-all active:scale-[0.98]"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Batal</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {isAdmin && !isEditingInfo && (
            <button
              type="button"
              onClick={handleStartEditInfo}
              className="text-xs bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0B1324] hover:text-white border border-[#D3E1F0] font-bold px-3 py-1.5 rounded-lg inline-flex items-center gap-1 shrink-0 transition-all duration-200 active:scale-[0.98] cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit</span>
            </button>
          )}
        </div>
      </div>

      {/* 3. BARIS UTAMA: JADWAL KULIAH & DEADLINE TUGAS (SEJAJAR) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* JADWAL KULIAH */}
        <div className="lg:col-span-7 card-elevated rounded-2xl p-5 sm:p-6 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2.5 mb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#0A1326] border border-[#38BDF8]/40 text-[#38BDF8] flex items-center justify-center shrink-0 shadow-2xs">
                <Calendar className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base sm:text-lg font-extrabold text-[#0B1324]">
                    Jadwal Kuliah
                  </h2>
                  <span
                    className={`text-[11px] font-extrabold px-2.5 py-0.5 rounded-full tracking-wide ${
                      effectiveMode === 'today'
                        ? 'bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/45'
                        : 'bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD]'
                    }`}
                  >
                    {effectiveMode === 'today'
                      ? `Hari Ini • ${targetDayName}`
                      : effectiveMode === 'tomorrow'
                      ? `Besok • ${targetDayName}`
                      : `Terdekat • ${targetDayName}`}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="inline-flex items-center bg-[#E8F0F8] border border-[#D3E1F0] p-0.5 rounded-xl">
                {scheduleFilterTabs.map((tab) => {
                  const isSelected = effectiveMode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() =>
                        setScheduleTab(tab.id === autoMode ? 'auto' : tab.id)
                      }
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-[#0A1326] text-[#7DD3FC] shadow-2xs'
                          : 'text-[#334155] hover:text-[#0B1324]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={handleOpenJadwalModal}
                className="group text-xs font-bold text-[#0B1324] hover:text-white bg-[#E8F0F8] hover:bg-[#0A1326] border border-[#D3E1F0] px-3 py-1.5 rounded-xl inline-flex items-center gap-1 transition-all duration-200 active:scale-[0.98] cursor-pointer"
              >
                <span>Semua</span>
                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
              </button>
            </div>
          </div>

          {effectiveMode === 'upcoming' && emptyOffDaysNote && (
            <div className="mb-3 px-3.5 py-2 rounded-xl bg-[#F0F9FF] border border-[#BAE6FD] flex items-center gap-2 text-xs font-semibold text-[#0369A1]">
              <Calendar className="w-3.5 h-3.5 text-[#0EA5E9] shrink-0" />
              <span>
                {emptyOffDaysNote} • Berikutnya: {targetDayName}
              </span>
            </div>
          )}

          <div className="flex-1 flex flex-col justify-center">
            {loading ? (
              <div className="space-y-3" aria-hidden="true">
                {[1, 2].map((n) => (
                  <div
                    key={n}
                    className="p-4 rounded-xl bg-[#E8F0F8]/70 border border-[#D3E1F0] h-20 animate-pulse"
                  />
                ))}
              </div>
            ) : displayedSchedule.length === 0 ? (
              <div className="p-5 bg-[#E8F0F8]/60 border border-dashed border-[#B8CCE0] rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-xs font-semibold text-[#334155]">
                  <Calendar className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span>Tidak ada jadwal {targetDayName}.</span>
                </div>
                {nearestUpcomingDay && (
                  <button
                    type="button"
                    onClick={() => setScheduleTab('upcoming')}
                    className="text-xs font-bold text-[#0369A1] hover:text-[#0B1324] bg-[#F0F9FF] hover:bg-[#BAE6FD]/50 border border-[#BAE6FD] px-3 py-1.5 rounded-lg inline-flex items-center gap-1 self-start sm:self-auto transition-colors cursor-pointer"
                  >
                    <span>Jadwal {nearestUpcomingDay}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {displayedSchedule.map((item, idx) => {
                  const statusBadge = getKelasStatusBadge(item.status_kelas);
                  const cleanLinkCatatan = sanitizeHttpUrl(item.catatan_kelas);
                  const safeTextCatatan = !cleanLinkCatatan
                    ? sanitizePlainText(item.catatan_kelas, { maxLen: 250 })
                    : '';

                  const startMin = parseStartMinutes(item.jam);
                  const endMin = parseEndMinutes(item.jam);
                  const isOngoing =
                    effectiveMode === 'today' &&
                    item.status_kelas !== 'Diliburkan' &&
                    startMin !== null &&
                    endMin !== null &&
                    currentMinutes >= startMin &&
                    currentMinutes < endMin;

                  return (
                    <div
                      key={item.id}
                      style={{ animationDelay: `${Math.min(idx, 6) * 35}ms` }}
                      className={`animate-card-enter p-4 rounded-xl border transition-all duration-200 hover:-translate-y-0.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        item.status_kelas === 'Diliburkan'
                          ? 'border-red-200 bg-red-50/40'
                          : isOngoing
                          ? 'border-[#0EA5E9] border-l-4 border-l-[#0EA5E9] bg-[#F0F9FF]/90 shadow-xs'
                          : 'border-[#D3E1F0] hover:border-[#0EA5E9]/65 bg-[#E8F0F8]/60 hover:bg-[#E8F0F8]'
                      }`}
                    >
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3
                            className={`font-extrabold text-sm sm:text-[15px] ${
                              item.status_kelas === 'Diliburkan'
                                ? 'line-through text-[#64748B]'
                                : 'text-[#0B1324]'
                            }`}
                          >
                            {item.matkul}
                          </h3>

                          {isOngoing && (
                            <span className="text-[10px] font-extrabold bg-[#38BDF8] text-[#060A14] px-2 py-0.5 rounded-full inline-flex items-center gap-1 shadow-2xs">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#060A14] animate-pulse" />
                              <span>Berlangsung</span>
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#334155]">
                          <span className="flex items-center gap-1">
                            <User className="w-3.5 h-3.5 text-[#64748B]" />
                            {item.dosen || '-'}
                          </span>
                          <span className="flex items-center gap-1 font-semibold text-[#0B1324]">
                            <MapPin className="w-3.5 h-3.5 text-[#0EA5E9]" />
                            Ruang {item.ruang || '-'}
                          </span>
                        </div>

                        {item.catatan_kelas && (
                          <div className="pt-1">
                            {cleanLinkCatatan ? (
                              <a
                                href={cleanLinkCatatan}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="inline-flex items-center gap-1 text-xs font-bold text-[#0B1324] hover:bg-[#0A1326] hover:text-white bg-white px-2.5 py-1 rounded-lg border border-[#B8CCE0] transition-all"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Link Kelas</span>
                              </a>
                            ) : (
                              <p className="text-xs text-[#334155] bg-white border border-[#D3E1F0] px-2.5 py-1 rounded-lg inline-block">
                                {safeTextCatatan}
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {statusBadge && (
                          <span
                            className={`text-xs font-bold px-2.5 py-1.5 rounded-lg border inline-flex items-center justify-center gap-1 ${statusBadge.cls}`}
                          >
                            {statusBadge.icon}
                            <span>{statusBadge.label}</span>
                          </span>
                        )}

                        <div className="bg-[#0A1326] text-white px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap flex items-center gap-1.5 shadow-2xs">
                          <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
                          <span>{item.jam}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* DEADLINE TUGAS */}
        <div className="lg:col-span-5 card-elevated rounded-2xl p-5 sm:p-6 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 flex items-center justify-center shrink-0 shadow-2xs">
                <CheckSquare className="w-5 h-5" />
              </div>
              <div className="flex items-center gap-2">
                <h2 className="font-extrabold text-[#0B1324] text-base sm:text-lg">
                  Deadline Tugas
                </h2>
                {upcomingTugas.length > 0 && (
                  <span className="text-[11px] font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2 py-0.5 rounded-full tabular-nums">
                    {upcomingTugas.length}
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={handleOpenTugasModal}
              className="group text-xs font-bold text-[#0B1324] hover:text-white bg-[#E8F0F8] hover:bg-[#0A1326] border border-[#D3E1F0] px-3 py-1.5 rounded-xl inline-flex items-center gap-1 cursor-pointer transition-all duration-200 active:scale-[0.98]"
            >
              <span>Semua</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>

          <div className="flex-1 flex flex-col justify-center">
            {upcomingTugas.length === 0 ? (
              <div className="p-5 rounded-xl bg-[#E8F0F8]/60 border border-dashed border-[#B8CCE0] flex items-center gap-2.5 text-xs font-semibold text-[#334155]">
                <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Semua tugas selesai.</span>
              </div>
            ) : (
              <div className="space-y-2.5">
                {upcomingTugas.map((t, idx) => {
                  const badge = getTugasScheduleBadge(t);
                  const submitBtn = resolveSubmissionButton(t);
                  const safeSubmitHref = submitBtn ? sanitizeHttpUrl(submitBtn.href) : null;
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
                      style={{ animationDelay: `${Math.min(idx, 6) * 35}ms` }}
                      className="animate-card-enter p-3.5 rounded-xl border border-[#D3E1F0] hover:border-[#0EA5E9]/70 hover:-translate-y-0.5 active:scale-[0.99] bg-[#E8F0F8]/60 hover:bg-[#E8F0F8] cursor-pointer transition-all duration-200 space-y-2"
                    >
                      {/* Baris Atas: Nama Mata Kuliah & Badge Waktu Seragam */}
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-extrabold text-[#0B1324] text-xs sm:text-sm leading-snug line-clamp-1">
                          {t.matkul}
                        </h3>
                        <span
                          className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md whitespace-nowrap shrink-0 ${badge.cls}`}
                        >
                          {badge.text}
                        </span>
                      </div>

                      {/* Baris Bawah: Pertemuan/Judul, Tenggat & Aksi Ringkas */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="text-[11px] font-bold bg-white text-[#0B1324] border border-[#D3E1F0] px-2 py-0.5 rounded-md truncate max-w-[140px]">
                            {t.judul}
                          </span>
                          {deadlineText && (
                            <span className="text-[11px] font-medium text-[#334155] inline-flex items-center gap-1 truncate">
                              <Clock className="w-3 h-3 text-[#0EA5E9] shrink-0" />
                              <span>{deadlineText}</span>
                            </span>
                          )}
                        </div>

                        {submitBtn && safeSubmitHref && (
                          <a
                            href={safeSubmitHref}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[10px] font-bold bg-[#0A1326] hover:bg-[#111E38] text-[#7DD3FC] px-2.5 py-1 rounded-lg inline-flex items-center gap-1 shrink-0 transition-colors"
                          >
                            <SubmitIcon className="w-3 h-3" />
                            <span>{submitBtn.label}</span>
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 4. BARIS SEKUNDER: DISKUSI FORUM & SEMINAR WORKSHOP */}
      {(showForumWidget || showSeminarWidget) && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {showForumWidget && (
            <div className={showSeminarWidget ? 'lg:col-span-8' : 'lg:col-span-12'}>
              <ForumHotWidget
                onOpenForum={() => setActiveTab('forum')}
                onOpenThread={onOpenThread}
              />
            </div>
          )}
          {showSeminarWidget && (
            <div className={showForumWidget ? 'lg:col-span-4' : 'lg:col-span-12'}>
              <SeminarBerandaWidget showAlert={showAlert} />
            </div>
          )}
        </div>
      )}

      {/* 5. DRAGGABLE FLOATING AKSES CEPAT (ICON ONLY) */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={floatingRef}
            style={{
              left: `${resolvedWidgetPos.x}px`,
              top: `${resolvedWidgetPos.y}px`,
            }}
            className={`fixed z-40 select-none ${
              isDraggingWidget ? '' : 'transition-[left,top] duration-200 ease-out'
            }`}
          >
            {floatingOpen && (
              <div
                style={{
                  left: `${popoverRelativeLeft}px`,
                  width: `${popoverWidth}px`,
                  maxHeight: `${popoverMaxHeight}px`,
                }}
                className={`surface-sheen absolute bg-white rounded-2xl border border-[#B8CCE0] shadow-2xl overflow-hidden flex flex-col animate-fade-in ${
                  openPopoverUpward ? 'bottom-full mb-3' : 'top-full mt-3'
                }`}
              >
                <div className="bg-gradient-to-r from-[#060A14] via-[#0A1326] to-[#0F2142] hero-pattern px-3.5 pt-3 pb-2.5 border-b-2 border-[#38BDF8] shrink-0">
                  <div className="flex items-center justify-between mb-2.5 gap-2">
                    <span className="text-xs font-extrabold text-[#7DD3FC] tracking-wide uppercase truncate">
                      Akses Cepat
                    </span>

                    <div className="flex items-center gap-1 shrink-0">
                      {savedWidgetPos && (
                        <button
                          type="button"
                          onClick={handleResetWidgetPos}
                          aria-label="Reset posisi tombol"
                          className="p-1 rounded-lg text-[#B8CCE0] hover:text-[#38BDF8] hover:bg-white/10 transition-colors cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setFloatingOpen(false)}
                        aria-label="Tutup Akses Cepat"
                        className="p-1 rounded-lg text-[#B8CCE0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div
                    className={`grid ${
                      visibleFloatingTabs.length === 4
                        ? 'grid-cols-4'
                        : visibleFloatingTabs.length === 3
                        ? 'grid-cols-3'
                        : 'grid-cols-2'
                    } gap-1 bg-[#111E38] p-1 rounded-xl`}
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
                          className={`py-1.5 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all duration-200 active:scale-[0.97] cursor-pointer ${
                            isActive
                              ? 'bg-[#38BDF8] text-[#060A14] shadow-xs'
                              : 'text-[#B8CCE0] hover:text-white'
                          }`}
                        >
                          <IconComp className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="p-3.5 overflow-y-auto overscroll-contain bg-[#F3F7FC] flex-1">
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
                    <div className="bg-white rounded-xl border border-[#D3E1F0] p-4 space-y-3 animate-fade-in">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-lg bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 flex items-center justify-center">
                            <Tent className="w-4 h-4" />
                          </div>
                          <h3 className="font-extrabold text-[#0B1324] text-sm">Event Kelas</h3>
                        </div>
                        <button
                          type="button"
                          onClick={handleOpenEventDetail}
                          className="group text-xs font-bold text-[#0369A1] hover:text-[#0B1324] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>Semua</span>
                          <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                        </button>
                      </div>

                      {!hasActiveEvents ? (
                        <div className="px-3.5 py-3 bg-[#E8F0F8]/70 border border-dashed border-[#B8CCE0] rounded-xl text-xs font-semibold text-[#64748B] text-center">
                          Tidak ada event aktif.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {isMakrabOnProgress && (
                            <div
                              onClick={handleOpenEventDetail}
                              className="p-3.5 bg-[#E8F0F8]/80 hover:bg-[#E8F0F8] border border-[#D3E1F0] hover:border-[#0EA5E9]/60 rounded-xl cursor-pointer transition-all duration-200"
                            >
                              <div className="flex justify-between items-center text-xs font-bold text-[#0B1324] mb-1.5">
                                <span>Malam Keakraban</span>
                                <span className="tabular-nums">{makrabPersen}%</span>
                              </div>
                              <div className="w-full bg-[#D3E1F0] rounded-full h-2 overflow-hidden mb-1.5">
                                <div
                                  className="bg-gradient-to-r from-[#0284C7] via-[#0EA5E9] to-[#38BDF8] h-2 rounded-full transition-all duration-700 ease-out"
                                  style={{ width: `${makrabPersen}%` }}
                                />
                              </div>
                              <p className="text-[11px] text-[#334155]">
                                <b className="text-[#0B1324]">{makrabStats.lunas}</b> Lunas •{' '}
                                <b className="text-[#0B1324]">{makrabStats.dp}</b> DP 50%
                              </p>
                            </div>
                          )}

                          {onProgressKegiatan.map((keg, idx) => (
                            <div
                              key={keg.id}
                              onClick={handleOpenEventDetail}
                              style={{ animationDelay: `${Math.min(idx, 5) * 30}ms` }}
                              className="animate-card-enter p-3 bg-[#E8F0F8]/70 hover:bg-[#E8F0F8] rounded-xl border border-[#D3E1F0] hover:border-[#0EA5E9]/60 flex items-center justify-between gap-2 text-xs cursor-pointer transition-all duration-200"
                            >
                              <span className="font-bold text-[#0B1324] truncate">
                                {keg.ikon || '📌'} {keg.nama}
                              </span>
                              <span className="bg-[#0A1326] text-[#7DD3FC] font-bold px-2.5 py-0.5 rounded-full shrink-0 text-[10px]">
                                On Progress
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {floatingTab === 'kelompok' && showRandomizerWidget && (
                    <div
                      className={`bg-white rounded-xl border p-4 space-y-3 animate-fade-in transition-all ${
                        freshKelompokId
                          ? 'border-[#38BDF8] ring-2 ring-[#38BDF8]/30'
                          : 'border-[#D3E1F0]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 flex items-center justify-center shrink-0">
                            <Dices className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <h3 className="font-extrabold text-[#0B1324] text-sm truncate">
                                {activeRandomItem ? activeRandomItem.judul : 'Kelompok'}
                              </h3>
                              {freshKelompokId &&
                                activeRandomItem &&
                                (freshKelompokId === activeRandomItem.id ||
                                  freshKelompokId === 'fresh') && (
                                  <span className="inline-flex items-center gap-0.5 text-[9.5px] font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-1.5 py-0.5 rounded-full shrink-0">
                                    <Sparkles className="w-2.5 h-2.5 text-[#0EA5E9]" />
                                    <span>Baru</span>
                                  </span>
                                )}
                            </div>
                            {ctxRandomizerStatus === 'live' && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700">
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
                              aria-label="Muat ulang data kelompok"
                              className="w-6 h-6 rounded-md bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0369A1] hover:text-white border border-[#D3E1F0] flex items-center justify-center transition-all cursor-pointer disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${refreshingKelompok ? 'animate-spin' : ''}`}
                              />
                            </button>
                          )}

                          {hasMultipleKelompok && (
                            <>
                              <span className="text-[10px] font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2 py-0.5 rounded-full tabular-nums">
                                {safeKelompokIndex + 1}/{randomList.length}
                              </span>
                              <button
                                type="button"
                                onClick={() => goToKelompokSlide(safeKelompokIndex - 1)}
                                aria-label="Kelompok sebelumnya"
                                className="w-6 h-6 rounded-md bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0B1324] hover:text-white border border-[#D3E1F0] flex items-center justify-center transition-all cursor-pointer"
                              >
                                <ChevronLeft className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => goToKelompokSlide(safeKelompokIndex + 1)}
                                aria-label="Kelompok berikutnya"
                                className="w-6 h-6 rounded-md bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0B1324] hover:text-white border border-[#D3E1F0] flex items-center justify-center transition-all cursor-pointer"
                              >
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => handleOpenKelompokDetail(safeKelompokIndex)}
                            className="group text-xs font-bold text-[#0369A1] hover:text-[#0B1324] inline-flex items-center gap-1 ml-1 cursor-pointer"
                          >
                            <span>Semua</span>
                            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                          </button>
                        </div>
                      </div>

                      {!activeRandomItem ? (
                        <div className="px-3.5 py-3 text-xs font-semibold text-[#64748B] bg-[#E8F0F8]/70 rounded-xl border border-dashed border-[#B8CCE0] text-center">
                          Belum ada kelompok.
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
                                className="bg-[#F0F9FF]/90 hover:bg-[#F0F9FF] border border-[#BAE6FD] rounded-xl p-3.5 cursor-pointer transition-all"
                              >
                                <div className="flex items-center justify-between mb-2">
                                  <span className="font-extrabold text-[#0B1324] text-xs">
                                    {activeMyGroup.namaKelompok}
                                  </span>
                                  <span className="text-[10px] bg-[#0A1326] text-[#7DD3FC] px-2 py-0.5 rounded-full font-bold">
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
                                            ? 'bg-[#0A1326] text-white border-[#0A1326] font-bold'
                                            : 'bg-white text-[#334155] border-[#D3E1F0]'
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
                                    className="p-2.5 bg-[#E8F0F8]/70 hover:bg-[#E8F0F8] border border-[#D3E1F0] hover:border-[#0EA5E9]/60 rounded-xl text-center transition-all"
                                  >
                                    <span className="font-bold text-[#0B1324] text-xs block truncate">
                                      {g.namaKelompok}
                                    </span>
                                    <span className="text-[10px] text-[#64748B]">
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
                                  className={`h-1.5 rounded-full transition-all duration-200 cursor-pointer ${
                                    idx === safeKelompokIndex
                                      ? 'w-5 bg-[#0EA5E9]'
                                      : 'w-1.5 bg-[#B8CCE0] hover:bg-[#64748B]'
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
                    <div className="bg-white rounded-xl border border-[#D3E1F0] p-4 space-y-3 animate-fade-in">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-lg bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 flex items-center justify-center shrink-0">
                            <Compass className="w-4 h-4" />
                          </div>
                          <h3 className="font-extrabold text-[#0B1324] text-sm">Portal UNPAM</h3>
                        </div>
                        <span className="text-[10px] font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2 py-0.5 rounded-full">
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
                              rel="noopener noreferrer nofollow"
                              className="group p-3 rounded-xl border border-[#D3E1F0] bg-[#F3F7FC] hover:bg-[#0A1326] hover:border-[#38BDF8] hover:shadow-md hover:-translate-y-0.5 active:scale-[0.98] transition-all duration-200 flex flex-col justify-between gap-2.5"
                            >
                              <div className="flex items-center justify-between">
                                <span className="w-8 h-8 rounded-lg bg-white group-hover:bg-[#38BDF8] border border-[#D3E1F0] group-hover:border-[#38BDF8] text-[#0B1324] flex items-center justify-center transition-colors duration-200 shadow-2xs">
                                  <PortalIcon className="w-4 h-4" />
                                </span>
                                <ArrowUpRight className="w-4 h-4 text-[#64748B] group-hover:text-[#7DD3FC] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all duration-200" />
                              </div>

                              <div>
                                <span className="block font-extrabold text-xs sm:text-sm text-[#0B1324] group-hover:text-white transition-colors duration-200">
                                  {portal.title}
                                </span>
                                <span className="block text-[10px] font-medium text-[#64748B] group-hover:text-[#B8CCE0] transition-colors duration-200 mt-0.5">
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

            <button
              type="button"
              onPointerDown={handleWidgetPointerDown}
              onPointerMove={handleWidgetPointerMove}
              onPointerUp={handleWidgetPointerUp}
              onPointerCancel={handleWidgetPointerUp}
              aria-expanded={floatingOpen}
              aria-label="Menu Akses Cepat"
              style={{
                width: `${WIDGET_BTN_SIZE}px`,
                height: `${WIDGET_BTN_SIZE}px`,
                touchAction: 'none',
              }}
              className={`surface-sheen relative rounded-2xl bg-[#0A1326]/95 hover:bg-[#111E38] backdrop-blur-md text-[#38BDF8] border-2 border-[#38BDF8] shadow-[0_10px_28px_-6px_rgba(14,165,233,0.45)] flex items-center justify-center transition-transform duration-200 ${
                isDraggingWidget
                  ? 'scale-110 cursor-grabbing ring-4 ring-[#38BDF8]/30'
                  : floatingOpen
                  ? 'cursor-pointer'
                  : 'animate-widget-float hover:scale-105 cursor-grab'
              }`}
            >
              {floatingOpen ? <X className="w-5 h-5" /> : <LayoutGrid className="w-5 h-5" />}
              {!floatingOpen && (hasActiveEvents || Boolean(freshKelompokId)) && (
                <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-[#38BDF8] ring-2 ring-[#0A1326] animate-pulse" />
              )}
            </button>
          </div>,
          document.body
        )}

      {/* 6. POP-UP MODAL DETAIL */}
      {quickDetailModal &&
        modalMeta &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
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
            className="fixed inset-0 z-[9999] bg-[#060A14]/75 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-6 overflow-y-auto overscroll-contain animate-fade-in"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`surface-sheen bg-white rounded-2xl border border-[#D3E1F0] w-full ${modalMeta.maxWidthClass} max-h-[86vh] flex flex-col overflow-hidden my-auto animate-card-enter`}
            >
              <div className="px-4 sm:px-5 py-3.5 bg-gradient-to-r from-[#060A14] via-[#0A1326] to-[#0F2142] hero-pattern border-b-2 border-[#38BDF8] flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#111E38] border border-[#38BDF8]/40 text-[#38BDF8] flex items-center justify-center shrink-0">
                    {modalMeta.icon}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-extrabold text-white text-sm sm:text-base truncate">
                      {modalMeta.title}
                    </h3>
                    <p className="text-[11px] text-[#B8CCE0] truncate">{modalMeta.subtitle}</p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {quickDetailModal.type === 'jadwal' && isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuickDetailModal(null);
                        setActiveTab('jadwal');
                      }}
                      className="px-2.5 py-1.5 rounded-xl bg-[#111E38] hover:bg-[#38BDF8] text-[#7DD3FC] hover:text-[#060A14] text-xs font-bold inline-flex items-center gap-1 transition-all cursor-pointer"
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
                      className="px-2.5 py-1.5 rounded-xl bg-[#111E38] hover:bg-[#38BDF8] text-[#7DD3FC] hover:text-[#060A14] text-xs font-bold inline-flex items-center gap-1 transition-all cursor-pointer"
                    >
                      <span>Kelola</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setQuickDetailModal(null)}
                    aria-label="Tutup Pop-up"
                    className="px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold inline-flex items-center gap-1 transition-all cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                    <span>Tutup</span>
                  </button>
                </div>
              </div>

              <div className="p-4 sm:p-5 overflow-y-auto overscroll-contain bg-[#F3F7FC] flex-1 space-y-4">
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
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all duration-200 active:scale-[0.97] cursor-pointer ${
                              active
                                ? 'bg-[#0A1326] text-[#7DD3FC] shadow-xs'
                                : 'bg-white text-[#334155] border border-[#D3E1F0] hover:border-[#0EA5E9]/60'
                            }`}
                          >
                            {hari}
                          </button>
                        );
                      })}
                    </div>

                    {modalJadwalFiltered.length === 0 ? (
                      <div className="p-6 bg-white border border-dashed border-[#B8CCE0] rounded-2xl text-center space-y-2.5">
                        <p className="text-xs font-bold text-[#334155]">
                          Tidak ada jadwal {modalJadwalHari}.
                        </p>
                        <button
                          type="button"
                          onClick={() => setModalJadwalHari('Semua')}
                          className="px-3.5 py-1.5 rounded-xl bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0B1324] hover:text-white border border-[#B8CCE0] text-xs font-bold transition-all cursor-pointer"
                        >
                          Semua Hari
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {modalJadwalFiltered.map((item, idx) => {
                          const statusBadge = getKelasStatusBadge(item.status_kelas);
                          const cleanLinkCatatan = sanitizeHttpUrl(item.catatan_kelas);
                          const safeTextCatatan = !cleanLinkCatatan
                            ? sanitizePlainText(item.catatan_kelas, { maxLen: 250 })
                            : '';

                          return (
                            <div
                              key={item.id}
                              style={{ animationDelay: `${Math.min(idx, 7) * 30}ms` }}
                              className={`animate-card-enter p-4 rounded-xl border bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all ${
                                item.status_kelas === 'Diliburkan'
                                  ? 'border-red-200 bg-red-50/40'
                                  : 'border-[#D3E1F0] hover:border-[#0EA5E9]/50'
                              }`}
                            >
                              <div className="space-y-1 min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[10px] font-extrabold bg-[#0A1326] text-[#7DD3FC] px-2 py-0.5 rounded-md">
                                    {item.hari}
                                  </span>
                                  {statusBadge && (
                                    <span
                                      className={`text-[10px] font-bold px-2 py-0.5 rounded-md border inline-flex items-center gap-1 ${statusBadge.cls}`}
                                    >
                                      {statusBadge.icon}
                                      <span>{statusBadge.label}</span>
                                    </span>
                                  )}
                                </div>

                                <h4
                                  className={`font-extrabold text-sm sm:text-base ${
                                    item.status_kelas === 'Diliburkan'
                                      ? 'line-through text-[#64748B]'
                                      : 'text-[#0B1324]'
                                  }`}
                                >
                                  {item.matkul}
                                </h4>

                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#334155]">
                                  <span className="flex items-center gap-1">
                                    <User className="w-3.5 h-3.5 text-[#64748B]" />
                                    {item.dosen || '-'}
                                  </span>
                                  <span className="flex items-center gap-1 font-semibold text-[#0B1324]">
                                    <MapPin className="w-3.5 h-3.5 text-[#0EA5E9]" />
                                    Ruang {item.ruang || '-'}
                                  </span>
                                </div>

                                {item.catatan_kelas && (
                                  <div className="pt-1">
                                    {cleanLinkCatatan ? (
                                      <a
                                        href={cleanLinkCatatan}
                                        target="_blank"
                                        rel="noopener noreferrer nofollow"
                                        className="inline-flex items-center gap-1 text-xs font-bold text-[#0B1324] hover:bg-[#0A1326] hover:text-white bg-[#F3F7FC] px-2.5 py-1 rounded-lg border border-[#B8CCE0] transition-all"
                                      >
                                        <ExternalLink className="w-3 h-3" />
                                        <span>Link Kelas</span>
                                      </a>
                                    ) : (
                                      <p className="text-xs text-[#334155] bg-[#F3F7FC] border border-[#D3E1F0] px-2.5 py-1 rounded-lg inline-block">
                                        {safeTextCatatan}
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>

                              <div className="bg-[#0A1326] text-white px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap flex items-center gap-1.5 self-start sm:self-center shrink-0">
                                <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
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
                    <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                      {['Semua', 'MENTARI', 'Mandiri', 'Kelompok'].map((kat) => {
                        const active = modalTugasKategori === kat;
                        return (
                          <button
                            key={kat}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setModalTugasKategori(kat)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all duration-200 active:scale-[0.97] cursor-pointer ${
                              active
                                ? 'bg-[#0A1326] text-[#7DD3FC] shadow-xs'
                                : 'bg-white text-[#334155] border border-[#D3E1F0] hover:border-[#0EA5E9]/60'
                            }`}
                          >
                            {kat}
                          </button>
                        );
                      })}
                    </div>

                    {modalTugasFiltered.length === 0 ? (
                      <div className="p-6 bg-white border border-dashed border-[#B8CCE0] rounded-2xl text-center space-y-2.5">
                        <p className="text-xs font-bold text-[#334155]">
                          Tidak ada tugas {modalTugasKategori}.
                        </p>
                        <button
                          type="button"
                          onClick={() => setModalTugasKategori('Semua')}
                          className="px-3.5 py-1.5 rounded-xl bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0B1324] hover:text-white border border-[#B8CCE0] text-xs font-bold transition-all cursor-pointer"
                        >
                          Semua Tugas
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {modalTugasFiltered.map((t, idx) => {
                          const isDone = doneIdSet.has(String(t.id));
                          const badge = getTugasScheduleBadge(t);
                          const submitBtn = resolveSubmissionButton(t);
                          const safeSubmitHref = submitBtn ? sanitizeHttpUrl(submitBtn.href) : null;
                          const SubmitIcon = submitBtn?.icon || ExternalLink;
                          const startDateObj = t.tanggal_mulai ? new Date(t.tanggal_mulai) : null;
                          const hasValidStart =
                            startDateObj && !Number.isNaN(startDateObj.getTime());
                          const kategoriUpper = (t.kategori || 'MENTARI').toUpperCase();
                          const bentukText = normalizeBentukLabel(t.label);
                          const showBentukBadge =
                            kategoriUpper !== 'MENTARI' || bentukText !== 'Digital/Online';

                          const deadlineFormatted = new Date(t.deadline).toLocaleDateString(
                            'id-ID',
                            {
                              weekday: 'short',
                              day: 'numeric',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            }
                          );

                          return (
                            <div
                              key={t.id}
                              style={{ animationDelay: `${Math.min(idx, 7) * 30}ms` }}
                              className={`animate-card-enter p-4 rounded-xl border transition-all duration-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                                isDone
                                  ? 'bg-[#E8F0F8]/75 border-[#D3E1F0] opacity-75'
                                  : 'bg-white border-[#D3E1F0] hover:border-[#0EA5E9]/50'
                              }`}
                            >
                              <div className="flex items-start gap-3 min-w-0 flex-1">
                                <button
                                  type="button"
                                  aria-pressed={isDone}
                                  onClick={() => handleToggleTugasInModal(t.id)}
                                  className="mt-0.5 hover:scale-110 active:scale-95 transition-transform cursor-pointer shrink-0"
                                  aria-label={isDone ? 'Tandai belum selesai' : 'Tandai selesai'}
                                >
                                  {isDone ? (
                                    <CheckSquare className="w-5 h-5 text-emerald-600" />
                                  ) : (
                                    <Square className="w-5 h-5 text-[#64748B] hover:text-[#0EA5E9]" />
                                  )}
                                </button>

                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-[10px] font-extrabold bg-[#E8F0F8] text-[#0B1324] border border-[#D3E1F0] px-2 py-0.5 rounded">
                                      {t.matkul}
                                    </span>
                                    <span className="text-[10px] font-bold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2 py-0.5 rounded-full">
                                      {t.kategori || 'MENTARI'}
                                    </span>
                                    {showBentukBadge && (
                                      <span className="text-[10px] font-bold bg-[#F3F7FC] text-[#334155] border border-[#D3E1F0] px-2 py-0.5 rounded-full">
                                        {bentukText}
                                      </span>
                                    )}
                                    <span
                                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                                        isDone
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : badge.cls
                                      }`}
                                    >
                                      {isDone ? 'Selesai' : badge.text}
                                    </span>
                                  </div>

                                  <h4
                                    className={`font-bold text-sm mt-1 ${
                                      isDone ? 'line-through text-[#64748B]' : 'text-[#0B1324]'
                                    }`}
                                  >
                                    {t.judul}
                                  </h4>

                                  {t.deskripsi && (
                                    <p className="text-xs text-[#334155] mt-1 whitespace-pre-line">
                                      {t.deskripsi}
                                    </p>
                                  )}

                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#64748B] mt-1.5">
                                    {hasValidStart && (
                                      <span className="inline-flex items-center gap-1">
                                        <CalendarRange className="w-3.5 h-3.5 text-[#64748B]" />
                                        <span>
                                          Mulai:{' '}
                                          {startDateObj.toLocaleDateString('id-ID', {
                                            day: 'numeric',
                                            month: 'short',
                                            hour: '2-digit',
                                            minute: '2-digit',
                                          })}
                                        </span>
                                      </span>
                                    )}
                                    <span className="inline-flex items-center gap-1">
                                      <Clock className="w-3.5 h-3.5 text-[#0EA5E9]" />
                                      <span>Tenggat: {deadlineFormatted}</span>
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {submitBtn && safeSubmitHref && (
                                <a
                                  href={safeSubmitHref}
                                  target="_blank"
                                  rel="noopener noreferrer nofollow"
                                  className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:opacity-95 text-white text-xs font-bold px-3 py-2 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap self-start sm:self-center shrink-0 transition-all border border-[#38BDF8]/30"
                                >
                                  <SubmitIcon className="w-3.5 h-3.5 text-[#38BDF8]" />
                                  <span>{submitBtn.label}</span>
                                </a>
                              )}
                            </div>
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
                          <span className="inline-flex items-center gap-1 text-[10px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full">
                            <Radio className="w-3 h-3" />
                            <span>Live Sync</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-extrabold bg-amber-50 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-full">
                            <span>
                              {ctxRandomizerStatus === 'offline' ? 'Offline' : 'Sinkron...'}
                            </span>
                          </span>
                        )}

                        {freshKelompokId &&
                          modalSelectedRandom &&
                          (freshKelompokId === modalSelectedRandom.id ||
                            freshKelompokId === 'fresh') && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2 py-0.5 rounded-full">
                              <Sparkles className="w-3 h-3 text-[#0EA5E9]" />
                              <span>Baru Diperbarui</span>
                            </span>
                          )}
                      </div>

                      <button
                        type="button"
                        disabled={refreshingKelompok}
                        onClick={handleRefreshKelompok}
                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#0A1326] text-[#0369A1] hover:text-[#7DD3FC] border border-[#B8CCE0] text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${refreshingKelompok ? 'animate-spin' : ''}`}
                        />
                        <span>Segarkan</span>
                      </button>
                    </div>

                    {randomList.length === 0 ? (
                      <div className="p-6 bg-white border border-dashed border-[#B8CCE0] rounded-2xl text-center">
                        <p className="text-xs font-semibold text-[#64748B]">
                          Belum ada kelompok.
                        </p>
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
                                  className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap border transition-all duration-200 active:scale-[0.97] cursor-pointer ${
                                    idx === safeModalKelompokIdx
                                      ? 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8] shadow-2xs'
                                      : 'bg-white text-[#334155] border-[#D3E1F0] hover:border-[#0EA5E9]/60'
                                  }`}
                                >
                                  {item.judul || `Sesi #${idx + 1}`}
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="relative">
                            <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              type="text"
                              maxLength={80}
                              value={kelompokSearch}
                              onChange={(e) => setKelompokSearch(e.target.value)}
                              placeholder={isGuest ? 'Cari nama...' : 'Cari nama / NIM...'}
                              aria-label="Cari anggota kelompok"
                              className="w-full pl-9 pr-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#0EA5E9]/35 focus:border-[#0EA5E9] transition-all"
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
                                  style={{ animationDelay: `${Math.min(gIdx, 6) * 35}ms` }}
                                  className={`animate-card-enter p-4 rounded-2xl border transition-all duration-200 hover:-translate-y-0.5 ${
                                    isMyGroupCard
                                      ? 'bg-[#F0F9FF] border-[#0EA5E9]'
                                      : 'bg-white border-[#D3E1F0] hover:border-[#0EA5E9]/50'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[#D3E1F0]">
                                    <span className="font-extrabold text-[#0B1324] text-xs sm:text-sm">
                                      {g.namaKelompok}
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      {isMyGroupCard && (
                                        <span className="text-[10px] bg-[#0A1326] text-[#7DD3FC] px-2 py-0.5 rounded-full font-bold">
                                          Kelompokmu
                                        </span>
                                      )}
                                      <span className="text-[10px] font-bold text-[#64748B] bg-[#E8F0F8] px-2 py-0.5 rounded-full tabular-nums">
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
                                              ? 'bg-[#0A1326] text-white font-bold'
                                              : isMatched
                                              ? 'bg-[#F0F9FF] border border-[#0EA5E9] text-[#0B1324] font-bold'
                                              : 'bg-[#F3F7FC] text-[#334155]'
                                          }`}
                                        >
                                          <span className="truncate">
                                            {aIdx + 1}. {anggota.nama}
                                          </span>
                                          {visibleNim && (
                                            <span
                                              className={`text-[10px] font-mono shrink-0 ${
                                                isMe ? 'text-[#7DD3FC]' : 'text-[#64748B]'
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