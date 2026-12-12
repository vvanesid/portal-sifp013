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
  PORTAL_EVENTS,
  copyToClipboard,
  createDebouncedFn,
  emitPortalEvent,
  normalizeEmail,
  readStorageJson,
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
  Layers,
  Loader2,
  Megaphone,
  Plus,
  Power,
  Search,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';

const FITUR_CACHE_KEY = 'sifp013_admin_fitur_kelas_cache_v3';
const LEGACY_FITUR_CACHE_KEY = 'sifp013_admin_fitur_kelas_cache_v2';
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';

const TUGAS_COLUMNS =
  'id, semester, matkul, judul, deskripsi, deadline, link_kumpul, created_at, kategori, label, tanggal_mulai, jenis_kumpul';

const PRIORITAS_OPTIONS = [
  { id: 'Penting', badgeCls: 'bg-rose-50 text-rose-700 border-rose-200' },
  { id: 'Akademik', badgeCls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/40' },
  { id: 'Info', badgeCls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]' },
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

function getDeadlineMeta(item, nowMs = Date.now()) {
  const deadlineMs = new Date(item?.deadline || 0).getTime();
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    return {
      key: 'active',
      label: 'Aktif',
      badgeCls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]',
    };
  }
  const diffMs = deadlineMs - nowMs;
  if (diffMs < 0) {
    return {
      key: 'overdue',
      label: 'Lewat',
      badgeCls: 'bg-rose-50 text-rose-700 border-rose-200',
    };
  }
  if (diffMs <= 24 * 60 * 60 * 1000) {
    return {
      key: 'urgent',
      label: '< 24 Jam',
      badgeCls: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  return {
    key: 'active',
    label: 'Aktif',
    badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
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

  // Form Pengumuman
  const [judul, setJudul] = useState('');
  const [prioritas, setPrioritas] = useState('Penting');
  const [isi, setIsi] = useState('');
  const [linkTautan, setLinkTautan] = useState('');
  const [editingAnnId, setEditingAnnId] = useState(null);
  const [editAnnDraft, setEditAnnDraft] = useState(null);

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
  const copyTimerRef = useRef(null);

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
      const [pengaturanRes, tugasRes, matkulRes, mhsRes] = await Promise.all([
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
  }, []);

  useEffect(() => {
    fetchAll();

    const debouncedFetch = createDebouncedFn(fetchAll, 300);

    const channel = isSupabaseConfigured
      ? supabase
          .channel(`admin-fitur-sync-${Date.now()}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'pengaturan' },
            debouncedFetch
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'tugas_kuliah' },
            debouncedFetch
          )
          .subscribe()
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
      debouncedFetch.cancel();
      window.removeEventListener('storage', handleStorage);
      if (channel) supabase.removeChannel(channel);
    };
  }, [fetchAll]);

  // ==================== SAKELAR MODUL PORTAL ====================
  const handleToggleModule = async (mod) => {
    if (!isAdmin || busyModuleKey === mod.key || !isSupabaseConfigured) return;
    const nextActive = !fiturMap[mod.key];
    const nextMap = { ...fiturMap, [mod.key]: nextActive };

    setBusyModuleKey(mod.key);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase
        .from('pengaturan')
        .upsert({ id: 'fitur_kelas', data: nextMap }, { onConflict: 'id' });

      if (error) throw error;

      if (isMountedRef.current) setFiturMap(nextMap);
      await fetchAll();
      emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED);
      showAlert?.(`${mod.label}: ${nextActive ? 'Aktif' : 'Nonaktif'}.`, 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal mengubah status fitur.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyModuleKey(null);
    }
  };

  // ==================== CRUD PENGUMUMAN (pengaturan.pengumuman_kelas) ====================
  const savePengumumanItems = async (nextItems, successMsg) => {
    const authCheck = await verifyAuthorizedAdmin(supabase);
    if (!authCheck.authorized) {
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
    if (!authCheck.authorized) {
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
    'w-full px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-sm text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-all';

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#D3E1F0]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="text-xs text-[#0B1324] font-bold flex items-center gap-1.5 bg-[#E8F0F8] hover:bg-[#0A1326] hover:text-[#7DD3FC] border border-[#B8CCE0] px-3.5 py-2 rounded-xl w-fit transition-all duration-200 active:scale-[0.98] group cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
            <span>Menu Admin</span>
          </button>

          {availableTabs.length > 1 && (
            <div className="inline-flex p-1 rounded-xl bg-[#E8F0F8] border border-[#D3E1F0]">
              {availableTabs.map((tab) => {
                const IconComp = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveTab(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition cursor-pointer ${
                      active
                        ? 'bg-[#0A1326] text-[#7DD3FC] shadow-2xs'
                        : 'text-[#334155] hover:text-[#0B1324]'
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
          <div className="inline-flex items-center gap-1 bg-[#F3F7FC] border border-[#D3E1F0] p-1 rounded-xl w-fit">
            {daftarSemester.map((smt) => (
              <button
                key={smt}
                type="button"
                aria-pressed={Number(selectedSmt) === Number(smt)}
                onClick={() => setPickedSmt(smt)}
                className={`px-2.5 py-1 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                  Number(selectedSmt) === Number(smt)
                    ? 'bg-[#0A1326] text-[#7DD3FC]'
                    : 'text-[#334155] hover:text-[#0B1324]'
                }`}
              >
                SMT {smt}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ==================== TAB 1: FITUR & PENGUMUMAN ==================== */}
      {activeTab === 'fitur' && isAdmin && (
        <div className="space-y-6">
          {/* Sakelar Modul Portal */}
          <section className="bg-[#F3F7FC] p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 shrink-0">
                <Sliders className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[#0B1324]">Kontrol Fitur Portal</h3>
                <p className="text-xs text-[#64748B]">Atur modul aktif secara real-time.</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {DEFAULT_MODULE_FLAGS.map((mod) => {
                const aktif = fiturMap[mod.key] !== false;
                const isBusy = busyModuleKey === mod.key;
                return (
                  <div
                    key={mod.key}
                    className={`p-4 rounded-xl border transition-colors flex items-start justify-between gap-3 ${
                      aktif
                        ? 'bg-white border-[#D3E1F0]'
                        : 'bg-[#E8F0F8]/60 border-[#B8CCE0] opacity-80'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <Layers className="w-3.5 h-3.5 text-[#0369A1] shrink-0" />
                        <h4 className="font-extrabold text-xs sm:text-sm text-[#0B1324]">
                          {mod.label}
                        </h4>
                      </div>
                      <p className="text-xs text-[#64748B] leading-relaxed">{mod.description}</p>
                    </div>

                    <button
                      type="button"
                      aria-pressed={aktif}
                      disabled={isBusy}
                      onClick={() => handleToggleModule(mod)}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold border inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer disabled:opacity-60 ${
                        aktif
                          ? 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45 hover:bg-[#111E38]'
                          : 'bg-white text-[#64748B] border-[#B8CCE0] hover:text-[#0B1324]'
                      }`}
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
                      ) : (
                        <Power
                          className={`w-3.5 h-3.5 ${aktif ? 'text-emerald-400' : 'text-[#64748B]'}`}
                        />
                      )}
                      <span>{aktif ? 'Aktif' : 'Nonaktif'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Form Pengumuman Kelas */}
          <form
            onSubmit={handleTambahPengumuman}
            className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5"
          >
            <h3 className="font-extrabold text-[#0B1324] text-sm">
              Terbitkan Pengumuman {kodeKelas}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">Prioritas</label>
                <select
                  value={prioritas}
                  onChange={(e) => setPrioritas(e.target.value)}
                  className={`${inputCls} font-bold text-[#0369A1]`}
                >
                  {PRIORITAS_OPTIONS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3">
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
              className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 font-bold px-5 py-2.5 rounded-xl text-xs inline-flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-60 cursor-pointer shadow-2xs"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
              ) : (
                <Plus className="w-4 h-4 text-[#38BDF8]" />
              )}
              <span>{saving ? 'Menerbitkan...' : 'Terbitkan'}</span>
            </button>
          </form>

          {/* Arsip Pengumuman */}
          <section>
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2.5 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 shrink-0">
                <Megaphone className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-extrabold text-[#0B1324] tabular-nums">
                  Arsip Pengumuman ({pengumumanList.length})
                </h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Pengumuman aktif teratas tampil di banner Beranda.
                </p>
              </div>
            </div>

            {loading ? (
              <div className="space-y-3 animate-pulse" aria-hidden="true">
                {[1, 2].map((n) => (
                  <div key={n} className="h-24 rounded-2xl bg-[#E8F0F8]/70" />
                ))}
              </div>
            ) : pengumumanList.length === 0 ? (
              <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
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
                      className={`animate-card-enter card-elevated p-4 rounded-2xl border transition-colors ${
                        item.aktif
                          ? 'border-[#D3E1F0] hover:border-[#38BDF8]/60'
                          : 'border-[#D3E1F0] opacity-65'
                      }`}
                    >
                      {!isEditing ? (
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1.5 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full border ${prioMeta.badgeCls}`}
                              >
                                {item.prioritas || 'Info'}
                              </span>
                              <span
                                className={`text-[10.5px] font-bold px-2.5 py-0.5 rounded-full border ${
                                  item.aktif
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : 'bg-[#E8F0F8] text-[#64748B] border-[#D3E1F0]'
                                }`}
                              >
                                {item.aktif ? 'Tayang' : 'Disembunyikan'}
                              </span>
                              {item.created_at && (
                                <span className="text-[11px] text-[#64748B]">
                                  •{' '}
                                  {new Date(item.created_at).toLocaleDateString('id-ID', {
                                    day: 'numeric',
                                    month: 'short',
                                    year: 'numeric',
                                  })}
                                </span>
                              )}
                            </div>

                            <h4 className="font-extrabold text-[#0B1324] text-sm">{item.judul}</h4>
                            <p className="text-xs text-[#334155] whitespace-pre-line">{item.isi}</p>

                            {safeUrl && (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="text-xs text-[#0369A1] hover:underline font-bold inline-flex items-center gap-1 pt-0.5"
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
                              className="text-xs bg-[#F3F7FC] text-[#0B1324] border border-[#B8CCE0] font-bold px-2.5 py-1.5 rounded-xl hover:bg-[#0A1326] hover:text-[#7DD3FC] transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                            >
                              <Bell className="w-3.5 h-3.5" />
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
                              className={`text-xs border font-bold px-2.5 py-1.5 rounded-xl transition-colors inline-flex items-center gap-1 cursor-pointer ${
                                copiedId === item.id
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-[#F3F7FC] text-[#334155] border-[#D3E1F0] hover:bg-[#0A1326] hover:text-[#7DD3FC]'
                              }`}
                            >
                              {copiedId === item.id ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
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
                              className="text-xs bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold px-3 py-1.5 rounded-xl hover:bg-[#0EA5E9] hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleHapusPengumuman(item)}
                              className="text-xs bg-rose-50 text-rose-700 border border-rose-200 font-bold px-3 py-1.5 rounded-xl hover:bg-rose-600 hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Hapus</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-3 bg-[#E8F0F8]/75 p-3.5 rounded-xl border border-[#D3E1F0]">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div className="sm:col-span-2">
                              <label className="block text-[10px] font-bold text-[#334155] mb-1">
                                Judul
                              </label>
                              <input
                                type="text"
                                maxLength={MAX_JUDUL_LEN}
                                value={editAnnDraft.judul}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, judul: e.target.value }))
                                }
                                className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-[#334155] mb-1">
                                Prioritas
                              </label>
                              <select
                                value={editAnnDraft.prioritas}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, prioritas: e.target.value }))
                                }
                                className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0369A1]"
                              >
                                {PRIORITAS_OPTIONS.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.id}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="sm:col-span-3">
                              <label className="block text-[10px] font-bold text-[#334155] mb-1">
                                Isi
                              </label>
                              <textarea
                                rows={3}
                                maxLength={MAX_ISI_LEN}
                                value={editAnnDraft.isi}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, isi: e.target.value }))
                                }
                                className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                              />
                            </div>
                            <div className="sm:col-span-3">
                              <label className="block text-[10px] font-bold text-[#334155] mb-1">
                                Link Lampiran
                              </label>
                              <input
                                type="url"
                                value={editAnnDraft.link_tautan}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, link_tautan: e.target.value }))
                                }
                                className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                              />
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={savingEdit}
                              onClick={() => handleSimpanEditPengumuman(item.id)}
                              className="bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                            >
                              {savingEdit ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
                              ) : (
                                <Check className="w-3.5 h-3.5 text-[#38BDF8]" />
                              )}
                              <span>{savingEdit ? 'Menyimpan...' : 'Simpan'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAnnId(null);
                                setEditAnnDraft(null);
                              }}
                              className="bg-white border border-[#B8CCE0] text-[#334155] text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 hover:bg-[#F3F7FC] cursor-pointer"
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
            className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5"
          >
            <h3 className="font-extrabold text-[#0B1324] text-sm">
              Tambah Pengurus Kelas {kodeKelas}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
              className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 font-bold px-5 py-2.5 rounded-xl text-xs inline-flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-60 cursor-pointer shadow-2xs"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
              ) : (
                <Plus className="w-4 h-4 text-[#38BDF8]" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Tambah Pengurus'}</span>
            </button>
          </form>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40">
                <Award className="w-4 h-4" />
              </div>
              <h3 className="text-base font-extrabold text-[#0B1324] tabular-nums">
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
                className="px-3 py-1.5 rounded-xl bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
              >
                {copiedId === 'pengurus-all' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === 'pengurus-all' ? 'Tersalin' : 'Salin Daftar'}</span>
              </button>
            )}
          </div>

          {pengurusList.length === 0 ? (
            <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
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
                    className="animate-card-enter card-elevated p-4 rounded-2xl border border-[#D3E1F0] hover:border-[#38BDF8]/60 transition-colors"
                  >
                    {!isEditing ? (
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-[#0369A1] bg-[#F0F9FF] border border-[#BAE6FD] px-2 py-0.5 rounded-md inline-block">
                            {item.jabatan}
                          </span>
                          <p className="font-extrabold text-sm text-[#0B1324] mt-1.5 truncate">
                            {item.nama}
                          </p>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPgId(item.id);
                              setEditPgDraft({ jabatan: item.jabatan, nama: item.nama });
                            }}
                            aria-label="Edit pengurus"
                            className="p-2 rounded-xl bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] hover:bg-[#0EA5E9] hover:text-white transition cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleHapusPengurus(item)}
                            aria-label="Hapus pengurus"
                            className="p-2 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-600 hover:text-white transition cursor-pointer"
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
                          className="w-full px-3 py-1.5 bg-[#F3F7FC] border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0369A1]"
                        />
                        <input
                          type="text"
                          list="admin-fitur-mhs-list"
                          maxLength={MAX_NAMA_LEN}
                          value={editPgDraft.nama}
                          onChange={(e) =>
                            setEditPgDraft((p) => ({ ...p, nama: e.target.value }))
                          }
                          className="w-full px-3 py-1.5 bg-[#F3F7FC] border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSimpanEditPengurus(item.id)}
                            className="px-3 py-1.5 rounded-lg bg-[#0A1326] text-[#7DD3FC] text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Simpan</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPgId(null);
                              setEditPgDraft(null);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#E8F0F8] text-[#334155] text-xs font-bold cursor-pointer"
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
            className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5"
          >
            <h3 className="font-extrabold text-[#0B1324] text-sm">
              Tambah Tugas Kuliah (SMT {selectedSmt})
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">Kategori</label>
                <select
                  value={tgKategori}
                  onChange={(e) => setTgKategori(e.target.value)}
                  className={`${inputCls} font-bold text-[#0369A1]`}
                >
                  {KATEGORI_TUGAS_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#334155] mb-1">Bentuk</label>
                <select
                  value={tgLabel}
                  onChange={(e) => setTgLabel(e.target.value)}
                  className={`${inputCls} font-bold text-[#0B1324]`}
                >
                  {LABEL_TUGAS_OPTIONS.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                  <label className="block text-[11px] font-bold text-[#334155]">Deadline *</label>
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
                        className="text-[10px] font-extrabold px-1.5 py-0.2 rounded bg-white hover:bg-[#0A1326] text-[#0369A1] hover:text-[#7DD3FC] border border-[#B8CCE0] cursor-pointer transition"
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
                  Pengumpulan
                </label>
                <select
                  value={tgJenisKumpul}
                  onChange={(e) => setTgJenisKumpul(e.target.value)}
                  className={`${inputCls} font-bold text-[#0B1324]`}
                >
                  {JENIS_KUMPUL_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
              className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 font-bold px-5 py-2.5 rounded-xl text-xs inline-flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-60 cursor-pointer shadow-2xs"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
              ) : (
                <Plus className="w-4 h-4 text-[#38BDF8]" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Publikasikan Tugas'}</span>
            </button>
          </form>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h3 className="text-base font-extrabold text-[#0B1324] tabular-nums">
              Daftar Tugas SMT {selectedSmt} ({filteredTugasList.length})
            </h3>
            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                maxLength={80}
                value={tgSearch}
                aria-label="Cari tugas kuliah"
                onChange={(e) => setTgSearch(e.target.value)}
                placeholder="Cari tugas / matkul..."
                className="w-full pl-8 pr-7 py-2 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-xs text-[#0B1324] focus:bg-white focus:outline-none focus:border-[#38BDF8]"
              />
              {tgSearch && (
                <button
                  type="button"
                  onClick={() => setTgSearch('')}
                  aria-label="Hapus pencarian"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0B1324] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="space-y-2.5 animate-pulse" aria-hidden="true">
              {[1, 2].map((n) => (
                <div key={n} className="h-24 rounded-2xl bg-[#E8F0F8]/70" />
              ))}
            </div>
          ) : filteredTugasList.length === 0 ? (
            <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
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
                    className="animate-card-enter card-elevated p-4 rounded-2xl border border-[#D3E1F0] hover:border-[#38BDF8]/60 transition-colors"
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-extrabold bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40 px-2.5 py-0.5 rounded-full">
                              {item.kategori || 'Mentari'}
                            </span>
                            <span
                              className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full border ${meta.badgeCls}`}
                            >
                              {meta.label}
                            </span>
                          </div>
                          <p className="text-[11px] font-extrabold uppercase tracking-wide text-[#0369A1]">
                            {item.matkul}
                          </p>
                          <h4 className="font-extrabold text-sm text-[#0B1324]">{item.judul}</h4>
                          {item.deskripsi && (
                            <p className="text-xs text-[#334155] line-clamp-2">{item.deskripsi}</p>
                          )}
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#64748B]">
                            {!Number.isNaN(dObj.getTime()) && (
                              <span className="inline-flex items-center gap-1 font-semibold text-[#0B1324]">
                                <CalendarClock className="w-3.5 h-3.5 text-[#0EA5E9]" />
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
                                className="text-[#0369A1] hover:underline font-bold inline-flex items-center gap-1"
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
                            className="text-xs bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold px-3 py-1.5 rounded-xl hover:bg-[#0EA5E9] hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleHapusTugas(item)}
                            className="text-xs bg-rose-50 text-rose-700 border border-rose-200 font-bold px-3 py-1.5 rounded-xl hover:bg-rose-600 hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Hapus</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3 bg-[#E8F0F8]/75 p-3.5 rounded-xl border border-[#D3E1F0]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Mata Kuliah
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_MATKUL_LEN}
                              value={editTgDraft.matkul}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, matkul: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Kategori
                            </label>
                            <select
                              value={editTgDraft.kategori}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, kategori: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0369A1]"
                            >
                              {KATEGORI_TUGAS_OPTIONS.map((k) => (
                                <option key={k} value={k}>
                                  {k}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Deadline
                            </label>
                            <input
                              type="datetime-local"
                              value={editTgDraft.deadline}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, deadline: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Judul
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_JUDUL_LEN}
                              value={editTgDraft.judul}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, judul: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Link Kumpul
                            </label>
                            <input
                              type="url"
                              value={editTgDraft.link_kumpul}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, link_kumpul: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                          <div className="sm:col-span-2 lg:col-span-4">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Catatan
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_DESK_LEN}
                              value={editTgDraft.deskripsi}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, deskripsi: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSimpanEditTugas(item.id)}
                            className="bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                          >
                            {savingEdit ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
                            ) : (
                              <Check className="w-3.5 h-3.5 text-[#38BDF8]" />
                            )}
                            <span>{savingEdit ? 'Menyimpan...' : 'Simpan'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTgId(null);
                              setEditTgDraft(null);
                            }}
                            className="bg-white border border-[#B8CCE0] text-[#334155] text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 hover:bg-[#F3F7FC] cursor-pointer"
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