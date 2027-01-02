import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';
import { usePortalData } from '../../context/PortalContext';
import {
  MAX_RANDOMIZER_HISTORY,
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  logSafeSecurityEvent,
  mapSupabaseError,
  mergeRandomizerHistoryList,
  normalizeFeatureFlags,
  normalizeKalenderAkademikConfig,
  normalizeRandomizerRecord,
  readSecureStorageJson,
  removeRandomizerHistoryItem,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeSecureStorageJson,
} from '../../utils/portalUtils';
import {
  AlertCircle,
  ArrowLeft,
  Award,
  Bell,
  CalendarDays,
  Check,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FlaskConical,
  History,
  Layers,
  Loader2,
  Megaphone,
  MoreVertical,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Search,
  Shuffle,
  Sliders,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';

const FITUR_CACHE_KEY = 'sifp013_admin_fitur_kelas_cache_v3';
const LEGACY_FITUR_CACHE_KEY = 'sifp013_admin_fitur_kelas_cache_v2';
const RANDOMIZER_EVENT_NAME =
  PORTAL_EVENTS.RANDOMIZER_UPDATED || 'sifp013-randomizer-updated';
const STRICT_MODE_JOIN_DELAY_MS = 60;

const RANDOMIZER_COLUMNS = 'id, judul, groups, created_at';
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const PRIORITAS_OPTIONS = [
  { id: 'Penting', badgeCls: 'badge-danger' },
  { id: 'Akademik', badgeCls: 'badge-indigo' },
  { id: 'Info', badgeCls: 'badge-royal' },
];

const V1_MODULE_FLAGS = [
  {
    key: 'modul_forum',
    label: 'Forum Diskusi',
    description: 'Diskusi, embed materi & catatan kelas.',
  },
  {
    key: 'modul_kegiatan',
    label: 'Kegiatan & Makrab',
    description: 'Agenda kelas, makrab, konsumsi & panitia.',
  },
  {
    key: 'modul_seminar',
    label: 'Seminar & Workshop',
    description: 'Widget agenda seminar di Beranda.',
  },
  {
    key: 'modul_randomizer',
    label: 'Acak Kelompok',
    description: 'Pembagian kelompok CSPRNG & arsip live.',
  },
  {
    key: 'verifikasi_nim_eksternal',
    label: 'Akses Tamu',
    description: 'Izinkan tamu melihat halaman publik.',
  },
];

const V2_EXPERIMENTAL_FLAGS = [
  {
    key: 'knowledge_hub',
    label: 'Academic Knowledge Hub',
    phase: 'Beta',
    description: 'Akses cepat repositori materi kuliah per semester & matkul.',
  },
  {
    key: 'community_polling',
    label: 'Community Polling',
    phase: 'Beta',
    description: 'Sakelar fitur polling komunitas di Forum 2.0.',
  },
  {
    key: 'academic_analytics',
    label: 'Personal Academic Analytics',
    phase: 'RC',
    description: 'Refleksi progres tugas pribadi di Profil (privat, non-ranking).',
  },
  {
    key: 'experimental_ui',
    label: 'Adaptive UI & Personalization',
    phase: 'RC',
    description: 'Sakelar eksperimen antarmuka lanjutan di atas WCAG 2.2.',
  },
  {
    key: 'smart_recommendations',
    label: 'Smart Recommendations (Non-AI)',
    phase: 'V2.1',
    description: 'Rekomendasi konten relevan berbasis aturan/tag deterministik tanpa AI.',
  },
  {
    key: 'study_groups',
    label: 'Study Groups (Pratinjau)',
    phase: 'V2.2',
    description: 'Pratinjau template check-in kelompok di Randomizer (ruang chat butuh migrasi DB).',
  },
  {
    key: 'collaborative_notes',
    label: 'Collaborative Notes (Rencana)',
    phase: 'V2.2',
    description: 'Sakelar catatan kuliah bersama berversi (membutuhkan migrasi tabel terpisah).',
  },
  {
    key: 'study_focus_mode',
    label: 'Study Focus Mode (Rencana)',
    phase: 'V2.2',
    description: 'Sakelar tampilan minim distraksi untuk membaca materi & tugas.',
  },
  {
    key: 'academic_yearbook',
    label: 'Academic Yearbook (Pratinjau)',
    phase: 'V2.3',
    description: 'Kilas balik teks kegiatan selesai di Kegiatan (galeri foto butuh Storage terpisah).',
  },
  {
    key: 'achievement_system',
    label: 'Achievement System (Rencana)',
    phase: 'V2.3',
    description: 'Sakelar apresiasi kontribusi komunitas non-akademik.',
  },
  {
    key: 'community_insights',
    label: 'Community Insights (Pratinjau)',
    phase: 'V2.3',
    description: 'Statistik agregat aktivasi kelas di Anggota (anonim, tanpa ranking individu).',
  },
];

const JABATAN_PENGURUS_OPTIONS = [
  'Ketua Kelas (KM)',
  'Wakil Ketua Kelas',
  'Sekretaris',
  'Bendahara',
  'PJ Akademik',
  'Kominfo & Dokumentasi',
  'Koordinator Acara',
];

const MAX_JUDUL_LEN = 140;
const MAX_RANDOMIZER_JUDUL_LEN = 120;
const MAX_ISI_LEN = 500;
const MAX_NAMA_LEN = 120;
const MAX_JABATAN_LEN = 80;

function sanitizeSingle(val, maxLen = 140) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: false });
}

function sanitizeMulti(val, maxLen = 500) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: true });
}

function formatWibShort(isoString) {
  if (!isoString) return '-';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '-';
  return (
    new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Jakarta',
    }).format(dt) + ' WIB'
  );
}

function fromWibInputToIso(inputVal) {
  const clean = String(inputVal || '').trim();
  if (!clean) return '';
  const parsed = new Date(`${clean}:00+07:00`);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function toWibInputValue(isoString) {
  if (!isoString) return '';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(dt);
    const get = (t) => parts.find((p) => p.type === t)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
  } catch {
    return '';
  }
}

function getAnnouncementScheduleState(item, nowMs = Date.now()) {
  if (!item?.aktif) {
    return {
      key: 'hidden',
      label: 'Disembunyikan',
      badgeCls:
        'bg-[var(--surface-1)] text-[var(--text-muted)] border border-[var(--border-widget)]',
      isLive: false,
    };
  }
  const startMs = item.mulai_tayang ? new Date(item.mulai_tayang).getTime() : NaN;
  const endMs = item.selesai_tayang ? new Date(item.selesai_tayang).getTime() : NaN;

  if (Number.isFinite(startMs) && nowMs < startMs) {
    return {
      key: 'scheduled',
      label: 'Terjadwal',
      badgeCls: 'badge-warning',
      isLive: false,
    };
  }
  if (Number.isFinite(endMs) && nowMs > endMs) {
    return {
      key: 'expired',
      label: 'Kedaluwarsa',
      badgeCls:
        'bg-[var(--surface-1)] text-[var(--text-muted)] border border-[var(--border-widget)]',
      isLive: false,
    };
  }
  return {
    key: 'active',
    label: 'Tayang',
    badgeCls: 'badge-success',
    isLive: true,
  };
}

function normalizePengumumanItems(rawData) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return [];

  if (Array.isArray(rawData.items) && rawData.items.length > 0) {
    return rawData.items
      .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
      .map((item, idx) => {
        const prio = PRIORITAS_OPTIONS.some((p) => p.id === item.prioritas)
          ? item.prioritas
          : 'Info';
        return {
          id: String(item.id || `ann-${idx + 1}`),
          judul: sanitizeSingle(item.judul || 'Info Kelas', MAX_JUDUL_LEN),
          prioritas: prio,
          isi: sanitizeMulti(item.isi || '', MAX_ISI_LEN),
          link_tautan: sanitizeHttpUrl(item.link_tautan || '', { httpsOnly: true }) || '',
          aktif: item.aktif !== false,
          pinned: Boolean(item.pinned || prio === 'Penting'),
          mulai_tayang: typeof item.mulai_tayang === 'string' ? item.mulai_tayang.trim() : '',
          selesai_tayang:
            typeof item.selesai_tayang === 'string' ? item.selesai_tayang.trim() : '',
          created_at: item.created_at || rawData.updatedAt || new Date().toISOString(),
          ...(item.updated_at ? { updated_at: item.updated_at } : {}),
        };
      })
      .filter((item) => item.judul || item.isi);
  }

  if (rawData.judul || rawData.isi) {
    const prio = PRIORITAS_OPTIONS.some((p) => p.id === rawData.prioritas)
      ? rawData.prioritas
      : 'Info';
    return [
      {
        id: 'ann-primary',
        judul: sanitizeSingle(rawData.judul || 'Info Kelas', MAX_JUDUL_LEN),
        prioritas: prio,
        isi: sanitizeMulti(rawData.isi || '', MAX_ISI_LEN),
        link_tautan: sanitizeHttpUrl(rawData.link_tautan || '', { httpsOnly: true }) || '',
        aktif: rawData.aktif !== false,
        pinned: Boolean(rawData.pinned || prio === 'Penting'),
        mulai_tayang: '',
        selesai_tayang: '',
        created_at: rawData.updatedAt || new Date().toISOString(),
      },
    ];
  }

  return [];
}

function buildPengumumanPayload(items) {
  const cleanItems = (Array.isArray(items) ? items : []).slice(0, 30);
  const nowMs = Date.now();
  const topActive =
    cleanItems.find((item) => getAnnouncementScheduleState(item, nowMs).isLive) ||
    cleanItems.find((item) => item.aktif);
  const nowIso = new Date(nowMs).toISOString();

  return {
    judul: topActive ? topActive.judul : 'Info Kelas',
    isi: topActive ? topActive.isi : 'Belum ada pengumuman.',
    prioritas: topActive ? topActive.prioritas : 'Info',
    link_tautan: topActive ? topActive.link_tautan : '',
    aktif: Boolean(topActive),
    updatedAt: nowIso,
    items: cleanItems,
  };
}

