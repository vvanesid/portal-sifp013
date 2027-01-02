import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isAuthOriginTrusted, isSupabaseConfigured, supabase } from '../../lib/supabase';
import { usePortalData } from '../../context/PortalContext';
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  getSafeAuthRedirectUrl,
  logSafeSecurityEvent,
  mapSupabaseError,
  maskEmail,
  normalizeEmail,
  normalizeSemesterJadwalConfig,
  readSecureStorageJson,
  removeStorageKey,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeSecureStorageJson,
} from '../../utils/portalUtils';
import {
  ArrowLeft,
  CalendarDays,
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
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Unlink,
  Users,
  WifiOff,
  X,
} from 'lucide-react';

const MAHASISWA_CACHE_KEY = 'sifp013_admin_mahasiswa_cache_v3';
const LEGACY_MAHASISWA_CACHE_KEY = 'sifp013_admin_mahasiswa_cache_v2';
const ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v5';
const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_SEMESTER_LIST = Array.from(
  { length: PORTAL_IDENTITY.activeSemester },
  (_, idx) => idx + 1
);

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

// UU PDP: Enkripsi cache lokal karena memuat NIM, email & userId (tanpa kode_aktivasi)
function readMahasiswaCache() {
  removeStorageKey(LEGACY_MAHASISWA_CACHE_KEY);
  const parsed = readSecureStorageJson(MAHASISWA_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const semesterConfig = normalizeSemesterJadwalConfig(
      parsed.semesterConfig || {
        list: parsed.daftarSemester,
        aktif: parsed.aktifSmt,
      }
    );
    return {
      mahasiswaList: Array.isArray(parsed.mahasiswaList)
        ? parsed.mahasiswaList.map(normalizeMahasiswaRow).filter(Boolean)
        : [],
      daftarSemester: semesterConfig.list,
      aktifSmt: semesterConfig.aktif,
      semesterConfig,
    };
  }
  return null;
}

