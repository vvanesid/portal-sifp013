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
  PORTAL_IDENTITY,
  copyToClipboard,
  createDebouncedFn,
  emitPortalEvent,
  getWibDateInfo,
  mapSupabaseError,
  onPortalEvent,
  readStorageJson,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  triggerHaptic,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeStorageJson,
} from '../../utils/portalUtils';
import {
  ArrowLeft,
  Ban,
  BookOpen,
  CalendarClock,
  CalendarRange,
  Check,
  CheckSquare,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  FolderKanban,
  Loader2,
  MapPin,
  MoreVertical,
  Plus,
  Search,
  Trash2,
  User,
  WifiOff,
  X,
} from 'lucide-react';

const AKADEMIK_CACHE_KEY = 'sifp013_admin_akademik_cache_v3';
const LEGACY_AKADEMIK_CACHE_KEY = 'sifp013_admin_akademik_cache_v2';
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const HOLD_CONFIRM_MS = 800;
const DEFAULT_SEMESTER_LIST = Array.from(
  { length: PORTAL_IDENTITY.activeSemester },
  (_, idx) => idx + 1
);

const MATKUL_COLUMNS = 'id, nama, dosen, semester, modul';
const JADWAL_COLUMNS =
  'id, semester, hari, jam, matkul, dosen, ruang, status_kelas, catatan_kelas';
const TUGAS_COLUMNS =
  'id, semester, matkul, judul, deskripsi, deadline, link_kumpul, created_at, kategori, label, tanggal_mulai, jenis_kumpul';

const HARI_OPTIONS = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const WEEKDAY_EN_TO_ID = {
  Sun: 'Minggu',
  Mon: 'Senin',
  Tue: 'Selasa',
  Wed: 'Rabu',
  Thu: 'Kamis',
  Fri: 'Jumat',
  Sat: 'Sabtu',
};
const STATUS_KELAS_OPTIONS = ['Offline', 'Online', 'Diliburkan'];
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

const URUTAN_HARI = {
  Senin: 1,
  Selasa: 2,
  Rabu: 3,
  Kamis: 4,
  Jumat: 5,
  Sabtu: 6,
};

const MAX_MATKUL_LEN = 120;
const MAX_DOSEN_LEN = 120;
const MAX_JUDUL_LEN = 160;
const MAX_DESK_LEN = 450;
const MAX_JAM_LEN = 40;
const MAX_RUANG_LEN = 50;
const MAX_CATATAN_LEN = 260;

function sanitizeSingle(val, maxLen = 140) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: false });
}

function sanitizeMulti(val, maxLen = 450) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: true });
}

function getWibWeekdayName(nowMs = Date.now()) {
  try {
    const shortEn = new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      timeZone: 'Asia/Jakarta',
    }).format(new Date(nowMs));
    return WEEKDAY_EN_TO_ID[shortEn] || 'Senin';
  } catch {
    const fallbackDays = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    return fallbackDays[new Date(nowMs).getDay()] || 'Senin';
  }
}