function normalizePengurusItems(rawData) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return [];
  const items = Array.isArray(rawData.items) ? rawData.items : [];
  return items
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    .map((item, idx) => ({
      id: String(item.id || `pgr-${idx + 1}`),
      jabatan: sanitizeSingle(item.jabatan || 'Pengurus', MAX_JABATAN_LEN),
      nama: sanitizeSingle(item.nama || '', MAX_NAMA_LEN),
    }))
    .filter((item) => item.nama);
}

// UU PDP: Enkripsi cache lokal karena memuat mahasiswaList (id, nim, nama)
function readFiturCache() {
  removeStorageKey(LEGACY_FITUR_CACHE_KEY);
  const parsed = readSecureStorageJson(FITUR_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return {
      pengumumanList: Array.isArray(parsed.pengumumanList) ? parsed.pengumumanList : [],
      fiturMap: normalizeFeatureFlags(parsed.fiturMap),
      pengurusList: Array.isArray(parsed.pengurusList) ? parsed.pengurusList : [],
      mahasiswaList: Array.isArray(parsed.mahasiswaList) ? parsed.mahasiswaList : [],
      kalenderConfig: normalizeKalenderAkademikConfig(parsed.kalenderConfig),
    };
  }
  return null;
}

function writeFiturCache(payload) {
  writeSecureStorageJson(FITUR_CACHE_KEY, payload);
}

