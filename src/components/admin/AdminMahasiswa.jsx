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
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  maskEmail,
  normalizeEmail,
  readSecureStorageJson,
  removeStorageKey,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  writeSecureStorageJson,
} from '../../utils/portalUtils';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  GraduationCap,
  Hash,
  KeyRound,
  Loader2,
  Mail,
  Plus,
  Search,
  Settings,
  Trash2,
  Unlink,
  Users,
  X,
} from 'lucide-react';

const MAHASISWA_CACHE_KEY = 'sifp013_admin_mahasiswa_cache_v3';
const LEGACY_MAHASISWA_CACHE_KEY = 'sifp013_admin_mahasiswa_cache_v2';
const ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v5';
const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';

const MAHASISWA_COLUMNS = 'id, no, nim, nama, userId, username, email, nickname, avatar_url';
const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const MAX_NAMA_LEN = 120;
const MAX_NICK_LEN = 32;

function sanitizeSingle(val, maxLen = 120) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: false });
}

function normalizeNim(raw) {
  return String(raw || '').replace(/\D/g, '').slice(0, 16);
}

function sanitizeSemesterList(rawList) {
  if (!Array.isArray(rawList)) return [1, 2, 3];
  const valid = Array.from(
    new Set(
      rawList
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 14)
    )
  ).sort((a, b) => a - b);
  return valid.length > 0 ? valid : [1, 2, 3];
}

function normalizeMahasiswaRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined) return null;
  const parsedNo = Number(row.no);
  return {
    id: Number(row.id),
    no: Number.isFinite(parsedNo) && parsedNo > 0 ? parsedNo : null,
    nim: sanitizeSingle(row.nim ?? '', 40),
    nama: sanitizeSingle(row.nama || '', MAX_NAMA_LEN),
    userId: typeof row.userId === 'string' && row.userId.trim() ? row.userId.trim() : null,
    username: sanitizeSingle(row.username || '', 40),
    email: normalizeEmail(row.email),
    nickname: sanitizeSingle(row.nickname || '', MAX_NICK_LEN),
    avatar_url: typeof row.avatar_url === 'string' ? row.avatar_url.trim() : '',
  };
}

function formatSafeDbError(err, fallbackMsg) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('row-level security') || msg.includes('permission') || msg.includes('42501')) {
    return `${fallbackMsg} (izin ditolak).`;
  }
  if (msg.includes('duplicate') || msg.includes('23505')) {
    return 'Data NIM, username, atau email sudah digunakan.';
  }
  if (msg.includes('rate limit') || msg.includes('too many')) {
    return 'Terlalu banyak permintaan. Coba sebentar lagi.';
  }
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout')) {
    return `${fallbackMsg} (gangguan koneksi).`;
  }
  return fallbackMsg;
}

// UU PDP: Enkripsi cache lokal karena memuat NIM, email & userId
function readMahasiswaCache() {
  removeStorageKey(LEGACY_MAHASISWA_CACHE_KEY);
  const parsed = readSecureStorageJson(MAHASISWA_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return {
      mahasiswaList: Array.isArray(parsed.mahasiswaList)
        ? parsed.mahasiswaList.map(normalizeMahasiswaRow).filter(Boolean)
        : [],
      daftarSemester: sanitizeSemesterList(parsed.daftarSemester),
      aktifSmt: Number(parsed.aktifSmt) || 3,
    };
  }
  return null;
}

function writeMahasiswaCache(payload) {
  writeSecureStorageJson(MAHASISWA_CACHE_KEY, {
    mahasiswaList: (Array.isArray(payload.mahasiswaList) ? payload.mahasiswaList : [])
      .map(normalizeMahasiswaRow)
      .filter(Boolean),
    daftarSemester: sanitizeSemesterList(payload.daftarSemester),
    aktifSmt: Number(payload.aktifSmt) || 3,
  });
}