function toWibInputString(dateInput) {
  if (!dateInput) return '';
  const dateObj = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dateObj.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(dateObj);
    const get = (t) => parts.find((p) => p.type === t)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
  } catch {
    const pad = (n) => String(n).padStart(2, '0');
    return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(
      dateObj.getDate()
    )}T${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`;
  }
}

function fromWibInputToIso(inputVal) {
  const clean = String(inputVal || '').trim();
  if (!clean) return '';
  const parsed = new Date(`${clean}:00+07:00`);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function getDeadlineOffset(days) {
  const targetWibDate = getWibDateInfo(Date.now() + days * 24 * 60 * 60 * 1000).isoDate;
  return `${targetWibDate}T23:59`;
}

function formatWibDeadline(dateInput, { weekday = 'short', includeYear = true } = {}) {
  if (!dateInput) return '';
  const dObj = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dObj.getTime())) return '';
  try {
    const datePart = new Intl.DateTimeFormat('id-ID', {
      ...(weekday ? { weekday } : {}),
      day: 'numeric',
      month: 'short',
      ...(includeYear ? { year: 'numeric' } : {}),
      timeZone: 'Asia/Jakarta',
    }).format(dObj);
    const timePart = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Jakarta',
    }).format(dObj);
    return `${datePart} • ${timePart} WIB`;
  } catch {
    return `${dObj.toLocaleDateString('id-ID', {
      ...(weekday ? { weekday } : {}),
      day: 'numeric',
      month: 'short',
      ...(includeYear ? { year: 'numeric' } : {}),
    })} • ${dObj.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    })} WIB`;
  }
}

function normalizeModulArray(rawModul) {
  if (!Array.isArray(rawModul)) return [];
  const items = [];
  for (let i = 0; i < rawModul.length; i += 1) {
    const entry = rawModul[i];
    if (typeof entry === 'string') {
      const safeUrl = sanitizeHttpUrl(entry, { httpsOnly: true });
      if (safeUrl) items.push({ judul: `Modul ${i + 1}`, link: safeUrl });
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const judul = sanitizeSingle(entry.judul || entry.nama || entry.title || '', 80);
      const link =
        sanitizeHttpUrl(entry.link || entry.url || entry.href || '', { httpsOnly: true }) || '';
      if (judul || link) {
        items.push({ judul: judul || `Modul ${i + 1}`, link });
      }
    }
  }
  return items.slice(0, 20);
}

function getDeadlineMeta(item, nowMs = Date.now()) {
  const deadlineMs = new Date(item?.deadline || 0).getTime();
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    return { key: 'active', label: 'Aktif', badgeCls: 'badge-royal' };
  }
  const diffMs = deadlineMs - nowMs;
  if (diffMs < 0) {
    return { key: 'overdue', label: 'Lewat', badgeCls: 'badge-danger' };
  }
  if (diffMs <= 24 * 60 * 60 * 1000) {
    return { key: 'urgent', label: '< 24 Jam', badgeCls: 'badge-warning' };
  }
  return { key: 'active', label: 'Aktif', badgeCls: 'badge-success' };
}

function readAkademikCache() {
  removeStorageKey(LEGACY_AKADEMIK_CACHE_KEY);
  const parsed = readStorageJson(AKADEMIK_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return {
      matkulList: Array.isArray(parsed.matkulList) ? parsed.matkulList : [],
      jadwalList: Array.isArray(parsed.jadwalList) ? parsed.jadwalList : [],
      tugasList: Array.isArray(parsed.tugasList) ? parsed.tugasList : [],
    };
  }
  return null;
}

function writeAkademikCache(payload) {
  writeStorageJson(AKADEMIK_CACHE_KEY, {
    matkulList: Array.isArray(payload.matkulList) ? payload.matkulList : [],
    jadwalList: Array.isArray(payload.jadwalList) ? payload.jadwalList : [],
    tugasList: Array.isArray(payload.tugasList) ? payload.tugasList : [],
  });
}

async function verifyAkademikAccess() {
  if (!isSupabaseConfigured) return false;
  const authCheck = await verifyAuthorizedAdmin(supabase, { allowPengurus: true });
  return Boolean(authCheck.authorized);
}

export default function AdminAkademik({
  initialView = 'matkul',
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
      : DEFAULT_SEMESTER_LIST;
    return list.length > 0 ? list : DEFAULT_SEMESTER_LIST;
  }, [rawDaftarSemester]);
  const aktifSmt =
    Number(portalCtx?.aktifSmt) ||
    daftarSemester[daftarSemester.length - 1] ||
    PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);

  const resolvedInitialTab = ['matkul', 'jadwal', 'tugas'].includes(initialView)
    ? initialView
    : 'matkul';

  const [initialCache] = useState(() => readAkademikCache());
  const [defaultDeadline] = useState(() => getDeadlineOffset(3));

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [activeTab, setActiveTab] = useState(resolvedInitialTab);
  const [pickedSmt, setPickedSmt] = useState(null);
  const selectedSmt =
    pickedSmt !== null && daftarSemester.includes(pickedSmt) ? pickedSmt : aktifSmt;

  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [matkulList, setMatkulList] = useState(() => initialCache?.matkulList || []);
  const [jadwalList, setJadwalList] = useState(() => initialCache?.jadwalList || []);
  const [tugasList, setTugasList] = useState(() => initialCache?.tugasList || []);
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);

  // State Form Matkul
  const [mkNama, setMkNama] = useState('');
  const [mkDosen, setMkDosen] = useState('');
  const [mkModulJudul, setMkModulJudul] = useState('');
  const [mkModulLink, setMkModulLink] = useState('');
  const [editingMkId, setEditingMkId] = useState(null);
  const [editMkDraft, setEditMkDraft] = useState(null);

  // State Form Jadwal
  const [jdHari, setJdHari] = useState('Senin');
  const [jdJam, setJdJam] = useState('07:40 - 09:20');
  const [jdMatkul, setJdMatkul] = useState('');
  const [jdDosen, setJdDosen] = useState('');
  const [jdRuang, setJdRuang] = useState('');
  const [jdStatus, setJdStatus] = useState('Offline');
  const [jdCatatan, setJdCatatan] = useState('');
  const [editingJdId, setEditingJdId] = useState(null);
  const [editJdDraft, setEditJdDraft] = useState(null);

  // State Hold-to-Confirm Bulk Liburkan Hari Ini & Salin Semester Sebelumnya
  const [holdingHolidayBulk, setHoldingHolidayBulk] = useState(false);
  const [bulkHolidaySaving, setBulkHolidaySaving] = useState(false);
  const [copyingPrevSchedules, setCopyingPrevSchedules] = useState(false);

  // State Form Tugas
  const [tgMatkul, setTgMatkul] = useState('');
  const [tgJudul, setTgJudul] = useState('');
  const [tgKategori, setTgKategori] = useState('Mentari');
  const [tgLabel, setTgLabel] = useState('Digital/Online');
  const [tgJenisKumpul, setTgJenisKumpul] = useState('mentari');
  const [tgMulai, setTgMulai] = useState('');
  const [tgDeadline, setTgDeadline] = useState(defaultDeadline);
  const [tgLink, setTgLink] = useState('');
  const [tgDeskripsi, setTgDeskripsi] = useState('');
  const [tugasFilter, setTugasFilter] = useState('all');
  const [editingTgId, setEditingTgId] = useState(null);
  const [editTgDraft, setEditTgDraft] = useState(null);
  const [openTugasMenuId, setOpenTugasMenuId] = useState(null);

  // State Proses & Salin
  const [saving, setSaving] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const savingEditRef = useRef(false);
  const copyTimerRef = useRef(null);
  const holdTimerRef = useRef(null);
  const holdPointerSessionRef = useRef(false);

  const hasUnsavedChanges = Boolean(
    mkNama.trim() ||
      mkDosen.trim() ||
      mkModulJudul.trim() ||
      mkModulLink.trim() ||
      jdMatkul.trim() ||
      jdDosen.trim() ||
      jdRuang.trim() ||
      jdCatatan.trim() ||
      tgMatkul.trim() ||
      tgJudul.trim() ||
      tgLink.trim() ||
      tgDeskripsi.trim() ||
      editingMkId ||
      editingJdId ||
      editingTgId
  );

  const handleSafeBack = useCallback(() => {
    if (hasUnsavedChanges && typeof showConfirm === 'function') {
      showConfirm(
        'Ada perubahan data akademik yang belum disimpan. Keluar dan buang perubahan?',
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
        setSearchQuery('');
        setOpenTugasMenuId(null);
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

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearHoldTimer();
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, [clearHoldTimer]);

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
    if (!openTugasMenuId) return undefined;
    const handleOutside = (e) => {
      if (!e.target.closest?.('[data-tugas-menu-root="true"]')) {
        setOpenTugasMenuId(null);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setOpenTugasMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openTugasMenuId]);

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

  const broadcastSync = useCallback((domain = 'all') => {
    emitPortalEvent(AKADEMIK_EVENT_NAME, { domain });
    if (domain === 'jadwal' || domain === 'all') {
      emitPortalEvent(PORTAL_EVENTS.JADWAL_UPDATED);
    }
    if (domain === 'tugas' || domain === 'all') {
      emitPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED);
    }
  }, []);

  const fetchAllAkademik = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const [mkRes, jdRes, tgRes] = await Promise.all([
        withTransientRetry(() =>
          supabase.from('matkul').select(MATKUL_COLUMNS).order('nama', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase.from('jadwal_kuliah').select(JADWAL_COLUMNS).order('jam', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase
            .from('tugas_kuliah')
            .select(TUGAS_COLUMNS)
            .order('deadline', { ascending: true })
        ),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const nextMk = !mkRes.error && Array.isArray(mkRes.data) ? mkRes.data : null;
      const nextJd = !jdRes.error && Array.isArray(jdRes.data) ? jdRes.data : null;
      const nextTg = !tgRes.error && Array.isArray(tgRes.data) ? tgRes.data : null;

      if (nextMk) setMatkulList(nextMk);
      if (nextJd) setJadwalList(nextJd);
      if (nextTg) setTugasList(nextTg);

      if (nextMk && nextJd && nextTg) {
        writeAkademikCache({
          matkulList: nextMk,
          jadwalList: nextJd,
          tugasList: nextTg,
        });
      }
    } catch {
      // Pertahankan cache lokal saat offline
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchAllAkademik();

    const debouncedFetch = createDebouncedFn(fetchAllAkademik, 300);

    let cancelled = false;
    let channel = null;

    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          channel = supabase
            .channel(`admin-akademik-sync-${uid}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'matkul' }, debouncedFetch)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'jadwal_kuliah' },
              debouncedFetch
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'tugas_kuliah' },
              debouncedFetch
            )
            .subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const unsubAkademik = onPortalEvent(AKADEMIK_EVENT_NAME, debouncedFetch);
    const handleStorage = (e) => {
      if (e.key === AKADEMIK_CACHE_KEY && isMountedRef.current) {
        const synced = readAkademikCache();
        if (synced) {
          setMatkulList(synced.matkulList);
          setJadwalList(synced.jadwalList);
          setTugasList(synced.tugasList);
        }
      }
    };

    window.addEventListener('storage', handleStorage);

    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubAkademik();
      window.removeEventListener('storage', handleStorage);
      if (channel) supabase.removeChannel(channel);
    };
  }, [fetchAllAkademik]);

  const semesterMatkulOptions = useMemo(
    () =>
      matkulList
        .filter((m) => Number(m.semester || aktifSmt) === Number(selectedSmt))
        .sort((a, b) => String(a.nama || '').localeCompare(String(b.nama || ''), 'id')),
    [matkulList, selectedSmt, aktifSmt]
  );

  // ==================== CRUD MATA KULIAH ====================
  const handleTambahMatkul = async (e) => {
    e.preventDefault();
    if (savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan mata kuliah saat koneksi aktif.', 'warning');
      return;
    }

    const cleanNama = sanitizeSingle(mkNama, MAX_MATKUL_LEN);
    const cleanDosen = sanitizeSingle(mkDosen, MAX_DOSEN_LEN) || 'Belum ditentukan';
    if (!cleanNama) {
      showAlert?.('Nama mata kuliah wajib diisi.', 'error');
      return;
    }

    const rawModulUrl = mkModulLink.trim();
    const safeModulUrl = rawModulUrl ? sanitizeHttpUrl(rawModulUrl, { httpsOnly: true }) : '';
    if (rawModulUrl && !safeModulUrl) {
      showAlert?.('Link modul harus diawali https://.', 'error');
      return;
    }

    const initialModul = safeModulUrl
      ? [{ judul: sanitizeSingle(mkModulJudul, 80) || 'Materi / RPS', link: safeModulUrl }]
      : [];

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyAkademikAccess();
      if (!allowed) {
        showAlert?.('Akses ditolak. Khusus Admin atau Sekretaris.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('matkul')
        .insert([
          {
            nama: cleanNama,
            dosen: cleanDosen,
            semester: Number(selectedSmt) || aktifSmt,
            modul: initialModul,
          },
        ])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setMkNama('');
        setMkDosen('');
        setMkModulJudul('');
        setMkModulLink('');
      }
      await fetchAllAkademik();
      broadcastSync('matkul');
      showAlert?.('Mata kuliah ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menyimpan mata kuliah.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleSimpanEditMatkul = async (id) => {
    if (savingEditRef.current || !editMkDraft || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan perubahan saat koneksi aktif.', 'warning');
      return;
    }

    const cleanNama = sanitizeSingle(editMkDraft.nama, MAX_MATKUL_LEN);
    const cleanDosen = sanitizeSingle(editMkDraft.dosen, MAX_DOSEN_LEN) || 'Belum ditentukan';
    if (!cleanNama) {
      showAlert?.('Nama mata kuliah wajib diisi.', 'error');
      return;
    }

    const rawModulUrl = String(editMkDraft.modulLink || '').trim();
    const safeModulUrl = rawModulUrl ? sanitizeHttpUrl(rawModulUrl, { httpsOnly: true }) : '';
    if (rawModulUrl && !safeModulUrl) {
      showAlert?.('Link modul harus diawali https://.', 'error');
      return;
    }

    const existingExtra = Array.isArray(editMkDraft.extraModuls) ? editMkDraft.extraModuls : [];
    const nextModul = safeModulUrl
      ? [
          {
            judul: sanitizeSingle(editMkDraft.modulJudul, 80) || 'Materi / RPS',
            link: safeModulUrl,
          },
          ...existingExtra,
        ]
      : existingExtra;

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const allowed = await verifyAkademikAccess();
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('matkul')
        .update({
          nama: cleanNama,
          dosen: cleanDosen,
          semester: Number(editMkDraft.semester) || selectedSmt,
          modul: nextModul,
        })
        .eq('id', id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setEditingMkId(null);
        setEditMkDraft(null);
      }
      await fetchAllAkademik();
      broadcastSync('matkul');
      showAlert?.('Mata kuliah diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui mata kuliah.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusMatkul = (item) => {
    if (!isOnline) {
      showAlert?.('Offline. Hapus mata kuliah saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus mata kuliah "${item.nama}"?`,
      async () => {
        try {
          const allowed = await verifyAkademikAccess();
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }
          const { data: deletedRows, error } = await supabase
            .from('matkul')
            .delete()
            .eq('id', item.id)
            .select('id');
          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }
          await fetchAllAkademik();
          broadcastSync('matkul');
          showAlert?.('Mata kuliah dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus mata kuliah.'), 'error');
        }
      },
      {
        title: 'Hapus Mata Kuliah?',
        variant: 'danger',
        targetLabel: item.nama,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== CRUD JADWAL KULIAH ====================
  const handleTambahJadwal = async (e) => {
    e.preventDefault();
    if (savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan jadwal saat koneksi aktif.', 'warning');
      return;
    }

    const cleanMatkul = sanitizeSingle(jdMatkul, MAX_MATKUL_LEN);
    const cleanJam = sanitizeSingle(jdJam, MAX_JAM_LEN);
    if (!cleanMatkul || !cleanJam || !HARI_OPTIONS.includes(jdHari)) {
      showAlert?.('Hari, jam, dan mata kuliah wajib diisi.', 'error');
      return;
    }

    const matchedMk = semesterMatkulOptions.find(
      (m) => String(m.nama || '').toLowerCase() === cleanMatkul.toLowerCase()
    );
    const cleanDosen =
      sanitizeSingle(jdDosen, MAX_DOSEN_LEN) || matchedMk?.dosen || 'Belum ditentukan';
    const cleanRuang = sanitizeSingle(jdRuang, MAX_RUANG_LEN) || '-';
    const cleanCatatan = sanitizeSingle(jdCatatan, MAX_CATATAN_LEN);
    const safeStatus = STATUS_KELAS_OPTIONS.includes(jdStatus) ? jdStatus : 'Offline';

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyAkademikAccess();
      if (!allowed) {
        showAlert?.('Akses ditolak. Khusus Admin atau Sekretaris.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('jadwal_kuliah')
        .insert([
          {
            semester: Number(selectedSmt) || aktifSmt,
            hari: jdHari,
            jam: cleanJam,
            matkul: cleanMatkul,
            dosen: cleanDosen,
            ruang: cleanRuang,
            status_kelas: safeStatus,
            catatan_kelas: cleanCatatan,
          },
        ])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setJdMatkul('');
        setJdDosen('');
        setJdRuang('');
        setJdCatatan('');
        setJdStatus('Offline');
      }
      await fetchAllAkademik();
      broadcastSync('jadwal');
      showAlert?.('Jadwal ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menyimpan jadwal.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleQuickStatusJadwal = async (item, nextStatus) => {
    if (!STATUS_KELAS_OPTIONS.includes(nextStatus) || item.status_kelas === nextStatus) return;
    if (!isSupabaseConfigured || !isOnline) {
      if (!isOnline) showAlert?.('Offline. Ubah status saat koneksi aktif.', 'warning');
      return;
    }

    try {
      const allowed = await verifyAkademikAccess();
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('jadwal_kuliah')
        .update({ status_kelas: nextStatus })
        .eq('id', item.id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || new Error('42501');
      }

      await fetchAllAkademik();
      broadcastSync('jadwal');
      showAlert?.(`Status ${item.matkul}: ${nextStatus}.`, 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengubah status kelas.'), 'error');
    }
  };

  const todayWibName = useMemo(() => getWibWeekdayName(nowMs), [nowMs]);

  const todaySchedules = useMemo(
    () =>
      jadwalList.filter(
        (j) => Number(j.semester || aktifSmt) === Number(selectedSmt) && j.hari === todayWibName
      ),
    [jadwalList, aktifSmt, selectedSmt, todayWibName]
  );

  // Salin struktur jadwal dari semester sebelumnya (dengan deteksi duplikat)
  const prevSemesterNum = selectedSmt > 1 ? selectedSmt - 1 : null;
  const copyablePrevSchedules = useMemo(() => {
    if (!prevSemesterNum) return [];
    const currentSigs = new Set(
      jadwalList
        .filter((j) => Number(j.semester || aktifSmt) === Number(selectedSmt))
        .map(
          (j) =>
            `${String(j.hari || '').toLowerCase()}|${String(j.jam || '').toLowerCase()}|${String(
              j.matkul || ''
            ).toLowerCase()}`
        )
    );
    return jadwalList.filter((j) => {
      if (Number(j.semester) !== Number(prevSemesterNum)) return false;
      const sig = `${String(j.hari || '').toLowerCase()}|${String(
        j.jam || ''
      ).toLowerCase()}|${String(j.matkul || '').toLowerCase()}`;
      return !currentSigs.has(sig);
    });
  }, [jadwalList, aktifSmt, selectedSmt, prevSemesterNum]);

  const handleCopyPrevSemesterSchedules = useCallback(() => {
    if (!prevSemesterNum || copyablePrevSchedules.length === 0 || copyingPrevSchedules) return;
    if (!isOnline) {
      showAlert?.('Offline. Salin jadwal saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Salin ${copyablePrevSchedules.length} jadwal dari Semester ${prevSemesterNum} ke Semester ${selectedSmt}? Status kelas akan direset ke Offline.`,
      async () => {
        setCopyingPrevSchedules(true);
        try {
          const allowed = await verifyAkademikAccess();
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }

          const payload = copyablePrevSchedules.map((j) => ({
            semester: Number(selectedSmt),
            hari: HARI_OPTIONS.includes(j.hari) ? j.hari : 'Senin',
            jam: sanitizeSingle(j.jam, MAX_JAM_LEN) || '07:40 - 09:20',
            matkul: sanitizeSingle(j.matkul, MAX_MATKUL_LEN) || 'Mata Kuliah',
            dosen: sanitizeSingle(j.dosen, MAX_DOSEN_LEN) || 'Belum ditentukan',
            ruang: sanitizeSingle(j.ruang, MAX_RUANG_LEN) || '-',
            status_kelas: 'Offline',
            catatan_kelas: '',
          }));

          const { data: insertedRows, error } = await supabase
            .from('jadwal_kuliah')
            .insert(payload)
            .select('id');
          if (error || !insertedRows || insertedRows.length === 0) {
            throw error || new Error('42501');
          }

          await fetchAllAkademik();
          broadcastSync('jadwal');
          showAlert?.(`${insertedRows.length} jadwal disalin ke SMT ${selectedSmt}.`, 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menyalin jadwal.'), 'error');
        } finally {
          if (isMountedRef.current) setCopyingPrevSchedules(false);
        }
      },
      {
        title: `Salin Jadwal SMT ${prevSemesterNum}?`,
        variant: 'default',
        targetLabel: `${copyablePrevSchedules.length} kelas baru ke SMT ${selectedSmt}`,
        confirmText: 'Salin Jadwal',
        requireAck: false,
      }
    );
  }, [
    prevSemesterNum,
    copyablePrevSchedules,
    copyingPrevSchedules,
    isOnline,
    selectedSmt,
    showConfirm,
    fetchAllAkademik,
    broadcastSync,
    showAlert,
  ]);

  const confirmBulkHolidayToday = useCallback(() => {
    if (todaySchedules.length === 0 || bulkHolidaySaving) return;
    if (!isOnline) {
      showAlert?.('Offline. Ubah jadwal saat koneksi aktif.', 'warning');
      return;
    }
    const ids = todaySchedules.map((j) => j.id);
    showConfirm?.(
      `Liburkan seluruh ${todaySchedules.length} jadwal hari ${todayWibName} (SMT ${selectedSmt})?`,
      async () => {
        setBulkHolidaySaving(true);
        try {
          const allowed = await verifyAkademikAccess();
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }
          const { data: updatedRows, error } = await supabase
            .from('jadwal_kuliah')
            .update({ status_kelas: 'Diliburkan' })
            .in('id', ids)
            .select('id');
          if (error || !updatedRows || updatedRows.length === 0) {
            throw error || new Error('42501');
          }
          await fetchAllAkademik();
          broadcastSync('jadwal');
          showAlert?.(`Jadwal ${todayWibName} diliburkan.`, 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal meliburkan jadwal.'), 'error');
        } finally {
          if (isMountedRef.current) setBulkHolidaySaving(false);
        }
      },
      {
        title: 'Liburkan Semua Hari Ini?',
        variant: 'danger',
        targetLabel: `${todayWibName} · ${todaySchedules.length} kelas`,
        confirmText: 'Liburkan Semua',
        requireAck: false,
      }
    );
  }, [
    todaySchedules,
    bulkHolidaySaving,
    isOnline,
    todayWibName,
    selectedSmt,
    showConfirm,
    fetchAllAkademik,
    broadcastSync,
    showAlert,
  ]);

  const handleHoldPointerDown = (e) => {
    if (e.button && e.button !== 0) return;
    if (todaySchedules.length === 0 || bulkHolidaySaving || !isOnline) return;
    clearHoldTimer();
    holdPointerSessionRef.current = true;
    setHoldingHolidayBulk(true);
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      if (!isMountedRef.current) return;
      setHoldingHolidayBulk(false);
      triggerHaptic(10);
      confirmBulkHolidayToday();
    }, HOLD_CONFIRM_MS);
  };

  const handleHoldCancel = () => {
    clearHoldTimer();
    setHoldingHolidayBulk(false);
  };

  const handleHoldClick = (e) => {
    // Abaikan click hasil pointer (baik klik singkat maupun pelepasan pasca-tahan 800ms);
    // tetap izinkan aktivasi keyboard (e.detail === 0) demi aksesibilitas penuh.
    if (holdPointerSessionRef.current || e.detail > 0) {
      holdPointerSessionRef.current = false;
      return;
    }
    confirmBulkHolidayToday();
  };

  const handleSimpanEditJadwal = async (id) => {
    if (savingEditRef.current || !editJdDraft || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan perubahan saat koneksi aktif.', 'warning');
      return;
    }

    const cleanMatkul = sanitizeSingle(editJdDraft.matkul, MAX_MATKUL_LEN);
    const cleanJam = sanitizeSingle(editJdDraft.jam, MAX_JAM_LEN);
    if (!cleanMatkul || !cleanJam || !HARI_OPTIONS.includes(editJdDraft.hari)) {
      showAlert?.('Hari, jam, dan mata kuliah wajib diisi.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const allowed = await verifyAkademikAccess();
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('jadwal_kuliah')
        .update({
          semester: Number(editJdDraft.semester) || selectedSmt,
          hari: editJdDraft.hari,
          jam: cleanJam,
          matkul: cleanMatkul,
          dosen: sanitizeSingle(editJdDraft.dosen, MAX_DOSEN_LEN) || 'Belum ditentukan',
          ruang: sanitizeSingle(editJdDraft.ruang, MAX_RUANG_LEN) || '-',
          status_kelas: STATUS_KELAS_OPTIONS.includes(editJdDraft.status_kelas)
            ? editJdDraft.status_kelas
            : 'Offline',
          catatan_kelas: sanitizeSingle(editJdDraft.catatan_kelas, MAX_CATATAN_LEN),
        })
        .eq('id', id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setEditingJdId(null);
        setEditJdDraft(null);
      }
      await fetchAllAkademik();
      broadcastSync('jadwal');
      showAlert?.('Jadwal diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui jadwal.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusJadwal = (item) => {
    if (!isOnline) {
      showAlert?.('Offline. Hapus jadwal saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus jadwal "${item.matkul}" (${item.hari} • ${item.jam})?`,
      async () => {
        try {
          const allowed = await verifyAkademikAccess();
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }
          const { data: deletedRows, error } = await supabase
            .from('jadwal_kuliah')
            .delete()
            .eq('id', item.id)
            .select('id');
          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }
          await fetchAllAkademik();
          broadcastSync('jadwal');
          showAlert?.('Jadwal dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus jadwal.'), 'error');
        }
      },
      {
        title: 'Hapus Jadwal?',
        variant: 'danger',
        targetLabel: `${item.matkul} (${item.hari})`,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== CRUD TUGAS KULIAH ====================
  const handleTambahTugas = async (e) => {
    e.preventDefault();
    if (savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Publikasikan tugas saat koneksi aktif.', 'warning');
      return;
    }

    const cleanMatkul = sanitizeSingle(tgMatkul, MAX_MATKUL_LEN);
    const cleanJudul = sanitizeSingle(tgJudul, MAX_JUDUL_LEN);
    if (!cleanMatkul || !cleanJudul || !tgDeadline) {
      showAlert?.('Mata kuliah, judul, dan deadline wajib diisi.', 'error');
      return;
    }

    const deadlineIso = fromWibInputToIso(tgDeadline);
    if (!deadlineIso) {
      showAlert?.('Format deadline tidak valid.', 'error');
      return;
    }

    let mulaiIso = null;
    if (tgMulai) {
      const parsedMulai = fromWibInputToIso(tgMulai);
      if (!parsedMulai) {
        showAlert?.('Format tanggal mulai tidak valid.', 'error');
        return;
      }
      mulaiIso = parsedMulai;
    }

    const rawLink = tgLink.trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink, { httpsOnly: true }) : null;
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali https://.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyAkademikAccess();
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
            deadline: deadlineIso,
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
      await fetchAllAkademik();
      broadcastSync('tugas');
      showAlert?.('Tugas dipublikasikan.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menyimpan tugas.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleSimpanEditTugas = async (id) => {
    if (savingEditRef.current || !editTgDraft || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan perubahan saat koneksi aktif.', 'warning');
      return;
    }

    const cleanMatkul = sanitizeSingle(editTgDraft.matkul, MAX_MATKUL_LEN);
    const cleanJudul = sanitizeSingle(editTgDraft.judul, MAX_JUDUL_LEN);
    if (!cleanMatkul || !cleanJudul || !editTgDraft.deadline) {
      showAlert?.('Mata kuliah, judul, dan deadline wajib diisi.', 'error');
      return;
    }

    const deadlineIso = fromWibInputToIso(editTgDraft.deadline);
    if (!deadlineIso) {
      showAlert?.('Format deadline tidak valid.', 'error');
      return;
    }

    let mulaiIso = null;
    if (editTgDraft.tanggal_mulai) {
      const parsedMulai = fromWibInputToIso(editTgDraft.tanggal_mulai);
      if (parsedMulai) mulaiIso = parsedMulai;
    }

    const rawLink = String(editTgDraft.link_kumpul || '').trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink, { httpsOnly: true }) : null;
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali https://.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const allowed = await verifyAkademikAccess();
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
          deadline: deadlineIso,
          link_kumpul: safeUrl,
          kategori: KATEGORI_TUGAS_OPTIONS.includes(editTgDraft.kategori)
            ? editTgDraft.kategori
            : 'Mentari',
          label: sanitizeSingle(editTgDraft.label, 40) || 'Digital/Online',
          tanggal_mulai: mulaiIso,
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
      await fetchAllAkademik();
      broadcastSync('tugas');
      showAlert?.('Tugas diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui tugas.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusTugas = (item) => {
    if (!isOnline) {
      showAlert?.('Offline. Hapus tugas saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus tugas "${item.judul}" (${item.matkul})?`,
      async () => {
        try {
          const allowed = await verifyAkademikAccess();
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
          await fetchAllAkademik();
          broadcastSync('tugas');
          showAlert?.('Tugas dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus tugas.'), 'error');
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

  const triggerCopy = useCallback(
    async (key, text, successMsg) => {
      const ok = await copyToClipboard(text);
      if (!ok) {
        showAlert?.('Gagal menyalin.', 'error');
        return;
      }
      setCopiedKey(key);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setCopiedKey('');
      }, 2000);
      showAlert?.(successMsg, 'sukses');
    },
    [showAlert]
  );

  // ==================== FILTERED LISTS ====================
  const filteredMatkul = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return semesterMatkulOptions.filter((m) => {
      if (!q) return true;
      return (
        String(m.nama || '').toLowerCase().includes(q) ||
        String(m.dosen || '').toLowerCase().includes(q)
      );
    });
  }, [semesterMatkulOptions, deferredSearch]);

  const filteredJadwal = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return jadwalList
      .filter((j) => Number(j.semester || aktifSmt) === Number(selectedSmt))
      .filter((j) => {
        if (!q) return true;
        return (
          String(j.matkul || '').toLowerCase().includes(q) ||
          String(j.dosen || '').toLowerCase().includes(q) ||
          String(j.hari || '').toLowerCase().includes(q) ||
          String(j.ruang || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const dH = (URUTAN_HARI[a.hari] || 99) - (URUTAN_HARI[b.hari] || 99);
        if (dH !== 0) return dH;
        return String(a.jam || '').localeCompare(String(b.jam || ''));
      });
  }, [jadwalList, selectedSmt, aktifSmt, deferredSearch]);

  const { tugasCounts, filteredTugas } = useMemo(() => {
    const smtTasks = tugasList.filter(
      (t) => Number(t.semester || aktifSmt) === Number(selectedSmt)
    );
    let active = 0;
    let urgent = 0;
    let overdue = 0;

    smtTasks.forEach((t) => {
      const m = getDeadlineMeta(t, nowMs);
      if (m.key === 'overdue') overdue += 1;
      else if (m.key === 'urgent') {
        urgent += 1;
        active += 1;
      } else {
        active += 1;
      }
    });

    const q = deferredSearch.trim().toLowerCase();
    const list = smtTasks
      .filter((item) => {
        const meta = getDeadlineMeta(item, nowMs);
        if (tugasFilter === 'active' && meta.key === 'overdue') return false;
        if (tugasFilter === 'urgent' && meta.key !== 'urgent') return false;
        if (tugasFilter === 'overdue' && meta.key !== 'overdue') return false;
        if (!q) return true;
        return (
          String(item.matkul || '').toLowerCase().includes(q) ||
          String(item.judul || '').toLowerCase().includes(q) ||
          String(item.kategori || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const tA = new Date(a.deadline || 0).getTime() || Number.POSITIVE_INFINITY;
        const tB = new Date(b.deadline || 0).getTime() || Number.POSITIVE_INFINITY;
        return tA - tB;
      });

    return {
      tugasCounts: { all: smtTasks.length, active, urgent, overdue },
      filteredTugas: list,
    };
  }, [tugasList, selectedSmt, aktifSmt, tugasFilter, deferredSearch, nowMs]);

  const handleCopySingleTugas = (item) => {
    const safeUrl = sanitizeHttpUrl(item.link_kumpul, { httpsOnly: true });
    const deadlineText = formatWibDeadline(item.deadline, { weekday: 'long' }) || '-';

    const lines = [
      `*[TUGAS ${kodeKelas} — ${item.kategori || 'Mentari'}]*`,
      `Mata Kuliah: *${item.matkul}*`,
      `Tugas: ${item.judul}`,
      `Deadline: *${deadlineText}*`,
      item.deskripsi ? `Catatan: ${item.deskripsi}` : null,
      safeUrl ? `Link: ${safeUrl}` : null,
    ].filter(Boolean);

    triggerCopy(`tg-${item.id}`, lines.join('\n'), 'Info tugas disalin.');
  };

  const handleCopyRekapTugas = () => {
    const activeItems = filteredTugas.filter((t) => getDeadlineMeta(t, nowMs).key !== 'overdue');
    if (activeItems.length === 0) {
      showAlert?.('Belum ada tugas aktif.', 'info');
      return;
    }

    const lines = [
      `*[REKAP TUGAS AKTIF ${kodeKelas} SMT ${selectedSmt} (${activeItems.length})]*`,
      ...activeItems.map((item, idx) => {
        const tgl =
          formatWibDeadline(item.deadline, { weekday: null, includeYear: false }) || '-';
        return `${idx + 1}. *${item.matkul}* — ${item.judul} (${item.kategori || 'Mentari'} • ${tgl})`;
      }),
    ];

    triggerCopy('bulk-tugas', lines.join('\n'), 'Rekap tugas disalin.');
  };

  const inputCls =
    'w-full px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';
  const editInputCls =
    'w-full px-3 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-lg text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';

  const activeListCount =
    activeTab === 'matkul'
      ? filteredMatkul.length
      : activeTab === 'jadwal'
      ? filteredJadwal.length
      : filteredTugas.length;

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-widget)]">
        <div className="flex flex-wrap items-center gap-2">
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
              { id: 'matkul', label: 'Matkul', icon: BookOpen },
              { id: 'jadwal', label: 'Jadwal', icon: CalendarRange },
              { id: 'tugas', label: 'Tugas', icon: CheckSquare },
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

        <div className="flex flex-wrap items-center gap-2">
          <div className="segmented-control" role="group" aria-label="Pilih semester">
            {daftarSemester.map((smt) => (
              <button
                key={smt}
                type="button"
                aria-pressed={Number(selectedSmt) === Number(smt)}
                onClick={() => setPickedSmt(smt)}
                className={`px-2.5 py-1 rounded-lg text-xs font-extrabold transition-colors duration-150 cursor-pointer tabular-nums ${
                  Number(selectedSmt) === Number(smt)
                    ? 'bg-[var(--accent-royal)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                SMT {smt}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-48">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              maxLength={80}
              value={searchQuery}
              aria-label="Cari data akademik"
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari..."
              className="w-full pl-8 pr-8 py-2 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Hapus pencarian"
                className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline. Perubahan data akademik menunggu koneksi aktif.</span>
        </div>
      )}

      <span className="sr-only" aria-live="polite">
        {activeListCount} item {activeTab} ditampilkan
      </span>

      {/* ==================== TAB 1: MATA KULIAH ==================== */}
      {activeTab === 'matkul' && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahMatkul}
            className="surface-sub p-5 rounded-2xl space-y-3.5"
          >
            <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
              Tambah Matkul (SMT {selectedSmt})
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Nama Mata Kuliah *
                </label>
                <input
                  type="text"
                  maxLength={MAX_MATKUL_LEN}
                  value={mkNama}
                  onChange={(e) => setMkNama(e.target.value)}
                  placeholder="Pemrograman Web"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Dosen Pengampu
                </label>
                <input
                  type="text"
                  maxLength={MAX_DOSEN_LEN}
                  value={mkDosen}
                  onChange={(e) => setMkDosen(e.target.value)}
                  placeholder="Nama dosen"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Label Modul
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={mkModulJudul}
                  onChange={(e) => setMkModulJudul(e.target.value)}
                  placeholder="Materi / RPS"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Link Modul / Drive (HTTPS)
                </label>
                <input
                  type="url"
                  value={mkModulLink}
                  onChange={(e) => setMkModulLink(e.target.value)}
                  placeholder="https://drive.google.com/..."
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
              <span>{saving ? 'Menyimpan...' : 'Simpan'}</span>
            </button>
          </form>

          {loading ? (
            <div className="space-y-2.5" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-20 rounded-2xl skeleton-shimmer" />
              ))}
            </div>
          ) : filteredMatkul.length === 0 ? (
            <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              Belum ada matkul.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredMatkul.map((item) => {
                const isEditing = editingMkId === item.id && editMkDraft;
                const moduls = normalizeModulArray(item.modul);

                return (
                  <div
                    key={item.id}
                    className="surface-widget p-4 rounded-2xl hover:border-[var(--accent-royal-border)] transition-colors duration-150"
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="badge-indigo text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
                              SMT {item.semester || selectedSmt}
                            </span>
                            {moduls.length > 0 && (
                              <span className="badge-info text-[10.5px] font-bold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 tabular-nums">
                                <FolderKanban className="w-3 h-3" />
                                <span>{moduls.length} Modul</span>
                              </span>
                            )}
                          </div>
                          <h4 className="font-extrabold text-[var(--text-primary)] text-sm sm:text-base">
                            {item.nama}
                          </h4>
                          <p className="text-xs text-[var(--text-secondary)] inline-flex items-center gap-1.5">
                            <User className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                            <span>{item.dosen || 'Belum ditentukan'}</span>
                          </p>
                          {moduls[0]?.link && (
                            <div>
                              <a
                                href={moduls[0].link}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="text-xs font-bold text-[var(--accent-royal)] hover:underline inline-flex items-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>{moduls[0].judul}</span>
                              </a>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 self-start sm:self-center shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMkId(item.id);
                              setEditMkDraft({
                                nama: item.nama || '',
                                dosen: item.dosen || '',
                                semester: item.semester || selectedSmt,
                                modulJudul: moduls[0]?.judul || '',
                                modulLink: moduls[0]?.link || '',
                                extraModuls: moduls.slice(1),
                              });
                            }}
                            title="Edit mata kuliah"
                            aria-label={`Edit ${item.nama}`}
                            className="badge-warning active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => handleHapusMatkul(item)}
                            title="Hapus mata kuliah"
                            aria-label={`Hapus ${item.nama}`}
                            className="badge-danger active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="surface-sub space-y-3 p-3.5 rounded-xl">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Mata Kuliah
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_MATKUL_LEN}
                              value={editMkDraft.nama}
                              onChange={(e) =>
                                setEditMkDraft((p) => ({ ...p, nama: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Dosen
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_DOSEN_LEN}
                              value={editMkDraft.dosen}
                              onChange={(e) =>
                                setEditMkDraft((p) => ({ ...p, dosen: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Label Modul
                            </label>
                            <input
                              type="text"
                              maxLength={80}
                              value={editMkDraft.modulJudul}
                              onChange={(e) =>
                                setEditMkDraft((p) => ({ ...p, modulJudul: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Link Modul (HTTPS)
                            </label>
                            <input
                              type="url"
                              value={editMkDraft.modulLink}
                              onChange={(e) =>
                                setEditMkDraft((p) => ({ ...p, modulLink: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit || !isOnline}
                            onClick={() => handleSimpanEditMatkul(item.id)}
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
                              setEditingMkId(null);
                              setEditMkDraft(null);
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

      {/* ==================== TAB 2: JADWAL KULIAH ==================== */}
      {activeTab === 'jadwal' && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahJadwal}
            className="surface-sub p-5 rounded-2xl space-y-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
                Tambah Jadwal (SMT {selectedSmt})
              </h3>

              <div className="flex flex-wrap items-center gap-2">
                {copyablePrevSchedules.length > 0 && (
                  <button
                    type="button"
                    disabled={copyingPrevSchedules || !isOnline}
                    onClick={handleCopyPrevSemesterSchedules}
                    className="btn-ghost px-3 py-1.5 text-[11px]"
                  >
                    {copyingPrevSchedules ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-royal)]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                    )}
                    <span>Salin SMT {prevSemesterNum}</span>
                  </button>
                )}

                {todaySchedules.length > 0 && (
                  <button
                    type="button"
                    data-holding={holdingHolidayBulk ? 'true' : 'false'}
                    disabled={bulkHolidaySaving || !isOnline}
                    onPointerDown={handleHoldPointerDown}
                    onPointerUp={handleHoldCancel}
                    onPointerCancel={handleHoldCancel}
                    onPointerLeave={handleHoldCancel}
                    onBlur={handleHoldCancel}
                    onClick={handleHoldClick}
                    className="hold-confirm-btn btn-danger px-3 py-1.5 text-[11px]"
                  >
                    <span aria-hidden="true" className="hold-confirm-fill" />
                    {bulkHolidaySaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin relative z-10" />
                    ) : (
                      <Ban className="w-3.5 h-3.5 relative z-10" />
                    )}
                    <span className="relative z-10">
                      {holdingHolidayBulk ? 'Tahan...' : `Liburkan ${todayWibName}`}
                    </span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Hari *
                </label>
                <select
                  value={jdHari}
                  onChange={(e) => setJdHari(e.target.value)}
                  className={`${inputCls} font-bold`}
                >
                  {HARI_OPTIONS.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Jam *
                </label>
                <input
                  type="text"
                  maxLength={MAX_JAM_LEN}
                  value={jdJam}
                  onChange={(e) => setJdJam(e.target.value)}
                  placeholder="07:40 - 09:20"
                  className={inputCls}
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Mata Kuliah *
                </label>
                <input
                  type="text"
                  list="admin-akademik-matkul-options"
                  maxLength={MAX_MATKUL_LEN}
                  value={jdMatkul}
                  onChange={(e) => {
                    const val = e.target.value;
                    setJdMatkul(val);
                    const matched = semesterMatkulOptions.find(
                      (m) => String(m.nama || '').toLowerCase() === val.trim().toLowerCase()
                    );
                    if (matched?.dosen && !jdDosen.trim()) {
                      setJdDosen(matched.dosen);
                    }
                  }}
                  placeholder="Pilih atau ketik nama matkul"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Dosen
                </label>
                <input
                  type="text"
                  maxLength={MAX_DOSEN_LEN}
                  value={jdDosen}
                  onChange={(e) => setJdDosen(e.target.value)}
                  placeholder="Nama dosen"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Ruang
                </label>
                <input
                  type="text"
                  maxLength={MAX_RUANG_LEN}
                  value={jdRuang}
                  onChange={(e) => setJdRuang(e.target.value)}
                  placeholder="V.402"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Status Kelas
                </label>
                <select
                  value={jdStatus}
                  onChange={(e) => setJdStatus(e.target.value)}
                  className={`${inputCls} font-bold`}
                >
                  {STATUS_KELAS_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Catatan / Link Zoom
                </label>
                <input
                  type="text"
                  maxLength={MAX_CATATAN_LEN}
                  value={jdCatatan}
                  onChange={(e) => setJdCatatan(e.target.value)}
                  placeholder="Info singkat atau https://..."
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
              <span>{saving ? 'Menyimpan...' : 'Simpan'}</span>
            </button>
          </form>

          {loading ? (
            <div className="space-y-2.5" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-20 rounded-2xl skeleton-shimmer" />
              ))}
            </div>
          ) : filteredJadwal.length === 0 ? (
            <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              Belum ada jadwal.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredJadwal.map((item) => {
                const isEditing = editingJdId === item.id && editJdDraft;
                const safeLink = sanitizeHttpUrl(item.catatan_kelas, { httpsOnly: true });

                return (
                  <div
                    key={item.id}
                    className={`surface-widget p-4 rounded-2xl transition-colors duration-150 ${
                      item.status_kelas === 'Diliburkan'
                        ? 'bg-[var(--status-danger-bg)] border-[var(--status-danger-border)] border-l-[3px] border-l-[var(--status-danger-text)]'
                        : 'hover:border-[var(--accent-royal-border)]'
                    }`}
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="badge-indigo text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                              {item.hari}
                            </span>
                            <span className="pill-time text-[11px] font-bold px-2.5 py-0.5 rounded-lg inline-flex items-center gap-1">
                              <Clock className="w-3 h-3 shrink-0" />
                              <span>{item.jam}</span>
                            </span>
                            <select
                              aria-label={`Ubah status kelas ${item.matkul}`}
                              disabled={!isOnline}
                              value={item.status_kelas || 'Offline'}
                              onChange={(e) => handleQuickStatusJadwal(item, e.target.value)}
                              className={`text-[11px] font-extrabold px-2.5 py-0.5 rounded-full cursor-pointer focus:outline-none disabled:opacity-60 ${
                                item.status_kelas === 'Diliburkan'
                                  ? 'badge-danger'
                                  : item.status_kelas === 'Online'
                                  ? 'badge-info'
                                  : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)]'
                              }`}
                            >
                              {STATUS_KELAS_OPTIONS.map((st) => (
                                <option key={st} value={st}>
                                  {st}
                                </option>
                              ))}
                            </select>
                          </div>

                          <h4
                            className={`font-extrabold text-sm sm:text-base ${
                              item.status_kelas === 'Diliburkan'
                                ? 'line-through text-[var(--text-muted)]'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {item.matkul}
                          </h4>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                            <span className="inline-flex items-center gap-1">
                              <User className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                              <span>{item.dosen || 'Belum ditentukan'}</span>
                            </span>
                            <span className="badge-indigo text-[10.5px] font-bold px-2 py-0.5 rounded-md inline-flex items-center gap-1">
                              <MapPin className="w-3 h-3" />
                              <span>Ruang {item.ruang || '-'}</span>
                            </span>
                            {item.catatan_kelas &&
                              (safeLink ? (
                                <a
                                  href={safeLink}
                                  target="_blank"
                                  rel="noopener noreferrer nofollow"
                                  className="text-[var(--accent-royal)] hover:underline font-bold inline-flex items-center gap-1"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>Link Kelas</span>
                                </a>
                              ) : (
                                <span className="text-[var(--text-muted)]">
                                  Info: {item.catatan_kelas}
                                </span>
                              ))}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 self-start sm:self-center shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingJdId(item.id);
                              setEditJdDraft({
                                semester: item.semester || selectedSmt,
                                hari: item.hari || 'Senin',
                                jam: item.jam || '',
                                matkul: item.matkul || '',
                                dosen: item.dosen || '',
                                ruang: item.ruang || '',
                                status_kelas: item.status_kelas || 'Offline',
                                catatan_kelas: item.catatan_kelas || '',
                              });
                            }}
                            title="Edit jadwal"
                            aria-label={`Edit jadwal ${item.matkul}`}
                            className="badge-warning active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => handleHapusJadwal(item)}
                            title="Hapus jadwal"
                            aria-label={`Hapus jadwal ${item.matkul}`}
                            className="badge-danger active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="surface-sub space-y-3 p-3.5 rounded-xl">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Hari
                            </label>
                            <select
                              value={editJdDraft.hari}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, hari: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            >
                              {HARI_OPTIONS.map((h) => (
                                <option key={h} value={h}>
                                  {h}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Jam
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_JAM_LEN}
                              value={editJdDraft.jam}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, jam: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Mata Kuliah
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_MATKUL_LEN}
                              value={editJdDraft.matkul}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, matkul: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Dosen
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_DOSEN_LEN}
                              value={editJdDraft.dosen}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, dosen: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Ruang
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_RUANG_LEN}
                              value={editJdDraft.ruang}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, ruang: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Status
                            </label>
                            <select
                              value={editJdDraft.status_kelas}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, status_kelas: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            >
                              {STATUS_KELAS_OPTIONS.map((st) => (
                                <option key={st} value={st}>
                                  {st}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Catatan / Link
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_CATATAN_LEN}
                              value={editJdDraft.catatan_kelas}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, catatan_kelas: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit || !isOnline}
                            onClick={() => handleSimpanEditJadwal(item.id)}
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
                              setEditingJdId(null);
                              setEditJdDraft(null);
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

      {/* ==================== TAB 3: TUGAS KULIAH ==================== */}
      {activeTab === 'tugas' && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahTugas}
            className="surface-sub p-5 rounded-2xl space-y-3.5"
          >
            <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
              Tambah Tugas (SMT {selectedSmt} · WIB)
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Mata Kuliah *
                </label>
                <input
                  type="text"
                  list="admin-akademik-matkul-options"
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
                  {KATEGORI_TUGAS_OPTIONS.map((kat) => (
                    <option key={kat} value={kat}>
                      {kat}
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
                  {LABEL_TUGAS_OPTIONS.map((lbl) => (
                    <option key={lbl} value={lbl}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Judul Tugas / Pertemuan *
                </label>
                <input
                  type="text"
                  maxLength={MAX_JUDUL_LEN}
                  value={tgJudul}
                  onChange={(e) => setTgJudul(e.target.value)}
                  placeholder="Pertemuan 5 — Studi Kasus ERD"
                  className={inputCls}
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-1 mb-1">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)]">
                    Deadline (WIB) *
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
                        className="badge-royal text-[10px] font-extrabold px-1.5 py-0.5 rounded-md cursor-pointer transition-colors duration-150"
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
                  Mulai (WIB)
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
                  Link Kumpul (HTTPS)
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
                  Catatan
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
              disabled={saving || !isOnline}
              className="btn-success tactile-btn px-5 py-2.5 text-xs font-extrabold"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Publikasikan'}</span>
            </button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="segmented-control" role="group" aria-label="Filter status tugas">
              {[
                { id: 'all', label: 'Semua', count: tugasCounts.all },
                { id: 'active', label: 'Aktif', count: tugasCounts.active },
                { id: 'urgent', label: '< 24j', count: tugasCounts.urgent },
                { id: 'overdue', label: 'Lewat', count: tugasCounts.overdue },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={tugasFilter === tab.id}
                  onClick={() => setTugasFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer tabular-nums ${
                    tugasFilter === tab.id
                      ? 'bg-[var(--accent-royal)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.count > 0 && <span className="text-[10px]">({tab.count})</span>}
                </button>
              ))}
            </div>

            {tugasCounts.active > 0 && (
              <button
                type="button"
                onClick={handleCopyRekapTugas}
                className={`${
                  copiedKey === 'bulk-tugas' ? 'btn-success' : 'btn-primary tactile-btn'
                } px-3.5 py-1.5 text-xs`}
              >
                {copiedKey === 'bulk-tugas' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'bulk-tugas' ? 'Tersalin' : 'Salin WA'}</span>
              </button>
            )}
          </div>

          {loading ? (
            <div className="space-y-2.5" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-24 rounded-2xl skeleton-shimmer" />
              ))}
            </div>
          ) : filteredTugas.length === 0 ? (
            <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              Belum ada tugas.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredTugas.map((item) => {
                const isEditing = editingTgId === item.id && editTgDraft;
                const meta = getDeadlineMeta(item, nowMs);
                const deadlineDisplay = formatWibDeadline(item.deadline);
                const safeUrl = sanitizeHttpUrl(item.link_kumpul, { httpsOnly: true });
                const isMenuOpen = openTugasMenuId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`surface-widget p-4 rounded-2xl transition-colors duration-150 ${
                      meta.key === 'urgent'
                        ? 'bg-[var(--status-warning-bg)] border-[var(--status-warning-border)] border-l-[3px] border-l-[var(--status-warning-text)]'
                        : 'hover:border-[var(--accent-royal-border)]'
                    }`}
                  >
                    {!isEditing ? (
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1.5 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="badge-indigo text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                              {item.kategori || 'Mentari'}
                            </span>
                            <span className="text-[11px] font-bold bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)] px-2.5 py-0.5 rounded-full">
                              {item.label || 'Digital/Online'}
                            </span>
                            <span
                              className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${meta.badgeCls}`}
                            >
                              {meta.label}
                            </span>
                          </div>

                          <div>
                            <p className="text-[11px] font-extrabold uppercase tracking-wide text-[var(--accent-cyan)]">
                              {item.matkul}
                            </p>
                            <h4 className="font-extrabold text-sm sm:text-base text-[var(--text-primary)]">
                              {item.judul}
                            </h4>
                          </div>

                          {item.deskripsi && (
                            <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                              {item.deskripsi}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
                            {deadlineDisplay && (
                              <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)] tabular-nums">
                                <CalendarClock className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                                <span>{deadlineDisplay}</span>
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

                        <div data-tugas-menu-root="true" className="relative shrink-0">
                          <button
                            type="button"
                            aria-expanded={isMenuOpen}
                            aria-haspopup="menu"
                            aria-label={`Opsi tugas ${item.judul}`}
                            title="Opsi"
                            onClick={() =>
                              setOpenTugasMenuId((prev) => (prev === item.id ? null : item.id))
                            }
                            className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>

                          {isMenuOpen && (
                            <div
                              role="menu"
                              className="surface-overlay absolute right-0 mt-1.5 w-40 rounded-2xl p-1.5 z-[40] menu-origin-tr"
                            >
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenTugasMenuId(null);
                                  handleCopySingleTugas(item);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                              >
                                {copiedKey === `tg-${item.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-[var(--status-success-text)]" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                                )}
                                <span>
                                  {copiedKey === `tg-${item.id}` ? 'Tersalin' : 'Salin Info'}
                                </span>
                              </button>

                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenTugasMenuId(null);
                                  setEditingTgId(item.id);
                                  setEditTgDraft({
                                    semester: item.semester || selectedSmt,
                                    matkul: item.matkul || '',
                                    judul: item.judul || '',
                                    kategori: item.kategori || 'Mentari',
                                    label: item.label || 'Digital/Online',
                                    jenis_kumpul: item.jenis_kumpul || 'mentari',
                                    tanggal_mulai: toWibInputString(item.tanggal_mulai),
                                    deadline: toWibInputString(item.deadline),
                                    link_kumpul: item.link_kumpul || '',
                                    deskripsi: item.deskripsi || '',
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
                                  setOpenTugasMenuId(null);
                                  handleHapusTugas(item);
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
                              {KATEGORI_TUGAS_OPTIONS.map((kat) => (
                                <option key={kat} value={kat}>
                                  {kat}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Bentuk
                            </label>
                            <select
                              value={editTgDraft.label}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, label: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            >
                              {LABEL_TUGAS_OPTIONS.map((lbl) => (
                                <option key={lbl} value={lbl}>
                                  {lbl}
                                </option>
                              ))}
                            </select>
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
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Deadline (WIB)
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
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Link Kumpul (HTTPS)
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
                            disabled={savingEdit || !isOnline}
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

      <datalist id="admin-akademik-matkul-options">
        {semesterMatkulOptions.map((m) => (
          <option key={m.id} value={m.nama} />
        ))}
      </datalist>
    </div>
  );
}