export default function AdminFiturKelas({
  initialView = 'fitur',
  isAdmin = false,
  onBack,
  showAlert,
  showConfirm,
}) {
  const portalCtx = usePortalData();
  const ctxRandomizerHistory = portalCtx?.randomizerHistory;
  const ctxRandomizerStatus = portalCtx?.randomizerRealtimeStatus;
  const ctxRefreshRandomizerData = portalCtx?.refreshRandomizerData;
  const ctxSyncLocalRandomizerMutation = portalCtx?.syncLocalRandomizerMutation;
  const ctxSetActiveTab = portalCtx?.setActiveTab;
  const hasPortalRandomizerSync = Array.isArray(ctxRandomizerHistory);

  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);

  const [initialCache] = useState(() => readFiturCache());
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeTab, setActiveTab] = useState(() =>
    initialView === 'pengurus' ? 'pengurus' : 'fitur'
  );
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);

  // Data State (terpusat memakai normalizeFeatureFlags V1.x + V2.0)
  const [fiturMap, setFiturMap] = useState(
    () => initialCache?.fiturMap || normalizeFeatureFlags(null)
  );
  const [pengumumanList, setPengumumanList] = useState(
    () => initialCache?.pengumumanList || []
  );
  const [pengurusList, setPengurusList] = useState(() => initialCache?.pengurusList || []);
  const [mahasiswaList, setMahasiswaList] = useState(() => initialCache?.mahasiswaList || []);
  const [standaloneRandomizerList, setStandaloneRandomizerList] = useState([]);
  const [kalenderConfig, setKalenderConfig] = useState(() =>
    normalizeKalenderAkademikConfig(
      portalCtx?.kalenderAkademik || initialCache?.kalenderConfig
    )
  );

  // Form Pengumuman + Announcement Scheduler WIB, Filter & Menu Konteks ⋮
  const [judul, setJudul] = useState('');
  const [prioritas, setPrioritas] = useState('Penting');
  const [isi, setIsi] = useState('');
  const [linkTautan, setLinkTautan] = useState('');
  const [annMulai, setAnnMulai] = useState('');
  const [annSelesai, setAnnSelesai] = useState('');
  const [annStatusFilter, setAnnStatusFilter] = useState('all');
  const [editingAnnId, setEditingAnnId] = useState(null);
  const [editAnnDraft, setEditAnnDraft] = useState(null);
  const [openAnnMenuId, setOpenAnnMenuId] = useState(null);

  // Form Time-Bounded Notice
  const [noticeJudul, setNoticeJudul] = useState('');
  const [noticeTipe, setNoticeTipe] = useState('modal');
  const [noticePrioritas, setNoticePrioritas] = useState('Penting');
  const [noticeIsi, setNoticeIsi] = useState('');
  const [noticeMulai, setNoticeMulai] = useState('');
  const [noticeSelesai, setNoticeSelesai] = useState('');
  const [noticeLink, setNoticeLink] = useState('');
  const [savingNotice, setSavingNotice] = useState(false);

  // Form Kalender Akademik
  const [agendaJudul, setAgendaJudul] = useState('');
  const [agendaKategori, setAgendaKategori] = useState('Akademik');
  const [agendaMulai, setAgendaMulai] = useState('');
  const [agendaSelesai, setAgendaSelesai] = useState('');
  const [savingAgenda, setSavingAgenda] = useState(false);

  // Manajemen Arsip Acak Kelompok (Real-Time)
  const [randomizerSearch, setRandomizerSearch] = useState('');
  const deferredRandomizerSearch = useDeferredValue(randomizerSearch);
  const [editingRandId, setEditingRandId] = useState('');
  const [editRandTitle, setEditRandTitle] = useState('');
  const [busyRandId, setBusyRandId] = useState('');
  const [refreshingRand, setRefreshingRand] = useState(false);

  // Form Pengurus Kelas
  const [pgJabatan, setPgJabatan] = useState(JABATAN_PENGURUS_OPTIONS[0]);
  const [pgNama, setPgNama] = useState('');
  const [editingPgId, setEditingPgId] = useState(null);
  const [editPgDraft, setEditPgDraft] = useState(null);

  // Busy & Copy States
  const [saving, setSaving] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyPengumumanId, setBusyPengumumanId] = useState(null);
  const [busyModuleKey, setBusyModuleKey] = useState(null);
  const [copiedId, setCopiedId] = useState(null);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const savingEditRef = useRef(false);
  const randMutationRef = useRef(false);
  const copyTimerRef = useRef(null);
  const actionLimiterRef = useRef(createActionRateLimiter(1000));

  const hasUnsavedChanges = Boolean(
    judul.trim() ||
      isi.trim() ||
      linkTautan.trim() ||
      annMulai.trim() ||
      annSelesai.trim() ||
      noticeJudul.trim() ||
      noticeIsi.trim() ||
      noticeLink.trim() ||
      agendaJudul.trim() ||
      pgNama.trim() ||
      editingAnnId ||
      editingRandId ||
      editingPgId
  );

  const annValidation = useMemo(() => {
    const raw = linkTautan.trim();
    const safeUrl = raw ? sanitizeHttpUrl(raw, { httpsOnly: true }) || '' : '';
    const linkError = raw && !safeUrl ? 'Tautan lampiran wajib diawali https://.' : '';

    let scheduleError = '';
    if (annMulai && annSelesai) {
      const startIso = fromWibInputToIso(annMulai);
      const endIso = fromWibInputToIso(annSelesai);
      if (startIso && endIso && new Date(endIso).getTime() <= new Date(startIso).getTime()) {
        scheduleError = 'Waktu selesai tayang harus setelah waktu mulai.';
      }
    }

    return {
      linkError,
      scheduleError,
      safeUrl,
      hasError: Boolean(linkError || scheduleError),
    };
  }, [linkTautan, annMulai, annSelesai]);

  const noticeValidation = useMemo(() => {
    const raw = noticeLink.trim();
    const safeUrl = raw ? sanitizeHttpUrl(raw, { httpsOnly: true }) || '' : '';
    const linkError = raw && !safeUrl ? 'Tautan notice wajib diawali https://.' : '';

    let scheduleError = '';
    if (noticeMulai && noticeSelesai) {
      const startIso = fromWibInputToIso(noticeMulai);
      const endIso = fromWibInputToIso(noticeSelesai);
      if (startIso && endIso && new Date(endIso).getTime() <= new Date(startIso).getTime()) {
        scheduleError = 'Waktu selesai notice harus setelah waktu mulai.';
      }
    }

    return {
      linkError,
      scheduleError,
      safeUrl,
      hasError: Boolean(linkError || scheduleError),
    };
  }, [noticeLink, noticeMulai, noticeSelesai]);

  const handleSafeBack = useCallback(() => {
    if (hasUnsavedChanges && typeof showConfirm === 'function') {
      showConfirm(
        'Ada perubahan yang belum disimpan. Keluar dan buang perubahan?',
        () => onBack?.(),
        {
          title: 'Perubahan Belum Disimpan',
          variant: 'warning',
          confirmText: 'Keluar',
          requireAck: false,
        }
      );
      return;
    }
    onBack?.();
  }, [hasUnsavedChanges, showConfirm, onBack]);

  const handleSwitchTab = useCallback(
    (nextTabId) => {
      if (nextTabId === activeTab) return;
      const applySwitch = () => {
        setActiveTab(nextTabId);
        setOpenAnnMenuId(null);
      };
      if (hasUnsavedChanges && typeof showConfirm === 'function') {
        showConfirm(
          'Ada perubahan yang belum disimpan pada tab ini. Tetap pindah tab?',
          applySwitch,
          {
            title: 'Perubahan Belum Disimpan',
            variant: 'warning',
            confirmText: 'Pindah Tab',
            requireAck: false,
          }
        );
        return;
      }
      applySwitch();
    },
    [activeTab, hasUnsavedChanges, showConfirm]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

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

  useEffect(() => {
    if (!openAnnMenuId) return undefined;
    const handleOutside = (e) => {
      if (!e.target.closest?.('[data-ann-menu-root="true"]')) {
        setOpenAnnMenuId(null);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setOpenAnnMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openAnnMenuId]);

  const fetchAll = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const [pengaturanRes, mhsRes, randRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('pengaturan')
            .select('id, data')
            .in('id', ['fitur_kelas', 'pengumuman_kelas', 'pengurus_kelas', 'kalender_akademik'])
        ),
        withTransientRetry(() =>
          supabase.from('mahasiswa').select('id, nim, nama').order('nama', { ascending: true })
        ),
        !hasPortalRandomizerSync
          ? withTransientRetry(() =>
              supabase
                .from('riwayat_randomizer')
                .select(RANDOMIZER_COLUMNS)
                .order('created_at', { ascending: false })
                .limit(MAX_RANDOMIZER_HISTORY)
            )
          : Promise.resolve({ data: null, error: null }),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const pengaturanRows =
        !pengaturanRes.error && Array.isArray(pengaturanRes.data) ? pengaturanRes.data : [];
      const fiturRow = pengaturanRows.find((r) => r?.id === 'fitur_kelas')?.data;
      const annRow = pengaturanRows.find((r) => r?.id === 'pengumuman_kelas')?.data;
      const pengurusRow = pengaturanRows.find((r) => r?.id === 'pengurus_kelas')?.data;
      const kalenderRow = pengaturanRows.find((r) => r?.id === 'kalender_akademik')?.data;

      const nextFiturMap = normalizeFeatureFlags(fiturRow);
      const nextPengumuman = normalizePengumumanItems(annRow);
      const nextPengurus = normalizePengurusItems(pengurusRow);
      const nextKalender = normalizeKalenderAkademikConfig(kalenderRow);
      const nextMhs = !mhsRes.error && Array.isArray(mhsRes.data) ? mhsRes.data : null;

      if (!pengaturanRes.error) {
        setFiturMap(nextFiturMap);
        setPengumumanList(nextPengumuman);
        setPengurusList(nextPengurus);
        setKalenderConfig(nextKalender);
      }
      if (nextMhs) setMahasiswaList(nextMhs);
      if (!hasPortalRandomizerSync && !randRes.error && Array.isArray(randRes.data)) {
        setStandaloneRandomizerList(
          mergeRandomizerHistoryList([], randRes.data, MAX_RANDOMIZER_HISTORY)
        );
      }

      if (!pengaturanRes.error) {
        writeFiturCache({
          fiturMap: nextFiturMap,
          pengumumanList: nextPengumuman,
          pengurusList: nextPengurus,
          mahasiswaList: nextMhs || [],
          kalenderConfig: nextKalender,
        });
      }
    } catch {
      // Pertahankan cache terakhir saat koneksi bermasalah
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [hasPortalRandomizerSync]);

  useEffect(() => {
    fetchAll();

    const debouncedFetch = createDebouncedFn(fetchAll, 300);

    let cancelled = false;
    let channel = null;

    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          channel = supabase
            .channel(`admin-fitur-sync-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'pengaturan' },
              debouncedFetch
            );

          if (!hasPortalRandomizerSync) {
            channel.on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'riwayat_randomizer' },
              debouncedFetch
            );
          }

          channel.subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const handleStorage = (e) => {
      if (e.key === FITUR_CACHE_KEY && isMountedRef.current) {
        const synced = readFiturCache();
        if (synced) {
          setFiturMap(synced.fiturMap);
          setPengumumanList(synced.pengumumanList);
          setPengurusList(synced.pengurusList);
          setMahasiswaList(synced.mahasiswaList);
          setKalenderConfig(synced.kalenderConfig);
        }
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      window.removeEventListener('storage', handleStorage);
      if (channel) supabase.removeChannel(channel);
    };
  }, [fetchAll, hasPortalRandomizerSync]);

  // ==================== SAKELAR MODUL PORTAL & FEATURE FLAGS V2.0 ====================
  const handleToggleModule = async (mod) => {
    if (!isAdmin || busyModuleKey === mod.key || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Ubah sakelar fitur saat koneksi aktif.', 'warning');
      return;
    }
    const currentValue = Boolean(fiturMap[mod.key]);
    const nextActive = !currentValue;
    const nextMap = normalizeFeatureFlags({ ...fiturMap, [mod.key]: nextActive });

    setBusyModuleKey(mod.key);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized || !authCheck.isSuperAdmin) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase
        .from('pengaturan')
        .upsert({ id: 'fitur_kelas', data: nextMap }, { onConflict: 'id' });

      if (error) throw error;

      logSafeSecurityEvent('feature_flag_toggled', {
        flag: mod.key,
        enabled: String(nextActive),
      });

      if (isMountedRef.current) setFiturMap(nextMap);
      await fetchAll();
      emitPortalEvent(PORTAL_EVENTS.FITUR_UPDATED, nextMap);
      emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED);
      showAlert?.(`${mod.label}: ${nextActive ? 'Aktif' : 'Nonaktif'}.`, 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengubah status fitur.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyModuleKey(null);
    }
  };

  // ==================== TIME-BOUNDED NOTICE & KALENDER AKADEMIK ====================
  const saveKalenderPayload = async (nextConfig, successMsg) => {
    if (!isOnline) {
      showAlert?.('Offline. Simpan perubahan saat koneksi aktif.', 'warning');
      return false;
    }
    const authCheck = await verifyAuthorizedAdmin(supabase);
    if (!authCheck.authorized || !authCheck.isSuperAdmin) {
      showAlert?.('Akses admin tidak terverifikasi.', 'error');
      return false;
    }

    const cleanPayload = normalizeKalenderAkademikConfig(nextConfig);
    const { error } = await supabase
      .from('pengaturan')
      .upsert({ id: 'kalender_akademik', data: cleanPayload }, { onConflict: 'id' });

    if (error) {
      showAlert?.(mapSupabaseError(error, 'Gagal menyimpan kalender akademik.'), 'error');
      return false;
    }

    if (isMountedRef.current) setKalenderConfig(cleanPayload);
    await fetchAll();
    emitPortalEvent(PORTAL_EVENTS.KALENDER_UPDATED, cleanPayload);
    showAlert?.(successMsg, 'sukses');
    return true;
  };

  const handleTambahNotice = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingNotice || !isSupabaseConfigured) return;

    const cleanJudul = sanitizeSingle(noticeJudul, MAX_JUDUL_LEN);
    if (!cleanJudul) {
      showAlert?.('Judul notice wajib diisi.', 'error');
      return;
    }

    if (noticeValidation.hasError) {
      showAlert?.(noticeValidation.linkError || noticeValidation.scheduleError, 'error');
      return;
    }

    const newNotice = {
      id: `notice-${Date.now()}`,
      tipe: noticeTipe === 'modal' ? 'modal' : 'strip',
      prioritas: PRIORITAS_OPTIONS.some((p) => p.id === noticePrioritas)
        ? noticePrioritas
        : 'Info',
      judul: cleanJudul,
      isi: sanitizeMulti(noticeIsi, MAX_ISI_LEN),
      mulai: fromWibInputToIso(noticeMulai),
      selesai: fromWibInputToIso(noticeSelesai),
      link: noticeValidation.safeUrl,
      linkLabel: 'Buka Tautan',
    };

    setSavingNotice(true);
    try {
      const ok = await saveKalenderPayload(
        {
          ...kalenderConfig,
          popups: [newNotice, ...(kalenderConfig.popups || [])],
        },
        'Notice berjadwal disimpan.'
      );
      if (ok && isMountedRef.current) {
        setNoticeJudul('');
        setNoticeIsi('');
        setNoticeMulai('');
        setNoticeSelesai('');
        setNoticeLink('');
      }
    } finally {
      if (isMountedRef.current) setSavingNotice(false);
    }
  };

  const handleHapusNotice = (noticeId) => {
    if (!isAdmin) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus notice saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      'Hapus notice berjadwal ini?',
      async () => {
        await saveKalenderPayload(
          {
            ...kalenderConfig,
            popups: (kalenderConfig.popups || []).filter((p) => p.id !== noticeId),
          },
          'Notice dihapus.'
        );
      },
      {
        title: 'Hapus Notice?',
        variant: 'danger',
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const handleTambahAgenda = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingAgenda || !isSupabaseConfigured) return;

    const cleanJudul = sanitizeSingle(agendaJudul, 120);
    const cleanMulai = agendaMulai.trim();
    const cleanSelesai = agendaSelesai.trim();

    if (!cleanJudul || !ISO_DATE_ONLY_RE.test(cleanMulai)) {
      showAlert?.('Judul dan tanggal mulai (YYYY-MM-DD) wajib diisi.', 'error');
      return;
    }

    if (cleanSelesai && ISO_DATE_ONLY_RE.test(cleanSelesai) && cleanSelesai < cleanMulai) {
      showAlert?.('Tanggal selesai agenda tidak boleh sebelum tanggal mulai.', 'error');
      return;
    }

    const newAgenda = {
      id: `agenda-${Date.now()}`,
      semester: aktifSmt,
      judul: cleanJudul,
      kategori: sanitizeSingle(agendaKategori, 32) || 'Akademik',
      mulai: cleanMulai,
      selesai: ISO_DATE_ONLY_RE.test(cleanSelesai) ? cleanSelesai : cleanMulai,
    };

    setSavingAgenda(true);
    try {
      const ok = await saveKalenderPayload(
        {
          ...kalenderConfig,
          agenda: [...(kalenderConfig.agenda || []), newAgenda],
        },
        'Agenda kalender ditambahkan.'
      );
      if (ok && isMountedRef.current) {
        setAgendaJudul('');
        setAgendaMulai('');
        setAgendaSelesai('');
      }
    } finally {
      if (isMountedRef.current) setSavingAgenda(false);
    }
  };

  const handleHapusAgenda = (agendaId) => {
    if (!isAdmin) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus agenda saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      'Hapus agenda ini dari kalender akademik?',
      async () => {
        await saveKalenderPayload(
          {
            ...kalenderConfig,
            agenda: (kalenderConfig.agenda || []).filter((a) => a.id !== agendaId),
          },
          'Agenda dihapus.'
        );
      },
      {
        title: 'Hapus Agenda?',
        variant: 'danger',
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== ARSIP ACAK KELOMPOK (public.riwayat_randomizer) ====================
  const randomizerHistoryList = useMemo(() => {
    const source = hasPortalRandomizerSync ? ctxRandomizerHistory : standaloneRandomizerList;
    if (!Array.isArray(source)) return [];
    return mergeRandomizerHistoryList([], source, MAX_RANDOMIZER_HISTORY);
  }, [hasPortalRandomizerSync, ctxRandomizerHistory, standaloneRandomizerList]);

  const filteredRandomizerList = useMemo(() => {
    const q = deferredRandomizerSearch.trim().toLowerCase();
    if (!q) return randomizerHistoryList;
    return randomizerHistoryList.filter((item) => {
      if (item.judul.toLowerCase().includes(q)) return true;
      return item.groups.some((g) =>
        g.anggota.some((m) => m.nama.toLowerCase().includes(q))
      );
    });
  }, [randomizerHistoryList, deferredRandomizerSearch]);

  const randomizerStatus = !isOnline
    ? 'offline'
    : hasPortalRandomizerSync
    ? ctxRandomizerStatus || (isSupabaseConfigured ? 'connecting' : 'offline')
    : isSupabaseConfigured
    ? 'live'
    : 'offline';

  const handleRefreshRandomizer = useCallback(async () => {
    if (!isSupabaseConfigured || !isOnline || !actionLimiterRef.current.tryAcquire()) return;
    setRefreshingRand(true);
    try {
      if (typeof ctxRefreshRandomizerData === 'function') {
        await ctxRefreshRandomizerData();
      } else {
        await fetchAll();
      }
    } finally {
      if (isMountedRef.current) setRefreshingRand(false);
    }
  }, [isOnline, ctxRefreshRandomizerData, fetchAll]);

  const handleSimpanEditRandomizer = async (item) => {
    if (!isAdmin || !item?.id || randMutationRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan arsip saat koneksi aktif.', 'warning');
      return;
    }
    const cleanJudul = sanitizeSingle(editRandTitle, MAX_RANDOMIZER_JUDUL_LEN);
    if (!cleanJudul) {
      showAlert?.('Judul arsip wajib diisi.', 'error');
      return;
    }
    if (cleanJudul === item.judul) {
      setEditingRandId('');
      setEditRandTitle('');
      return;
    }
    if (!actionLimiterRef.current.tryAcquire()) return;

    randMutationRef.current = true;
    setBusyRandId(item.id);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized || !authCheck.isSuperAdmin) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { data: updatedRow, error } = await supabase
        .from('riwayat_randomizer')
        .update({ judul: cleanJudul })
        .eq('id', item.id)
        .select(RANDOMIZER_COLUMNS)
        .single();

      if (error || !updatedRow) {
        throw error || new Error('42501');
      }

      const normalized = normalizeRandomizerRecord(updatedRow);
      if (!normalized) throw new Error('INVALID_RECORD');

      if (typeof ctxSyncLocalRandomizerMutation === 'function') {
        ctxSyncLocalRandomizerMutation({
          type: 'UPDATE',
          record: normalized,
          id: normalized.id,
        });
      } else {
        setStandaloneRandomizerList((prev) =>
          mergeRandomizerHistoryList(prev, normalized, MAX_RANDOMIZER_HISTORY)
        );
        emitPortalEvent(RANDOMIZER_EVENT_NAME, {
          type: 'UPDATE',
          id: normalized.id,
          record: normalized,
          source: 'local',
          ts: Date.now(),
        });
      }

      if (isMountedRef.current) {
        setEditingRandId('');
        setEditRandTitle('');
      }
      showAlert?.('Arsip kelompok diperbarui live.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui arsip kelompok.'), 'error');
    } finally {
      randMutationRef.current = false;
      if (isMountedRef.current) setBusyRandId('');
    }
  };

  const handleHapusRandomizer = (item) => {
    if (!isAdmin || !item?.id || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus arsip saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus arsip kelompok "${item.judul}" secara permanen?`,
      async () => {
        if (randMutationRef.current) return;
        randMutationRef.current = true;
        setBusyRandId(item.id);
        try {
          const authCheck = await verifyAuthorizedAdmin(supabase);
          if (!authCheck.authorized || !authCheck.isSuperAdmin) {
            showAlert?.('Akses admin tidak terverifikasi.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('riwayat_randomizer')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }

          if (typeof ctxSyncLocalRandomizerMutation === 'function') {
            ctxSyncLocalRandomizerMutation({
              type: 'DELETE',
              record: null,
              id: item.id,
            });
          } else {
            setStandaloneRandomizerList((prev) => removeRandomizerHistoryItem(prev, item.id));
            emitPortalEvent(RANDOMIZER_EVENT_NAME, {
              type: 'DELETE',
              id: item.id,
              record: null,
              source: 'local',
              ts: Date.now(),
            });
          }

          showAlert?.('Arsip kelompok dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus arsip kelompok.'), 'error');
        } finally {
          randMutationRef.current = false;
          if (isMountedRef.current) setBusyRandId('');
        }
      },
      {
        title: 'Hapus Arsip Kelompok?',
        variant: 'danger',
        targetLabel: item.judul,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== CRUD PENGUMUMAN + ANNOUNCEMENT SCHEDULER (pengaturan.pengumuman_kelas) ====================
  const savePengumumanItems = async (nextItems, successMsg) => {
    if (!isOnline) {
      showAlert?.('Offline. Simpan pengumuman saat koneksi aktif.', 'warning');
      return false;
    }
    const authCheck = await verifyAuthorizedAdmin(supabase);
    if (!authCheck.authorized || !authCheck.isSuperAdmin) {
      showAlert?.('Akses admin tidak terverifikasi.', 'error');
      return false;
    }

    const payload = buildPengumumanPayload(nextItems);
    const { error } = await supabase
      .from('pengaturan')
      .upsert({ id: 'pengumuman_kelas', data: payload }, { onConflict: 'id' });

    if (error) {
      showAlert?.(mapSupabaseError(error, 'Gagal menyimpan pengumuman.'), 'error');
      return false;
    }

    await fetchAll();
    emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED, payload);
    showAlert?.(successMsg, 'sukses');
    return true;
  };

  const handleTambahPengumuman = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingRef.current || !isSupabaseConfigured) return;

    const cleanJudul = sanitizeSingle(judul, MAX_JUDUL_LEN);
    const cleanIsi = sanitizeMulti(isi, MAX_ISI_LEN);
    if (!cleanJudul || !cleanIsi) {
      showAlert?.('Judul dan isi pengumuman wajib diisi.', 'error');
      return;
    }

    if (annValidation.hasError) {
      showAlert?.(annValidation.linkError || annValidation.scheduleError, 'error');
      return;
    }

    const mulaiIso = fromWibInputToIso(annMulai);
    const selesaiIso = fromWibInputToIso(annSelesai);
    const safePrio = PRIORITAS_OPTIONS.some((p) => p.id === prioritas) ? prioritas : 'Penting';

    const newItem = {
      id: `ann-${Date.now()}`,
      judul: cleanJudul,
      prioritas: safePrio,
      isi: cleanIsi,
      link_tautan: annValidation.safeUrl,
      aktif: true,
      pinned: safePrio === 'Penting',
      mulai_tayang: mulaiIso,
      selesai_tayang: selesaiIso,
      created_at: new Date().toISOString(),
    };

    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await savePengumumanItems(
        [newItem, ...pengumumanList],
        mulaiIso ? 'Pengumuman dijadwalkan.' : 'Pengumuman diterbitkan.'
      );
      if (ok && isMountedRef.current) {
        setJudul('');
        setIsi('');
        setLinkTautan('');
        setAnnMulai('');
        setAnnSelesai('');
        setPrioritas('Penting');
      }
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleTogglePengumumanAktif = async (item) => {
    if (!isAdmin || busyPengumumanId === item.id || !isSupabaseConfigured) return;
    setBusyPengumumanId(item.id);
    try {
      const nextItems = pengumumanList.map((entry) =>
        entry.id === item.id ? { ...entry, aktif: !entry.aktif } : entry
      );
      await savePengumumanItems(
        nextItems,
        !item.aktif ? 'Pengumuman ditayangkan.' : 'Pengumuman disembunyikan.'
      );
    } finally {
      if (isMountedRef.current) setBusyPengumumanId(null);
    }
  };

  const handleSimpanEditPengumuman = async (id) => {
    if (!isAdmin || savingEditRef.current || !editAnnDraft || !isSupabaseConfigured) return;

    const cleanJudul = sanitizeSingle(editAnnDraft.judul, MAX_JUDUL_LEN);
    const cleanIsi = sanitizeMulti(editAnnDraft.isi, MAX_ISI_LEN);
    if (!cleanJudul || !cleanIsi) {
      showAlert?.('Judul dan isi pengumuman wajib diisi.', 'error');
      return;
    }

    const rawLink = String(editAnnDraft.link_tautan || '').trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink, { httpsOnly: true }) : '';
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali https://.', 'error');
      return;
    }

    const mulaiIso = fromWibInputToIso(editAnnDraft.mulai_tayang);
    const selesaiIso = fromWibInputToIso(editAnnDraft.selesai_tayang);
    if (mulaiIso && selesaiIso && new Date(selesaiIso).getTime() <= new Date(mulaiIso).getTime()) {
      showAlert?.('Waktu selesai tayang harus setelah waktu mulai.', 'error');
      return;
    }

    const safePrio = PRIORITAS_OPTIONS.some((p) => p.id === editAnnDraft.prioritas)
      ? editAnnDraft.prioritas
      : 'Info';

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const nowIso = new Date().toISOString();
      const nextItems = pengumumanList.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              judul: cleanJudul,
              prioritas: safePrio,
              isi: cleanIsi,
              link_tautan: safeUrl,
              pinned: Boolean(entry.pinned || safePrio === 'Penting'),
              mulai_tayang: mulaiIso,
              selesai_tayang: selesaiIso,
              updated_at: nowIso,
            }
          : entry
      );
      const ok = await savePengumumanItems(nextItems, 'Pengumuman diperbarui.');
      if (ok && isMountedRef.current) {
        setEditingAnnId(null);
        setEditAnnDraft(null);
      }
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusPengumuman = (item) => {
    if (!isAdmin) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus pengumuman saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus pengumuman "${item.judul}"?`,
      async () => {
        const nextItems = pengumumanList.filter((entry) => entry.id !== item.id);
        await savePengumumanItems(nextItems, 'Pengumuman dihapus.');
      },
      {
        title: 'Hapus Pengumuman?',
        variant: 'danger',
        targetLabel: item.judul,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const { annCounts, filteredPengumumanList } = useMemo(() => {
    let active = 0;
    let scheduled = 0;
    let hidden = 0;

    for (let i = 0; i < pengumumanList.length; i += 1) {
      const st = getAnnouncementScheduleState(pengumumanList[i], nowMs);
      if (st.key === 'active') active += 1;
      else if (st.key === 'scheduled') scheduled += 1;
      else hidden += 1;
    }

    const list = pengumumanList.filter((item) => {
      const st = getAnnouncementScheduleState(item, nowMs);
      if (annStatusFilter === 'active') return st.key === 'active';
      if (annStatusFilter === 'scheduled') return st.key === 'scheduled';
      if (annStatusFilter === 'hidden') return st.key === 'hidden' || st.key === 'expired';
      return true;
    });

    return {
      annCounts: { all: pengumumanList.length, active, scheduled, hidden },
      filteredPengumumanList: list,
    };
  }, [pengumumanList, annStatusFilter, nowMs]);

  const handleCopyText = useCallback(
    async (key, text, msg) => {
      const ok = await copyToClipboard(text);
      if (!ok) {
        showAlert?.('Gagal menyalin.', 'error');
        return;
      }
      setCopiedId(key);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setCopiedId(null);
      }, 2000);
      showAlert?.(msg, 'sukses');
    },
    [showAlert]
  );

  // ==================== CRUD PENGURUS KELAS (pengaturan.pengurus_kelas) ====================
  const savePengurusItems = async (nextItems, successMsg) => {
    if (!isOnline) {
      showAlert?.('Offline. Simpan pengurus saat koneksi aktif.', 'warning');
      return false;
    }
    const authCheck = await verifyAuthorizedAdmin(supabase);
    if (!authCheck.authorized || !authCheck.isSuperAdmin) {
      showAlert?.('Akses admin tidak terverifikasi.', 'error');
      return false;
    }

    const cleanItems = nextItems.map((item) => ({
      id: item.id,
      jabatan: sanitizeSingle(item.jabatan, MAX_JABATAN_LEN) || 'Pengurus',
      nama: sanitizeSingle(item.nama, MAX_NAMA_LEN),
    }));

    const { error } = await supabase
      .from('pengaturan')
      .upsert(
        { id: 'pengurus_kelas', data: { items: cleanItems, updatedAt: new Date().toISOString() } },
        { onConflict: 'id' }
      );

    if (error) {
      showAlert?.(mapSupabaseError(error, 'Gagal menyimpan struktur pengurus.'), 'error');
      return false;
    }

    await fetchAll();
    emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
    showAlert?.(successMsg, 'sukses');
    return true;
  };

  const handleTambahPengurus = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingRef.current || !isSupabaseConfigured) return;

    const cleanJabatan = sanitizeSingle(pgJabatan, MAX_JABATAN_LEN);
    const cleanNama = sanitizeSingle(pgNama, MAX_NAMA_LEN);
    if (!cleanJabatan || !cleanNama) {
      showAlert?.('Jabatan dan nama pengurus wajib diisi.', 'error');
      return;
    }

    const nextItems = [
      ...pengurusList,
      { id: `pgr-${Date.now()}`, jabatan: cleanJabatan, nama: cleanNama },
    ];

    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await savePengurusItems(nextItems, 'Pengurus ditambahkan.');
      if (ok && isMountedRef.current) {
        setPgNama('');
      }
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleSimpanEditPengurus = async (id) => {
    if (!isAdmin || savingEditRef.current || !editPgDraft || !isSupabaseConfigured) return;
    const cleanJabatan = sanitizeSingle(editPgDraft.jabatan, MAX_JABATAN_LEN);
    const cleanNama = sanitizeSingle(editPgDraft.nama, MAX_NAMA_LEN);
    if (!cleanJabatan || !cleanNama) {
      showAlert?.('Jabatan dan nama pengurus wajib diisi.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const nextItems = pengurusList.map((item) =>
        item.id === id ? { ...item, jabatan: cleanJabatan, nama: cleanNama } : item
      );
      const ok = await savePengurusItems(nextItems, 'Data pengurus diperbarui.');
      if (ok && isMountedRef.current) {
        setEditingPgId(null);
        setEditPgDraft(null);
      }
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusPengurus = (item) => {
    if (!isAdmin) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus pengurus saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus ${item.nama} (${item.jabatan}) dari struktur pengurus?`,
      async () => {
        const nextItems = pengurusList.filter((entry) => entry.id !== item.id);
        await savePengurusItems(nextItems, 'Pengurus dihapus.');
      },
      {
        title: 'Hapus Pengurus?',
        variant: 'danger',
        targetLabel: `${item.jabatan} — ${item.nama}`,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const previewPrioMeta =
    PRIORITAS_OPTIONS.find((p) => p.id === prioritas) || PRIORITAS_OPTIONS[0];
  const previewNoticePrioMeta =
    PRIORITAS_OPTIONS.find((p) => p.id === noticePrioritas) || PRIORITAS_OPTIONS[0];

  const activeV2Count = useMemo(
    () => V2_EXPERIMENTAL_FLAGS.filter((f) => Boolean(fiturMap[f.key])).length,
    [fiturMap]
  );

  const inputCls =
    'w-full px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';
  const editInputCls =
    'w-full px-3 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-lg text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';

  if (!isAdmin) return null;

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center gap-2 pb-3.5 border-b border-[var(--border-widget)]">
        <button
          type="button"
          onClick={handleSafeBack}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>

        <div className="segmented-control" role="tablist">
          {[
            { id: 'fitur', label: 'Fitur & Scheduler', icon: Sliders },
            { id: 'pengurus', label: 'Pengurus', icon: Award },
          ].map((tab) => {
            const IconComp = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSwitchTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                  active
                    ? 'bg-[var(--accent-royal)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <IconComp className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline. Perubahan fitur, jadwal tayang &amp; pengurus menunggu koneksi aktif.</span>
        </div>
      )}

      {/* ==================== TAB 1: FITUR, FEATURE FLAGS V2.0, NOTICE, KALENDER, PENGUMUMAN & ARSIP ==================== */}
      {activeTab === 'fitur' && (
        <div className="space-y-6">
          {/* Sakelar Modul Inti V1.x */}
          <section className="surface-sub p-5 rounded-2xl space-y-3.5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <Sliders className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[var(--text-primary)]">
                  Modul Inti Portal (V1.x)
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Sakelar modul operasional utama yang aktif di produksi.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {V1_MODULE_FLAGS.map((mod) => {
                const aktif = fiturMap[mod.key] !== false;
                const isBusy = busyModuleKey === mod.key;
                return (
                  <div
                    key={mod.key}
                    className={`p-4 rounded-xl border transition-colors duration-150 flex items-start justify-between gap-3 ${
                      aktif
                        ? 'surface-widget'
                        : 'bg-[var(--bg-muted)] border-[var(--border-widget)]'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <Layers className="w-3.5 h-3.5 text-[var(--accent-cyan)] shrink-0" />
                        <h4
                          className={`font-extrabold text-xs sm:text-sm ${
                            aktif ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                          }`}
                        >
                          {mod.label}
                        </h4>
                      </div>
                      <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                        {mod.description}
                      </p>
                    </div>

                    <button
                      type="button"
                      aria-pressed={aktif}
                      disabled={isBusy || !isOnline}
                      onClick={() => handleToggleModule(mod)}
                      className={`min-h-[38px] px-3 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1.5 shrink-0 transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-60 ${
                        aktif ? 'badge-success' : 'btn-ghost'
                      }`}
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Power className="w-3.5 h-3.5" />
                      )}
                      <span>{aktif ? 'Aktif' : 'Nonaktif'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Feature Flags V2.0 (Terkendali & Fail-Closed, Default OFF, Zero AI Scope) */}
          <section className="surface-sub p-5 rounded-2xl space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl badge-indigo flex items-center justify-center shrink-0">
                  <FlaskConical className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-[var(--text-primary)]">
                    Feature Flags V2.0 (Eksperimental)
                  </h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Default nonaktif (fail-closed) untuk peluncuran bertahap tanpa deploy ulang.
                  </p>
                </div>
              </div>
              <span className="badge-indigo text-[11px] font-extrabold px-2.5 py-1 rounded-full tabular-nums">
                {activeV2Count}/{V2_EXPERIMENTAL_FLAGS.length} Aktif
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {V2_EXPERIMENTAL_FLAGS.map((flag) => {
                const aktif = Boolean(fiturMap[flag.key]);
                const isBusy = busyModuleKey === flag.key;
                return (
                  <div
                    key={flag.key}
                    className={`p-3.5 rounded-xl border transition-colors duration-150 flex items-start justify-between gap-3 ${
                      aktif
                        ? 'surface-widget border-[var(--accent-royal-border)]'
                        : 'bg-[var(--bg-muted)] border-[var(--border-widget)]'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h4
                          className={`font-extrabold text-xs sm:text-sm ${
                            aktif ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {flag.label}
                        </h4>
                        <span className="badge-indigo text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full">
                          {flag.phase}
                        </span>
                      </div>
                      <p className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                        {flag.description}
                      </p>
                    </div>

                    <button
                      type="button"
                      aria-pressed={aktif}
                      disabled={isBusy || !isOnline}
                      onClick={() => handleToggleModule(flag)}
                      className={`min-h-[38px] px-3 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1.5 shrink-0 transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-60 ${
                        aktif ? 'badge-success' : 'btn-ghost'
                      }`}
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Power className="w-3.5 h-3.5" />
                      )}
                      <span>{aktif ? 'ON' : 'OFF'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Time-Bounded Notice (Pop-Up 1x / Top Strip Berjadwal) */}
          <section className="surface-sub p-5 rounded-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-warning flex items-center justify-center shrink-0">
                <Bell className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                  Notice Berjadwal ({(kalenderConfig.popups || []).length})
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Pop-up 1x atau strip info sementara berbasis waktu WIB.
                </p>
              </div>
            </div>

            <form onSubmit={handleTambahNotice} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Judul Notice *
                  </label>
                  <input
                    type="text"
                    maxLength={MAX_JUDUL_LEN}
                    value={noticeJudul}
                    onChange={(e) => setNoticeJudul(e.target.value)}
                    placeholder="Batas Pembayaran / Info Libur"
                    className={inputCls}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                      Tipe
                    </label>
                    <select
                      value={noticeTipe}
                      onChange={(e) => setNoticeTipe(e.target.value)}
                      className={`${inputCls} font-bold`}
                    >
                      <option value="modal">Modal 1x</option>
                      <option value="strip">Strip</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                      Prioritas
                    </label>
                    <select
                      value={noticePrioritas}
                      onChange={(e) => setNoticePrioritas(e.target.value)}
                      className={`${inputCls} font-bold`}
                    >
                      {PRIORITAS_OPTIONS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.id}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Mulai Tayang (WIB)
                  </label>
                  <input
                    type="datetime-local"
                    value={noticeMulai}
                    onChange={(e) => setNoticeMulai(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Selesai Tayang (WIB)
                  </label>
                  <input
                    type="datetime-local"
                    min={noticeMulai || undefined}
                    value={noticeSelesai}
                    onChange={(e) => setNoticeSelesai(e.target.value)}
                    className={`${inputCls} ${
                      noticeValidation.scheduleError ? 'border-[var(--status-danger-text)]' : ''
                    }`}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Tautan (HTTPS)
                  </label>
                  <input
                    type="url"
                    value={noticeLink}
                    onChange={(e) => setNoticeLink(e.target.value)}
                    placeholder="https://my.unpam.ac.id"
                    className={`${inputCls} ${
                      noticeValidation.linkError ? 'border-[var(--status-danger-text)]' : ''
                    }`}
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Isi Pesan
                  </label>
                  <textarea
                    rows={2}
                    maxLength={MAX_ISI_LEN}
                    value={noticeIsi}
                    onChange={(e) => setNoticeIsi(e.target.value)}
                    placeholder="Ringkasan pemberitahuan..."
                    className={inputCls}
                  />
                </div>
              </div>

              {noticeValidation.hasError && (
                <p className="text-[11px] font-semibold text-[var(--status-danger-text)] inline-flex items-center gap-1">
                  <AlertCircle className="w-3 h-3 shrink-0" />
                  <span>{noticeValidation.linkError || noticeValidation.scheduleError}</span>
                </p>
              )}

              {(noticeJudul.trim() || noticeIsi.trim()) && (
                <div className="surface-widget p-3.5 rounded-xl space-y-2 animate-fade-in">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] inline-flex items-center gap-1">
                      <Eye className="w-3 h-3 text-[var(--accent-cyan)]" />
                      <span>Pratinjau ({noticeTipe === 'modal' ? 'Modal 1x' : 'Top Strip'})</span>
                    </span>
                    <span
                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${previewNoticePrioMeta.badgeCls}`}
                    >
                      {noticePrioritas}
                    </span>
                  </div>
                  <p className="text-sm font-extrabold text-[var(--text-primary)]">
                    {sanitizeSingle(noticeJudul, MAX_JUDUL_LEN) || 'Judul Notice'}
                  </p>
                  {noticeIsi.trim() && (
                    <p className="text-xs text-[var(--text-secondary)] whitespace-pre-line line-clamp-2">
                      {sanitizeMulti(noticeIsi, MAX_ISI_LEN)}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span>
                      {noticeMulai ? formatWibShort(fromWibInputToIso(noticeMulai)) : 'Segera'} –{' '}
                      {noticeSelesai
                        ? formatWibShort(fromWibInputToIso(noticeSelesai))
                        : 'Tanpa batas'}
                    </span>
                    {noticeValidation.safeUrl && (
                      <span className="font-bold text-[var(--accent-royal)] inline-flex items-center gap-1">
                        <ExternalLink className="w-3 h-3" />
                        <span>Tautan CTA</span>
                      </span>
                    )}
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={savingNotice || noticeValidation.hasError || !isOnline}
                className="btn-primary tactile-btn px-4 py-2 text-xs font-extrabold"
              >
                {savingNotice ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>Simpan Notice</span>
              </button>
            </form>

            {(kalenderConfig.popups || []).length > 0 && (
              <div className="surface-widget divide-y divide-[var(--border-widget)] rounded-xl overflow-hidden">
                {kalenderConfig.popups.map((n) => (
                  <div
                    key={n.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-extrabold text-[var(--text-primary)] truncate">
                        {n.judul}{' '}
                        <span className="badge-indigo text-[10px] px-1.5 py-0.2 rounded-full ml-1">
                          {n.tipe === 'modal' ? 'Modal 1x' : 'Strip'}
                        </span>
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        {n.mulai ? formatWibShort(n.mulai) : 'Segera'} –{' '}
                        {n.selesai ? formatWibShort(n.selesai) : 'Tanpa batas'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => handleHapusNotice(n.id)}
                      aria-label={`Hapus notice ${n.judul}`}
                      className="badge-danger w-8 h-8 rounded-lg flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Kalender Akademik (Milestone Semester / Tahunan) */}
          <section className="surface-sub p-5 rounded-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-indigo flex items-center justify-center shrink-0">
                <CalendarDays className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                  Kalender Akademik ({(kalenderConfig.agenda || []).length})
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Milestone UKT, KRS, UTS, UAS &amp; libur per semester.
                </p>
              </div>
            </div>

            <form
              onSubmit={handleTambahAgenda}
              className="grid grid-cols-1 sm:grid-cols-4 gap-2.5"
            >
              <input
                type="text"
                maxLength={120}
                value={agendaJudul}
                onChange={(e) => setAgendaJudul(e.target.value)}
                placeholder="Nama agenda (mis: UAS SMT 4) *"
                className={`${inputCls} sm:col-span-2`}
              />
              <input
                type="date"
                value={agendaMulai}
                onChange={(e) => setAgendaMulai(e.target.value)}
                aria-label="Tanggal mulai agenda"
                className={inputCls}
              />
              <input
                type="date"
                min={agendaMulai || undefined}
                value={agendaSelesai}
                onChange={(e) => setAgendaSelesai(e.target.value)}
                aria-label="Tanggal selesai agenda"
                className={inputCls}
              />
              <select
                value={agendaKategori}
                onChange={(e) => setAgendaKategori(e.target.value)}
                className={`${inputCls} font-bold`}
              >
                <option value="Akademik">Akademik</option>
                <option value="Pembayaran">Pembayaran</option>
                <option value="Ujian">Ujian</option>
                <option value="Libur">Libur</option>
              </select>
              <button
                type="submit"
                disabled={savingAgenda || !isOnline}
                className="btn-success tactile-btn px-4 py-2 text-xs font-extrabold sm:col-span-3 w-fit"
              >
                {savingAgenda ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>Tambah Agenda</span>
              </button>
            </form>

            {(kalenderConfig.agenda || []).length > 0 && (
              <div className="surface-widget divide-y divide-[var(--border-widget)] rounded-xl overflow-hidden">
                {kalenderConfig.agenda.map((a) => (
                  <div
                    key={a.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-extrabold text-[var(--text-primary)] truncate">
                        {a.judul}
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        {a.mulai}
                        {a.selesai && a.selesai !== a.mulai ? ` – ${a.selesai}` : ''} ·{' '}
                        {a.kategori}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => handleHapusAgenda(a.id)}
                      aria-label={`Hapus agenda ${a.judul}`}
                      className="badge-danger w-8 h-8 rounded-lg flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Arsip Acak Kelompok (Real-Time Sync) */}
          <section className="surface-sub p-5 rounded-2xl space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                  <History className="w-5 h-5" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                    Arsip Randomizer ({randomizerHistoryList.length})
                  </h3>
                  {randomizerStatus === 'live' ? (
                    <span className="badge-success inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                      <Radio className="w-3 h-3" />
                      <span>Live</span>
                    </span>
                  ) : (
                    <span className="badge-warning inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                      <WifiOff className="w-3 h-3" />
                      <span>{randomizerStatus === 'offline' ? 'Offline' : 'Sinkron...'}</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {typeof ctxSetActiveTab === 'function' && (
                  <button
                    type="button"
                    onClick={() => ctxSetActiveTab('randomizer')}
                    className="btn-primary tactile-btn px-3 py-1.5 text-xs font-extrabold"
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                    <span>Randomizer</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={refreshingRand || !isOnline}
                  onClick={handleRefreshRandomizer}
                  aria-label="Segarkan arsip acak kelompok"
                  title="Segarkan"
                  className="w-9 h-9 rounded-full bg-[var(--surface-1)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${
                      refreshingRand ? 'animate-spin text-[var(--accent-royal)]' : ''
                    }`}
                  />
                </button>
              </div>
            </div>

            {randomizerHistoryList.length > 2 && (
              <div className="relative max-w-xs">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  maxLength={80}
                  value={randomizerSearch}
                  aria-label="Cari arsip acak kelompok"
                  onChange={(e) => setRandomizerSearch(e.target.value)}
                  placeholder="Cari judul atau anggota..."
                  className="w-full pl-8 pr-8 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                />
                {randomizerSearch && (
                  <button
                    type="button"
                    onClick={() => setRandomizerSearch('')}
                    aria-label="Hapus pencarian arsip kelompok"
                    className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            <span className="sr-only" aria-live="polite">
              {filteredRandomizerList.length} arsip kelompok ditampilkan
            </span>

            {filteredRandomizerList.length === 0 ? (
              <div className="surface-widget p-6 border-dashed border-[var(--border-strong)] rounded-xl text-center text-xs font-semibold text-[var(--text-muted)]">
                {randomizerHistoryList.length === 0 ? 'Belum ada arsip.' : 'Arsip tidak ditemukan.'}
              </div>
            ) : (
              <div className="surface-widget divide-y divide-[var(--border-widget)] rounded-xl overflow-hidden">
                {filteredRandomizerList.map((item) => {
                  const isEditing = editingRandId === item.id;
                  const isBusy = busyRandId === item.id;

                  return (
                    <div
                      key={item.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-[var(--surface-sub)] transition-colors duration-150"
                    >
                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              maxLength={MAX_RANDOMIZER_JUDUL_LEN}
                              value={editRandTitle}
                              aria-label="Edit judul arsip kelompok"
                              onChange={(e) => setEditRandTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSimpanEditRandomizer(item);
                                } else if (e.key === 'Escape') {
                                  setEditingRandId('');
                                  setEditRandTitle('');
                                }
                              }}
                              className="flex-1 px-2.5 py-1.5 bg-[var(--surface-1)] border border-[var(--accent-royal)] rounded-lg text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)]"
                            />
                            <button
                              type="button"
                              disabled={isBusy || !isOnline}
                              onClick={() => handleSimpanEditRandomizer(item)}
                              aria-label="Simpan judul arsip"
                              className="btn-success w-8 h-8 p-0"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingRandId('');
                                setEditRandTitle('');
                              }}
                              aria-label="Batal edit judul"
                              className="btn-ghost w-8 h-8 p-0"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <p className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                            {item.judul}
                          </p>
                        )}
                        <p className="text-[11px] text-[var(--text-muted)] tabular-nums mt-0.5">
                          {item.jumlah_kelompok} kelompok • {item.total_peserta} peserta •{' '}
                          {formatWibShort(item.created_at)}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!isEditing && (
                          <button
                            type="button"
                            disabled={isBusy || !isOnline}
                            onClick={() => {
                              setEditingRandId(item.id);
                              setEditRandTitle(item.judul || '');
                            }}
                            title="Edit judul arsip"
                            aria-label={`Edit ${item.judul}`}
                            className="badge-warning active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy || !isOnline}
                          onClick={() => handleHapusRandomizer(item)}
                          title="Hapus arsip"
                          aria-label={`Hapus ${item.judul}`}
                          className="badge-danger active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Form Pengumuman Kelas + Announcement Scheduler WIB */}
          <form
            onSubmit={handleTambahPengumuman}
            className="surface-sub p-5 rounded-2xl space-y-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
                Pengumuman Baru ({kodeKelas})
              </h3>
              <span className="badge-info text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                <span>Jadwal Tayang WIB Opsional</span>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Judul Pengumuman *
                </label>
                <input
                  type="text"
                  maxLength={MAX_JUDUL_LEN}
                  value={judul}
                  onChange={(e) => setJudul(e.target.value)}
                  placeholder="Perubahan ruang kuliah / agenda kelas"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Prioritas
                </label>
                <select
                  value={prioritas}
                  onChange={(e) => setPrioritas(e.target.value)}
                  className={`${inputCls} font-bold`}
                >
                  {PRIORITAS_OPTIONS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Isi Pengumuman *
                </label>
                <textarea
                  rows={3}
                  maxLength={MAX_ISI_LEN}
                  value={isi}
                  onChange={(e) => setIsi(e.target.value)}
                  placeholder="Detail informasi kelas..."
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Mulai Tayang (WIB)
                </label>
                <input
                  type="datetime-local"
                  value={annMulai}
                  onChange={(e) => setAnnMulai(e.target.value)}
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Kedaluwarsa (WIB)
                </label>
                <input
                  type="datetime-local"
                  min={annMulai || undefined}
                  value={annSelesai}
                  onChange={(e) => setAnnSelesai(e.target.value)}
                  className={`${inputCls} ${
                    annValidation.scheduleError ? 'border-[var(--status-danger-text)]' : ''
                  }`}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Tautan Lampiran (HTTPS)
                </label>
                <input
                  type="url"
                  value={linkTautan}
                  onChange={(e) => setLinkTautan(e.target.value)}
                  placeholder="https://drive.google.com/..."
                  className={`${inputCls} ${
                    annValidation.linkError ? 'border-[var(--status-danger-text)]' : ''
                  }`}
                />
              </div>
            </div>

            {annValidation.hasError && (
              <p className="text-[11px] font-semibold text-[var(--status-danger-text)] inline-flex items-center gap-1">
                <AlertCircle className="w-3 h-3 shrink-0" />
                <span>{annValidation.linkError || annValidation.scheduleError}</span>
              </p>
            )}

            {/* Pratinjau Pengumuman Sebelum Terbit */}
            {(judul.trim() || isi.trim()) && (
              <div className="surface-widget p-3.5 rounded-xl space-y-1.5 animate-fade-in">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] inline-flex items-center gap-1">
                    <Eye className="w-3 h-3 text-[var(--accent-cyan)]" />
                    <span>Pratinjau</span>
                  </span>
                  <span
                    className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${previewPrioMeta.badgeCls}`}
                  >
                    {prioritas}
                  </span>
                </div>
                <p className="text-sm font-extrabold text-[var(--text-primary)]">
                  {sanitizeSingle(judul, MAX_JUDUL_LEN) || 'Judul Pengumuman'}
                </p>
                {isi.trim() && (
                  <p className="text-xs text-[var(--text-secondary)] whitespace-pre-line line-clamp-3">
                    {sanitizeMulti(isi, MAX_ISI_LEN)}
                  </p>
                )}
                {(annMulai || annSelesai) && (
                  <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    Jadwal:{' '}
                    {annMulai ? formatWibShort(fromWibInputToIso(annMulai)) : 'Segera'} –{' '}
                    {annSelesai ? formatWibShort(fromWibInputToIso(annSelesai)) : 'Tanpa batas'}
                  </p>
                )}
                {annValidation.safeUrl && (
                  <span className="text-[11px] font-bold text-[var(--accent-royal)] inline-flex items-center gap-1">
                    <ExternalLink className="w-3 h-3" />
                    <span>Lampiran aktif</span>
                  </span>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={saving || annValidation.hasError || !isOnline}
              className="btn-success tactile-btn px-5 py-2.5 text-xs font-extrabold"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>
                {saving ? 'Menyimpan...' : annMulai ? 'Jadwalkan' : 'Terbitkan'}
              </span>
            </button>
          </form>

          {/* Arsip Pengumuman — Filter Status & Menu Overlay ⋮ */}
          <section>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                  <Megaphone className="w-5 h-5" />
                </div>
                <h3 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tabular-nums">
                  Arsip Pengumuman ({filteredPengumumanList.length})
                </h3>
              </div>

              {pengumumanList.length > 0 && (
                <div className="segmented-control" role="group" aria-label="Filter status pengumuman">
                  {[
                    { id: 'all', label: 'Semua', count: annCounts.all },
                    { id: 'active', label: 'Tayang', count: annCounts.active },
                    { id: 'scheduled', label: 'Terjadwal', count: annCounts.scheduled },
                    { id: 'hidden', label: 'Arsip', count: annCounts.hidden },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={annStatusFilter === tab.id}
                      onClick={() => setAnnStatusFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer tabular-nums ${
                        annStatusFilter === tab.id
                          ? 'bg-[var(--accent-royal)] text-white'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {tab.count > 0 && <span className="text-[10px]">({tab.count})</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {loading ? (
              <div className="space-y-3" aria-hidden="true">
                {[1, 2].map((n) => (
                  <div key={n} className="h-24 rounded-2xl skeleton-shimmer" />
                ))}
              </div>
            ) : filteredPengumumanList.length === 0 ? (
              <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
                {pengumumanList.length === 0
                  ? 'Belum ada pengumuman.'
                  : 'Tidak ada pengumuman pada filter ini.'}
              </div>
            ) : (
              <div className="space-y-3">
                {filteredPengumumanList.map((item) => {
                  const isEditing = editingAnnId === item.id && editAnnDraft;
                  const prioMeta =
                    PRIORITAS_OPTIONS.find((p) => p.id === (item.prioritas || 'Info')) ||
                    PRIORITAS_OPTIONS[2];
                  const schedState = getAnnouncementScheduleState(item, nowMs);
                  const safeUrl = sanitizeHttpUrl(item.link_tautan, { httpsOnly: true });
                  const isMenuOpen = openAnnMenuId === item.id;
                  const isEdited = Boolean(
                    item.created_at &&
                      item.updated_at &&
                      new Date(item.updated_at).getTime() - new Date(item.created_at).getTime() >
                        60000
                  );

                  return (
                    <div
                      key={item.id}
                      className={`p-4 rounded-2xl border transition-colors duration-150 ${
                        schedState.isLive
                          ? 'surface-widget hover:border-[var(--accent-royal-border)]'
                          : 'bg-[var(--bg-muted)] border-[var(--border-widget)]'
                      }`}
                    >
                      {!isEditing ? (
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1.5 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${prioMeta.badgeCls}`}
                              >
                                {item.prioritas || 'Info'}
                              </span>
                              <span
                                className={`text-[10.5px] font-bold px-2.5 py-0.5 rounded-full ${schedState.badgeCls}`}
                              >
                                {schedState.label}
                              </span>
                              {item.created_at && (
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  •{' '}
                                  {new Date(item.created_at).toLocaleDateString('id-ID', {
                                    day: 'numeric',
                                    month: 'short',
                                    year: 'numeric',
                                  })}
                                  {isEdited && <span className="ml-1 italic">(diedit)</span>}
                                </span>
                              )}
                            </div>

                            <h4
                              className={`font-extrabold text-sm ${
                                schedState.isLive
                                  ? 'text-[var(--text-primary)]'
                                  : 'text-[var(--text-muted)]'
                              }`}
                            >
                              {item.judul}
                            </h4>
                            <p className="text-xs text-[var(--text-secondary)] whitespace-pre-line">
                              {item.isi}
                            </p>

                            {(item.mulai_tayang || item.selesai_tayang) && (
                              <p className="text-[11px] text-[var(--text-muted)] inline-flex items-center gap-1 tabular-nums">
                                <Clock className="w-3 h-3 text-[var(--accent-cyan)] shrink-0" />
                                <span>
                                  {item.mulai_tayang
                                    ? formatWibShort(item.mulai_tayang)
                                    : 'Segera'}{' '}
                                  –{' '}
                                  {item.selesai_tayang
                                    ? formatWibShort(item.selesai_tayang)
                                    : 'Tanpa batas'}
                                </span>
                              </p>
                            )}

                            {safeUrl && (
                              <div>
                                <a
                                  href={safeUrl}
                                  target="_blank"
                                  rel="noopener noreferrer nofollow"
                                  className="text-xs text-[var(--accent-royal)] hover:underline font-bold inline-flex items-center gap-1 pt-0.5"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>Buka Lampiran</span>
                                </a>
                              </div>
                            )}
                          </div>

                          <div data-ann-menu-root="true" className="relative shrink-0">
                            <button
                              type="button"
                              aria-expanded={isMenuOpen}
                              aria-haspopup="menu"
                              aria-label={`Opsi pengumuman ${item.judul}`}
                              title="Opsi"
                              onClick={() =>
                                setOpenAnnMenuId((prev) => (prev === item.id ? null : item.id))
                              }
                              className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                            >
                              <MoreVertical className="w-4 h-4" />
                            </button>

                            {isMenuOpen && (
                              <div
                                role="menu"
                                className="surface-overlay absolute right-0 mt-1.5 w-44 rounded-2xl p-1.5 z-[40] menu-origin-tr"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={busyPengumumanId === item.id || !isOnline}
                                  onClick={() => {
                                    setOpenAnnMenuId(null);
                                    handleTogglePengumumanAktif(item);
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer disabled:opacity-50"
                                >
                                  {busyPengumumanId === item.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-royal)]" />
                                  ) : (
                                    <Bell className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                                  )}
                                  <span>{item.aktif ? 'Sembunyikan' : 'Tayangkan'}</span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenAnnMenuId(null);
                                    const lines = [
                                      `*[PENGUMUMAN ${kodeKelas} — ${(
                                        item.prioritas || 'INFO'
                                      ).toUpperCase()}]*`,
                                      `*${item.judul}*`,
                                      '',
                                      item.isi,
                                      safeUrl ? `\nTautan: ${safeUrl}` : null,
                                    ].filter(Boolean);
                                    handleCopyText(item.id, lines.join('\n'), 'Pengumuman disalin.');
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                                >
                                  {copiedId === item.id ? (
                                    <Check className="w-3.5 h-3.5 text-[var(--status-success-text)]" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                                  )}
                                  <span>{copiedId === item.id ? 'Tersalin' : 'Salin WA'}</span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenAnnMenuId(null);
                                    setEditingAnnId(item.id);
                                    setEditAnnDraft({
                                      judul: item.judul || '',
                                      prioritas: item.prioritas || 'Info',
                                      isi: item.isi || '',
                                      link_tautan: item.link_tautan || '',
                                      mulai_tayang: toWibInputValue(item.mulai_tayang),
                                      selesai_tayang: toWibInputValue(item.selesai_tayang),
                                    });
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                                  <span>Edit</span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={!isOnline}
                                  onClick={() => {
                                    setOpenAnnMenuId(null);
                                    handleHapusPengumuman(item);
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] text-left transition-colors duration-150 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Hapus</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="surface-sub space-y-3 p-3.5 rounded-xl">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div className="sm:col-span-2">
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Judul
                              </label>
                              <input
                                type="text"
                                maxLength={MAX_JUDUL_LEN}
                                value={editAnnDraft.judul}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, judul: e.target.value }))
                                }
                                className={`${editInputCls} font-bold`}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Prioritas
                              </label>
                              <select
                                value={editAnnDraft.prioritas}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, prioritas: e.target.value }))
                                }
                                className={`${editInputCls} font-bold`}
                              >
                                {PRIORITAS_OPTIONS.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.id}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="sm:col-span-3">
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Isi
                              </label>
                              <textarea
                                rows={3}
                                maxLength={MAX_ISI_LEN}
                                value={editAnnDraft.isi}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, isi: e.target.value }))
                                }
                                className={editInputCls}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Mulai Tayang (WIB)
                              </label>
                              <input
                                type="datetime-local"
                                value={editAnnDraft.mulai_tayang}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, mulai_tayang: e.target.value }))
                                }
                                className={editInputCls}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Kedaluwarsa (WIB)
                              </label>
                              <input
                                type="datetime-local"
                                min={editAnnDraft.mulai_tayang || undefined}
                                value={editAnnDraft.selesai_tayang}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({
                                    ...p,
                                    selesai_tayang: e.target.value,
                                  }))
                                }
                                className={editInputCls}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Link Lampiran (HTTPS)
                              </label>
                              <input
                                type="url"
                                value={editAnnDraft.link_tautan}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, link_tautan: e.target.value }))
                                }
                                className={editInputCls}
                              />
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={savingEdit || !isOnline}
                              onClick={() => handleSimpanEditPengumuman(item.id)}
                              className="btn-success text-xs px-3.5 py-1.5"
                            >
                              {savingEdit ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              <span>{savingEdit ? 'Menyimpan...' : 'Simpan'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAnnId(null);
                                setEditAnnDraft(null);
                              }}
                              className="btn-ghost text-xs px-3.5 py-1.5"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Batal</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ==================== TAB 2: PENGURUS KELAS ==================== */}
      {activeTab === 'pengurus' && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahPengurus}
            className="surface-sub p-5 rounded-2xl space-y-3.5"
          >
            <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
              Tambah Pengurus ({kodeKelas})
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Jabatan *
                </label>
                <input
                  type="text"
                  list="admin-fitur-jabatan-list"
                  maxLength={MAX_JABATAN_LEN}
                  value={pgJabatan}
                  onChange={(e) => setPgJabatan(e.target.value)}
                  placeholder="Ketua Kelas / Sekretaris / Bendahara"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Nama Mahasiswa *
                </label>
                <input
                  type="text"
                  list="admin-fitur-mhs-list"
                  maxLength={MAX_NAMA_LEN}
                  value={pgNama}
                  onChange={(e) => setPgNama(e.target.value)}
                  placeholder="Pilih atau ketik nama mahasiswa"
                  className={inputCls}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving || !isOnline}
              className="btn-success tactile-btn px-5 py-2.5 text-xs font-extrabold"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Tambah'}</span>
            </button>
          </form>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl badge-warning flex items-center justify-center">
                <Award className="w-4 h-4" />
              </div>
              <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                Struktur Pengurus ({pengurusList.length})
              </h3>
            </div>

            {pengurusList.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const text = [
                    `*STRUKTUR PENGURUS KELAS ${kodeKelas}*`,
                    '',
                    ...pengurusList.map((p, i) => `${i + 1}. ${p.jabatan}: ${p.nama}`),
                  ].join('\n');
                  handleCopyText('pengurus-all', text, 'Struktur pengurus disalin.');
                }}
                className={`${
                  copiedId === 'pengurus-all' ? 'btn-success' : 'btn-primary tactile-btn'
                } px-3.5 py-1.5 text-xs`}
              >
                {copiedId === 'pengurus-all' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === 'pengurus-all' ? 'Tersalin' : 'Salin'}</span>
              </button>
            )}
          </div>

          {pengurusList.length === 0 ? (
            <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              Belum ada pengurus.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {pengurusList.map((item) => {
                const isEditing = editingPgId === item.id && editPgDraft;
                return (
                  <div
                    key={item.id}
                    className="surface-widget p-4 rounded-2xl hover:border-[var(--accent-royal-border)] transition-colors duration-150"
                  >
                    {!isEditing ? (
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <span className="badge-warning text-[10.5px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full inline-block">
                            {item.jabatan}
                          </span>
                          <p className="font-extrabold text-sm text-[var(--text-primary)] mt-1.5 truncate">
                            {item.nama}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPgId(item.id);
                              setEditPgDraft({ jabatan: item.jabatan, nama: item.nama });
                            }}
                            title="Edit pengurus"
                            aria-label={`Edit ${item.nama}`}
                            className="badge-warning active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => handleHapusPengurus(item)}
                            title="Hapus pengurus"
                            aria-label={`Hapus ${item.nama}`}
                            className="badge-danger active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <input
                          type="text"
                          list="admin-fitur-jabatan-list"
                          maxLength={MAX_JABATAN_LEN}
                          value={editPgDraft.jabatan}
                          onChange={(e) =>
                            setEditPgDraft((p) => ({ ...p, jabatan: e.target.value }))
                          }
                          className={`${editInputCls} font-bold`}
                        />
                        <input
                          type="text"
                          list="admin-fitur-mhs-list"
                          maxLength={MAX_NAMA_LEN}
                          value={editPgDraft.nama}
                          onChange={(e) =>
                            setEditPgDraft((p) => ({ ...p, nama: e.target.value }))
                          }
                          className={`${editInputCls} font-bold`}
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={savingEdit || !isOnline}
                            onClick={() => handleSimpanEditPengurus(item.id)}
                            className="btn-success px-3 py-1.5 text-xs"
                          >
                            {savingEdit ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>Simpan</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPgId(null);
                              setEditPgDraft(null);
                            }}
                            className="btn-ghost px-3 py-1.5 text-xs"
                          >
                            Batal
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <datalist id="admin-fitur-jabatan-list">
        {JABATAN_PENGURUS_OPTIONS.map((j) => (
          <option key={j} value={j} />
        ))}
      </datalist>

      <datalist id="admin-fitur-mhs-list">
        {mahasiswaList.map((m) => (
          <option key={m.id || m.nim} value={m.nama} />
        ))}
      </datalist>
    </div>
  );
}