function computeNextNumericId(list) {
  let maxId = 0;
  for (let i = 0; i < list.length; i += 1) {
    const num = Number(list[i]?.id);
    if (Number.isSafeInteger(num) && num > maxId) {
      maxId = num;
    }
  }
  return maxId + 1;
}

function computeNextOrderNo(list) {
  let maxNo = 0;
  for (let i = 0; i < list.length; i += 1) {
    const num = Number(list[i]?.no);
    if (Number.isSafeInteger(num) && num > maxNo) {
      maxNo = num;
    }
  }
  return maxNo + 1;
}

export default function AdminMahasiswa({
  initialView = 'mhs',
  isAdmin = false,
  onBack,
  showAlert,
  showConfirm,
}) {
  const portalCtx = usePortalData();
  const resolvedInitialTab = ['mhs', 'akun', 'settings'].includes(initialView)
    ? initialView
    : 'mhs';

  const [initialCache] = useState(() => readMahasiswaCache());

  const [activeTab, setActiveTab] = useState(resolvedInitialTab);
  const [mahasiswaList, setMahasiswaList] = useState(
    () => initialCache?.mahasiswaList || []
  );
  const [daftarSemester, setDaftarSemester] = useState(
    () =>
      initialCache?.daftarSemester ||
      (Array.isArray(portalCtx?.daftarSemester)
        ? sanitizeSemesterList(portalCtx.daftarSemester)
        : [1, 2, 3])
  );
  const [aktifSmt, setAktifSmt] = useState(
    () => Number(portalCtx?.aktifSmt) || initialCache?.aktifSmt || 3
  );
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);

  // Filter & Pencarian
  const [accountFilter, setAccountFilter] = useState('all'); // 'all' | 'active' | 'unclaimed'
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [copiedDirectory, setCopiedDirectory] = useState(false);

  // Form Tambah Mahasiswa
  const [noUrut, setNoUrut] = useState('');
  const [nim, setNim] = useState('');
  const [nama, setNama] = useState('');
  const [nickname, setNickname] = useState('');
  const [saving, setSaving] = useState(false);

  // Inline Edit Mahasiswa
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Aksi Akun Login
  const [busyAkunId, setBusyAkunId] = useState(null);

  // Form Pengaturan Semester
  const [newSemesterInput, setNewSemesterInput] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const savingEditRef = useRef(false);
  const copyTimerRef = useRef(null);
  const resetPwdLimiterRef = useRef(createActionRateLimiter(3000));
  const semesterSnapshotRef = useRef({ daftarSemester, aktifSmt });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    semesterSnapshotRef.current = { daftarSemester, aktifSmt };
  }, [daftarSemester, aktifSmt]);

  const broadcastRosterSync = useCallback(() => {
    removeStorageKey(ROSTER_CACHE_KEY);
    removeStorageKey(ANGGOTA_CACHE_KEY);
    emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
    window.dispatchEvent(new Event('sifp013-roster-updated'));
  }, []);

  const fetchAll = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const [mhsRes, smtRes] = await Promise.all([
        supabase
          .from('mahasiswa')
          .select(MAHASISWA_COLUMNS)
          .order('no', { ascending: true })
          .order('nama', { ascending: true }),
        supabase
          .from('pengaturan')
          .select('data')
          .eq('id', 'semester_jadwal')
          .maybeSingle(),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      let nextMhs = null;
      if (!mhsRes.error && Array.isArray(mhsRes.data)) {
        nextMhs = mhsRes.data
          .map(normalizeMahasiswaRow)
          .filter(Boolean)
          .sort((a, b) => {
            if (a.no !== null && b.no !== null) return a.no - b.no;
            if (a.no !== null) return -1;
            if (b.no !== null) return 1;
            return a.nama.localeCompare(b.nama, 'id');
          });
        setMahasiswaList(nextMhs);
      }

      let nextSmtList = semesterSnapshotRef.current.daftarSemester;
      let nextAktif = semesterSnapshotRef.current.aktifSmt;
      if (!smtRes.error && smtRes.data?.data) {
        nextSmtList = sanitizeSemesterList(smtRes.data.data.list);
        nextAktif =
          Number(smtRes.data.data.aktif) || nextSmtList[nextSmtList.length - 1] || 3;
        semesterSnapshotRef.current = { daftarSemester: nextSmtList, aktifSmt: nextAktif };
        setDaftarSemester(nextSmtList);
        setAktifSmt(nextAktif);
      }

      if (nextMhs) {
        writeMahasiswaCache({
          mahasiswaList: nextMhs,
          daftarSemester: nextSmtList,
          aktifSmt: nextAktif,
        });
      }
    } catch {
      // Pertahankan cache terakhir saat gangguan koneksi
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
          .channel(`admin-mahasiswa-sync-${Date.now()}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'mahasiswa' },
            debouncedFetch
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'pengaturan', filter: 'id=eq.semester_jadwal' },
            debouncedFetch
          )
          .subscribe()
      : null;

    const handleStorage = (e) => {
      if (e.key === MAHASISWA_CACHE_KEY && isMountedRef.current) {
        const synced = readMahasiswaCache();
        if (synced) {
          setMahasiswaList(synced.mahasiswaList);
          setDaftarSemester(synced.daftarSemester);
          setAktifSmt(synced.aktifSmt);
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

  // ==================== CRUD MAHASISWA (Dokumen 2: wajib pasok id int8) ====================
  const handleTambah = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingRef.current || !isSupabaseConfigured) return;

    const cleanNim = normalizeNim(nim);
    const cleanNama = sanitizeSingle(nama, MAX_NAMA_LEN);
    const cleanNick = sanitizeSingle(nickname, MAX_NICK_LEN);
    const parsedNo = noUrut ? Number(noUrut) : null;

    if (cleanNim.length < 8) {
      showAlert?.('NIM minimal 8 digit angka.', 'error');
      return;
    }
    if (!cleanNama) {
      showAlert?.('Nama lengkap wajib diisi.', 'error');
      return;
    }
    if (mahasiswaList.some((m) => normalizeNim(m.nim) === cleanNim)) {
      showAlert?.(`NIM ${cleanNim} sudah terdaftar.`, 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const nextId = computeNextNumericId(mahasiswaList);
      const nextNo =
        parsedNo && Number.isInteger(parsedNo) && parsedNo > 0
          ? parsedNo
          : computeNextOrderNo(mahasiswaList);

      const { data: insertedRows, error } = await supabase
        .from('mahasiswa')
        .insert([
          {
            id: nextId,
            no: nextNo,
            nim: cleanNim,
            nama: cleanNama,
            nickname: cleanNick || null,
          },
        ])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setNoUrut('');
        setNim('');
        setNama('');
        setNickname('');
      }
      await fetchAll();
      broadcastRosterSync();
      showAlert?.(`${cleanNama} ditambahkan.`, 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menambahkan mahasiswa.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const startEdit = (item) => {
    setEditingId(item.id);
    setEditDraft({
      no: item.no ?? '',
      nim: normalizeNim(item.nim),
      nama: item.nama || '',
      nickname: item.nickname || '',
      username: item.username || '',
      email: item.email || '',
    });
  };

  const handleSimpanEdit = async (id) => {
    if (!isAdmin || savingEditRef.current || !editDraft || !isSupabaseConfigured) return;

    const cleanNim = normalizeNim(editDraft.nim);
    const cleanNama = sanitizeSingle(editDraft.nama, MAX_NAMA_LEN);
    const cleanNick = sanitizeSingle(editDraft.nickname, MAX_NICK_LEN);
    const cleanUsername = sanitizeSingle(editDraft.username, 32).toLowerCase().replace(/\s+/g, '');
    const cleanEmail = normalizeEmail(editDraft.email);
    const parsedNo = editDraft.no !== '' ? Number(editDraft.no) : null;

    if (cleanNim.length < 8) {
      showAlert?.('NIM minimal 8 digit angka.', 'error');
      return;
    }
    if (!cleanNama) {
      showAlert?.('Nama lengkap wajib diisi.', 'error');
      return;
    }
    if (cleanEmail && !SAFE_EMAIL_RE.test(cleanEmail)) {
      showAlert?.('Format email tidak valid.', 'error');
      return;
    }
    if (mahasiswaList.some((m) => m.id !== id && normalizeNim(m.nim) === cleanNim)) {
      showAlert?.(`NIM ${cleanNim} sudah dipakai mahasiswa lain.`, 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('mahasiswa')
        .update({
          no: parsedNo && Number.isInteger(parsedNo) && parsedNo > 0 ? parsedNo : null,
          nim: cleanNim,
          nama: cleanNama,
          nickname: cleanNick || null,
          username: cleanUsername || null,
          email: cleanEmail || null,
        })
        .eq('id', id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setEditingId(null);
        setEditDraft(null);
      }
      await fetchAll();
      broadcastRosterSync();
      showAlert?.('Data mahasiswa diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal memperbarui data.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapus = (item) => {
    if (!isAdmin || !isSupabaseConfigured) return;
    showConfirm?.(
      `Hapus ${item.nama} (${item.nim}) dari direktori kelas?`,
      async () => {
        try {
          const authCheck = await verifyAuthorizedAdmin(supabase);
          if (!authCheck.authorized) {
            showAlert?.('Akses admin tidak terverifikasi.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('mahasiswa')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }

          await fetchAll();
          broadcastRosterSync();
          showAlert?.('Mahasiswa dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus mahasiswa.'), 'error');
        }
      },
      {
        title: 'Hapus Mahasiswa?',
        variant: 'danger',
        targetLabel: `${item.nama} (${item.nim})`,
        confirmText: 'Hapus',
        requireAck: true,
      }
    );
  };

  // ==================== AKUN LOGIN: RESET SANDI & UNLINK ====================
  const handleSendPasswordReset = async (item) => {
    if (!isAdmin || !item?.email || busyAkunId === item.id || !isSupabaseConfigured) return;
    if (!SAFE_EMAIL_RE.test(item.email)) {
      showAlert?.('Email akun tidak valid.', 'error');
      return;
    }
    if (!resetPwdLimiterRef.current.tryAcquire()) {
      showAlert?.('Tunggu sebentar sebelum kirim ulang.', 'info');
      return;
    }

    setBusyAkunId(item.id);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase.auth.resetPasswordForEmail(item.email, {
        redirectTo: `${window.location.origin}/#reset-password`,
      });
      if (error) throw error;

      showAlert?.(`Tautan reset dikirim ke ${maskEmail(item.email)}.`, 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal mengirim tautan reset.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyAkunId(null);
    }
  };

  const handleUnlinkAkun = (item) => {
    if (!isAdmin || !item?.userId || !isSupabaseConfigured) return;
    showConfirm?.(
      `Putuskan tautan akun login milik ${item.nama}? Mahasiswa perlu daftar ulang untuk mengaktifkan akun.`,
      async () => {
        setBusyAkunId(item.id);
        try {
          const authCheck = await verifyAuthorizedAdmin(supabase);
          if (!authCheck.authorized) {
            showAlert?.('Akses admin tidak terverifikasi.', 'error');
            return;
          }

          const { data: updatedRows, error } = await supabase
            .from('mahasiswa')
            .update({
              userId: null,
              username: null,
              email: null,
            })
            .eq('id', item.id)
            .select('id');

          if (error || !updatedRows || updatedRows.length === 0) {
            throw error || new Error('42501');
          }

          await fetchAll();
          broadcastRosterSync();
          showAlert?.(`Akun ${item.nama} berhasil di-unlink.`, 'sukses');
        } catch (err) {
          showAlert?.(formatSafeDbError(err, 'Gagal memutuskan tautan akun.'), 'error');
        } finally {
          if (isMountedRef.current) setBusyAkunId(null);
        }
      },
      {
        title: 'Unlink Akun Login?',
        variant: 'danger',
        targetLabel: `${item.nama} (${item.email || item.nim})`,
        confirmText: 'Putuskan Akun',
        requireAck: true,
      }
    );
  };

  // ==================== PENGATURAN SEMESTER (pengaturan.semester_jadwal) ====================
  const saveSemesterSettings = async (nextList, nextAktif, successMsg) => {
    if (!isAdmin || savingSettings || !isSupabaseConfigured) return;
    const cleanList = sanitizeSemesterList(nextList);
    const safeAktif = cleanList.includes(Number(nextAktif))
      ? Number(nextAktif)
      : cleanList[cleanList.length - 1];

    setSavingSettings(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase
        .from('pengaturan')
        .upsert(
          { id: 'semester_jadwal', data: { list: cleanList, aktif: safeAktif } },
          { onConflict: 'id' }
        );

      if (error) throw error;

      if (isMountedRef.current) {
        setDaftarSemester(cleanList);
        setAktifSmt(safeAktif);
      }
      await fetchAll();
      emitPortalEvent(PORTAL_EVENTS.JADWAL_UPDATED);
      emitPortalEvent(AKADEMIK_EVENT_NAME, { domain: 'semester', aktifSmt: safeAktif });
      window.dispatchEvent(new Event('sifp013-akademik-updated'));
      showAlert?.(successMsg, 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menyimpan pengaturan semester.'), 'error');
    } finally {
      if (isMountedRef.current) setSavingSettings(false);
    }
  };

  const handleAddSemester = async (e) => {
    e.preventDefault();
    const smtNum = Number(newSemesterInput);
    if (!Number.isInteger(smtNum) || smtNum < 1 || smtNum > 14) {
      showAlert?.('Masukkan nomor semester 1–14.', 'error');
      return;
    }
    if (daftarSemester.includes(smtNum)) {
      showAlert?.(`Semester ${smtNum} sudah ada.`, 'error');
      return;
    }
    await saveSemesterSettings(
      [...daftarSemester, smtNum],
      aktifSmt,
      `Semester ${smtNum} ditambahkan.`
    );
    if (isMountedRef.current) setNewSemesterInput('');
  };

  const handleRemoveSemester = (smtNum) => {
    if (Number(smtNum) === Number(aktifSmt)) {
      showAlert?.('Semester aktif tidak bisa dihapus.', 'error');
      return;
    }
    if (daftarSemester.length <= 1) {
      showAlert?.('Minimal 1 semester harus tersisa.', 'error');
      return;
    }
    showConfirm?.(
      `Hapus Semester ${smtNum} dari daftar pilihan?`,
      async () => {
        const nextList = daftarSemester.filter((s) => Number(s) !== Number(smtNum));
        await saveSemesterSettings(nextList, aktifSmt, `Semester ${smtNum} dihapus.`);
      },
      {
        title: 'Hapus Semester?',
        variant: 'warning',
        targetLabel: `Semester ${smtNum}`,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

  const { counts, filteredList } = useMemo(() => {
    let active = 0;
    let unclaimed = 0;
    for (let i = 0; i < mahasiswaList.length; i += 1) {
      if (mahasiswaList[i].userId) active += 1;
      else unclaimed += 1;
    }

    const q = deferredSearch.trim().toLowerCase();
    const list = mahasiswaList.filter((m) => {
      const hasAccount = Boolean(m.userId);
      if (activeTab === 'akun' && !hasAccount && accountFilter === 'active') return false;
      if (accountFilter === 'active' && !hasAccount) return false;
      if (accountFilter === 'unclaimed' && hasAccount) return false;

      if (!q) return true;
      return (
        String(m.nama || '').toLowerCase().includes(q) ||
        String(m.nim || '').toLowerCase().includes(q) ||
        String(m.username || '').toLowerCase().includes(q) ||
        String(m.nickname || '').toLowerCase().includes(q) ||
        String(m.email || '').toLowerCase().includes(q)
      );
    });

    return {
      counts: { all: mahasiswaList.length, active, unclaimed },
      filteredList: list,
    };
  }, [mahasiswaList, activeTab, accountFilter, deferredSearch]);

  const handleCopyDirectory = useCallback(async () => {
    const title = `*Direktori Mahasiswa ${kodeKelas} (${filteredList.length} Orang)*`;
    const lines =
      filteredList.length === 0
        ? ['Belum ada data mahasiswa.']
        : filteredList.map((m, idx) => `${m.no ?? idx + 1}. ${m.nama} (${m.nim || '-'})`);

    const ok = await copyToClipboard([title, '', ...lines].join('\n'));
    if (!ok) {
      showAlert?.('Gagal menyalin daftar.', 'error');
      return;
    }

    setCopiedDirectory(true);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedDirectory(false);
    }, 2200);
    showAlert?.('Direktori disalin.', 'sukses');
  }, [kodeKelas, filteredList, showAlert]);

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

          <div className="inline-flex p-1 rounded-xl bg-[#E8F0F8] border border-[#D3E1F0]">
            {[
              { id: 'mhs', label: 'Data Mahasiswa', icon: Users },
              { id: 'akun', label: 'Akun Login', icon: KeyRound },
              { id: 'settings', label: 'Semester', icon: Settings },
            ].map((tab) => {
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
        </div>

        <span className="text-xs font-extrabold bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40 px-3 py-1 rounded-full w-fit">
          {kodeKelas} • SMT {aktifSmt}
        </span>
      </div>

      {/* ==================== TAB 1 & 2: DATA MAHASISWA & AKUN LOGIN ==================== */}
      {(activeTab === 'mhs' || activeTab === 'akun') && (
        <div className="space-y-5">
          {activeTab === 'mhs' && (
            <form
              onSubmit={handleTambah}
              className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5"
            >
              <h3 className="font-extrabold text-[#0B1324] text-sm">
                Tambah Mahasiswa {kodeKelas}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
                    No Absen
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="999"
                    value={noUrut}
                    onChange={(e) => setNoUrut(e.target.value)}
                    placeholder="Otomatis"
                    className={inputCls}
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
                    NIM Mahasiswa *
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={nim}
                    onChange={(e) => setNim(normalizeNim(e.target.value))}
                    placeholder="25101170xxxx"
                    className={`${inputCls} font-mono`}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
                    Nama Lengkap *
                  </label>
                  <input
                    type="text"
                    maxLength={MAX_NAMA_LEN}
                    value={nama}
                    onChange={(e) => setNama(e.target.value)}
                    placeholder="Nama sesuai SIAKAD"
                    className={inputCls}
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
                    Nickname (Opsional)
                  </label>
                  <input
                    type="text"
                    maxLength={MAX_NICK_LEN}
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    placeholder="Panggilan"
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
                <span>{saving ? 'Menyimpan...' : 'Simpan Mahasiswa'}</span>
              </button>
            </form>
          )}

          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 shrink-0">
                <GraduationCap className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-extrabold text-[#0B1324] tabular-nums">
                  {activeTab === 'akun'
                    ? `Akun Login (${filteredList.length})`
                    : `Direktori ${kodeKelas} (${filteredList.length})`}
                </h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Master data anggota, akun login & semester.
                </p>
              </div>
            </div>

            {mahasiswaList.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-xl bg-[#F3F7FC] p-1 border border-[#D3E1F0]">
                  {[
                    { id: 'all', label: 'Semua', count: counts.all },
                    { id: 'active', label: 'Aktif', count: counts.active },
                    { id: 'unclaimed', label: 'Belum', count: counts.unclaimed },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={accountFilter === tab.id}
                      onClick={() => setAccountFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer tabular-nums ${
                        accountFilter === tab.id
                          ? 'bg-[#0A1326] text-[#7DD3FC]'
                          : 'text-[#334155] hover:text-[#0B1324]'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className="text-[10px] opacity-80">({tab.count})</span>
                    </button>
                  ))}
                </div>

                <div className="relative flex-1 sm:w-52">
                  <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    maxLength={80}
                    value={searchQuery}
                    aria-label="Cari mahasiswa berdasarkan NIM, nama, username, atau email"
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Cari NIM / nama / email..."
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

                <button
                  type="button"
                  onClick={handleCopyDirectory}
                  className={`text-xs font-bold px-3 py-2 rounded-xl border inline-flex items-center gap-1.5 transition cursor-pointer ${
                    copiedDirectory
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-[#F0F9FF] hover:bg-[#0A1326] text-[#0369A1] hover:text-[#7DD3FC] border-[#BAE6FD]'
                  }`}
                >
                  {copiedDirectory ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Tersalin</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Salin Daftar</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          {loading ? (
            <div className="space-y-2.5 animate-pulse" aria-hidden="true">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-16 rounded-2xl bg-[#E8F0F8]/70" />
              ))}
            </div>
          ) : filteredList.length === 0 ? (
            <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
              {mahasiswaList.length === 0 ? 'Belum ada data mahasiswa.' : 'Data tidak ditemukan.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredList.map((item, idx) => {
                const isEditing = editingId === item.id && editDraft;
                const hasAccount = Boolean(item.userId);
                const isBusy = busyAkunId === item.id;

                return (
                  <div
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 10) * 20}ms` }}
                    className="animate-card-enter card-elevated p-3.5 rounded-2xl border border-[#D3E1F0] hover:border-[#38BDF8]/60 transition-colors"
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 flex items-center gap-3">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center font-extrabold text-xs shrink-0 border tabular-nums ${
                              hasAccount
                                ? 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45'
                                : 'bg-[#E8F0F8] text-[#0369A1] border-[#B8CCE0]'
                            }`}
                          >
                            {item.no ?? idx + 1}
                          </div>

                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h4 className="font-extrabold text-[#0B1324] text-sm truncate">
                                {item.nama}
                              </h4>

                              {(item.nickname || item.username) && (
                                <span className="text-[10.5px] font-bold bg-[#F3F7FC] text-[#334155] border border-[#D3E1F0] px-2 py-0.5 rounded-full">
                                  @{item.nickname || item.username}
                                </span>
                              )}

                              <span
                                className={`inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${
                                  hasAccount
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : 'bg-amber-50 text-amber-800 border-amber-200'
                                }`}
                              >
                                {hasAccount && <CheckCircle2 className="w-3 h-3" />}
                                <span>{hasAccount ? 'Akun Aktif' : 'Belum Aktivasi'}</span>
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-0.5 text-xs text-[#64748B]">
                              <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#334155]">
                                <Hash className="w-3 h-3 text-[#0EA5E9]" />
                                <span>{item.nim || '-'}</span>
                              </span>
                              {item.email && (
                                <span className="inline-flex items-center gap-1 truncate">
                                  <Mail className="w-3 h-3 text-[#0369A1] shrink-0" />
                                  <span className="truncate">{item.email}</span>
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 self-start sm:self-center shrink-0">
                          {activeTab === 'akun' ? (
                            hasAccount ? (
                              <>
                                {item.email && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleSendPasswordReset(item)}
                                    className="text-xs bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold px-3 py-1.5 rounded-xl hover:bg-[#0EA5E9] hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                  >
                                    <KeyRound className="w-3.5 h-3.5" />
                                    <span>Reset Sandi</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleUnlinkAkun(item)}
                                  className="text-xs bg-rose-50 text-rose-700 border border-rose-200 font-bold px-3 py-1.5 rounded-xl hover:bg-rose-600 hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                >
                                  <Unlink className="w-3.5 h-3.5" />
                                  <span>Unlink</span>
                                </button>
                              </>
                            ) : (
                              <span className="text-[11px] font-semibold text-[#64748B] px-2">
                                Belum tertaut
                              </span>
                            )
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => startEdit(item)}
                                className="text-xs bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold px-3 py-1.5 rounded-xl hover:bg-[#0EA5E9] hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Edit</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleHapus(item)}
                                className="text-xs bg-rose-50 text-rose-700 border border-rose-200 font-bold px-3 py-1.5 rounded-xl hover:bg-rose-600 hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Hapus</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3 bg-[#E8F0F8]/75 p-3.5 rounded-xl border border-[#D3E1F0]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              No
                            </label>
                            <input
                              type="number"
                              min="1"
                              max="999"
                              value={editDraft.no}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, no: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            />
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              NIM
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              value={editDraft.nim}
                              onChange={(e) =>
                                setEditDraft((prev) => ({
                                  ...prev,
                                  nim: normalizeNim(e.target.value),
                                }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-mono font-bold text-[#0B1324]"
                            />
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Nama Lengkap
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_NAMA_LEN}
                              value={editDraft.nama}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, nama: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            />
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Nickname
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_NICK_LEN}
                              value={editDraft.nickname}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, nickname: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Username
                            </label>
                            <input
                              type="text"
                              maxLength={32}
                              value={editDraft.username}
                              onChange={(e) =>
                                setEditDraft((prev) => ({
                                  ...prev,
                                  username: e.target.value.replace(/\s+/g, ''),
                                }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>

                          <div className="sm:col-span-2 lg:col-span-6">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Email Terdaftar
                            </label>
                            <input
                              type="email"
                              maxLength={100}
                              value={editDraft.email}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, email: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSimpanEdit(item.id)}
                            className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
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
                              setEditingId(null);
                              setEditDraft(null);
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

      {/* ==================== TAB 3: PENGATURAN SEMESTER ==================== */}
      {activeTab === 'settings' && (
        <div className="space-y-5">
          <div className="bg-[#F3F7FC] p-5 rounded-2xl border border-[#D3E1F0] space-y-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 shrink-0">
                <Settings className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[#0B1324]">
                  Semester Aktif ({kodeKelas})
                </h3>
                <p className="text-xs text-[#64748B]">
                  Menentukan kode kelas, jadwal, tugas & matkul default.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {daftarSemester.map((smt) => {
                const isActive = Number(smt) === Number(aktifSmt);
                return (
                  <div
                    key={smt}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border transition ${
                      isActive
                        ? 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/60 shadow-2xs'
                        : 'bg-white text-[#0B1324] border-[#D3E1F0]'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={savingSettings || isActive}
                      onClick={() =>
                        saveSemesterSettings(
                          daftarSemester,
                          smt,
                          `Semester aktif diubah ke Semester ${smt}.`
                        )
                      }
                      className="text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-default"
                    >
                      {isActive && <CheckCircle2 className="w-3.5 h-3.5 text-[#38BDF8]" />}
                      <span>Semester {smt}</span>
                    </button>

                    {!isActive && daftarSemester.length > 1 && (
                      <button
                        type="button"
                        disabled={savingSettings}
                        onClick={() => handleRemoveSemester(smt)}
                        aria-label={`Hapus Semester ${smt}`}
                        className="p-0.5 rounded hover:bg-rose-50 text-[#64748B] hover:text-rose-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <form onSubmit={handleAddSemester} className="flex flex-wrap items-center gap-2 pt-2">
              <input
                type="number"
                min="1"
                max="14"
                value={newSemesterInput}
                aria-label="Nomor semester baru"
                onChange={(e) => setNewSemesterInput(e.target.value)}
                placeholder="Tambah SMT (1–14)"
                className="w-44 px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs font-bold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
              />
              <button
                type="submit"
                disabled={savingSettings || !newSemesterInput}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Tambah</span>
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}