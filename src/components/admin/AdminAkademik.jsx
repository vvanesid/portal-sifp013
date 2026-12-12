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
  Plus,
  Search,
  Trash2,
  User,
  X,
} from 'lucide-react';

const AKADEMIK_CACHE_KEY = 'sifp013_admin_akademik_cache_v3';
const LEGACY_AKADEMIK_CACHE_KEY = 'sifp013_admin_akademik_cache_v2';
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';

const MATKUL_COLUMNS = 'id, nama, dosen, semester, modul';
const JADWAL_COLUMNS =
  'id, semester, hari, jam, matkul, dosen, ruang, status_kelas, catatan_kelas';
const TUGAS_COLUMNS =
  'id, semester, matkul, judul, deskripsi, deadline, link_kumpul, created_at, kategori, label, tanggal_mulai, jenis_kumpul';

const HARI_OPTIONS = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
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

function normalizeModulArray(rawModul) {
  if (!Array.isArray(rawModul)) return [];
  const items = [];
  for (let i = 0; i < rawModul.length; i += 1) {
    const entry = rawModul[i];
    if (typeof entry === 'string') {
      const safeUrl = sanitizeHttpUrl(entry);
      if (safeUrl) items.push({ judul: `Modul ${i + 1}`, link: safeUrl });
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const judul = sanitizeSingle(entry.judul || entry.nama || entry.title || '', 80);
      const link = sanitizeHttpUrl(entry.link || entry.url || entry.href || '') || '';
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

async function verifyAkademikAccess(isAdminProp, userRolesProp) {
  if (!isSupabaseConfigured) return false;
  if (isAdminProp) {
    const adminCheck = await verifyAuthorizedAdmin(supabase);
    if (adminCheck.authorized) return true;
  }

  try {
    const { data, error } = await supabase.auth.getUser();
    const userEmail = normalizeEmail(data?.user?.email || '');
    if (error || !userEmail) return false;

    const adminCheck = await verifyAuthorizedAdmin(supabase);
    if (adminCheck.authorized) return true;

    if (
      Array.isArray(userRolesProp) &&
      userRolesProp.some((r) => String(r?.role || '').toLowerCase() === 'sekretaris')
    ) {
      const { data: roleRow } = await supabase
        .from('user_roles')
        .select('id')
        .ilike('user_email', userEmail)
        .eq('role', 'sekretaris')
        .maybeSingle();
      if (roleRow?.id) return true;
    }

    const { data: fallbackRole } = await supabase
      .from('user_roles')
      .select('id')
      .ilike('user_email', userEmail)
      .eq('role', 'sekretaris')
      .maybeSingle();
    return Boolean(fallbackRole?.id);
  } catch {
    return false;
  }
}

export default function AdminAkademik({
  initialView = 'matkul',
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

  const resolvedInitialTab = ['matkul', 'jadwal', 'tugas'].includes(initialView)
    ? initialView
    : 'matkul';

  const [initialCache] = useState(() => readAkademikCache());
  const [defaultDeadline] = useState(() => getDeadlineOffset(3));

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
  const [tugasFilter, setTugasFilter] = useState('all'); // 'all' | 'active' | 'urgent' | 'overdue'
  const [editingTgId, setEditingTgId] = useState(null);
  const [editTgDraft, setEditTgDraft] = useState(null);

  // State Proses & Salin
  const [saving, setSaving] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');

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

  const broadcastSync = useCallback((domain = 'all') => {
    emitPortalEvent(AKADEMIK_EVENT_NAME, { domain });
    window.dispatchEvent(new Event('sifp013-akademik-updated'));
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
        supabase.from('matkul').select(MATKUL_COLUMNS).order('nama', { ascending: true }),
        supabase.from('jadwal_kuliah').select(JADWAL_COLUMNS).order('jam', { ascending: true }),
        supabase
          .from('tugas_kuliah')
          .select(TUGAS_COLUMNS)
          .order('deadline', { ascending: true }),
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

    const channel = isSupabaseConfigured
      ? supabase
          .channel(`admin-akademik-sync-${Date.now()}`)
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
          .subscribe()
      : null;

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
    window.addEventListener('sifp013-akademik-updated', debouncedFetch);

    return () => {
      debouncedFetch.cancel();
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('sifp013-akademik-updated', debouncedFetch);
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

    const cleanNama = sanitizeSingle(mkNama, MAX_MATKUL_LEN);
    const cleanDosen = sanitizeSingle(mkDosen, MAX_DOSEN_LEN) || 'Belum ditentukan';
    if (!cleanNama) {
      showAlert?.('Nama mata kuliah wajib diisi.', 'error');
      return;
    }

    const rawModulUrl = mkModulLink.trim();
    const safeModulUrl = rawModulUrl ? sanitizeHttpUrl(rawModulUrl) : '';
    if (rawModulUrl && !safeModulUrl) {
      showAlert?.('Link modul harus diawali http:// atau https://.', 'error');
      return;
    }

    const initialModul = safeModulUrl
      ? [{ judul: sanitizeSingle(mkModulJudul, 80) || 'Materi / RPS', link: safeModulUrl }]
      : [];

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
      showAlert?.(formatSafeDbError(err, 'Gagal menyimpan mata kuliah.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleSimpanEditMatkul = async (id) => {
    if (savingEditRef.current || !editMkDraft || !isSupabaseConfigured) return;

    const cleanNama = sanitizeSingle(editMkDraft.nama, MAX_MATKUL_LEN);
    const cleanDosen = sanitizeSingle(editMkDraft.dosen, MAX_DOSEN_LEN) || 'Belum ditentukan';
    if (!cleanNama) {
      showAlert?.('Nama mata kuliah wajib diisi.', 'error');
      return;
    }

    const rawModulUrl = String(editMkDraft.modulLink || '').trim();
    const safeModulUrl = rawModulUrl ? sanitizeHttpUrl(rawModulUrl) : '';
    if (rawModulUrl && !safeModulUrl) {
      showAlert?.('Link modul harus diawali http:// atau https://.', 'error');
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
      const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
      showAlert?.(formatSafeDbError(err, 'Gagal memperbarui mata kuliah.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusMatkul = (item) => {
    showConfirm?.(
      `Hapus mata kuliah "${item.nama}"?`,
      async () => {
        try {
          const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus mata kuliah.'), 'error');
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
      const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
      showAlert?.(formatSafeDbError(err, 'Gagal menyimpan jadwal.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleQuickStatusJadwal = async (item, nextStatus) => {
    if (!STATUS_KELAS_OPTIONS.includes(nextStatus) || item.status_kelas === nextStatus) return;
    if (!isSupabaseConfigured) return;

    try {
      const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
      showAlert?.(formatSafeDbError(err, 'Gagal mengubah status kelas.'), 'error');
    }
  };

  const handleSimpanEditJadwal = async (id) => {
    if (savingEditRef.current || !editJdDraft || !isSupabaseConfigured) return;

    const cleanMatkul = sanitizeSingle(editJdDraft.matkul, MAX_MATKUL_LEN);
    const cleanJam = sanitizeSingle(editJdDraft.jam, MAX_JAM_LEN);
    if (!cleanMatkul || !cleanJam || !HARI_OPTIONS.includes(editJdDraft.hari)) {
      showAlert?.('Hari, jam, dan mata kuliah wajib diisi.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
      showAlert?.(formatSafeDbError(err, 'Gagal memperbarui jadwal.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusJadwal = (item) => {
    showConfirm?.(
      `Hapus jadwal "${item.matkul}" (${item.hari} • ${item.jam})?`,
      async () => {
        try {
          const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus jadwal.'), 'error');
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
      const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
      await fetchAllAkademik();
      broadcastSync('tugas');
      showAlert?.('Tugas dipublikasikan.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menyimpan tugas.'), 'error');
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

    let mulaiIso = null;
    if (editTgDraft.tanggal_mulai) {
      const startObj = new Date(editTgDraft.tanggal_mulai);
      if (!Number.isNaN(startObj.getTime())) mulaiIso = startObj.toISOString();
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
      const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
          const allowed = await verifyAkademikAccess(isAdmin, userRoles);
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
    const dObj = new Date(item.deadline);
    const safeUrl = sanitizeHttpUrl(item.link_kumpul);
    const deadlineText = !Number.isNaN(dObj.getTime())
      ? `${dObj.toLocaleDateString('id-ID', {
          weekday: 'long',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })} • ${dObj.toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
        })} WIB`
      : '-';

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
        const dObj = new Date(item.deadline);
        const tgl = !Number.isNaN(dObj.getTime())
          ? `${dObj.toLocaleDateString('id-ID', {
              day: 'numeric',
              month: 'short',
            })} ${dObj.toLocaleTimeString('id-ID', {
              hour: '2-digit',
              minute: '2-digit',
            })}`
          : '-';
        return `${idx + 1}. *${item.matkul}* — ${item.judul} (${item.kategori || 'Mentari'} • ${tgl})`;
      }),
    ];

    triggerCopy('bulk-tugas', lines.join('\n'), 'Rekap tugas disalin.');
  };

  const inputCls =
    'w-full px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-sm text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-all';

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Bar: Kembali + Switch Sub-Modul + Pilih Semester */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-[#D3E1F0]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="text-xs text-[#0B1324] font-bold flex items-center gap-1.5 bg-[#E8F0F8] hover:bg-[#0A1326] hover:text-[#7DD3FC] border border-[#B8CCE0] px-3.5 py-2 rounded-xl transition-all duration-200 active:scale-[0.98] group cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
            <span>Menu Admin</span>
          </button>

          <div className="inline-flex p-1 rounded-xl bg-[#E8F0F8] border border-[#D3E1F0]">
            {[
              { id: 'matkul', label: 'Mata Kuliah', icon: BookOpen },
              { id: 'jadwal', label: 'Jadwal Kuliah', icon: CalendarRange },
              { id: 'tugas', label: 'Tugas', icon: CheckSquare },
            ].map((tab) => {
              const IconComp = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setActiveTab(tab.id);
                    setSearchQuery('');
                  }}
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
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 bg-[#F3F7FC] border border-[#D3E1F0] p-1 rounded-xl">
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

          <div className="relative w-full sm:w-48">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              maxLength={80}
              value={searchQuery}
              aria-label="Cari data akademik"
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari..."
              className="w-full pl-8 pr-7 py-2 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-xs text-[#0B1324] focus:bg-white focus:outline-none focus:border-[#38BDF8]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Hapus pencarian"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0B1324] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ==================== TAB 1: MATA KULIAH ==================== */}
      {activeTab === 'matkul' && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahMatkul}
            className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5"
          >
            <h3 className="font-extrabold text-[#0B1324] text-sm">
              Tambah Mata Kuliah (SMT {selectedSmt})
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
                  Label Modul (Opsional)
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
                  Link Modul / Drive (Opsional)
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
              disabled={saving}
              className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 font-bold px-5 py-2.5 rounded-xl text-xs inline-flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-60 cursor-pointer shadow-2xs"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
              ) : (
                <Plus className="w-4 h-4 text-[#38BDF8]" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Tambah Matkul'}</span>
            </button>
          </form>

          {loading ? (
            <div className="space-y-2.5 animate-pulse" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-20 rounded-2xl bg-[#E8F0F8]/70" />
              ))}
            </div>
          ) : filteredMatkul.length === 0 ? (
            <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
              Belum ada mata kuliah pada Semester {selectedSmt}.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredMatkul.map((item, idx) => {
                const isEditing = editingMkId === item.id && editMkDraft;
                const moduls = normalizeModulArray(item.modul);

                return (
                  <div
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                    className="animate-card-enter card-elevated p-4 rounded-2xl border border-[#D3E1F0] hover:border-[#38BDF8]/60 transition-colors"
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10.5px] font-extrabold bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40 px-2 py-0.5 rounded-full">
                              SMT {item.semester || selectedSmt}
                            </span>
                            {moduls.length > 0 && (
                              <span className="text-[10.5px] font-bold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2 py-0.5 rounded-full inline-flex items-center gap-1 tabular-nums">
                                <FolderKanban className="w-3 h-3" />
                                <span>{moduls.length} Modul</span>
                              </span>
                            )}
                          </div>
                          <h4 className="font-extrabold text-[#0B1324] text-sm sm:text-base">
                            {item.nama}
                          </h4>
                          <p className="text-xs text-[#334155] inline-flex items-center gap-1.5">
                            <User className="w-3.5 h-3.5 text-[#0EA5E9]" />
                            <span>{item.dosen || 'Belum ditentukan'}</span>
                          </p>
                          {moduls[0]?.link && (
                            <div>
                              <a
                                href={moduls[0].link}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="text-xs font-bold text-[#0369A1] hover:underline inline-flex items-center gap-1"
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
                            className="text-xs bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold px-3 py-1.5 rounded-xl hover:bg-[#0EA5E9] hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleHapusMatkul(item)}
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
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Mata Kuliah
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_MATKUL_LEN}
                              value={editMkDraft.nama}
                              onChange={(e) =>
                                setEditMkDraft((p) => ({ ...p, nama: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Dosen
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_DOSEN_LEN}
                              value={editMkDraft.dosen}
                              onChange={(e) =>
                                setEditMkDraft((p) => ({ ...p, dosen: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Label Modul
                            </label>
                            <input
                              type="text"
                              maxLength={80}
                              value={editMkDraft.modulJudul}
                              onChange={(e) =>
                                setEditMkDraft((p) => ({ ...p, modulJudul: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Link Modul
                            </label>
                            <input
                              type="url"
                              value={editMkDraft.modulLink}
                              onChange={(e) =>
                                setEditMkDraft((p) => ({ ...p, modulLink: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSimpanEditMatkul(item.id)}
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
                              setEditingMkId(null);
                              setEditMkDraft(null);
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

      {/* ==================== TAB 2: JADWAL KULIAH ==================== */}
      {activeTab === 'jadwal' && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahJadwal}
            className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5"
          >
            <h3 className="font-extrabold text-[#0B1324] text-sm">
              Tambah Jadwal Kuliah (SMT {selectedSmt})
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[#334155] mb-1">Hari *</label>
                <select
                  value={jdHari}
                  onChange={(e) => setJdHari(e.target.value)}
                  className={`${inputCls} font-bold text-[#0B1324]`}
                >
                  {HARI_OPTIONS.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#334155] mb-1">Jam *</label>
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">Dosen</label>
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">Ruang</label>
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
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
                  Status Kelas
                </label>
                <select
                  value={jdStatus}
                  onChange={(e) => setJdStatus(e.target.value)}
                  className={`${inputCls} font-bold text-[#0369A1]`}
                >
                  {STATUS_KELAS_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
              disabled={saving}
              className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 font-bold px-5 py-2.5 rounded-xl text-xs inline-flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-60 cursor-pointer shadow-2xs"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
              ) : (
                <Plus className="w-4 h-4 text-[#38BDF8]" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Tambah Jadwal'}</span>
            </button>
          </form>

          {loading ? (
            <div className="space-y-2.5 animate-pulse" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-20 rounded-2xl bg-[#E8F0F8]/70" />
              ))}
            </div>
          ) : filteredJadwal.length === 0 ? (
            <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
              Belum ada jadwal pada Semester {selectedSmt}.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredJadwal.map((item, idx) => {
                const isEditing = editingJdId === item.id && editJdDraft;
                const safeLink = sanitizeHttpUrl(item.catatan_kelas);

                return (
                  <div
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                    className={`animate-card-enter card-elevated p-4 rounded-2xl border transition-colors ${
                      item.status_kelas === 'Diliburkan'
                        ? 'border-rose-200 bg-rose-50/35'
                        : 'border-[#D3E1F0] hover:border-[#38BDF8]/60'
                    }`}
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-extrabold bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40 px-2.5 py-0.5 rounded-full">
                              {item.hari}
                            </span>
                            <span className="text-[11px] font-bold bg-[#F3F7FC] text-[#0B1324] border border-[#D3E1F0] px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 tabular-nums">
                              <Clock className="w-3 h-3 text-[#0EA5E9]" />
                              <span>{item.jam}</span>
                            </span>
                            <select
                              aria-label={`Ubah status kelas ${item.matkul}`}
                              value={item.status_kelas || 'Offline'}
                              onChange={(e) => handleQuickStatusJadwal(item, e.target.value)}
                              className="text-[11px] font-extrabold px-2.5 py-0.5 rounded-full border border-[#BAE6FD] bg-[#F0F9FF] text-[#0369A1] cursor-pointer focus:outline-none"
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
                                ? 'line-through text-[#64748B]'
                                : 'text-[#0B1324]'
                            }`}
                          >
                            {item.matkul}
                          </h4>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#334155]">
                            <span className="inline-flex items-center gap-1">
                              <User className="w-3.5 h-3.5 text-[#64748B]" />
                              <span>{item.dosen || 'Belum ditentukan'}</span>
                            </span>
                            <span className="inline-flex items-center gap-1 font-semibold text-[#0B1324]">
                              <MapPin className="w-3.5 h-3.5 text-[#0EA5E9]" />
                              <span>Ruang {item.ruang || '-'}</span>
                            </span>
                            {item.catatan_kelas &&
                              (safeLink ? (
                                <a
                                  href={safeLink}
                                  target="_blank"
                                  rel="noopener noreferrer nofollow"
                                  className="text-[#0369A1] hover:underline font-bold inline-flex items-center gap-1"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>Link Kelas</span>
                                </a>
                              ) : (
                                <span className="text-[#64748B]">Info: {item.catatan_kelas}</span>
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
                            className="text-xs bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold px-3 py-1.5 rounded-xl hover:bg-[#0EA5E9] hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleHapusJadwal(item)}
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
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Hari
                            </label>
                            <select
                              value={editJdDraft.hari}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, hari: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            >
                              {HARI_OPTIONS.map((h) => (
                                <option key={h} value={h}>
                                  {h}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Jam
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_JAM_LEN}
                              value={editJdDraft.jam}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, jam: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Mata Kuliah
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_MATKUL_LEN}
                              value={editJdDraft.matkul}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, matkul: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Dosen
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_DOSEN_LEN}
                              value={editJdDraft.dosen}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, dosen: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Ruang
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_RUANG_LEN}
                              value={editJdDraft.ruang}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, ruang: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Status
                            </label>
                            <select
                              value={editJdDraft.status_kelas}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, status_kelas: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0369A1]"
                            >
                              {STATUS_KELAS_OPTIONS.map((st) => (
                                <option key={st} value={st}>
                                  {st}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Catatan / Link
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_CATATAN_LEN}
                              value={editJdDraft.catatan_kelas}
                              onChange={(e) =>
                                setEditJdDraft((p) => ({ ...p, catatan_kelas: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSimpanEditJadwal(item.id)}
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
                              setEditingJdId(null);
                              setEditJdDraft(null);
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

      {/* ==================== TAB 3: TUGAS KULIAH ==================== */}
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
                  list="admin-akademik-matkul-options"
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
                  {KATEGORI_TUGAS_OPTIONS.map((kat) => (
                    <option key={kat} value={kat}>
                      {kat}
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
                  {LABEL_TUGAS_OPTIONS.map((lbl) => (
                    <option key={lbl} value={lbl}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
              <span>{saving ? 'Menyimpan...' : 'Publikasikan'}</span>
            </button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl bg-[#F3F7FC] p-1 border border-[#D3E1F0]">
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
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer tabular-nums ${
                    tugasFilter === tab.id
                      ? 'bg-[#0A1326] text-[#7DD3FC]'
                      : 'text-[#334155] hover:text-[#0B1324]'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="text-[10px] opacity-80">({tab.count})</span>
                </button>
              ))}
            </div>

            {tugasCounts.active > 0 && (
              <button
                type="button"
                onClick={handleCopyRekapTugas}
                className={`px-3 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                  copiedKey === 'bulk-tugas'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-[#F3F7FC] text-[#0B1324] border-[#B8CCE0] hover:bg-[#0A1326] hover:text-[#7DD3FC]'
                }`}
              >
                {copiedKey === 'bulk-tugas' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'bulk-tugas' ? 'Tersalin' : 'Salin Rekap'}</span>
              </button>
            )}
          </div>

          {loading ? (
            <div className="space-y-2.5 animate-pulse" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-24 rounded-2xl bg-[#E8F0F8]/70" />
              ))}
            </div>
          ) : filteredTugas.length === 0 ? (
            <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
              Belum ada tugas pada Semester {selectedSmt}.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredTugas.map((item, idx) => {
                const isEditing = editingTgId === item.id && editTgDraft;
                const meta = getDeadlineMeta(item, nowMs);
                const dObj = new Date(item.deadline);
                const safeUrl = sanitizeHttpUrl(item.link_kumpul);

                return (
                  <div
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                    className={`animate-card-enter card-elevated p-4 rounded-2xl border transition-colors ${
                      meta.key === 'urgent'
                        ? 'border-amber-300 bg-amber-50/30'
                        : 'border-[#D3E1F0] hover:border-[#38BDF8]/60'
                    }`}
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1.5 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-extrabold bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40 px-2.5 py-0.5 rounded-full">
                              {item.kategori || 'Mentari'}
                            </span>
                            <span className="text-[11px] font-bold bg-[#F3F7FC] text-[#334155] border border-[#D3E1F0] px-2.5 py-0.5 rounded-full">
                              {item.label || 'Digital/Online'}
                            </span>
                            <span
                              className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full border ${meta.badgeCls}`}
                            >
                              {meta.label}
                            </span>
                          </div>

                          <div>
                            <p className="text-[11px] font-extrabold uppercase tracking-wide text-[#0369A1]">
                              {item.matkul}
                            </p>
                            <h4 className="font-extrabold text-sm sm:text-base text-[#0B1324]">
                              {item.judul}
                            </h4>
                          </div>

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
                                    year: 'numeric',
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

                        <div className="flex flex-wrap items-center gap-1.5 self-start sm:self-center shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopySingleTugas(item)}
                            className={`text-xs border font-bold px-2.5 py-1.5 rounded-xl transition-colors inline-flex items-center gap-1 cursor-pointer ${
                              copiedKey === `tg-${item.id}`
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-[#F3F7FC] text-[#334155] border-[#D3E1F0] hover:bg-[#0A1326] hover:text-[#7DD3FC]'
                            }`}
                          >
                            {copiedKey === `tg-${item.id}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedKey === `tg-${item.id}` ? 'Tersalin' : 'Salin'}</span>
                          </button>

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
                                tanggal_mulai: toLocalInputString(item.tanggal_mulai),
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
                              {KATEGORI_TUGAS_OPTIONS.map((kat) => (
                                <option key={kat} value={kat}>
                                  {kat}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Bentuk
                            </label>
                            <select
                              value={editTgDraft.label}
                              onChange={(e) =>
                                setEditTgDraft((p) => ({ ...p, label: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            >
                              {LABEL_TUGAS_OPTIONS.map((lbl) => (
                                <option key={lbl} value={lbl}>
                                  {lbl}
                                </option>
                              ))}
                            </select>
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
                          <div>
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

      <datalist id="admin-akademik-matkul-options">
        {semesterMatkulOptions.map((m) => (
          <option key={m.id} value={m.nama} />
        ))}
      </datalist>
    </div>
  );
}