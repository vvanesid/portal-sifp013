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
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  mergeRandomizerHistoryList,
  normalizeEmail,
  normalizeRandomizerRecord,
  readStorageJson,
  removeRandomizerHistoryItem,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  writeStorageJson,
} from '../../utils/portalUtils';
import {
  ArrowLeft,
  Award,
  Bell,
  CalendarClock,
  Check,
  CheckSquare,
  Copy,
  Edit3,
  ExternalLink,
  History,
  Layers,
  Loader2,
  Megaphone,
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
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';
const RANDOMIZER_EVENT_NAME =
  PORTAL_EVENTS.RANDOMIZER_UPDATED || 'sifp013-randomizer-updated';
const STRICT_MODE_JOIN_DELAY_MS = 60;

const TUGAS_COLUMNS =
  'id, semester, matkul, judul, deskripsi, deadline, link_kumpul, created_at, kategori, label, tanggal_mulai, jenis_kumpul';
const RANDOMIZER_COLUMNS = 'id, judul, groups, created_at';

const PRIORITAS_OPTIONS = [
  { id: 'Penting', badgeCls: 'badge-danger' },
  { id: 'Akademik', badgeCls: 'badge-indigo' },
  { id: 'Info', badgeCls: 'badge-royal' },
];

const DEFAULT_MODULE_FLAGS = [
  {
    key: 'modul_forum',
    label: 'Forum Diskusi Kelas',
    description: 'Ruang diskusi, embed materi & berbagi catatan kuliah.',
  },
  {
    key: 'modul_kegiatan',
    label: 'Agenda Kegiatan & Makrab',
    description: 'Informasi kegiatan kelas, makrab, konsumsi & panitia.',
  },
  {
    key: 'modul_seminar',
    label: 'Banner Seminar & Workshop',
    description: 'Widget agenda seminar & webinar di Beranda.',
  },
  {
    key: 'modul_randomizer',
    label: 'Acak Kelompok (Randomizer)',
    description: 'Pembagian kelompok CSPRNG & siaran arsip real-time.',
  },
  {
    key: 'verifikasi_nim_eksternal',
    label: 'Akses Tamu / Eksternal',
    description: 'Izinkan pengunjung mode tamu melihat halaman publik portal.',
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

const KATEGORI_TUGAS_OPTIONS = [
  'Mentari',
  'Mandiri',
  'Individu',
  'Kelompok',
  'Quiz',
  'Forum',
  'Praktikum',
  'UTS',
  'UAS',
];

const LABEL_TUGAS_OPTIONS = [
  'Digital/Online',
  'Paper/Tertulis',
  'Presentasi',
  'Proyek/Kode',
  'Video/Demo',
];

const JENIS_KUMPUL_OPTIONS = [
  { id: 'mentari', label: 'MENTARI' },
  { id: 'link', label: 'Tautan Kustom' },
  { id: 'kelas', label: 'Di Kelas / Offline' },
];

const MAX_JUDUL_LEN = 140;
const MAX_RANDOMIZER_JUDUL_LEN = 120;
const MAX_ISI_LEN = 500;
const MAX_NAMA_LEN = 120;
const MAX_JABATAN_LEN = 80;
const MAX_MATKUL_LEN = 120;
const MAX_DESK_LEN = 450;

function sanitizeSingle(val, maxLen = 140) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: false });
}

function sanitizeMulti(val, maxLen = 500) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: true });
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