function writeMahasiswaCache(payload) {
  const normalizedSmt = normalizeSemesterJadwalConfig(
    payload.semesterConfig || {
      list: payload.daftarSemester,
      aktif: payload.aktifSmt,
    }
  );
  writeSecureStorageJson(MAHASISWA_CACHE_KEY, {
    mahasiswaList: (Array.isArray(payload.mahasiswaList) ? payload.mahasiswaList : [])
      .map(normalizeMahasiswaRow)
      .filter(Boolean),
    daftarSemester: normalizedSmt.list,
    aktifSmt: normalizedSmt.aktif,
    semesterConfig: normalizedSmt,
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
  userRoles = [],
  onBack,
  showAlert,
  showConfirm,
}) {
  const portalCtx = usePortalData();
  const resolvedInitialTab = ['mhs', 'akun', 'settings'].includes(initialView)
    ? initialView
    : 'mhs';

  const isSekretaris = useMemo(
    () =>
      Array.isArray(userRoles) &&
      userRoles.some((r) => {
        const roleName = String(r?.role || '').trim().toLowerCase();
        return roleName === 'sekretaris' || roleName === 'pengurus_kelas';
      }),
    [userRoles]
  );
  const canManageRoster = Boolean(isAdmin || isSekretaris);

  const [initialCache] = useState(() => readMahasiswaCache());

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [activeTab, setActiveTab] = useState(resolvedInitialTab);
  const [mahasiswaList, setMahasiswaList] = useState(
    () => initialCache?.mahasiswaList || []
  );
  // Map in-memory (tidak disimpan ke localStorage) untuk kode_aktivasi & verified_at
  const [activationMap, setActivationMap] = useState({});
  const [semesterConfig, setSemesterConfig] = useState(() =>
    normalizeSemesterJadwalConfig(
      portalCtx?.semesterConfig ||
        initialCache?.semesterConfig || {
          list: portalCtx?.daftarSemester || DEFAULT_SEMESTER_LIST,
          aktif: portalCtx?.aktifSmt || PORTAL_IDENTITY.activeSemester,
        }
    )
  );
  const daftarSemester = semesterConfig.list;
  const aktifSmt = semesterConfig.aktif;

  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);

  // Filter & Pencarian
  const [accountFilter, setAccountFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [copiedDirectory, setCopiedDirectory] = useState(false);
  const [copiedCodeId, setCopiedCodeId] = useState(null);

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

  // Aksi Akun Login & Kode Aktivasi
  const [busyAkunId, setBusyAkunId] = useState(null);
  const [generatingCodeId, setGeneratingCodeId] = useState(null);

  // Form Pengaturan Semester, Periode & Holiday Override
  const [newSemesterInput, setNewSemesterInput] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [periodeDirty, setPeriodeDirty] = useState(false);
  const [periodeDraft, setPeriodeDraft] = useState(() => {
    const p = semesterConfig.periode[String(semesterConfig.aktif)] || {};
    return {
      mulai: p.mulai || '',
      selesai: p.selesai || '',
      mulai_berikutnya: p.mulai_berikutnya || '',
      mode_override: p.mode_override || 'auto',
      pesan_libur: p.pesan_libur || '',
    };
  });
  const [holidayDateInput, setHolidayDateInput] = useState('');
  const [holidayNoteInput, setHolidayNoteInput] = useState('');

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const savingEditRef = useRef(false);
  const copyTimerRef = useRef(null);
  const codeCopyTimerRef = useRef(null);
  const resetPwdLimiterRef = useRef(createActionRateLimiter(3000));
  const semesterConfigRef = useRef(semesterConfig);
  const lastDraftSmtRef = useRef(semesterConfig.aktif);

  const hasUnsavedChanges = Boolean(
    String(noUrut).trim() ||
      nim.trim() ||
      nama.trim() ||
      nickname.trim() ||
      String(newSemesterInput).trim() ||
      holidayDateInput.trim() ||
      holidayNoteInput.trim() ||
      periodeDirty ||
      editingId
  );

  const handleSafeBack = useCallback(() => {
    if (hasUnsavedChanges && typeof showConfirm === 'function') {
      showConfirm(
        'Ada perubahan data mahasiswa yang belum disimpan. Keluar dan buang perubahan?',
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
      if (hasUnsavedChanges && typeof showConfirm === 'function') {
        showConfirm(
          'Ada perubahan yang belum disimpan pada tab ini. Tetap pindah tab?',
          () => setActiveTab(nextTabId),
          {
            title: 'Perubahan Belum Disimpan',
            variant: 'warning',
            confirmText: 'Pindah Tab',
            requireAck: false,
          }
        );
        return;
      }
      setActiveTab(nextTabId);
    },
    [activeTab, hasUnsavedChanges, showConfirm]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (codeCopyTimerRef.current) window.clearTimeout(codeCopyTimerRef.current);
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
    semesterConfigRef.current = semesterConfig;
    const smtChanged = Number(lastDraftSmtRef.current) !== Number(semesterConfig.aktif);
    if (smtChanged || !periodeDirty) {
      lastDraftSmtRef.current = semesterConfig.aktif;
      if (smtChanged) setPeriodeDirty(false);
      const p = semesterConfig.periode[String(semesterConfig.aktif)] || {};
      setPeriodeDraft({
        mulai: p.mulai || '',
        selesai: p.selesai || '',
        mulai_berikutnya: p.mulai_berikutnya || '',
        mode_override: p.mode_override || 'auto',
        pesan_libur: p.pesan_libur || '',
      });
    }
  }, [semesterConfig, periodeDirty]);

  const updatePeriodeDraft = useCallback((patch) => {
    setPeriodeDirty(true);
    setPeriodeDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const broadcastRosterSync = useCallback(() => {
    removeStorageKey(ROSTER_CACHE_KEY);
    removeStorageKey(ANGGOTA_CACHE_KEY);
    emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
  }, []);

  const fetchAll = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const [mhsRes, smtRes, codeRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('mahasiswa')
            .select(MAHASISWA_COLUMNS)
            .order('no', { ascending: true })
            .order('nama', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase
            .from('pengaturan')
            .select('data')
            .eq('id', 'semester_jadwal')
            .maybeSingle()
        ),
        canManageRoster
          ? withTransientRetry(() => supabase.rpc('admin_list_activation_codes'))
          : Promise.resolve({ data: null, error: null }),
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

      if (!codeRes?.error && Array.isArray(codeRes?.data)) {
        const nextMap = {};
        for (let i = 0; i < codeRes.data.length; i += 1) {
          const entry = codeRes.data[i];
          if (entry && entry.mahasiswa_id !== null && entry.mahasiswa_id !== undefined) {
            nextMap[String(entry.mahasiswa_id)] = {
              kode_aktivasi: sanitizeSingle(entry.kode_aktivasi || '', 24),
              kode_aktivasi_created_at: entry.kode_aktivasi_created_at || null,
              verified_at: entry.verified_at || null,
            };
          }
        }
        setActivationMap(nextMap);
      }

      let nextSmtConfig = semesterConfigRef.current;
      if (!smtRes.error && smtRes.data?.data) {
        nextSmtConfig = normalizeSemesterJadwalConfig(smtRes.data.data);
        semesterConfigRef.current = nextSmtConfig;
        setSemesterConfig(nextSmtConfig);
      }

      if (nextMhs) {
        writeMahasiswaCache({
          mahasiswaList: nextMhs,
          semesterConfig: nextSmtConfig,
        });
      }
    } catch {
      // Pertahankan cache terakhir saat gangguan koneksi
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [canManageRoster]);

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
            .channel(`admin-mahasiswa-sync-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'mahasiswa' },
              debouncedFetch
            )
            .on(
              'postgres_changes',
              {
                event: '*',
                schema: 'public',
                table: 'pengaturan',
                filter: 'id=eq.semester_jadwal',
              },
              debouncedFetch
            )
            .subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const handleStorage = (e) => {
      if (e.key === MAHASISWA_CACHE_KEY && isMountedRef.current) {
        const synced = readMahasiswaCache();
        if (synced) {
          setMahasiswaList(synced.mahasiswaList);
          setSemesterConfig(synced.semesterConfig);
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
  }, [fetchAll]);

  // ==================== KODE AKTIVASI UNIK ====================
  const handleGenerateActivationCode = async (item) => {
    if (!canManageRoster || !item?.id || generatingCodeId === item.id || !isSupabaseConfigured) {
      return;
    }
    if (!isOnline) {
      showAlert?.('Offline. Buat kode saat koneksi aktif.', 'warning');
      return;
    }

    setGeneratingCodeId(item.id);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase, { allowPengurus: true });
      if (!authCheck.authorized) {
        showAlert?.('Akses pengurus tidak terverifikasi.', 'error');
        return;
      }

      const { data, error } = await supabase.rpc('admin_generate_activation_code', {
        p_mahasiswa_id: item.id,
      });

      if (error || !data?.success || !data?.kode_aktivasi) {
        showAlert?.(
          data?.message
            ? sanitizeSingle(data.message, 160)
            : mapSupabaseError(error, 'Gagal membuat kode aktivasi.'),
          'error'
        );
        return;
      }

      const newCode = sanitizeSingle(data.kode_aktivasi, 24);
      if (isMountedRef.current) {
        setActivationMap((prev) => ({
          ...prev,
          [String(item.id)]: {
            kode_aktivasi: newCode,
            kode_aktivasi_created_at: data.created_at || new Date().toISOString(),
            verified_at: null,
          },
        }));
      }

      showAlert?.(`Kode aktivasi ${item.nama} siap dibagikan.`, 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal membuat kode aktivasi.'), 'error');
    } finally {
      if (isMountedRef.current) setGeneratingCodeId(null);
    }
  };

  const handleCopyActivationCode = async (item, code) => {
    if (!code) return;
    const textToCopy = `Kode Aktivasi Portal ${PORTAL_IDENTITY.classSuffix}\nNama: ${item.nama}\nNIM: ${item.nim}\nKode: ${code}`;
    const ok = await copyToClipboard(textToCopy);
    if (!ok) {
      showAlert?.('Gagal menyalin kode.', 'error');
      return;
    }

    setCopiedCodeId(item.id);
    if (codeCopyTimerRef.current) window.clearTimeout(codeCopyTimerRef.current);
    codeCopyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedCodeId(null);
    }, 2000);
    showAlert?.('NIM & Kode Aktivasi disalin.', 'sukses');
  };

  // ==================== CRUD MAHASISWA (Dokumen 2: wajib pasok id int8) ====================
  const handleTambah = async (e) => {
    e.preventDefault();
    if (!canManageRoster || savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan mahasiswa saat koneksi aktif.', 'warning');
      return;
    }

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
      const authCheck = await verifyAuthorizedAdmin(supabase, { allowPengurus: true });
      if (!authCheck.authorized) {
        showAlert?.('Akses pengurus tidak terverifikasi.', 'error');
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
        throw error || { code: '42501' };
      }

      let codeGenerated = false;
      try {
        const { data: rpcData, error: rpcErr } = await supabase.rpc(
          'admin_generate_activation_code',
          { p_mahasiswa_id: nextId }
        );
        codeGenerated = Boolean(!rpcErr && rpcData?.success && rpcData?.kode_aktivasi);
      } catch {
        codeGenerated = false;
      }

      if (isMountedRef.current) {
        setNoUrut('');
        setNim('');
        setNama('');
        setNickname('');
      }
      await fetchAll();
      broadcastRosterSync();

      if (codeGenerated) {
        showAlert?.(`${cleanNama} ditambahkan beserta kode aktivasi.`, 'sukses');
      } else {
        showAlert?.(
          `${cleanNama} ditambahkan, tetapi kode aktivasi belum dibuat. Klik "Buat Kode".`,
          'warning'
        );
      }
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menambahkan mahasiswa.'), 'error');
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
    if (!canManageRoster || savingEditRef.current || !editDraft || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan perubahan saat koneksi aktif.', 'warning');
      return;
    }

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
      const authCheck = await verifyAuthorizedAdmin(supabase, { allowPengurus: true });
      if (!authCheck.authorized) {
        showAlert?.('Akses pengurus tidak terverifikasi.', 'error');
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
        throw error || { code: '42501' };
      }

      if (isMountedRef.current) {
        setEditingId(null);
        setEditDraft(null);
      }
      await fetchAll();
      broadcastRosterSync();
      showAlert?.('Data mahasiswa diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui data.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapus = (item) => {
    if (!isAdmin || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus mahasiswa saat koneksi aktif.', 'warning');
      return;
    }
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
            throw error || { code: '42501' };
          }

          await fetchAll();
          broadcastRosterSync();
          showAlert?.('Mahasiswa dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus mahasiswa.'), 'error');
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
    if (!canManageRoster || !item?.email || busyAkunId === item.id || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Kirim reset sandi saat koneksi aktif.', 'warning');
      return;
    }
    const safeRedirectUrl = getSafeAuthRedirectUrl('/#reset-password');
    if (!isAuthOriginTrusted || !safeRedirectUrl) {
      showAlert?.('Domain tidak resmi. Reset sandi diblokir.', 'error');
      return;
    }
    if (!SAFE_EMAIL_RE.test(item.email)) {
      showAlert?.('Email akun tidak valid.', 'error');
      return;
    }
    if (!resetPwdLimiterRef.current.tryAcquire()) {
      showAlert?.('Tunggu sebentar sebelum kirim ulang.', 'warning');
      return;
    }

    setBusyAkunId(item.id);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase, { allowPengurus: true });
      if (!authCheck.authorized) {
        showAlert?.('Akses pengurus tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase.auth.resetPasswordForEmail(item.email, {
        redirectTo: safeRedirectUrl,
      });
      if (error) throw error;

      showAlert?.(`Tautan reset dikirim ke ${maskEmail(item.email)}.`, 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengirim tautan reset.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyAkunId(null);
    }
  };

  const handleUnlinkAkun = (item) => {
    if (!canManageRoster || !item?.userId || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Unlink akun saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Putuskan tautan akun login milik ${item.nama}? Sistem otomatis membuat Kode Aktivasi baru agar mahasiswa dapat klaim ulang.`,
      async () => {
        setBusyAkunId(item.id);
        try {
          const authCheck = await verifyAuthorizedAdmin(supabase, { allowPengurus: true });
          if (!authCheck.authorized) {
            showAlert?.('Akses pengurus tidak terverifikasi.', 'error');
            return;
          }

          const { data, error } = await supabase.rpc('admin_unlink_mahasiswa_account', {
            p_mahasiswa_id: item.id,
            p_generate_new_code: true,
          });

          if (error || !data?.success) {
            if (!error && data?.message) {
              showAlert?.(sanitizeSingle(data.message, 160), 'error');
              return;
            }
            throw error || { code: '42501' };
          }

          logSafeSecurityEvent('account_unlinked', { mahasiswaId: String(item.id) });

          await fetchAll();
          broadcastRosterSync();
          showAlert?.(
            data?.kode_aktivasi
              ? `Akun ${item.nama} di-unlink. Kode aktivasi baru diterbitkan.`
              : `Akun ${item.nama} berhasil di-unlink.`,
            'sukses'
          );
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal memutuskan tautan akun.'), 'error');
        } finally {
          if (isMountedRef.current) setBusyAkunId(null);
        }
      },
      {
        title: 'Unlink Akun Login?',
        variant: 'danger',
        targetLabel: `${item.nama} (${item.email || item.nim})`,
        confirmText: 'Unlink & Buat Kode Baru',
        requireAck: true,
        holdToConfirm: true,
      }
    );
  };

  // ==================== PENGATURAN SEMESTER, PERIODE & HOLIDAY OVERRIDE ====================
  const saveFullSemesterConfig = async (nextConfigInput, successMsg) => {
    if (!isAdmin || savingSettings || !isSupabaseConfigured) return false;
    if (!isOnline) {
      showAlert?.('Offline. Simpan pengaturan saat koneksi aktif.', 'warning');
      return false;
    }
    const normalized = normalizeSemesterJadwalConfig(nextConfigInput);

    setSavingSettings(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return false;
      }

      const { error } = await supabase
        .from('pengaturan')
        .upsert({ id: 'semester_jadwal', data: normalized }, { onConflict: 'id' });

      if (error) throw error;

      if (isMountedRef.current) {
        setSemesterConfig(normalized);
      }
      await fetchAll();
      emitPortalEvent(PORTAL_EVENTS.JADWAL_UPDATED);
      emitPortalEvent(AKADEMIK_EVENT_NAME, { domain: 'semester', aktifSmt: normalized.aktif });
      showAlert?.(successMsg, 'sukses');
      return true;
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menyimpan pengaturan semester.'), 'error');
      return false;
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
      showAlert?.(`Semester ${smtNum} sudah ada.`, 'warning');
      return;
    }
    const ok = await saveFullSemesterConfig(
      { ...semesterConfig, list: [...daftarSemester, smtNum] },
      `Semester ${smtNum} ditambahkan.`
    );
    if (ok && isMountedRef.current) setNewSemesterInput('');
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
        await saveFullSemesterConfig(
          { ...semesterConfig, list: nextList },
          `Semester ${smtNum} dihapus.`
        );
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

  const handleSavePeriodeSemester = async (e) => {
    e.preventDefault();
    const cleanMulai = ISO_DATE_ONLY_RE.test(periodeDraft.mulai) ? periodeDraft.mulai : '';
    const cleanSelesai = ISO_DATE_ONLY_RE.test(periodeDraft.selesai) ? periodeDraft.selesai : '';
    const cleanNext = ISO_DATE_ONLY_RE.test(periodeDraft.mulai_berikutnya)
      ? periodeDraft.mulai_berikutnya
      : '';

    if (cleanMulai && cleanSelesai && cleanSelesai < cleanMulai) {
      showAlert?.('Tanggal akhir semester tidak boleh sebelum tanggal mulai.', 'error');
      return;
    }

    const nextPeriode = {
      ...semesterConfig.periode,
      [String(aktifSmt)]: {
        mulai: cleanMulai,
        selesai: cleanSelesai,
        mulai_berikutnya: cleanNext,
        mode_override: ['auto', 'active', 'holiday'].includes(periodeDraft.mode_override)
          ? periodeDraft.mode_override
          : 'auto',
        pesan_libur: sanitizeSingle(periodeDraft.pesan_libur, 140),
      },
    };
    const ok = await saveFullSemesterConfig(
      { ...semesterConfig, periode: nextPeriode },
      `Periode Semester ${aktifSmt} disimpan.`
    );
    if (ok && isMountedRef.current) {
      setPeriodeDirty(false);
    }
  };

  const handleAddHoliday = async (e) => {
    e.preventDefault();
    const cleanDate = holidayDateInput.trim();
    const cleanNote = sanitizeSingle(holidayNoteInput, 100) || 'Hari Libur';
    if (!ISO_DATE_ONLY_RE.test(cleanDate)) {
      showAlert?.('Pilih tanggal libur yang valid.', 'error');
      return;
    }
    const existing = (semesterConfig.hari_libur || []).filter((h) => h.tanggal !== cleanDate);
    const ok = await saveFullSemesterConfig(
      { ...semesterConfig, hari_libur: [...existing, { tanggal: cleanDate, keterangan: cleanNote }] },
      'Tanggal libur ditambahkan.'
    );
    if (ok && isMountedRef.current) {
      setHolidayDateInput('');
      setHolidayNoteInput('');
    }
  };

  const handleRemoveHoliday = (tanggal) => {
    showConfirm?.(
      `Hapus tanggal libur ${tanggal}?`,
      async () => {
        const nextList = (semesterConfig.hari_libur || []).filter((h) => h.tanggal !== tanggal);
        await saveFullSemesterConfig(
          { ...semesterConfig, hari_libur: nextList },
          'Tanggal libur dihapus.'
        );
      },
      {
        title: 'Hapus Tanggal Libur?',
        variant: 'danger',
        targetLabel: tanggal,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);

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
  }, [mahasiswaList, accountFilter, deferredSearch]);

  const handleCopyDirectory = useCallback(async () => {
    const title = `*Direktori Mahasiswa ${kodeKelas} (${filteredList.length} Orang)*`;
    const lines =
      filteredList.length === 0
        ? ['Belum ada mahasiswa.']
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
    'w-full px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';
  const editInputCls =
    'w-full px-3 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-lg text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';

  const navTabs = isAdmin
    ? [
        { id: 'mhs', label: 'Mahasiswa', icon: Users },
        { id: 'akun', label: 'Akun & Kode', icon: KeyRound },
        { id: 'settings', label: 'Semester', icon: Settings },
      ]
    : [
        { id: 'mhs', label: 'Mahasiswa', icon: Users },
        { id: 'akun', label: 'Akun & Kode', icon: KeyRound },
      ];

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-widget)]">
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
            {navTabs.map((tab) => {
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

        <span className="badge-info text-xs font-extrabold px-3 py-1 rounded-full w-fit tabular-nums">
          {kodeKelas} • SMT {aktifSmt}
        </span>
      </div>

      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline. Perubahan data mahasiswa &amp; semester menunggu koneksi aktif.</span>
        </div>
      )}

      {/* ==================== TAB 1 & 2: DATA MAHASISWA & VERIFIKASI KODE ==================== */}
      {(activeTab === 'mhs' || activeTab === 'akun') && (
        <div className="space-y-5">
          {activeTab === 'mhs' && canManageRoster && (
            <form
              onSubmit={handleTambah}
              className="surface-sub p-5 rounded-2xl space-y-3.5"
            >
              <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
                Tambah Mahasiswa ({kodeKelas})
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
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
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    NIM *
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={nim}
                    onChange={(e) => setNim(normalizeNim(e.target.value))}
                    placeholder="25101170xxxx"
                    className={`${inputCls} font-mono tabular-nums`}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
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
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Nickname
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
          )}

          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                {activeTab === 'akun' ? (
                  <ShieldCheck className="w-5 h-5" />
                ) : (
                  <GraduationCap className="w-5 h-5" />
                )}
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tabular-nums">
                  {activeTab === 'akun'
                    ? `Akun & Kode (${filteredList.length})`
                    : `Mahasiswa (${filteredList.length})`}
                </h3>
                {activeTab === 'akun' && (
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    Bagikan kode secara privat.
                  </p>
                )}
              </div>
            </div>

            {mahasiswaList.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="segmented-control" role="group" aria-label="Filter status akun">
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
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer tabular-nums ${
                        accountFilter === tab.id
                          ? 'bg-[var(--accent-royal)] text-white'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {tab.count > 0 && <span className="text-[10px]">({tab.count})</span>}
                    </button>
                  ))}
                </div>

                <div className="relative flex-1 sm:w-52">
                  <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    maxLength={80}
                    value={searchQuery}
                    aria-label="Cari mahasiswa berdasarkan NIM, nama, username, atau email"
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Cari NIM / nama / email..."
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

                <button
                  type="button"
                  onClick={handleCopyDirectory}
                  className={`${
                    copiedDirectory ? 'btn-success' : 'btn-primary tactile-btn'
                  } text-xs px-3.5 py-2`}
                >
                  {copiedDirectory ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Tersalin</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Salin</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          <span className="sr-only" aria-live="polite">
            {filteredList.length} mahasiswa ditampilkan
          </span>

          {loading ? (
            <div className="space-y-2.5" aria-hidden="true">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-16 rounded-2xl skeleton-shimmer" />
              ))}
            </div>
          ) : filteredList.length === 0 ? (
            <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              {mahasiswaList.length === 0 ? 'Belum ada mahasiswa.' : 'Data tidak ditemukan.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredList.map((item, idx) => {
                const isEditing = editingId === item.id && editDraft;
                const hasAccount = Boolean(item.userId);
                const isBusy = busyAkunId === item.id;
                const isGenerating = generatingCodeId === item.id;
                const actInfo = activationMap[String(item.id)] || null;
                const activeCode = !hasAccount ? actInfo?.kode_aktivasi || '' : '';
                const isCodeCopied = copiedCodeId === item.id;

                return (
                  <div
                    key={item.id}
                    className="surface-widget p-3.5 rounded-2xl hover:border-[var(--accent-royal-border)] transition-colors duration-150"
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 flex items-center gap-3">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center font-extrabold text-xs shrink-0 tabular-nums ${
                              hasAccount ? 'badge-success' : 'badge-indigo'
                            }`}
                          >
                            {item.no ?? idx + 1}
                          </div>

                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h4 className="font-extrabold text-[var(--text-primary)] text-sm truncate">
                                {item.nama}
                              </h4>

                              {(item.nickname || item.username) && (
                                <span className="badge-indigo text-[10.5px] font-bold px-2 py-0.5 rounded-full">
                                  @{item.nickname || item.username}
                                </span>
                              )}

                              <span
                                className={`inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                                  hasAccount ? 'badge-success' : 'badge-warning'
                                }`}
                              >
                                {hasAccount && <CheckCircle2 className="w-3 h-3" />}
                                <span>{hasAccount ? 'Aktif' : 'Belum Klaim'}</span>
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
                              <span className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--text-secondary)] tabular-nums">
                                <Hash className="w-3 h-3 text-[var(--accent-indigo)]" />
                                <span>{item.nim || '-'}</span>
                              </span>
                              {item.email && (
                                <span className="inline-flex items-center gap-1 truncate">
                                  <Mail className="w-3 h-3 text-[var(--accent-cyan)] shrink-0" />
                                  <span className="truncate">{item.email}</span>
                                </span>
                              )}
                              {!hasAccount && activeCode && (
                                <span className="badge-royal inline-flex items-center gap-1 px-2 py-0.5 rounded-lg font-mono text-[11px] font-extrabold tabular-nums">
                                  <KeyRound className="w-3 h-3" />
                                  <span>{activeCode}</span>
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
                                    disabled={isBusy || !isOnline}
                                    onClick={() => handleSendPasswordReset(item)}
                                    className="badge-warning active:scale-95 text-xs font-bold px-3 py-2 rounded-xl transition-transform duration-150 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                  >
                                    {isBusy ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <KeyRound className="w-3.5 h-3.5" />
                                    )}
                                    <span>Reset Sandi</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy || !isOnline}
                                  onClick={() => handleUnlinkAkun(item)}
                                  className="badge-danger active:scale-95 text-xs font-bold px-3 py-2 rounded-xl transition-transform duration-150 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                >
                                  {isBusy ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Unlink className="w-3.5 h-3.5" />
                                  )}
                                  <span>Unlink</span>
                                </button>
                              </>
                            ) : (
                              <>
                                {activeCode && (
                                  <button
                                    type="button"
                                    onClick={() => handleCopyActivationCode(item, activeCode)}
                                    className={`${
                                      isCodeCopied ? 'badge-success' : 'badge-royal'
                                    } active:scale-95 text-xs font-bold px-3 py-2 rounded-xl transition-transform duration-150 inline-flex items-center gap-1 cursor-pointer`}
                                  >
                                    {isCodeCopied ? (
                                      <Check className="w-3.5 h-3.5" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                    <span>{isCodeCopied ? 'Tersalin' : 'Salin Kode'}</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={isGenerating || !isOnline}
                                  onClick={() => handleGenerateActivationCode(item)}
                                  className="badge-warning active:scale-95 text-xs font-bold px-3 py-2 rounded-xl transition-transform duration-150 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                >
                                  {isGenerating ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : activeCode ? (
                                    <RefreshCw className="w-3.5 h-3.5" />
                                  ) : (
                                    <Sparkles className="w-3.5 h-3.5" />
                                  )}
                                  <span>{activeCode ? 'Reset Kode' : 'Buat Kode'}</span>
                                </button>
                              </>
                            )
                          ) : (
                            <>
                              {!hasAccount && activeCode && (
                                <button
                                  type="button"
                                  onClick={() => handleCopyActivationCode(item, activeCode)}
                                  title="Salin NIM & Kode Aktivasi"
                                  className={`${
                                    isCodeCopied ? 'badge-success' : 'badge-royal'
                                  } active:scale-95 text-xs font-bold px-2.5 h-9 rounded-xl transition-transform duration-150 inline-flex items-center gap-1 cursor-pointer`}
                                >
                                  {isCodeCopied ? (
                                    <Check className="w-3.5 h-3.5" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                  <span>{isCodeCopied ? 'Tersalin' : 'Kode'}</span>
                                </button>
                              )}

                              {!hasAccount && !activeCode && canManageRoster && (
                                <button
                                  type="button"
                                  disabled={isGenerating || !isOnline}
                                  onClick={() => handleGenerateActivationCode(item)}
                                  className="badge-royal active:scale-95 text-xs font-bold px-2.5 h-9 rounded-xl transition-transform duration-150 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                >
                                  {isGenerating ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <KeyRound className="w-3.5 h-3.5" />
                                  )}
                                  <span>Buat Kode</span>
                                </button>
                              )}

                              {canManageRoster && (
                                <button
                                  type="button"
                                  onClick={() => startEdit(item)}
                                  title="Edit mahasiswa"
                                  aria-label={`Edit ${item.nama}`}
                                  className="badge-warning active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer"
                                >
                                  <Edit3 className="w-4 h-4" />
                                </button>
                              )}

                              {isAdmin && (
                                <button
                                  type="button"
                                  disabled={!isOnline}
                                  onClick={() => handleHapus(item)}
                                  title="Hapus mahasiswa"
                                  aria-label={`Hapus ${item.nama}`}
                                  className="badge-danger active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="surface-sub space-y-3 p-3.5 rounded-xl">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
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
                              className={`${editInputCls} font-bold`}
                            />
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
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
                              className={`${editInputCls} font-mono font-bold tabular-nums`}
                            />
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Nama Lengkap
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_NAMA_LEN}
                              value={editDraft.nama}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, nama: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            />
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Nickname
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_NICK_LEN}
                              value={editDraft.nickname}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, nickname: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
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
                              className={editInputCls}
                            />
                          </div>

                          <div className="sm:col-span-2 lg:col-span-6">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Email Terdaftar
                            </label>
                            <input
                              type="email"
                              maxLength={100}
                              value={editDraft.email}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, email: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit || !isOnline}
                            onClick={() => handleSimpanEdit(item.id)}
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
                              setEditingId(null);
                              setEditDraft(null);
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

      {/* ==================== TAB 3: PENGATURAN SEMESTER, PERIODE & HARI LIBUR ==================== */}
      {activeTab === 'settings' && isAdmin && (
        <div className="space-y-5">
          <div className="surface-sub p-5 rounded-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <Settings className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[var(--text-primary)]">
                  Semester ({kodeKelas})
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Menentukan kode kelas, jadwal, tugas &amp; matkul default.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {daftarSemester.map((smt) => {
                const isActive = Number(smt) === Number(aktifSmt);
                return (
                  <div
                    key={smt}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border transition-colors duration-150 ${
                      isActive
                        ? 'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)]'
                        : 'bg-[var(--surface-1)] text-[var(--text-primary)] border-[var(--border-widget)] hover:border-[var(--accent-royal-border)]'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={savingSettings || isActive || !isOnline}
                      onClick={() =>
                        saveFullSemesterConfig(
                          { ...semesterConfig, aktif: smt },
                          `Semester aktif diubah ke Semester ${smt}.`
                        )
                      }
                      className="text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-default tabular-nums"
                    >
                      {isActive && <CheckCircle2 className="w-3.5 h-3.5" />}
                      <span>Semester {smt}</span>
                    </button>

                    {!isActive && daftarSemester.length > 1 && (
                      <button
                        type="button"
                        disabled={savingSettings || !isOnline}
                        onClick={() => handleRemoveSemester(smt)}
                        aria-label={`Hapus Semester ${smt}`}
                        className="w-6 h-6 rounded-full hover:bg-[var(--status-danger-bg)] text-[var(--text-muted)] hover:text-[var(--status-danger-text)] flex items-center justify-center transition-colors duration-150 cursor-pointer disabled:opacity-50"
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
                className="w-44 px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
              />
              <button
                type="submit"
                disabled={savingSettings || !newSemesterInput || !isOnline}
                className="btn-success tactile-btn px-4 py-2 text-xs font-extrabold"
              >
                {savingSettings ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>Tambah</span>
              </button>
            </form>
          </div>

          {/* Periode Semester & Auto-Libur */}
          <form
            onSubmit={handleSavePeriodeSemester}
            className="surface-sub p-5 rounded-2xl space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-indigo flex items-center justify-center shrink-0">
                <CalendarDays className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[var(--text-primary)]">
                  Periode &amp; Mode Libur (SMT {aktifSmt})
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Jadwal otomatis masuk Mode Libur setelah tanggal akhir semester terlewati.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Mulai Semester
                </label>
                <input
                  type="date"
                  value={periodeDraft.mulai}
                  onChange={(e) => updatePeriodeDraft({ mulai: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Akhir Semester
                </label>
                <input
                  type="date"
                  min={periodeDraft.mulai || undefined}
                  value={periodeDraft.selesai}
                  onChange={(e) => updatePeriodeDraft({ selesai: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Mulai SMT Berikutnya
                </label>
                <input
                  type="date"
                  value={periodeDraft.mulai_berikutnya}
                  onChange={(e) => updatePeriodeDraft({ mulai_berikutnya: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Mode Jadwal
                </label>
                <select
                  value={periodeDraft.mode_override}
                  onChange={(e) => updatePeriodeDraft({ mode_override: e.target.value })}
                  className={`${inputCls} font-bold`}
                >
                  <option value="auto">Otomatis (Sesuai Tanggal)</option>
                  <option value="active">Paksa Aktif</option>
                  <option value="holiday">Paksa Mode Libur</option>
                </select>
              </div>
              <div className="sm:col-span-2 lg:col-span-4">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Pesan Mode Libur (Opsional)
                </label>
                <input
                  type="text"
                  maxLength={140}
                  value={periodeDraft.pesan_libur}
                  onChange={(e) => updatePeriodeDraft({ pesan_libur: e.target.value })}
                  placeholder={`Masa Libur Semester ${aktifSmt}`}
                  className={inputCls}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={savingSettings || !isOnline}
              className="btn-primary tactile-btn px-4 py-2 text-xs font-extrabold"
            >
              {savingSettings ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>Simpan Periode</span>
            </button>
          </form>

          {/* Kalender Tanggal Merah / Hari Libur */}
          <div className="surface-sub p-5 rounded-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-warning flex items-center justify-center shrink-0">
                <Sun className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                  Hari Libur / Tanggal Merah ({(semesterConfig.hari_libur || []).length})
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Seluruh kelas pada tanggal ini otomatis ditandai libur lalu pulih keesokan harinya.
                </p>
              </div>
            </div>

            <form onSubmit={handleAddHoliday} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <input
                type="date"
                value={holidayDateInput}
                aria-label="Tanggal merah"
                onChange={(e) => setHolidayDateInput(e.target.value)}
                className={inputCls}
              />
              <input
                type="text"
                maxLength={100}
                value={holidayNoteInput}
                aria-label="Keterangan libur"
                onChange={(e) => setHolidayNoteInput(e.target.value)}
                placeholder="Keterangan (mis: Libur Nasional)"
                className={`${inputCls} sm:col-span-2`}
              />
              <button
                type="submit"
                disabled={savingSettings || !holidayDateInput || !isOnline}
                className="btn-success tactile-btn px-4 py-2 text-xs font-extrabold"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah</span>
              </button>
            </form>

            {(semesterConfig.hari_libur || []).length > 0 && (
              <div className="surface-widget divide-y divide-[var(--border-widget)] rounded-xl overflow-hidden">
                {semesterConfig.hari_libur.map((h) => (
                  <div
                    key={h.tanggal}
                    className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-[var(--accent-royal)] tabular-nums mr-2">
                        {h.tanggal}
                      </span>
                      <span className="font-bold text-[var(--text-primary)]">{h.keterangan}</span>
                    </div>
                    <button
                      type="button"
                      disabled={savingSettings || !isOnline}
                      onClick={() => handleRemoveHoliday(h.tanggal)}
                      aria-label={`Hapus libur ${h.tanggal}`}
                      className="badge-danger w-8 h-8 rounded-lg flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}