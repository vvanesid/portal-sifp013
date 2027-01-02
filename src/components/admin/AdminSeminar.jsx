import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';
import {
  PORTAL_EVENTS,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  getWibDateInfo,
  mapSupabaseError,
  normalizeEmail,
  parsePembicaraList,
  readStorageJson,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeStorageJson,
} from '../../utils/portalUtils';
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  Check,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  Loader2,
  MapPin,
  MoreVertical,
  Plus,
  Presentation,
  RefreshCw,
  Search,
  Trash2,
  User,
  Users,
  WifiOff,
  X,
} from 'lucide-react';

const ADMIN_SEMINAR_CACHE_KEY = 'sifp013_admin_seminar_cache_v3';
const LEGACY_ADMIN_SEMINAR_CACHE_KEY = 'sifp013_admin_seminar_cache_v2';
const BERANDA_SEMINAR_CACHE_KEYS = [
  'sifp013_seminar_beranda_v3',
  'sifp013_seminar_beranda_v2',
  'seminar_beranda_cache_v2',
];
const SEMINAR_EVENT_NAME = PORTAL_EVENTS.SEMINAR_UPDATED || 'sifp013-seminar-updated';
const SEMINAR_SELECT_COLUMNS =
  'id, judul, kategori, pembicara, lokasi, waktu_mulai, waktu_selesai, deskripsi, link_daftar, created_at';
const STRICT_MODE_JOIN_DELAY_MS = 60;

const KATEGORI_SEMINAR = ['Seminar', 'Workshop', 'Webinar', 'Lomba / Kompetisi'];
const MAX_JUDUL_LEN = 160;
const MAX_LOKASI_LEN = 140;
const MAX_PEMBICARA_LEN = 220;
const MAX_DESK_LEN = 450;

function sanitizeSingle(val, maxLen = 160) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: false });
}

function sanitizeMulti(val, maxLen = 450) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: true });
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

function addHoursToWibInput(baseStr, hours) {
  const baseIso = fromWibInputToIso(baseStr);
  const baseMs = baseIso ? new Date(baseIso).getTime() : Date.now();
  const safeMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  return toWibInputString(new Date(safeMs + hours * 60 * 60 * 1000));
}

function getDefaultSeminarRange() {
  const tomorrowMs = Date.now() + 24 * 60 * 60 * 1000;
  const tomorrowWibDate = getWibDateInfo(tomorrowMs).isoDate;
  const startStr = `${tomorrowWibDate}T09:00`;
  const endStr = `${tomorrowWibDate}T11:00`;
  return { startStr, endStr };
}

function formatSeminarScheduleWib(startInput, endInput) {
  if (!startInput) return '';
  const startObj = startInput instanceof Date ? startInput : new Date(startInput);
  if (Number.isNaN(startObj.getTime())) return '';

  const endObj = endInput ? (endInput instanceof Date ? endInput : new Date(endInput)) : null;
  const hasValidEnd = Boolean(endObj && !Number.isNaN(endObj.getTime()));

  try {
    const datePart = new Intl.DateTimeFormat('id-ID', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Jakarta',
    }).format(startObj);
    const startTime = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Jakarta',
    }).format(startObj);
    const endTime = hasValidEnd
      ? new Intl.DateTimeFormat('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
          timeZone: 'Asia/Jakarta',
        }).format(endObj)
      : '';
    return `${datePart} • ${startTime}${endTime ? ` - ${endTime}` : ''} WIB`;
  } catch {
    return `${startObj.toLocaleDateString('id-ID', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })} • ${startObj.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    })}${
      hasValidEnd
        ? ` - ${endObj.toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          })}`
        : ''
    } WIB`;
  }
}

function getSeminarRuntimeState(item, nowMs = Date.now()) {
  const startMs = new Date(item?.waktu_mulai || 0).getTime();
  const endMs = new Date(item?.waktu_selesai || item?.waktu_mulai || 0).getTime();

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs <= 0) {
    return 'upcoming';
  }
  if (nowMs >= endMs) return 'ended';
  if (nowMs >= startMs && nowMs < endMs) return 'live';
  return 'upcoming';
}

function getSeminarCountdownLabel(waktuMulai, nowMs = Date.now()) {
  if (!waktuMulai) return 'Mendatang';
  const startMs = new Date(waktuMulai).getTime();
  if (!Number.isFinite(startMs) || startMs <= 0) return 'Mendatang';

  const todayWib = getWibDateInfo(nowMs).isoDate;
  const startWib = getWibDateInfo(startMs).isoDate;
  const todayMidnight = new Date(`${todayWib}T00:00:00+07:00`).getTime();
  const startMidnight = new Date(`${startWib}T00:00:00+07:00`).getTime();
  const diffDays = Math.round((startMidnight - todayMidnight) / 86400000);

  if (diffDays <= 0) return 'Hari Ini';
  if (diffDays === 1) return 'Besok';
  return `H-${diffDays}`;
}

function normalizeSeminarRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined) return null;

  return {
    id: String(row.id),
    judul: sanitizeSingle(row.judul || 'Seminar Akademik', MAX_JUDUL_LEN),
    kategori: KATEGORI_SEMINAR.includes(row.kategori)
      ? row.kategori
      : sanitizeSingle(row.kategori || 'Seminar', 40) || 'Seminar',
    pembicara: sanitizeSingle(row.pembicara || '', MAX_PEMBICARA_LEN),
    lokasi: sanitizeSingle(row.lokasi || 'Online / Menyesuaikan', MAX_LOKASI_LEN),
    waktu_mulai: row.waktu_mulai || '',
    waktu_selesai: row.waktu_selesai || '',
    deskripsi: sanitizeMulti(row.deskripsi || '', MAX_DESK_LEN),
    link_daftar: sanitizeHttpUrl(row.link_daftar || '', { httpsOnly: true }) || '',
    created_at: row.created_at || null,
  };
}

function readSeminarCache() {
  removeStorageKey(LEGACY_ADMIN_SEMINAR_CACHE_KEY);
  const parsed = readStorageJson(ADMIN_SEMINAR_CACHE_KEY, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.map(normalizeSeminarRow).filter(Boolean);
}

function writeSeminarCache(list) {
  const clean = (Array.isArray(list) ? list : [])
    .map(normalizeSeminarRow)
    .filter(Boolean);
  writeStorageJson(ADMIN_SEMINAR_CACHE_KEY, clean);
}

function invalidateBerandaSeminarCache() {
  BERANDA_SEMINAR_CACHE_KEYS.forEach((key) => {
    removeStorageKey(key);
  });
}

async function verifySeminarAccess(isAdminProp, userRolesProp) {
  if (!isSupabaseConfigured) return false;

  const adminCheck = await verifyAuthorizedAdmin(supabase);
  if (adminCheck.authorized) return true;
  if (isAdminProp) return false;

  try {
    const { data, error } = await supabase.auth.getUser();
    const userEmail = normalizeEmail(data?.user?.email || '');
    if (error || !userEmail) return false;

    const hasLocalRole =
      Array.isArray(userRolesProp) &&
      userRolesProp.some((r) =>
        ['sekretaris', 'panitia'].includes(String(r?.role || '').toLowerCase())
      );
    if (!hasLocalRole) return false;

    const { data: roleRows, error: roleErr } = await supabase
      .from('user_roles')
      .select('id')
      .ilike('user_email', userEmail)
      .in('role', ['sekretaris', 'panitia'])
      .limit(1);

    return !roleErr && Array.isArray(roleRows) && roleRows.length > 0;
  } catch {
    return false;
  }
}

export default function AdminSeminar({
  isAdmin = false,
  userRoles = [],
  onBack,
  showAlert,
  showConfirm,
}) {
  const [initialRange] = useState(() => getDefaultSeminarRange());

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [seminarList, setSeminarList] = useState(() => readSeminarCache());
  const [loading, setLoading] = useState(
    () => readSeminarCache().length === 0 && isSupabaseConfigured
  );
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Filter, Pencarian & Menu Konteks ⋮
  const [filterState, setFilterState] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [copiedId, setCopiedId] = useState(null);
  const [openMenuId, setOpenMenuId] = useState(null);
  const [busyDeleteId, setBusyDeleteId] = useState('');

  // Form Tambah Seminar (WIB)
  const [judul, setJudul] = useState('');
  const [kategori, setKategori] = useState('Seminar');
  const [waktuMulai, setWaktuMulai] = useState(initialRange.startStr);
  const [waktuSelesai, setWaktuSelesai] = useState(initialRange.endStr);
  const [lokasi, setLokasi] = useState('');
  const [pembicara, setPembicara] = useState('');
  const [linkDaftar, setLinkDaftar] = useState('');
  const [deskripsi, setDeskripsi] = useState('');
  const [saving, setSaving] = useState(false);

  // Inline Edit Seminar
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const savingEditRef = useRef(false);
  const deletingRef = useRef(false);
  const formTopRef = useRef(null);
  const copyTimerRef = useRef(null);
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  const hasUnsavedChanges = Boolean(
    judul.trim() ||
      lokasi.trim() ||
      pembicara.trim() ||
      linkDaftar.trim() ||
      deskripsi.trim() ||
      editingId
  );

  // Validasi inline real-time untuk form tambah seminar (WIB)
  const inlineValidation = useMemo(() => {
    let timeError = '';
    const startIso = fromWibInputToIso(waktuMulai);
    const endIso = fromWibInputToIso(waktuSelesai);
    if (startIso && endIso) {
      const sMs = new Date(startIso).getTime();
      const eMs = new Date(endIso).getTime();
      if (!Number.isNaN(sMs) && !Number.isNaN(eMs) && eMs <= sMs) {
        timeError = 'Waktu selesai harus setelah waktu mulai.';
      }
    }

    const rawLink = linkDaftar.trim();
    const safeLink = rawLink ? sanitizeHttpUrl(rawLink, { httpsOnly: true }) : null;
    const linkError = rawLink && !safeLink ? 'Tautan wajib diawali https://.' : '';

    return {
      timeError,
      linkError,
      safeLink,
      hasError: Boolean(timeError || linkError),
    };
  }, [waktuMulai, waktuSelesai, linkDaftar]);

  const handleSafeBack = useCallback(() => {
    if (hasUnsavedChanges && typeof showConfirm === 'function') {
      showConfirm(
        'Ada perubahan seminar yang belum disimpan. Keluar dan buang perubahan?',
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
    if (!openMenuId) return undefined;
    const handleOutside = (e) => {
      if (!e.target.closest?.('[data-seminar-menu-root="true"]')) {
        setOpenMenuId(null);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openMenuId]);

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

  const broadcastSeminarSync = useCallback(() => {
    invalidateBerandaSeminarCache();
    emitPortalEvent(SEMINAR_EVENT_NAME);
    emitPortalEvent(PORTAL_EVENTS.KEGIATAN_UPDATED);
  }, []);

  const fetchSeminar = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('seminar_workshop')
          .select(SEMINAR_SELECT_COLUMNS)
          .order('waktu_mulai', { ascending: true })
      );

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      if (!error && Array.isArray(data)) {
        const normalized = data.map(normalizeSeminarRow).filter(Boolean);
        setSeminarList(normalized);
        writeSeminarCache(normalized);
      }
    } catch {
      // Pertahankan cache lokal saat gangguan koneksi
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const handleManualRefresh = useCallback(async () => {
    if (!isSupabaseConfigured || !isOnline) return;
    if (!refreshRateLimiterRef.current.tryAcquire()) return;

    setRefreshing(true);
    try {
      await fetchSeminar();
    } finally {
      if (isMountedRef.current) setRefreshing(false);
    }
  }, [isOnline, fetchSeminar]);

  useEffect(() => {
    fetchSeminar();

    const debouncedFetch = createDebouncedFn(() => fetchSeminar(), 300);

    let cancelled = false;
    let channel = null;

    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          channel = supabase
            .channel(`admin-seminar-sync-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'seminar_workshop' },
              debouncedFetch
            )
            .subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const handleStorage = (e) => {
      if (e.key === ADMIN_SEMINAR_CACHE_KEY && isMountedRef.current) {
        setSeminarList(readSeminarCache());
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
  }, [fetchSeminar]);

  const handleWaktuMulaiChange = (nextStartStr) => {
    setWaktuMulai(nextStartStr);
    if (!nextStartStr) return;

    const nextStartIso = fromWibInputToIso(nextStartStr);
    const prevStartIso = fromWibInputToIso(waktuMulai);
    const prevEndIso = fromWibInputToIso(waktuSelesai);

    const nextStartMs = nextStartIso ? new Date(nextStartIso).getTime() : NaN;
    const prevStartMs = prevStartIso ? new Date(prevStartIso).getTime() : NaN;
    const prevEndMs = prevEndIso ? new Date(prevEndIso).getTime() : NaN;

    if (Number.isNaN(nextStartMs)) return;

    if (Number.isNaN(prevEndMs) || prevEndMs <= nextStartMs) {
      const preservedHours =
        !Number.isNaN(prevStartMs) && !Number.isNaN(prevEndMs) && prevEndMs > prevStartMs
          ? Math.max(1, (prevEndMs - prevStartMs) / (60 * 60 * 1000))
          : 2;
      setWaktuSelesai(addHoursToWibInput(nextStartStr, preservedHours));
    }
  };

  const handleTambah = async (e) => {
    e.preventDefault();
    if (savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Publikasikan seminar saat koneksi aktif.', 'warning');
      return;
    }

    const cleanJudul = sanitizeSingle(judul, MAX_JUDUL_LEN);
    if (!cleanJudul || !waktuMulai || !waktuSelesai) {
      showAlert?.('Judul, waktu mulai, dan waktu selesai wajib diisi.', 'error');
      return;
    }

    const startIso = fromWibInputToIso(waktuMulai);
    const endIso = fromWibInputToIso(waktuSelesai);
    if (!startIso || !endIso) {
      showAlert?.('Format tanggal acara tidak valid.', 'error');
      return;
    }
    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      showAlert?.('Waktu selesai harus setelah waktu mulai.', 'error');
      return;
    }

    const rawLink = linkDaftar.trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink, { httpsOnly: true }) : null;
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali https://.', 'error');
      return;
    }

    // Dokumen 2: kolom lokasi bertipe text NOT NULL tanpa default
    const cleanLokasi = sanitizeSingle(lokasi, MAX_LOKASI_LEN) || 'Online / Menyesuaikan';
    const cleanKategori = KATEGORI_SEMINAR.includes(kategori) ? kategori : 'Seminar';

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifySeminarAccess(isAdmin, userRoles);
      if (!allowed) {
        showAlert?.('Akses ditolak. Khusus Admin, Sekretaris, atau Panitia.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('seminar_workshop')
        .insert([
          {
            judul: cleanJudul,
            kategori: cleanKategori,
            waktu_mulai: startIso,
            waktu_selesai: endIso,
            lokasi: cleanLokasi,
            pembicara: sanitizeSingle(pembicara, MAX_PEMBICARA_LEN) || null,
            link_daftar: safeUrl,
            deskripsi: sanitizeMulti(deskripsi, MAX_DESK_LEN) || null,
          },
        ])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setJudul('');
        setLokasi('');
        setPembicara('');
        setLinkDaftar('');
        setDeskripsi('');
      }
      await fetchSeminar();
      broadcastSeminarSync();
      showAlert?.('Acara dipublikasikan ke Beranda.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menyimpan acara.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleDuplicateToForm = (item) => {
    const fresh = getDefaultSeminarRange();
    setJudul(item.judul || '');
    setKategori(KATEGORI_SEMINAR.includes(item.kategori) ? item.kategori : 'Seminar');
    setWaktuMulai(fresh.startStr);
    setWaktuSelesai(fresh.endStr);
    setLokasi(item.lokasi || '');
    setPembicara(item.pembicara || '');
    setLinkDaftar(item.link_daftar || '');
    setDeskripsi(item.deskripsi || '');
    formTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    showAlert?.('Data disalin ke form.', 'sukses');
  };

  const startEdit = (item) => {
    setEditingId(item.id);
    setEditDraft({
      judul: item.judul || '',
      kategori: KATEGORI_SEMINAR.includes(item.kategori) ? item.kategori : 'Seminar',
      waktu_mulai: toWibInputString(item.waktu_mulai),
      waktu_selesai: toWibInputString(item.waktu_selesai || item.waktu_mulai),
      lokasi: item.lokasi || '',
      pembicara: item.pembicara || '',
      link_daftar: item.link_daftar || '',
      deskripsi: item.deskripsi || '',
    });
  };

  const handleEditStartSync = (nextStartStr) => {
    setEditDraft((prev) => {
      if (!prev) return prev;
      const nextStartIso = fromWibInputToIso(nextStartStr);
      const prevStartIso = fromWibInputToIso(prev.waktu_mulai);
      const prevEndIso = fromWibInputToIso(prev.waktu_selesai);

      const nextStartMs = nextStartIso ? new Date(nextStartIso).getTime() : NaN;
      const prevStartMs = prevStartIso ? new Date(prevStartIso).getTime() : NaN;
      const prevEndMs = prevEndIso ? new Date(prevEndIso).getTime() : NaN;

      let nextEnd = prev.waktu_selesai;
      if (!Number.isNaN(nextStartMs) && (Number.isNaN(prevEndMs) || prevEndMs <= nextStartMs)) {
        const diffHours =
          !Number.isNaN(prevStartMs) && !Number.isNaN(prevEndMs) && prevEndMs > prevStartMs
            ? Math.max(1, (prevEndMs - prevStartMs) / (60 * 60 * 1000))
            : 2;
        nextEnd = addHoursToWibInput(nextStartStr, diffHours);
      }
      return { ...prev, waktu_mulai: nextStartStr, waktu_selesai: nextEnd };
    });
  };

  const handleSimpanEdit = async (id) => {
    if (savingEditRef.current || !editDraft || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan perubahan saat koneksi aktif.', 'warning');
      return;
    }

    const cleanJudul = sanitizeSingle(editDraft.judul, MAX_JUDUL_LEN);
    if (!cleanJudul || !editDraft.waktu_mulai || !editDraft.waktu_selesai) {
      showAlert?.('Judul, waktu mulai, dan waktu selesai wajib diisi.', 'error');
      return;
    }

    const startIso = fromWibInputToIso(editDraft.waktu_mulai);
    const endIso = fromWibInputToIso(editDraft.waktu_selesai);
    if (!startIso || !endIso) {
      showAlert?.('Format waktu tidak valid.', 'error');
      return;
    }
    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      showAlert?.('Waktu selesai harus setelah waktu mulai.', 'error');
      return;
    }

    const rawLink = String(editDraft.link_daftar || '').trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink, { httpsOnly: true }) : null;
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali https://.', 'error');
      return;
    }

    const cleanLokasi = sanitizeSingle(editDraft.lokasi, MAX_LOKASI_LEN) || 'Online / Menyesuaikan';
    const cleanKategori = KATEGORI_SEMINAR.includes(editDraft.kategori)
      ? editDraft.kategori
      : 'Seminar';

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const allowed = await verifySeminarAccess(isAdmin, userRoles);
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('seminar_workshop')
        .update({
          judul: cleanJudul,
          kategori: cleanKategori,
          waktu_mulai: startIso,
          waktu_selesai: endIso,
          lokasi: cleanLokasi,
          pembicara: sanitizeSingle(editDraft.pembicara, MAX_PEMBICARA_LEN) || null,
          link_daftar: safeUrl,
          deskripsi: sanitizeMulti(editDraft.deskripsi, MAX_DESK_LEN) || null,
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
      await fetchSeminar();
      broadcastSeminarSync();
      showAlert?.('Acara diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui acara.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapus = (item) => {
    if (!isSupabaseConfigured || deletingRef.current) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus acara saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus acara "${item.judul}" dari portal?`,
      async () => {
        if (deletingRef.current) return;
        deletingRef.current = true;
        setBusyDeleteId(String(item.id));
        try {
          const allowed = await verifySeminarAccess(isAdmin, userRoles);
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('seminar_workshop')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }

          await fetchSeminar();
          broadcastSeminarSync();
          showAlert?.('Acara dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus acara.'), 'error');
        } finally {
          deletingRef.current = false;
          if (isMountedRef.current) setBusyDeleteId('');
        }
      },
      {
        title: 'Hapus Acara?',
        variant: 'danger',
        targetLabel: item.judul,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const handleCopyInfo = useCallback(
    async (item) => {
      const speakers = parsePembicaraList(item.pembicara);
      const safeUrl = sanitizeHttpUrl(item.link_daftar, { httpsOnly: true });
      const scheduleStr =
        formatSeminarScheduleWib(item.waktu_mulai, item.waktu_selesai || item.waktu_mulai) || '-';

      const lines = [
        `*[${item.kategori || 'Seminar'}] ${item.judul}*`,
        `Waktu: ${scheduleStr}`,
        item.lokasi ? `Lokasi: ${item.lokasi}` : null,
        speakers.length > 0
          ? `Pembicara: ${speakers
              .map((s) => (s.peran ? `${s.nama} (${s.peran})` : s.nama))
              .join(', ')}`
          : null,
        safeUrl ? `Daftar: ${safeUrl}` : null,
      ].filter(Boolean);

      const ok = await copyToClipboard(lines.join('\n'));
      if (!ok) {
        showAlert?.('Gagal menyalin.', 'error');
        return;
      }

      setCopiedId(item.id);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setCopiedId(null);
      }, 2000);
      showAlert?.('Info acara disalin.', 'sukses');
    },
    [showAlert]
  );

  const { counts, sortedFilteredList } = useMemo(() => {
    let upcoming = 0;
    let ended = 0;

    for (let i = 0; i < seminarList.length; i += 1) {
      const state = getSeminarRuntimeState(seminarList[i], nowMs);
      if (state === 'ended') ended += 1;
      else upcoming += 1;
    }

    const q = deferredSearch.trim().toLowerCase();
    const filtered = seminarList
      .filter((item) => {
        const state = getSeminarRuntimeState(item, nowMs);
        if (filterState === 'upcoming' && state === 'ended') return false;
        if (filterState === 'ended' && state !== 'ended') return false;

        if (!q) return true;
        return (
          String(item.judul || '').toLowerCase().includes(q) ||
          String(item.kategori || '').toLowerCase().includes(q) ||
          String(item.lokasi || '').toLowerCase().includes(q) ||
          String(item.pembicara || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const stateA = getSeminarRuntimeState(a, nowMs) === 'ended' ? 1 : 0;
        const stateB = getSeminarRuntimeState(b, nowMs) === 'ended' ? 1 : 0;
        if (stateA !== stateB) return stateA - stateB;
        const tA = new Date(a.waktu_mulai || 0).getTime() || 0;
        const tB = new Date(b.waktu_mulai || 0).getTime() || 0;
        return stateA === 0 ? tA - tB : tB - tA;
      });

    return {
      counts: { all: seminarList.length, upcoming, ended },
      sortedFilteredList: filtered,
    };
  }, [seminarList, filterState, deferredSearch, nowMs]);

  const previewStartIso = fromWibInputToIso(waktuMulai);
  const previewEndIso = fromWibInputToIso(waktuSelesai);
  const previewCountdown = getSeminarCountdownLabel(previewStartIso, nowMs);
  const previewScheduleStr = formatSeminarScheduleWib(previewStartIso, previewEndIso);

  const inputCls =
    'w-full px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';
  const editInputCls =
    'w-full px-3 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-lg text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';

  return (
    <div ref={formTopRef} className="animate-fade-in space-y-5">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-2 pb-3.5 border-b border-[var(--border-widget)]">
        <button
          type="button"
          onClick={handleSafeBack}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>

        <button
          type="button"
          disabled={refreshing || !isOnline}
          onClick={handleManualRefresh}
          aria-label="Segarkan daftar seminar"
          title="Segarkan"
          className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw
            className={`w-4 h-4 ${refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''}`}
          />
        </button>
      </div>

      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline. Perubahan seminar menunggu koneksi aktif.</span>
        </div>
      )}

      {/* Form Tambah Seminar */}
      <form
        onSubmit={handleTambah}
        className="surface-sub p-5 rounded-2xl space-y-3.5"
      >
        <h3 className="font-extrabold text-[var(--text-primary)] text-sm">Seminar Baru (WIB)</h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
              Judul Acara *
            </label>
            <input
              type="text"
              maxLength={MAX_JUDUL_LEN}
              value={judul}
              onChange={(e) => setJudul(e.target.value)}
              placeholder="Seminar Nasional AI & Cloud"
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
              Kategori
            </label>
            <select
              value={kategori}
              onChange={(e) => setKategori(e.target.value)}
              className={`${inputCls} font-bold`}
            >
              {KATEGORI_SEMINAR.map((kat) => (
                <option key={kat} value={kat}>
                  {kat}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
              Lokasi / Platform
            </label>
            <input
              type="text"
              maxLength={MAX_LOKASI_LEN}
              value={lokasi}
              onChange={(e) => setLokasi(e.target.value)}
              placeholder="Auditorium Viktor / Zoom"
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
              Waktu Mulai (WIB) *
            </label>
            <input
              type="datetime-local"
              value={waktuMulai}
              onChange={(e) => handleWaktuMulaiChange(e.target.value)}
              className={inputCls}
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-1 mb-1">
              <label className="block text-[11px] font-bold text-[var(--text-secondary)]">
                Waktu Selesai (WIB) *
              </label>
              <div className="flex items-center gap-1">
                {[1.5, 2, 3].map((hrs) => (
                  <button
                    key={hrs}
                    type="button"
                    onClick={() => setWaktuSelesai(addHoursToWibInput(waktuMulai, hrs))}
                    className="badge-royal text-[10px] font-extrabold px-1.5 py-0.5 rounded-md transition-colors duration-150 cursor-pointer"
                  >
                    +{hrs}j
                  </button>
                ))}
              </div>
            </div>
            <input
              type="datetime-local"
              min={waktuMulai || undefined}
              value={waktuSelesai}
              onChange={(e) => setWaktuSelesai(e.target.value)}
              className={`${inputCls} ${
                inlineValidation.timeError ? 'border-[var(--status-danger-text)]' : ''
              }`}
            />
            {inlineValidation.timeError && (
              <p className="mt-1 text-[11px] font-semibold text-[var(--status-danger-text)] inline-flex items-center gap-1">
                <AlertCircle className="w-3 h-3 shrink-0" />
                <span>{inlineValidation.timeError}</span>
              </p>
            )}
          </div>

          <div>
            <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
              Pembicara
            </label>
            <input
              type="text"
              maxLength={MAX_PEMBICARA_LEN}
              value={pembicara}
              onChange={(e) => setPembicara(e.target.value)}
              placeholder="Nama (Peran), pisahkan koma"
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
              Link Daftar (HTTPS)
            </label>
            <input
              type="url"
              value={linkDaftar}
              onChange={(e) => setLinkDaftar(e.target.value)}
              placeholder="https://..."
              className={`${inputCls} ${
                inlineValidation.linkError ? 'border-[var(--status-danger-text)]' : ''
              }`}
            />
            {inlineValidation.linkError && (
              <p className="mt-1 text-[11px] font-semibold text-[var(--status-danger-text)] inline-flex items-center gap-1">
                <AlertCircle className="w-3 h-3 shrink-0" />
                <span>{inlineValidation.linkError}</span>
              </p>
            )}
          </div>

          <div className="sm:col-span-2 lg:col-span-4">
            <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
              Deskripsi / Benefit
            </label>
            <input
              type="text"
              maxLength={MAX_DESK_LEN}
              value={deskripsi}
              onChange={(e) => setDeskripsi(e.target.value)}
              placeholder="E-sertifikat, SKPI, doorprize, dll."
              className={inputCls}
            />
          </div>
        </div>

        {/* Pratinjau Kartu Sebelum Publikasi */}
        {judul.trim() && (
          <div className="surface-widget p-3.5 rounded-xl space-y-1.5 animate-fade-in">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] inline-flex items-center gap-1">
                <Eye className="w-3 h-3 text-[var(--accent-cyan)]" />
                <span>Pratinjau</span>
              </span>
              <div className="flex items-center gap-1.5">
                <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                  {kategori}
                </span>
                <span className="badge-royal text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                  {previewCountdown}
                </span>
              </div>
            </div>
            <p className="text-sm font-extrabold text-[var(--text-primary)]">
              {sanitizeSingle(judul, MAX_JUDUL_LEN)}
            </p>
            {deskripsi.trim() && (
              <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                {sanitizeMulti(deskripsi, MAX_DESK_LEN)}
              </p>
            )}
            <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
              {previewScheduleStr || 'Waktu belum diatur'} ·{' '}
              {sanitizeSingle(lokasi, MAX_LOKASI_LEN) || 'Online / Menyesuaikan'}
              {pembicara.trim() ? ` · ${sanitizeSingle(pembicara, MAX_PEMBICARA_LEN)}` : ''}
            </p>
          </div>
        )}

        <button
          type="submit"
          disabled={saving || inlineValidation.hasError || !isOnline}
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

      {/* Header Daftar & Filter */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
            <Presentation className="w-5 h-5" />
          </div>
          <h3 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tabular-nums">
            Seminar ({sortedFilteredList.length})
          </h3>
        </div>

        {seminarList.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="segmented-control" role="group" aria-label="Filter status seminar">
              {[
                { id: 'all', label: 'Semua', count: counts.all },
                { id: 'upcoming', label: 'Aktif', count: counts.upcoming },
                { id: 'ended', label: 'Selesai', count: counts.ended },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={filterState === tab.id}
                  onClick={() => setFilterState(tab.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer tabular-nums ${
                    filterState === tab.id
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
                aria-label="Cari seminar atau pembicara"
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari acara / pembicara..."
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
        )}
      </div>

      <span className="sr-only" aria-live="polite">
        {sortedFilteredList.length} seminar ditampilkan
      </span>

      {/* Daftar Seminar */}
      {loading ? (
        <div className="space-y-2.5" aria-hidden="true">
          {[1, 2].map((n) => (
            <div key={n} className="h-24 rounded-2xl skeleton-shimmer" />
          ))}
        </div>
      ) : sortedFilteredList.length === 0 ? (
        <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
          {seminarList.length === 0 ? 'Belum ada seminar.' : 'Tidak ditemukan.'}
        </div>
      ) : (
        <div className="space-y-3">
          {sortedFilteredList.map((item) => {
            const isEditing = editingId === item.id && editDraft;
            const runtimeState = getSeminarRuntimeState(item, nowMs);
            const isEnded = runtimeState === 'ended';
            const isLive = runtimeState === 'live';
            const countdownLabel = getSeminarCountdownLabel(item.waktu_mulai, nowMs);
            const scheduleDisplay = formatSeminarScheduleWib(
              item.waktu_mulai,
              item.waktu_selesai || item.waktu_mulai
            );
            const speakers = parsePembicaraList(item.pembicara);
            const safeRegisterUrl = sanitizeHttpUrl(item.link_daftar, { httpsOnly: true });
            const isMenuOpen = openMenuId === item.id;
            const isDeleting = busyDeleteId === String(item.id);

            return (
              <div
                key={item.id}
                className={`p-4 rounded-2xl border transition-colors duration-150 ${
                  isLive
                    ? 'surface-widget bg-[var(--status-success-bg)] border-[var(--status-success-border)] border-l-[3px] border-l-[var(--status-success-text)]'
                    : isEnded
                    ? 'bg-[var(--bg-muted)] border-[var(--border-widget)]'
                    : 'surface-widget hover:border-[var(--accent-royal-border)]'
                }`}
              >
                {!isEditing ? (
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1.5 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="badge-indigo text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                          {item.kategori || 'Seminar'}
                        </span>

                        {isLive ? (
                          <span className="badge-success inline-flex items-center gap-1.5 text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full">
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-success-text)] glow-dot-emerald" />
                            <span>LIVE</span>
                          </span>
                        ) : isEnded ? (
                          <span className="text-[10.5px] font-extrabold bg-[var(--surface-1)] text-[var(--text-muted)] border border-[var(--border-widget)] px-2.5 py-0.5 rounded-full">
                            Selesai
                          </span>
                        ) : (
                          <span className="badge-royal text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
                            {countdownLabel}
                          </span>
                        )}
                      </div>

                      <h4
                        className={`font-extrabold text-sm ${
                          isEnded ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {item.judul}
                      </h4>

                      {item.deskripsi && (
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                          {item.deskripsi}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[var(--text-muted)]">
                        {scheduleDisplay && (
                          <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)] tabular-nums">
                            <CalendarClock className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                            <span>{scheduleDisplay}</span>
                          </span>
                        )}

                        {item.lokasi && (
                          <span className="badge-indigo text-[10.5px] font-bold px-2 py-0.5 rounded-md inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3" />
                            <span>{item.lokasi}</span>
                          </span>
                        )}

                        {speakers.length === 1 && (
                          <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                            <User className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                            <span>
                              {speakers[0].nama}
                              {speakers[0].peran ? ` (${speakers[0].peran})` : ''}
                            </span>
                          </span>
                        )}

                        {speakers.length > 1 && (
                          <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                            <Users className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                            <span>
                              {speakers
                                .map((s) => (s.peran ? `${s.nama} (${s.peran})` : s.nama))
                                .join(', ')}
                            </span>
                          </span>
                        )}

                        {safeRegisterUrl && (
                          <a
                            href={safeRegisterUrl}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            className="text-[var(--accent-royal)] hover:underline font-bold inline-flex items-center gap-1"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Link Daftar</span>
                          </a>
                        )}
                      </div>
                    </div>

                    <div data-seminar-menu-root="true" className="relative shrink-0">
                      <button
                        type="button"
                        disabled={isDeleting}
                        aria-expanded={isMenuOpen}
                        aria-haspopup="menu"
                        aria-label={`Opsi acara ${item.judul}`}
                        title="Opsi"
                        onClick={() =>
                          setOpenMenuId((prev) => (prev === item.id ? null : item.id))
                        }
                        className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-royal)]" />
                        ) : (
                          <MoreVertical className="w-4 h-4" />
                        )}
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
                              setOpenMenuId(null);
                              handleCopyInfo(item);
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                          >
                            {copiedId === item.id ? (
                              <Check className="w-3.5 h-3.5 text-[var(--status-success-text)]" />
                            ) : (
                              <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                            )}
                            <span>{copiedId === item.id ? 'Tersalin' : 'Salin Info'}</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuId(null);
                              handleDuplicateToForm(item);
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                            <span>Duplikat</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuId(null);
                              startEdit(item);
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            disabled={!isOnline || isDeleting}
                            onClick={() => {
                              setOpenMenuId(null);
                              handleHapus(item);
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
                          Judul Acara
                        </label>
                        <input
                          type="text"
                          maxLength={MAX_JUDUL_LEN}
                          value={editDraft.judul}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, judul: e.target.value }))
                          }
                          className={`${editInputCls} font-bold`}
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                          Kategori
                        </label>
                        <select
                          value={editDraft.kategori}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, kategori: e.target.value }))
                          }
                          className={`${editInputCls} font-bold`}
                        >
                          {KATEGORI_SEMINAR.map((kat) => (
                            <option key={kat} value={kat}>
                              {kat}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                          Lokasi / Platform
                        </label>
                        <input
                          type="text"
                          maxLength={MAX_LOKASI_LEN}
                          value={editDraft.lokasi}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, lokasi: e.target.value }))
                          }
                          className={editInputCls}
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                          Waktu Mulai (WIB)
                        </label>
                        <input
                          type="datetime-local"
                          value={editDraft.waktu_mulai}
                          onChange={(e) => handleEditStartSync(e.target.value)}
                          className={editInputCls}
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                          Waktu Selesai (WIB)
                        </label>
                        <input
                          type="datetime-local"
                          min={editDraft.waktu_mulai || undefined}
                          value={editDraft.waktu_selesai}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, waktu_selesai: e.target.value }))
                          }
                          className={editInputCls}
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                          Pembicara
                        </label>
                        <input
                          type="text"
                          maxLength={MAX_PEMBICARA_LEN}
                          value={editDraft.pembicara}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, pembicara: e.target.value }))
                          }
                          className={editInputCls}
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                          Link Daftar (HTTPS)
                        </label>
                        <input
                          type="url"
                          value={editDraft.link_daftar}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, link_daftar: e.target.value }))
                          }
                          className={editInputCls}
                        />
                      </div>

                      <div className="sm:col-span-2 lg:col-span-4">
                        <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                          Deskripsi
                        </label>
                        <input
                          type="text"
                          maxLength={MAX_DESK_LEN}
                          value={editDraft.deskripsi}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, deskripsi: e.target.value }))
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
  );
}