function toLocalInputString(dateInput) {
  if (!dateInput) return '';
  const dateObj = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dateObj.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())}T${pad(
    dateObj.getHours()
  )}:${pad(dateObj.getMinutes())}`;
}

function getDeadlineOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(23, 59, 0, 0);
  return toLocalInputString(d);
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

function getDeadlineMeta(item, nowMs = Date.now()) {
  const deadlineMs = new Date(item?.deadline || 0).getTime();
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    return {
      key: 'active',
      label: 'Aktif',
      badgeCls: 'badge-royal',
    };
  }
  const diffMs = deadlineMs - nowMs;
  if (diffMs < 0) {
    return {
      key: 'overdue',
      label: 'Lewat',
      badgeCls: 'badge-danger',
    };
  }
  if (diffMs <= 24 * 60 * 60 * 1000) {
    return {
      key: 'urgent',
      label: '< 24 Jam',
      badgeCls: 'badge-warning',
    };
  }
  return {
    key: 'active',
    label: 'Aktif',
    badgeCls: 'badge-success',
  };
}

function normalizePengumumanItems(rawData) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return [];

  if (Array.isArray(rawData.items) && rawData.items.length > 0) {
    return rawData.items
      .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
      .map((item, idx) => ({
        id: String(item.id || `ann-${idx + 1}`),
        judul: sanitizeSingle(item.judul || 'Info Kelas', MAX_JUDUL_LEN),
        prioritas: PRIORITAS_OPTIONS.some((p) => p.id === item.prioritas)
          ? item.prioritas
          : 'Info',
        isi: sanitizeMulti(item.isi || '', MAX_ISI_LEN),
        link_tautan: sanitizeHttpUrl(item.link_tautan || '') || '',
        aktif: item.aktif !== false,
        created_at: item.created_at || rawData.updatedAt || new Date().toISOString(),
      }))
      .filter((item) => item.judul || item.isi);
  }

  if (rawData.judul || rawData.isi) {
    return [
      {
        id: 'ann-primary',
        judul: sanitizeSingle(rawData.judul || 'Info Kelas', MAX_JUDUL_LEN),
        prioritas: PRIORITAS_OPTIONS.some((p) => p.id === rawData.prioritas)
          ? rawData.prioritas
          : 'Info',
        isi: sanitizeMulti(rawData.isi || '', MAX_ISI_LEN),
        link_tautan: sanitizeHttpUrl(rawData.link_tautan || '') || '',
        aktif: rawData.aktif !== false,
        created_at: rawData.updatedAt || new Date().toISOString(),
      },
    ];
  }

  return [];
}

function buildPengumumanPayload(items) {
  const cleanItems = (Array.isArray(items) ? items : []).slice(0, 30);
  const topActive = cleanItems.find((item) => item.aktif);
  const nowIso = new Date().toISOString();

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

function normalizeFiturFlags(rawData) {
  const result = {};
  const source =
    rawData && typeof rawData === 'object' && !Array.isArray(rawData)
      ? rawData.flags && typeof rawData.flags === 'object'
        ? rawData.flags
        : rawData
      : {};

  DEFAULT_MODULE_FLAGS.forEach((def) => {
    result[def.key] = source[def.key] !== false;
  });
  return result;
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

function readFiturCache() {
  removeStorageKey(LEGACY_FITUR_CACHE_KEY);
  const parsed = readStorageJson(FITUR_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return {
      pengumumanList: Array.isArray(parsed.pengumumanList) ? parsed.pengumumanList : [],
      fiturMap: normalizeFiturFlags(parsed.fiturMap),
      pengurusList: Array.isArray(parsed.pengurusList) ? parsed.pengurusList : [],
      tugasList: Array.isArray(parsed.tugasList) ? parsed.tugasList : [],
      matkulList: Array.isArray(parsed.matkulList) ? parsed.matkulList : [],
      mahasiswaList: Array.isArray(parsed.mahasiswaList) ? parsed.mahasiswaList : [],
    };
  }
  return null;
}

function writeFiturCache(payload) {
  writeStorageJson(FITUR_CACHE_KEY, payload);
}

async function verifyTugasAccess(isAdminProp, userRolesProp) {
  if (!isSupabaseConfigured) return false;
  const adminCheck = await verifyAuthorizedAdmin(supabase);
  if (adminCheck.authorized) return true;
  if (isAdminProp) return false;

  try {
    const { data, error } = await supabase.auth.getUser();
    const userEmail = normalizeEmail(data?.user?.email || '');
    if (error || !userEmail) return false;

    const hasLocalSekretaris =
      Array.isArray(userRolesProp) &&
      userRolesProp.some((r) => String(r?.role || '').toLowerCase() === 'sekretaris');
    if (!hasLocalSekretaris) return false;

    const { data: roleRow } = await supabase
      .from('user_roles')
      .select('id')
      .ilike('user_email', userEmail)
      .eq('role', 'sekretaris')
      .maybeSingle();
    return Boolean(roleRow?.id);
  } catch {
    return false;
  }
}

export default function AdminFiturKelas({
  initialView = 'fitur',
  isAdmin = false,
  userRoles = [],
  onBack,
  showAlert,
  showConfirm,
}) {
  const portalCtx = usePortalData();
  const rawDaftarSemester = portalCtx?.daftarSemester;
  const ctxRandomizerHistory = portalCtx?.randomizerHistory;
  const ctxRandomizerStatus = portalCtx?.randomizerRealtimeStatus;
  const ctxRefreshRandomizerData = portalCtx?.refreshRandomizerData;
  const ctxSyncLocalRandomizerMutation = portalCtx?.syncLocalRandomizerMutation;
  const ctxSetActiveTab = portalCtx?.setActiveTab;
  const hasPortalRandomizerSync = Array.isArray(ctxRandomizerHistory);

  const daftarSemester = useMemo(() => {
    const list = Array.isArray(rawDaftarSemester)
      ? rawDaftarSemester
          .map(Number)
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= 14)
      : [1, 2, 3];
    return list.length > 0 ? list : [1, 2, 3];
  }, [rawDaftarSemester]);
  const aktifSmt = Number(portalCtx?.aktifSmt) || daftarSemester[daftarSemester.length - 1] || 3;
  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

  const availableTabs = useMemo(() => {
    if (isAdmin) {
      return [
        { id: 'fitur', label: 'Fitur & Pengumuman', icon: Sliders },
        { id: 'pengurus', label: 'Pengurus Kelas', icon: Award },
        { id: 'tugas', label: 'Tugas & Deadline', icon: CheckSquare },
      ];
    }
    return [{ id: 'tugas', label: 'Tugas & Deadline', icon: CheckSquare }];
  }, [isAdmin]);

  const safeInitialTab = useMemo(() => {
    return availableTabs.some((t) => t.id === initialView)
      ? initialView
      : availableTabs[0].id;
  }, [availableTabs, initialView]);

  const [initialCache] = useState(() => readFiturCache());
  const [defaultDeadline] = useState(() => getDeadlineOffset(3));

  const [activeTab, setActiveTab] = useState(safeInitialTab);
  const [pickedSmt, setPickedSmt] = useState(null);
  const selectedSmt =
    pickedSmt !== null && daftarSemester.includes(pickedSmt) ? pickedSmt : aktifSmt;

  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Data State
  const [fiturMap, setFiturMap] = useState(
    () => initialCache?.fiturMap || normalizeFiturFlags(null)
  );
  const [pengumumanList, setPengumumanList] = useState(
    () => initialCache?.pengumumanList || []
  );
  const [pengurusList, setPengurusList] = useState(() => initialCache?.pengurusList || []);
  const [tugasList, setTugasList] = useState(() => initialCache?.tugasList || []);
  const [matkulList, setMatkulList] = useState(() => initialCache?.matkulList || []);
  const [mahasiswaList, setMahasiswaList] = useState(() => initialCache?.mahasiswaList || []);
  const [standaloneRandomizerList, setStandaloneRandomizerList] = useState([]);

  // Form Pengumuman
  const [judul, setJudul] = useState('');
  const [prioritas, setPrioritas] = useState('Penting');
  const [isi, setIsi] = useState('');
  const [linkTautan, setLinkTautan] = useState('');
  const [editingAnnId, setEditingAnnId] = useState(null);
  const [editAnnDraft, setEditAnnDraft] = useState(null);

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

  // Form Tugas Kuliah
  const [tgMatkul, setTgMatkul] = useState('');
  const [tgJudul, setTgJudul] = useState('');
  const [tgKategori, setTgKategori] = useState('Mentari');
  const [tgLabel, setTgLabel] = useState('Digital/Online');
  const [tgJenisKumpul, setTgJenisKumpul] = useState('mentari');
  const [tgMulai, setTgMulai] = useState('');
  const [tgDeadline, setTgDeadline] = useState(defaultDeadline);
  const [tgLink, setTgLink] = useState('');
  const [tgDeskripsi, setTgDeskripsi] = useState('');
  const [tgSearch, setTgSearch] = useState('');
  const deferredTgSearch = useDeferredValue(tgSearch);
  const [editingTgId, setEditingTgId] = useState(null);
  const [editTgDraft, setEditTgDraft] = useState(null);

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

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Pembaruan jam lokal tiap 60 detik untuk status tenggat tugas (< 24 Jam / Lewat)
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNowMs(Date.now());
    };
    const intervalId = window.setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const fetchAll = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const [pengaturanRes, tugasRes, matkulRes, mhsRes, randRes] = await Promise.all([
        supabase
          .from('pengaturan')
          .select('id, data')
          .in('id', ['fitur_kelas', 'pengumuman_kelas', 'pengurus_kelas']),
        supabase
          .from('tugas_kuliah')
          .select(TUGAS_COLUMNS)
          .order('deadline', { ascending: true }),
        supabase.from('matkul').select('id, nama, semester').order('nama', { ascending: true }),
        supabase.from('mahasiswa').select('id, nim, nama').order('nama', { ascending: true }),
        !hasPortalRandomizerSync
          ? supabase
              .from('riwayat_randomizer')
              .select(RANDOMIZER_COLUMNS)
              .order('created_at', { ascending: false })
              .limit(MAX_RANDOMIZER_HISTORY)
          : Promise.resolve({ data: null, error: null }),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const pengaturanRows =
        !pengaturanRes.error && Array.isArray(pengaturanRes.data) ? pengaturanRes.data : [];
      const fiturRow = pengaturanRows.find((r) => r?.id === 'fitur_kelas')?.data;
      const annRow = pengaturanRows.find((r) => r?.id === 'pengumuman_kelas')?.data;
      const pengurusRow = pengaturanRows.find((r) => r?.id === 'pengurus_kelas')?.data;

      const nextFiturMap = normalizeFiturFlags(fiturRow);
      const nextPengumuman = normalizePengumumanItems(annRow);
      const nextPengurus = normalizePengurusItems(pengurusRow);
      const nextTugas = !tugasRes.error && Array.isArray(tugasRes.data) ? tugasRes.data : null;
      const nextMatkul = !matkulRes.error && Array.isArray(matkulRes.data) ? matkulRes.data : null;
      const nextMhs = !mhsRes.error && Array.isArray(mhsRes.data) ? mhsRes.data : null;

      if (!pengaturanRes.error) {
        setFiturMap(nextFiturMap);
        setPengumumanList(nextPengumuman);
        setPengurusList(nextPengurus);
      }
      if (nextTugas) setTugasList(nextTugas);
      if (nextMatkul) setMatkulList(nextMatkul);
      if (nextMhs) setMahasiswaList(nextMhs);
      if (!hasPortalRandomizerSync && !randRes.error && Array.isArray(randRes.data)) {
        setStandaloneRandomizerList(
          mergeRandomizerHistoryList([], randRes.data, MAX_RANDOMIZER_HISTORY)
        );
      }

      if (!pengaturanRes.error && nextTugas && nextMatkul) {
        writeFiturCache({
          fiturMap: nextFiturMap,
          pengumumanList: nextPengumuman,
          pengurusList: nextPengurus,
          tugasList: nextTugas,
          matkulList: nextMatkul,
          mahasiswaList: nextMhs || [],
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
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'tugas_kuliah' },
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
          setTugasList(synced.tugasList);
          setMatkulList(synced.matkulList);
          setMahasiswaList(synced.mahasiswaList);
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

  // ==================== SAKELAR MODUL PORTAL ====================
  const handleToggleModule = async (mod) => {
    if (!isAdmin || busyModuleKey === mod.key || !isSupabaseConfigured) return;
    const nextActive = !fiturMap[mod.key];
    const nextMap = { ...fiturMap, [mod.key]: nextActive };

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

      if (isMountedRef.current) setFiturMap(nextMap);
      await fetchAll();
      emitPortalEvent(PORTAL_EVENTS.FITUR_UPDATED, nextMap);
      emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED);
      showAlert?.(`${mod.label}: ${nextActive ? 'Aktif' : 'Nonaktif'}.`, 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal mengubah status fitur.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyModuleKey(null);
    }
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

  const randomizerStatus = hasPortalRandomizerSync
    ? ctxRandomizerStatus || (isSupabaseConfigured ? 'connecting' : 'offline')
    : isSupabaseConfigured
    ? 'live'
    : 'offline';

  const handleRefreshRandomizer = useCallback(async () => {
    if (!isSupabaseConfigured || !actionLimiterRef.current.tryAcquire()) return;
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
  }, [ctxRefreshRandomizerData, fetchAll]);

  const handleSimpanEditRandomizer = async (item) => {
    if (!isAdmin || !item?.id || randMutationRef.current || !isSupabaseConfigured) return;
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
      showAlert?.(formatSafeDbError(err, 'Gagal memperbarui arsip kelompok.'), 'error');
    } finally {
      randMutationRef.current = false;
      if (isMountedRef.current) setBusyRandId('');
    }
  };

  const handleHapusRandomizer = (item) => {
    if (!isAdmin || !item?.id || !isSupabaseConfigured) return;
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
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus arsip kelompok.'), 'error');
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

  // ==================== CRUD PENGUMUMAN (pengaturan.pengumuman_kelas) ====================
  const savePengumumanItems = async (nextItems, successMsg) => {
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
      showAlert?.(formatSafeDbError(error, 'Gagal menyimpan pengumuman.'), 'error');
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

    const rawLink = linkTautan.trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink) : '';
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali http:// atau https://.', 'error');
      return;
    }

    const newItem = {
      id: `ann-${Date.now()}`,
      judul: cleanJudul,
      prioritas: PRIORITAS_OPTIONS.some((p) => p.id === prioritas) ? prioritas : 'Penting',
      isi: cleanIsi,
      link_tautan: safeUrl,
      aktif: true,
      created_at: new Date().toISOString(),
    };

    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await savePengumumanItems([newItem, ...pengumumanList], 'Pengumuman diterbitkan.');
      if (ok && isMountedRef.current) {
        setJudul('');
        setIsi('');
        setLinkTautan('');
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
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink) : '';
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali http:// atau https://.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const nextItems = pengumumanList.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              judul: cleanJudul,
              prioritas: PRIORITAS_OPTIONS.some((p) => p.id === editAnnDraft.prioritas)
                ? editAnnDraft.prioritas
                : 'Info',
              isi: cleanIsi,
              link_tautan: safeUrl,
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
      showAlert?.(formatSafeDbError(error, 'Gagal menyimpan struktur pengurus.'), 'error');
      return false;
    }

    await fetchAll();
    emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
    window.dispatchEvent(new Event('sifp013-roster-updated'));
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

  // ==================== CRUD TUGAS KULIAH (public.tugas_kuliah) ====================
  const handleTambahTugas = async (e) => {
    e.preventDefault();
    if (savingRef.current || !isSupabaseConfigured) return;

    const cleanMatkul = sanitizeSingle(tgMatkul, MAX_MATKUL_LEN);
    const cleanJudul = sanitizeSingle(tgJudul, MAX_JUDUL_LEN);
    if (!cleanMatkul || !cleanJudul || !tgDeadline) {
      showAlert?.('Mata kuliah, judul, dan deadline wajib diisi.', 'error');
      return;
    }

    const deadlineObj = new Date(tgDeadline);
    if (Number.isNaN(deadlineObj.getTime())) {
      showAlert?.('Format deadline tidak valid.', 'error');
      return;
    }

    let mulaiIso = null;
    if (tgMulai) {
      const startObj = new Date(tgMulai);
      if (Number.isNaN(startObj.getTime())) {
        showAlert?.('Format tanggal mulai tidak valid.', 'error');
        return;
      }
      mulaiIso = startObj.toISOString();
    }

    const rawLink = tgLink.trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink) : null;
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali http:// atau https://.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyTugasAccess(isAdmin, userRoles);
      if (!allowed) {
        showAlert?.('Akses ditolak. Khusus Admin atau Sekretaris.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('tugas_kuliah')
        .insert([
          {
            semester: Number(selectedSmt) || aktifSmt,
            matkul: cleanMatkul,
            judul: cleanJudul,
            deskripsi: sanitizeMulti(tgDeskripsi, MAX_DESK_LEN) || null,
            deadline: deadlineObj.toISOString(),
            link_kumpul: safeUrl,
            kategori: KATEGORI_TUGAS_OPTIONS.includes(tgKategori) ? tgKategori : 'Mentari',
            label: sanitizeSingle(tgLabel, 40) || 'Digital/Online',
            tanggal_mulai: mulaiIso,
            jenis_kumpul: tgJenisKumpul || 'mentari',
          },
        ])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setTgJudul('');
        setTgLink('');
        setTgDeskripsi('');
        setTgMulai('');
      }
      await fetchAll();
      emitPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED);
      emitPortalEvent(AKADEMIK_EVENT_NAME, { domain: 'tugas' });
      window.dispatchEvent(new Event('sifp013-akademik-updated'));
      showAlert?.('Tugas diterbitkan.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menerbitkan tugas.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleSimpanEditTugas = async (id) => {
    if (savingEditRef.current || !editTgDraft || !isSupabaseConfigured) return;

    const cleanMatkul = sanitizeSingle(editTgDraft.matkul, MAX_MATKUL_LEN);
    const cleanJudul = sanitizeSingle(editTgDraft.judul, MAX_JUDUL_LEN);
    if (!cleanMatkul || !cleanJudul || !editTgDraft.deadline) {
      showAlert?.('Mata kuliah, judul, dan deadline wajib diisi.', 'error');
      return;
    }

    const deadlineObj = new Date(editTgDraft.deadline);
    if (Number.isNaN(deadlineObj.getTime())) {
      showAlert?.('Format deadline tidak valid.', 'error');
      return;
    }

    const rawLink = String(editTgDraft.link_kumpul || '').trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink) : null;
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali http:// atau https://.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const allowed = await verifyTugasAccess(isAdmin, userRoles);
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('tugas_kuliah')
        .update({
          semester: Number(editTgDraft.semester) || selectedSmt,
          matkul: cleanMatkul,
          judul: cleanJudul,
          deskripsi: sanitizeMulti(editTgDraft.deskripsi, MAX_DESK_LEN) || null,
          deadline: deadlineObj.toISOString(),
          link_kumpul: safeUrl,
          kategori: KATEGORI_TUGAS_OPTIONS.includes(editTgDraft.kategori)
            ? editTgDraft.kategori
            : 'Mentari',
          label: sanitizeSingle(editTgDraft.label, 40) || 'Digital/Online',
          jenis_kumpul: editTgDraft.jenis_kumpul || 'mentari',
        })
        .eq('id', id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setEditingTgId(null);
        setEditTgDraft(null);
      }
      await fetchAll();
      emitPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED);
      emitPortalEvent(AKADEMIK_EVENT_NAME, { domain: 'tugas' });
      window.dispatchEvent(new Event('sifp013-akademik-updated'));
      showAlert?.('Tugas diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal memperbarui tugas.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusTugas = (item) => {
    showConfirm?.(
      `Hapus tugas "${item.judul}" (${item.matkul})?`,
      async () => {
        try {
          const allowed = await verifyTugasAccess(isAdmin, userRoles);
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }
          const { data: deletedRows, error } = await supabase
            .from('tugas_kuliah')
            .delete()
            .eq('id', item.id)
            .select('id');
          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }
          await fetchAll();
          emitPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED);
          emitPortalEvent(AKADEMIK_EVENT_NAME, { domain: 'tugas' });
          window.dispatchEvent(new Event('sifp013-akademik-updated'));
          showAlert?.('Tugas dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus tugas.'), 'error');
        }
      },
      {
        title: 'Hapus Tugas?',
        variant: 'danger',
        targetLabel: `${item.matkul} — ${item.judul}`,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const semesterMatkulOptions = useMemo(
    () =>
      matkulList
        .filter((m) => Number(m.semester || aktifSmt) === Number(selectedSmt))
        .sort((a, b) => String(a.nama || '').localeCompare(String(b.nama || ''), 'id')),
    [matkulList, selectedSmt, aktifSmt]
  );

  const filteredTugasList = useMemo(() => {
    const q = deferredTgSearch.trim().toLowerCase();
    return tugasList
      .filter((t) => Number(t.semester || aktifSmt) === Number(selectedSmt))
      .filter((t) => {
        if (!q) return true;
        return (
          String(t.matkul || '').toLowerCase().includes(q) ||
          String(t.judul || '').toLowerCase().includes(q) ||
          String(t.kategori || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const tA = new Date(a.deadline || 0).getTime() || Number.POSITIVE_INFINITY;
        const tB = new Date(b.deadline || 0).getTime() || Number.POSITIVE_INFINITY;
        return tA - tB;
      });
  }, [tugasList, selectedSmt, aktifSmt, deferredTgSearch]);

  const inputCls =
    'w-full px-3.5 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200';
  const editInputCls =
    'w-full px-3 py-1.5 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-lg text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200';

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-subtle)]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="btn-ghost px-3.5 py-2 text-xs group"
          >
            <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
            <span>Menu Admin</span>
          </button>

          {availableTabs.length > 1 && (
            <div className="segmented-control" role="tablist">
              {availableTabs.map((tab) => {
                const IconComp = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors duration-200 cursor-pointer ${
                      active
                        ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <IconComp className="w-3.5 h-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {activeTab === 'tugas' && (
          <div className="segmented-control w-fit" role="group" aria-label="Pilih semester">
            {daftarSemester.map((smt) => (
              <button
                key={smt}
                type="button"
                aria-pressed={Number(selectedSmt) === Number(smt)}
                onClick={() => setPickedSmt(smt)}
                className={`px-2.5 py-1 rounded-lg text-xs font-extrabold transition-colors duration-200 cursor-pointer ${
                  Number(selectedSmt) === Number(smt)
                    ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                SMT {smt}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ==================== TAB 1: FITUR, PENGUMUMAN & ARSIP RANDOMIZER ==================== */}
      {activeTab === 'fitur' && isAdmin && (
        <div className="space-y-6">
          {/* Sakelar Modul Portal */}
          <section className="surface-subcard p-5 rounded-2xl space-y-3.5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <Sliders className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[var(--text-primary)]">
                  Kontrol Fitur Portal
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Atur modul aktif secara real-time.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {DEFAULT_MODULE_FLAGS.map((mod) => {
                const aktif = fiturMap[mod.key] !== false;
                const isBusy = busyModuleKey === mod.key;
                return (
                  <div
                    key={mod.key}
                    className={`surface-card p-4 rounded-xl transition-all duration-200 flex items-start justify-between gap-3 ${
                      aktif ? '' : 'opacity-70'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <Layers className="w-3.5 h-3.5 text-[var(--accent-cyan)] shrink-0" />
                        <h4 className="font-extrabold text-xs sm:text-sm text-[var(--text-primary)]">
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
                      disabled={isBusy}
                      onClick={() => handleToggleModule(mod)}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1.5 shrink-0 transition-all duration-200 active:scale-95 cursor-pointer disabled:opacity-60 ${
                        aktif ? 'badge-success hover:opacity-90' : 'btn-ghost'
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

          {/* Arsip Acak Kelompok (Real-Time Sync) */}
          <section className="surface-subcard p-5 rounded-2xl space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                  <History className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                      Arsip Acak Kelompok ({randomizerHistoryList.length})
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
                  <p className="text-xs text-[var(--text-muted)]">
                    Edit atau hapus arsip langsung tersiarkan ke semua pengguna.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {typeof ctxSetActiveTab === 'function' && (
                  <button
                    type="button"
                    onClick={() => ctxSetActiveTab('randomizer')}
                    className="btn-primary px-3 py-1.5 text-xs font-extrabold"
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                    <span>Buka Randomizer</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={refreshingRand}
                  onClick={handleRefreshRandomizer}
                  aria-label="Muat ulang arsip acak kelompok"
                  title="Muat ulang arsip"
                  className="w-8 h-8 rounded-full bg-transparent hover:bg-[var(--bg-muted)] border border-transparent hover:border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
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
                  className="w-full pl-8 pr-8 py-1.5 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/25 focus:border-[var(--accent-royal)] transition-colors duration-200"
                />
                {randomizerSearch && (
                  <button
                    type="button"
                    onClick={() => setRandomizerSearch('')}
                    aria-label="Hapus pencarian arsip kelompok"
                    className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors duration-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {filteredRandomizerList.length === 0 ? (
              <div className="surface-card p-6 border-dashed border-[var(--border-strong)] rounded-xl text-center text-xs font-semibold text-[var(--text-muted)]">
                {randomizerHistoryList.length === 0
                  ? 'Belum ada arsip tersimpan.'
                  : 'Arsip tidak ditemukan.'}
              </div>
            ) : (
              <div className="surface-card divide-y divide-[var(--border-subtle)] rounded-xl overflow-hidden">
                {filteredRandomizerList.map((item) => {
                  const isEditing = editingRandId === item.id;
                  const isBusy = busyRandId === item.id;

                  return (
                    <div
                      key={item.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-[var(--bg-subtle)] transition-colors duration-200"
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
                              className="flex-1 px-2.5 py-1 bg-[var(--bg-surface)] border border-[var(--accent-royal)] rounded-lg text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/25"
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleSimpanEditRandomizer(item)}
                              aria-label="Simpan judul arsip"
                              className="btn-success w-7 h-7 p-0"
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
                              className="btn-ghost w-7 h-7 p-0"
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
                            disabled={isBusy}
                            onClick={() => {
                              setEditingRandId(item.id);
                              setEditRandTitle(item.judul || '');
                            }}
                            className="badge-warning hover:opacity-90 active:scale-95 text-xs font-bold px-2.5 py-1.5 rounded-xl transition-all duration-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleHapusRandomizer(item)}
                          className="badge-danger hover:opacity-90 active:scale-95 text-xs font-bold px-2.5 py-1.5 rounded-xl transition-all duration-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                          <span>Hapus</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Form Pengumuman Kelas */}
          <form
            onSubmit={handleTambahPengumuman}
            className="surface-subcard p-5 rounded-2xl space-y-3.5"
          >
            <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
              Terbitkan Pengumuman {kodeKelas}
            </h3>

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

              <div className="sm:col-span-3">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Tautan Lampiran (Opsional)
                </label>
                <input
                  type="url"
                  value={linkTautan}
                  onChange={(e) => setLinkTautan(e.target.value)}
                  placeholder="https://drive.google.com/..."
                  className={inputCls}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="btn-success px-5 py-2.5 text-xs font-extrabold"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{saving ? 'Menerbitkan...' : 'Terbitkan'}</span>
            </button>
          </form>

          {/* Arsip Pengumuman */}
          <section>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <Megaphone className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tabular-nums">
                  Arsip Pengumuman ({pengumumanList.length})
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  Pengumuman aktif teratas tampil di banner Beranda.
                </p>
              </div>
            </div>

            {loading ? (
              <div className="space-y-3" aria-hidden="true">
                {[1, 2].map((n) => (
                  <div key={n} className="h-24 rounded-2xl skeleton-shimmer" />
                ))}
              </div>
            ) : pengumumanList.length === 0 ? (
              <div className="surface-subcard p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
                Belum ada pengumuman.
              </div>
            ) : (
              <div className="space-y-3">
                {pengumumanList.map((item, idx) => {
                  const isEditing = editingAnnId === item.id && editAnnDraft;
                  const prioMeta =
                    PRIORITAS_OPTIONS.find((p) => p.id === (item.prioritas || 'Info')) ||
                    PRIORITAS_OPTIONS[2];
                  const safeUrl = sanitizeHttpUrl(item.link_tautan);

                  return (
                    <div
                      key={item.id}
                      style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                      className={`animate-card-enter surface-card p-4 rounded-2xl transition-all duration-200 ${
                        item.aktif ? 'hover:border-[var(--accent-royal-border)]' : 'opacity-65'
                      }`}
                    >
                      {!isEditing ? (
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1.5 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${prioMeta.badgeCls}`}
                              >
                                {item.prioritas || 'Info'}
                              </span>
                              <span
                                className={`text-[10.5px] font-bold px-2.5 py-0.5 rounded-full ${
                                  item.aktif
                                    ? 'badge-success'
                                    : 'bg-[var(--bg-subtle)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                                }`}
                              >
                                {item.aktif ? 'Tayang' : 'Disembunyikan'}
                              </span>
                              {item.created_at && (
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  •{' '}
                                  {new Date(item.created_at).toLocaleDateString('id-ID', {
                                    day: 'numeric',
                                    month: 'short',
                                    year: 'numeric',
                                  })}
                                </span>
                              )}
                            </div>

                            <h4 className="font-extrabold text-[var(--text-primary)] text-sm">
                              {item.judul}
                            </h4>
                            <p className="text-xs text-[var(--text-secondary)] whitespace-pre-line">
                              {item.isi}
                            </p>

                            {safeUrl && (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="text-xs text-[var(--accent-royal)] hover:underline font-bold inline-flex items-center gap-1 pt-0.5"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Buka Lampiran</span>
                              </a>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 self-start shrink-0">
                            <button
                              type="button"
                              disabled={busyPengumumanId === item.id}
                              onClick={() => handleTogglePengumumanAktif(item)}
                              className="btn-ghost text-xs px-2.5 py-1.5"
                            >
                              {busyPengumumanId === item.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Bell className="w-3.5 h-3.5" />
                              )}
                              <span>{item.aktif ? 'Sembunyikan' : 'Tayangkan'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                const lines = [
                                  `*[PENGUMUMAN ${kodeKelas} — ${(item.prioritas || 'INFO').toUpperCase()}]*`,
                                  `*${item.judul}*`,
                                  '',
                                  item.isi,
                                  safeUrl ? `\nTautan: ${safeUrl}` : null,
                                ].filter(Boolean);
                                handleCopyText(item.id, lines.join('\n'), 'Pengumuman disalin.');
                              }}
                              className={`${
                                copiedId === item.id ? 'btn-success' : 'btn-ghost'
                              } text-xs px-2.5 py-1.5`}
                            >
                              {copiedId === item.id ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                              )}
                              <span>{copiedId === item.id ? 'Tersalin' : 'Salin'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setEditingAnnId(item.id);
                                setEditAnnDraft({
                                  judul: item.judul || '',
                                  prioritas: item.prioritas || 'Info',
                                  isi: item.isi || '',
                                  link_tautan: item.link_tautan || '',
                                });
                              }}
                              className="badge-warning hover:opacity-90 active:scale-95 text-xs font-bold px-3 py-1.5 rounded-xl transition-all duration-200 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleHapusPengumuman(item)}
                              className="badge-danger hover:opacity-90 active:scale-95 text-xs font-bold px-3 py-1.5 rounded-xl transition-all duration-200 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Hapus</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="surface-subcard space-y-3 p-3.5 rounded-xl">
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
                            <div className="sm:col-span-3">
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Link Lampiran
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
                              disabled={savingEdit}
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
      {activeTab === 'pengurus' && isAdmin && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahPengurus}
            className="surface-subcard p-5 rounded-2xl space-y-3.5"
          >
            <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
              Tambah Pengurus Kelas {kodeKelas}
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
              disabled={saving}
              className="btn-success px-5 py-2.5 text-xs font-extrabold"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Tambah Pengurus'}</span>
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
                  copiedId === 'pengurus-all' ? 'btn-success' : 'btn-primary'
                } px-3.5 py-1.5 text-xs`}
              >
                {copiedId === 'pengurus-all' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === 'pengurus-all' ? 'Tersalin' : 'Salin Daftar'}</span>
              </button>
            )}
          </div>

          {pengurusList.length === 0 ? (
            <div className="surface-subcard p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              Belum ada data pengurus.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {pengurusList.map((item, idx) => {
                const isEditing = editingPgId === item.id && editPgDraft;
                return (
                  <div
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                    className="animate-card-enter surface-card p-4 rounded-2xl hover:border-[var(--accent-royal-border)] transition-colors duration-200"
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
                            aria-label="Edit pengurus"
                            className="badge-warning hover:opacity-90 active:scale-95 w-8 h-8 rounded-xl flex items-center justify-center transition-all duration-200 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleHapusPengurus(item)}
                            aria-label="Hapus pengurus"
                            className="badge-danger hover:opacity-90 active:scale-95 w-8 h-8 rounded-xl flex items-center justify-center transition-all duration-200 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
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
                            disabled={savingEdit}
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

      {/* ==================== TAB 3: TUGAS & DEADLINE ==================== */}
      {activeTab === 'tugas' && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahTugas}
            className="surface-subcard p-5 rounded-2xl space-y-3.5"
          >
            <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
              Tambah Tugas Kuliah (SMT {selectedSmt})
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Mata Kuliah *
                </label>
                <input
                  type="text"
                  list="admin-fitur-matkul-list"
                  maxLength={MAX_MATKUL_LEN}
                  value={tgMatkul}
                  onChange={(e) => setTgMatkul(e.target.value)}
                  placeholder="Pilih atau ketik mata kuliah"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Kategori
                </label>
                <select
                  value={tgKategori}
                  onChange={(e) => setTgKategori(e.target.value)}
                  className={`${inputCls} font-bold`}
                >
                  {KATEGORI_TUGAS_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Bentuk
                </label>
                <select
                  value={tgLabel}
                  onChange={(e) => setTgLabel(e.target.value)}
                  className={`${inputCls} font-bold`}
                >
                  {LABEL_TUGAS_OPTIONS.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Judul Tugas *
                </label>
                <input
                  type="text"
                  maxLength={MAX_JUDUL_LEN}
                  value={tgJudul}
                  onChange={(e) => setTgJudul(e.target.value)}
                  placeholder="Pertemuan 6 — Studi Kasus"
                  className={inputCls}
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-1 mb-1">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)]">
                    Deadline *
                  </label>
                  <div className="flex items-center gap-1">
                    {[
                      { label: '+1h', days: 1 },
                      { label: '+3h', days: 3 },
                      { label: '+7h', days: 7 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setTgDeadline(getDeadlineOffset(preset.days))}
                        className="badge-royal hover:opacity-90 text-[10px] font-extrabold px-1.5 py-0.5 rounded-md cursor-pointer transition-colors duration-200"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="datetime-local"
                  value={tgDeadline}
                  onChange={(e) => setTgDeadline(e.target.value)}
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Pengumpulan
                </label>
                <select
                  value={tgJenisKumpul}
                  onChange={(e) => setTgJenisKumpul(e.target.value)}
                  className={`${inputCls} font-bold`}
                >
                  {JENIS_KUMPUL_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Mulai (Opsional)
                </label>
                <input
                  type="datetime-local"
                  value={tgMulai}
                  onChange={(e) => setTgMulai(e.target.value)}
                  className={inputCls}
                />
              </div>

              <div className="sm:col-span-3">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Link Kumpul (Opsional)
                </label>
                <input
                  type="url"
                  value={tgLink}
                  onChange={(e) => setTgLink(e.target.value)}
                  placeholder="https://mentari.unpam.ac.id/..."
                  className={inputCls}
                />
              </div>

              <div className="sm:col-span-2 lg:col-span-4">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Catatan (Opsional)
                </label>
                <input
                  type="text"
                  maxLength={MAX_DESK_LEN}
                  value={tgDeskripsi}
                  onChange={(e) => setTgDeskripsi(e.target.value)}
                  placeholder="Format file, ketentuan kelompok, dll."
                  className={inputCls}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="btn-success px-5 py-2.5 text-xs font-extrabold"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Publikasikan Tugas'}</span>
            </button>
          </form>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
              Daftar Tugas SMT {selectedSmt} ({filteredTugasList.length})
            </h3>
            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                maxLength={80}
                value={tgSearch}
                aria-label="Cari tugas kuliah"
                onChange={(e) => setTgSearch(e.target.value)}
                placeholder="Cari tugas / matkul..."
                className="w-full pl-8 pr-8 py-2 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
              />
              {tgSearch && (
                <button
                  type="button"
                  onClick={() => setTgSearch('')}
                  aria-label="Hapus pencarian"
                  className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors duration-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="space-y-2.5" aria-hidden="true">
              {[1, 2].map((n) => (
                <div key={n} className="h-24 rounded-2xl skeleton-shimmer" />
              ))}
            </div>
          ) : filteredTugasList.length === 0 ? (
            <div className="surface-subcard p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              Belum ada tugas pada Semester {selectedSmt}.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredTugasList.map((item, idx) => {
                const isEditing = editingTgId === item.id && editTgDraft;
                const meta = getDeadlineMeta(item, nowMs);
                const dObj = new Date(item.deadline);
                const safeUrl = sanitizeHttpUrl(item.link_kumpul);

                return (
                  <div
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                    className={`animate-card-enter surface-card p-4 rounded-2xl transition-colors duration-200 ${
                      meta.key === 'urgent'
                        ? 'border-amber-500/45 bg-amber-500/[0.06] dark:bg-amber-500/[0.10]'
                        : 'hover:border-[var(--accent-royal-border)]'
                    }`}
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="badge-indigo text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                              {item.kategori || 'Mentari'}
                            </span>
                            <span
                              className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${meta.badgeCls}`}
                            >
                              {meta.label}
                            </span>
                          </div>
                          <p className="text-[11px] font-extrabold uppercase tracking-wide text-[var(--accent-cyan)]">
                            {item.matkul}
                          </p>
                          <h4 className="font-extrabold text-sm text-[var(--text-primary)]">
                            {item.judul}
                          </h4>
                          {item.deskripsi && (
                            <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                              {item.deskripsi}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
                            {!Number.isNaN(dObj.getTime()) && (
                              <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)] tabular-nums">
                                <CalendarClock className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                                <span>
                                  {dObj.toLocaleDateString('id-ID', {
                                    weekday: 'short',
                                    day: 'numeric',
                                    month: 'short',
                                  })}{' '}
                                  •{' '}
                                  {dObj.toLocaleTimeString('id-ID', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}{' '}
                                  WIB
                                </span>
                              </span>
                            )}
                            {safeUrl && (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="text-[var(--accent-royal)] hover:underline font-bold inline-flex items-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Link Kumpul</span>
                              </a>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 self-start sm:self-center shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTgId(item.id);
                              setEditTgDraft({
                                semester: item.semester || selectedSmt,
                                matkul: item.matkul || '',
                                judul: item.judul || '',
                                kategori: item.kategori || 'Mentari',
                                label: item.label || 'Digital/Online',
                                jenis_kumpul: item.jenis_kumpul || 'mentari',
                                deadline: toLocalInputString(item.deadline),
                                link_kumpul: item.link_kumpul || '',
                                deskripsi: item.deskripsi || '',
                              });
                            }}
                            className="badge-warning hover:opacity-90 active:scale-95 text-xs font-bold px-3 py-1.5 rounded-xl transition-all duration-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleHapusTugas(item)}
                            className="badge-danger hover:opacity-90 active:scale-95 text-xs font-bold px-3 py-1.5 rounded-xl transition-all duration-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Hapus</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="surface-subcard space-y-3 p-3.5 rounded-xl">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Mata Kuliah
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_MATKUL_LEN}
                              value={editTgDraft.matkul}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, matkul: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Kategori
                            </label>
                            <select
                              value={editTgDraft.kategori}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, kategori: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            >
                              {KATEGORI_TUGAS_OPTIONS.map((k) => (
                                <option key={k} value={k}>
                                  {k}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Deadline
                            </label>
                            <input
                              type="datetime-local"
                              value={editTgDraft.deadline}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, deadline: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Judul
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_JUDUL_LEN}
                              value={editTgDraft.judul}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, judul: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Link Kumpul
                            </label>
                            <input
                              type="url"
                              value={editTgDraft.link_kumpul}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, link_kumpul: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                          <div className="sm:col-span-2 lg:col-span-4">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Catatan
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_DESK_LEN}
                              value={editTgDraft.deskripsi}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, deskripsi: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSimpanEditTugas(item.id)}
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
                              setEditingTgId(null);
                              setEditTgDraft(null);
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

      <datalist id="admin-fitur-matkul-list">
        {semesterMatkulOptions.map((m) => (
          <option key={m.id} value={m.nama} />
        ))}
      </datalist>
    </div>
  );
}