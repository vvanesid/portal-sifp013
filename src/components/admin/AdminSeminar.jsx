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
  normalizeEmail,
  parsePembicaraList,
  readStorageJson,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  writeStorageJson,
} from '../../utils/portalUtils';
import {
  ArrowLeft,
  CalendarClock,
  Check,
  Copy,
  Edit3,
  ExternalLink,
  Loader2,
  MapPin,
  Plus,
  Presentation,
  RefreshCw,
  Search,
  Trash2,
  User,
  Users,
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

function formatSafeDbError(err, fallbackMsg) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('row-level security') || msg.includes('permission') || msg.includes('42501')) {
    return `${fallbackMsg} (izin ditolak).`;
  }
  if (msg.includes('not-null') || msg.includes('23502')) {
    return 'Lengkapi kolom wajib terlebih dahulu.';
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

function addHoursToLocalInput(baseStr, hours) {
  const base = baseStr ? new Date(baseStr) : new Date();
  const safeBase = Number.isNaN(base.getTime()) ? new Date() : base;
  return toLocalInputString(new Date(safeBase.getTime() + hours * 60 * 60 * 1000));
}

function getDefaultSeminarRange() {
  const start = new Date();
  start.setDate(start.getDate() + 1);
  start.setHours(9, 0, 0, 0);
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);
  return {
    startStr: toLocalInputString(start),
    endStr: toLocalInputString(end),
  };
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
    link_daftar: sanitizeHttpUrl(row.link_daftar || '') || '',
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
      userRolesProp.some((r) => ['sekretaris', 'panitia'].includes(String(r?.role || '').toLowerCase()));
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

  const [seminarList, setSeminarList] = useState(() => readSeminarCache());
  const [loading, setLoading] = useState(
    () => readSeminarCache().length === 0 && isSupabaseConfigured
  );
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Filter & Pencarian
  const [filterState, setFilterState] = useState('all'); // 'all' | 'upcoming' | 'ended'
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [copiedId, setCopiedId] = useState(null);

  // Form Tambah Seminar (sinkron dengan SeminarBerandaWidget)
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
  const formTopRef = useRef(null);
  const copyTimerRef = useRef(null);
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Pembaruan status LIVE / Selesai tiap 60 detik saat tab aktif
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

  const broadcastSeminarSync = useCallback(() => {
    invalidateBerandaSeminarCache();
    emitPortalEvent(SEMINAR_EVENT_NAME);
    emitPortalEvent(PORTAL_EVENTS.KEGIATAN_UPDATED);
  }, []);

  const fetchSeminar = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const { data, error } = await supabase
        .from('seminar_workshop')
        .select(SEMINAR_SELECT_COLUMNS)
        .order('waktu_mulai', { ascending: true });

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
    if (!isSupabaseConfigured) return;
    if (!refreshRateLimiterRef.current.tryAcquire()) return;

    setRefreshing(true);
    try {
      await fetchSeminar();
    } finally {
      if (isMountedRef.current) setRefreshing(false);
    }
  }, [fetchSeminar]);

  useEffect(() => {
    fetchSeminar();

    const debouncedFetch = createDebouncedFn(() => fetchSeminar(), 300);

    const channel = isSupabaseConfigured
      ? supabase
          .channel(`admin-seminar-sync-${Date.now()}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'seminar_workshop' },
            debouncedFetch
          )
          .subscribe()
      : null;

    const handleStorage = (e) => {
      if (e.key === ADMIN_SEMINAR_CACHE_KEY && isMountedRef.current) {
        setSeminarList(readSeminarCache());
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      debouncedFetch.cancel();
      window.removeEventListener('storage', handleStorage);
      if (channel) supabase.removeChannel(channel);
    };
  }, [fetchSeminar]);

  const handleWaktuMulaiChange = (nextStartStr) => {
    setWaktuMulai(nextStartStr);
    if (!nextStartStr) return;

    const nextStartMs = new Date(nextStartStr).getTime();
    const prevStartMs = waktuMulai ? new Date(waktuMulai).getTime() : NaN;
    const prevEndMs = waktuSelesai ? new Date(waktuSelesai).getTime() : NaN;

    if (Number.isNaN(nextStartMs)) return;

    if (Number.isNaN(prevEndMs) || prevEndMs <= nextStartMs) {
      const preservedHours =
        !Number.isNaN(prevStartMs) && !Number.isNaN(prevEndMs) && prevEndMs > prevStartMs
          ? Math.max(1, (prevEndMs - prevStartMs) / (60 * 60 * 1000))
          : 2;
      setWaktuSelesai(addHoursToLocalInput(nextStartStr, preservedHours));
    }
  };

  const handleTambah = async (e) => {
    e.preventDefault();
    if (savingRef.current || !isSupabaseConfigured) return;

    const cleanJudul = sanitizeSingle(judul, MAX_JUDUL_LEN);
    if (!cleanJudul || !waktuMulai || !waktuSelesai) {
      showAlert?.('Judul, waktu mulai, dan waktu selesai wajib diisi.', 'error');
      return;
    }

    const startObj = new Date(waktuMulai);
    const endObj = new Date(waktuSelesai);
    if (Number.isNaN(startObj.getTime()) || Number.isNaN(endObj.getTime())) {
      showAlert?.('Format tanggal acara tidak valid.', 'error');
      return;
    }
    if (endObj <= startObj) {
      showAlert?.('Waktu selesai harus setelah waktu mulai.', 'error');
      return;
    }

    const rawLink = linkDaftar.trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink) : null;
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali http:// atau https://.', 'error');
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
            waktu_mulai: startObj.toISOString(),
            waktu_selesai: endObj.toISOString(),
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
      showAlert?.(formatSafeDbError(err, 'Gagal menyimpan acara.'), 'error');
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
    showAlert?.('Data disalin ke form. Sesuaikan jadwal lalu publikasikan.', 'sukses');
  };

  const startEdit = (item) => {
    setEditingId(item.id);
    setEditDraft({
      judul: item.judul || '',
      kategori: KATEGORI_SEMINAR.includes(item.kategori) ? item.kategori : 'Seminar',
      waktu_mulai: toLocalInputString(item.waktu_mulai),
      waktu_selesai: toLocalInputString(item.waktu_selesai || item.waktu_mulai),
      lokasi: item.lokasi || '',
      pembicara: item.pembicara || '',
      link_daftar: item.link_daftar || '',
      deskripsi: item.deskripsi || '',
    });
  };

  const handleEditStartSync = (nextStartStr) => {
    setEditDraft((prev) => {
      if (!prev) return prev;
      const nextStartMs = nextStartStr ? new Date(nextStartStr).getTime() : NaN;
      const prevStartMs = prev.waktu_mulai ? new Date(prev.waktu_mulai).getTime() : NaN;
      const prevEndMs = prev.waktu_selesai ? new Date(prev.waktu_selesai).getTime() : NaN;

      let nextEnd = prev.waktu_selesai;
      if (!Number.isNaN(nextStartMs) && (Number.isNaN(prevEndMs) || prevEndMs <= nextStartMs)) {
        const diffHours =
          !Number.isNaN(prevStartMs) && !Number.isNaN(prevEndMs) && prevEndMs > prevStartMs
            ? Math.max(1, (prevEndMs - prevStartMs) / (60 * 60 * 1000))
            : 2;
        nextEnd = addHoursToLocalInput(nextStartStr, diffHours);
      }
      return { ...prev, waktu_mulai: nextStartStr, waktu_selesai: nextEnd };
    });
  };

  const handleSimpanEdit = async (id) => {
    if (savingEditRef.current || !editDraft || !isSupabaseConfigured) return;

    const cleanJudul = sanitizeSingle(editDraft.judul, MAX_JUDUL_LEN);
    if (!cleanJudul || !editDraft.waktu_mulai || !editDraft.waktu_selesai) {
      showAlert?.('Judul, waktu mulai, dan waktu selesai wajib diisi.', 'error');
      return;
    }

    const startObj = new Date(editDraft.waktu_mulai);
    const endObj = new Date(editDraft.waktu_selesai);
    if (Number.isNaN(startObj.getTime()) || Number.isNaN(endObj.getTime())) {
      showAlert?.('Format waktu tidak valid.', 'error');
      return;
    }
    if (endObj <= startObj) {
      showAlert?.('Waktu selesai harus setelah waktu mulai.', 'error');
      return;
    }

    const rawLink = String(editDraft.link_daftar || '').trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink) : null;
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali http:// atau https://.', 'error');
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
          waktu_mulai: startObj.toISOString(),
          waktu_selesai: endObj.toISOString(),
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
      showAlert?.(formatSafeDbError(err, 'Gagal memperbarui acara.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapus = (item) => {
    if (!isSupabaseConfigured) return;
    showConfirm?.(
      `Hapus acara "${item.judul}" dari portal?`,
      async () => {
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
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus acara.'), 'error');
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
      const startObj = new Date(item.waktu_mulai);
      const endObj = new Date(item.waktu_selesai || item.waktu_mulai);
      const speakers = parsePembicaraList(item.pembicara);
      const safeUrl = sanitizeHttpUrl(item.link_daftar);

      const scheduleStr = !Number.isNaN(startObj.getTime())
        ? `${startObj.toLocaleDateString('id-ID', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })} • ${startObj.toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          })}${
            !Number.isNaN(endObj.getTime())
              ? ` - ${endObj.toLocaleTimeString('id-ID', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : ''
          } WIB`
        : '-';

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

  const inputCls =
    'w-full px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-sm text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-all';

  return (
    <div ref={formTopRef} className="animate-fade-in">
      <div className="flex items-center justify-between gap-2 mb-5">
        <button
          type="button"
          onClick={onBack}
          className="text-xs text-[#0B1324] font-bold flex items-center gap-1.5 bg-[#E8F0F8] hover:bg-[#0A1326] hover:text-[#7DD3FC] border border-[#B8CCE0] px-3.5 py-2 rounded-xl w-fit transition-all duration-200 active:scale-[0.98] group cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Menu Admin</span>
        </button>

        <button
          type="button"
          disabled={refreshing}
          onClick={handleManualRefresh}
          aria-label="Muat ulang daftar seminar"
          className="p-2 rounded-xl bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#334155] hover:text-[#0B1324] border border-[#D3E1F0] transition cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-[#0EA5E9]' : ''}`} />
        </button>
      </div>

      <form
        onSubmit={handleTambah}
        className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] mb-6 space-y-3.5"
      >
        <h3 className="font-extrabold text-[#0B1324] text-sm">Tambah Seminar & Workshop</h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-bold text-[#334155] mb-1">Judul Acara *</label>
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
            <label className="block text-[11px] font-bold text-[#334155] mb-1">Kategori</label>
            <select
              value={kategori}
              onChange={(e) => setKategori(e.target.value)}
              className={`${inputCls} font-bold text-[#0369A1]`}
            >
              {KATEGORI_SEMINAR.map((kat) => (
                <option key={kat} value={kat}>
                  {kat}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
            <label className="block text-[11px] font-bold text-[#334155] mb-1">
              Waktu Mulai *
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
              <label className="block text-[11px] font-bold text-[#334155]">Waktu Selesai *</label>
              <div className="flex items-center gap-1">
                {[1.5, 2, 3].map((hrs) => (
                  <button
                    key={hrs}
                    type="button"
                    onClick={() => setWaktuSelesai(addHoursToLocalInput(waktuMulai, hrs))}
                    className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-white hover:bg-[#0A1326] text-[#0369A1] hover:text-[#7DD3FC] border border-[#B8CCE0] transition cursor-pointer"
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
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-[#334155] mb-1">Pembicara</label>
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
            <label className="block text-[11px] font-bold text-[#334155] mb-1">Link Daftar</label>
            <input
              type="url"
              value={linkDaftar}
              onChange={(e) => setLinkDaftar(e.target.value)}
              placeholder="https://..."
              className={inputCls}
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-4">
            <label className="block text-[11px] font-bold text-[#334155] mb-1">
              Deskripsi / Benefit (Opsional)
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

      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 shrink-0">
            <Presentation className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-lg font-extrabold text-[#0B1324] tabular-nums">
              Agenda Seminar ({sortedFilteredList.length})
            </h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Sinkron ke widget Seminar Beranda.
            </p>
          </div>
        </div>

        {seminarList.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl bg-[#F3F7FC] p-1 border border-[#D3E1F0]">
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
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer tabular-nums ${
                    filterState === tab.id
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
                aria-label="Cari seminar atau pembicara"
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari acara / pembicara..."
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
        )}
      </div>

      {loading ? (
        <div className="space-y-2.5 animate-pulse" aria-hidden="true">
          {[1, 2].map((n) => (
            <div key={n} className="h-24 rounded-2xl bg-[#E8F0F8]/70" />
          ))}
        </div>
      ) : sortedFilteredList.length === 0 ? (
        <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
          {seminarList.length === 0 ? 'Belum ada agenda seminar.' : 'Acara tidak ditemukan.'}
        </div>
      ) : (
        <div className="space-y-3">
          {sortedFilteredList.map((item, idx) => {
            const isEditing = editingId === item.id && editDraft;
            const runtimeState = getSeminarRuntimeState(item, nowMs);
            const isEnded = runtimeState === 'ended';
            const isLive = runtimeState === 'live';
            const startObj = new Date(item.waktu_mulai);
            const endObj = new Date(item.waktu_selesai || item.waktu_mulai);
            const speakers = parsePembicaraList(item.pembicara);
            const safeRegisterUrl = sanitizeHttpUrl(item.link_daftar);

            return (
              <div
                key={item.id}
                style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                className={`animate-card-enter card-elevated p-4 rounded-2xl border transition-colors ${
                  isLive
                    ? 'border-emerald-300 bg-emerald-50/35'
                    : isEnded
                    ? 'border-[#D3E1F0] opacity-75'
                    : 'border-[#D3E1F0] hover:border-[#38BDF8]/60'
                }`}
              >
                {!isEditing ? (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-extrabold bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40 px-2.5 py-0.5 rounded-full">
                          {item.kategori || 'Seminar'}
                        </span>

                        {isLive ? (
                          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                            <span className="w-2 h-2 rounded-full bg-emerald-600 animate-ping" />
                            <span>LIVE</span>
                          </span>
                        ) : isEnded ? (
                          <span className="text-[10.5px] font-extrabold bg-[#E8F0F8] text-[#64748B] border border-[#D3E1F0] px-2.5 py-0.5 rounded-full">
                            Selesai
                          </span>
                        ) : (
                          <span className="text-[10.5px] font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2.5 py-0.5 rounded-full">
                            Mendatang
                          </span>
                        )}
                      </div>

                      <h4 className="font-extrabold text-[#0B1324] text-sm">{item.judul}</h4>

                      {item.deskripsi && (
                        <p className="text-xs text-[#334155] line-clamp-2">{item.deskripsi}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-[#64748B]">
                        {!Number.isNaN(startObj.getTime()) && (
                          <span className="inline-flex items-center gap-1 font-semibold text-[#0B1324] tabular-nums">
                            <CalendarClock className="w-3.5 h-3.5 text-[#0EA5E9]" />
                            <span>
                              {startObj.toLocaleDateString('id-ID', {
                                weekday: 'short',
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              })}{' '}
                              •{' '}
                              {startObj.toLocaleTimeString('id-ID', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                              {!Number.isNaN(endObj.getTime()) &&
                                ` - ${endObj.toLocaleTimeString('id-ID', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}`}{' '}
                              WIB
                            </span>
                          </span>
                        )}

                        {item.lokasi && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-[#0369A1]" />
                            <span>{item.lokasi}</span>
                          </span>
                        )}

                        {speakers.length === 1 && (
                          <span className="inline-flex items-center gap-1 text-[#0B1324]">
                            <User className="w-3.5 h-3.5 text-[#64748B]" />
                            <span>
                              {speakers[0].nama}
                              {speakers[0].peran ? ` (${speakers[0].peran})` : ''}
                            </span>
                          </span>
                        )}

                        {speakers.length > 1 && (
                          <span className="inline-flex items-center gap-1 text-[#0B1324]">
                            <Users className="w-3.5 h-3.5 text-[#0EA5E9]" />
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
                            className="text-[#0369A1] hover:underline font-bold inline-flex items-center gap-1"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Link Daftar</span>
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 self-start sm:self-center shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopyInfo(item)}
                        title="Salin info acara"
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
                        <span className="hidden md:inline">
                          {copiedId === item.id ? 'Tersalin' : 'Salin'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDuplicateToForm(item)}
                        title="Duplikat ke form"
                        className="text-xs bg-[#F3F7FC] text-[#334155] border border-[#D3E1F0] font-bold px-2.5 py-1.5 rounded-xl hover:bg-[#0A1326] hover:text-[#7DD3FC] transition-colors inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span className="hidden lg:inline">Duplikat</span>
                      </button>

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
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 bg-[#E8F0F8]/75 p-3.5 rounded-xl border border-[#D3E1F0]">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] font-bold text-[#334155] mb-1">
                          Judul Acara
                        </label>
                        <input
                          type="text"
                          maxLength={MAX_JUDUL_LEN}
                          value={editDraft.judul}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, judul: e.target.value }))
                          }
                          className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[#334155] mb-1">
                          Kategori
                        </label>
                        <select
                          value={editDraft.kategori}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, kategori: e.target.value }))
                          }
                          className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0369A1]"
                        >
                          {KATEGORI_SEMINAR.map((kat) => (
                            <option key={kat} value={kat}>
                              {kat}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[#334155] mb-1">
                          Lokasi / Platform
                        </label>
                        <input
                          type="text"
                          maxLength={MAX_LOKASI_LEN}
                          value={editDraft.lokasi}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, lokasi: e.target.value }))
                          }
                          className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[#334155] mb-1">
                          Waktu Mulai
                        </label>
                        <input
                          type="datetime-local"
                          value={editDraft.waktu_mulai}
                          onChange={(e) => handleEditStartSync(e.target.value)}
                          className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[#334155] mb-1">
                          Waktu Selesai
                        </label>
                        <input
                          type="datetime-local"
                          min={editDraft.waktu_mulai || undefined}
                          value={editDraft.waktu_selesai}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, waktu_selesai: e.target.value }))
                          }
                          className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[#334155] mb-1">
                          Pembicara
                        </label>
                        <input
                          type="text"
                          maxLength={MAX_PEMBICARA_LEN}
                          value={editDraft.pembicara}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, pembicara: e.target.value }))
                          }
                          className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-[#334155] mb-1">
                          Link Daftar
                        </label>
                        <input
                          type="url"
                          value={editDraft.link_daftar}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, link_daftar: e.target.value }))
                          }
                          className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                        />
                      </div>

                      <div className="sm:col-span-2 lg:col-span-4">
                        <label className="block text-[10px] font-bold text-[#334155] mb-1">
                          Deskripsi
                        </label>
                        <input
                          type="text"
                          maxLength={MAX_DESK_LEN}
                          value={editDraft.deskripsi}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, deskripsi: e.target.value }))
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
  );
}