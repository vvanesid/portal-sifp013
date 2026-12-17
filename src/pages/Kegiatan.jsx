import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  onPortalEvent,
  readSecureStorageJson,
  readStorageJson,
  sanitizeHttpUrl,
  sanitizePlainText,
  writeSecureStorageJson,
  writeStorageJson,
} from '../utils/portalUtils';
import {
  ArrowLeft,
  Tent,
  Wallet,
  Utensils,
  Users,
  MapPin,
  Calendar,
  Search,
  X,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  ChevronRight,
} from 'lucide-react';

const KEGIATAN_CACHE_KEY = 'sifp013_kegiatan_cache_v3';
const MAKRAB_INFO_CACHE_KEY = 'makrab_info_cache';
const MAKRAB_STATUS_CACHE_KEY = 'makrab_status_cache';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const STRICT_MODE_JOIN_DELAY_MS = 60;

const KEGIATAN_SELECT_COLUMNS = 'id, nama, deskripsi, ikon, status';
const MAKRAB_SELECT_COLUMNS = 'id, nama, status';
const KONSUMSI_SELECT_COLUMNS = 'id, namamenu, divisi, created_at';
const KOORDINATOR_SELECT_COLUMNS = 'id, posisi, nama';

const DEFAULT_MAKRAB_INFO = {
  waktu: 'Sabtu - Minggu (Menyesuaikan)',
  lokasi: 'Kawasan Wisata / Vila',
  status: 'On Progress',
};

function sanitizeIcon(rawIcon, fallback = '📌') {
  if (!rawIcon || typeof rawIcon !== 'string') return fallback;
  const trimmed = rawIcon.trim();
  if (!trimmed || /[\uE000-\uF8FF\uFFFD]/.test(trimmed)) return fallback;
  return trimmed.slice(0, 16);
}

function normalizeStatus(status) {
  if (!status) return null;
  const raw = String(status).trim();
  if (raw === 'Sedang Aktif') return 'On Progress';
  if (raw === 'Akan Datang') return 'Coming Soon';
  if (raw === 'Dibatalkan') return 'Cancelled';
  return sanitizePlainText(raw, { maxLen: 40 });
}

function normalizePaymentStatus(status) {
  const upper = sanitizePlainText(status || '', { maxLen: 30 }).toUpperCase();
  if (upper === 'LUNAS') return 'LUNAS';
  if (upper === 'DP 50%' || upper === 'DP') return 'DP 50%';
  return 'BELUM';
}

function normalizeKegiatanRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined) return null;
  return {
    id: String(row.id),
    nama: sanitizePlainText(row.nama || 'Kegiatan Kelas', { maxLen: 140 }),
    deskripsi: sanitizePlainText(row.deskripsi || '', { maxLen: 1000 }),
    ikon: sanitizeIcon(row.ikon, '📌'),
    status: normalizeStatus(row.status) || 'On Progress',
  };
}

function normalizeMakrabRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const nama = sanitizePlainText(row.nama || '', { maxLen: 140 });
  if (!nama) return null;
  return {
    id: String(row.id ?? nama),
    nama,
    status: normalizePaymentStatus(row.status),
  };
}

// Dokumen 2: Kolom konsumsi_makrab tersimpan di PostgreSQL dalam huruf kecil 'namamenu'
function normalizeKonsumsiRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const namaMenu = sanitizePlainText(
    row.namamenu || row.namaMenu || row.nama_menu || '',
    { maxLen: 140 }
  );
  if (!namaMenu) return null;
  return {
    id: String(row.id ?? namaMenu),
    namaMenu,
    divisi: sanitizePlainText(row.divisi || 'Panitia Konsumsi', { maxLen: 80 }),
  };
}

function normalizeKoordinatorRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const nama = sanitizePlainText(row.nama || '', { maxLen: 140 });
  if (!nama) return null;
  return {
    id: String(row.id ?? nama),
    posisi: sanitizePlainText(row.posisi || 'Koordinator', { maxLen: 100 }),
    nama,
  };
}

function normalizeMakrabInfo(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    waktu: sanitizePlainText(raw.waktu || DEFAULT_MAKRAB_INFO.waktu, { maxLen: 160 }),
    lokasi: sanitizePlainText(raw.lokasi || DEFAULT_MAKRAB_INFO.lokasi, { maxLen: 300 }),
    status: normalizeStatus(raw.status) || DEFAULT_MAKRAB_INFO.status,
  };
}

function getBadgeStyle(status) {
  switch (status) {
    case 'On Progress':
      return 'badge-royal';
    case 'Coming Soon':
      return 'badge-warning';
    case 'Selesai':
      return 'badge-success';
    case 'Cancelled':
      return 'badge-danger';
    default:
      return 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]';
  }
}

function readKegiatanCache() {
  const parsed = readSecureStorageJson(KEGIATAN_CACHE_KEY, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.cachedAt && Date.now() - Number(parsed.cachedAt) > CACHE_TTL_MS) {
    return null;
  }
  return {
    kegiatanList: Array.isArray(parsed.kegiatanList)
      ? parsed.kegiatanList.map(normalizeKegiatanRow).filter(Boolean)
      : [],
    makrabList: Array.isArray(parsed.makrabList)
      ? parsed.makrabList.map(normalizeMakrabRow).filter(Boolean)
      : [],
    konsumsiList: Array.isArray(parsed.konsumsiList)
      ? parsed.konsumsiList.map(normalizeKonsumsiRow).filter(Boolean)
      : [],
    koordinatorList: Array.isArray(parsed.koordinatorList)
      ? parsed.koordinatorList.map(normalizeKoordinatorRow).filter(Boolean)
      : [],
    makrabInfo: normalizeMakrabInfo(parsed.makrabInfo),
  };
}

function getInitialMakrabInfo(initialCache) {
  const cachedInfo =
    initialCache?.makrabInfo || readStorageJson(MAKRAB_INFO_CACHE_KEY, null);
  let cachedStatus = '';
  try {
    cachedStatus = localStorage.getItem(MAKRAB_STATUS_CACHE_KEY) || '';
  } catch {
    cachedStatus = '';
  }
  const resolvedStatus = normalizeStatus(cachedStatus || cachedInfo?.status);

  if (cachedInfo || resolvedStatus) {
    return {
      waktu: sanitizePlainText(cachedInfo?.waktu || DEFAULT_MAKRAB_INFO.waktu, { maxLen: 160 }),
      lokasi: sanitizePlainText(cachedInfo?.lokasi || DEFAULT_MAKRAB_INFO.lokasi, { maxLen: 300 }),
      status: resolvedStatus,
    };
  }

  return {
    waktu: DEFAULT_MAKRAB_INFO.waktu,
    lokasi: DEFAULT_MAKRAB_INFO.lokasi,
    status: null,
  };
}

export default function Kegiatan({ isModal = false, showAlert: propShowAlert = null }) {
  const portalCtx = usePortalData();
  const showAlert = propShowAlert || portalCtx?.showAlert || null;
  const aktifSmt = Number(portalCtx?.aktifSmt) || 3;
  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

  const initialCache = useMemo(() => readKegiatanCache(), []);
  const cacheMemoryRef = useRef(initialCache || {});

  const [view, setView] = useState('list');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [pembayaranSearch, setPembayaranSearch] = useState('');
  const deferredPembayaranSearch = useDeferredValue(pembayaranSearch);
  const [pembayaranStatusFilter, setPembayaranStatusFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('Semua');
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedRekap, setCopiedRekap] = useState(false);

  const [kegiatanList, setKegiatanList] = useState(() => initialCache?.kegiatanList || []);
  const [makrabList, setMakrabList] = useState(() => initialCache?.makrabList || []);
  const [konsumsiList, setKonsumsiList] = useState(() => initialCache?.konsumsiList || []);
  const [koordinatorList, setKoordinatorList] = useState(
    () => initialCache?.koordinatorList || []
  );
  const [makrabInfo, setMakrabInfo] = useState(() => getInitialMakrabInfo(initialCache));

  const isMountedRef = useRef(true);
  const lastFetchRef = useRef(0);
  const copyTimerRef = useRef(null);
  const seqRef = useRef({
    kegiatan: 0,
    makrab: 0,
    konsumsi: 0,
    koordinator: 0,
    makrabInfo: 0,
  });
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Penulisan cache atomik terenkripsi XOR (mencegah race condition antar-fetch paralel)
  const persistCachePatch = useCallback((patch) => {
    cacheMemoryRef.current = {
      ...cacheMemoryRef.current,
      ...patch,
      cachedAt: Date.now(),
    };
    writeSecureStorageJson(KEGIATAN_CACHE_KEY, cacheMemoryRef.current);
  }, []);

  const fetchKegiatanOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.kegiatan;

    try {
      const { data, error } = await supabase
        .from('kegiatan')
        .select(KEGIATAN_SELECT_COLUMNS)
        .order('nama', { ascending: true });

      if (!isMountedRef.current || seq !== seqRef.current.kegiatan || error) return;

      if (Array.isArray(data)) {
        const normalized = data.map(normalizeKegiatanRow).filter(Boolean);
        setKegiatanList(normalized);
        persistCachePatch({ kegiatanList: normalized });
      }
    } catch {
      // Pertahankan cache terakhir saat offline
    }
  }, [persistCachePatch]);

  const fetchMakrabOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.makrab;

    try {
      const { data, error } = await supabase
        .from('makrab')
        .select(MAKRAB_SELECT_COLUMNS)
        .order('nama', { ascending: true });

      if (!isMountedRef.current || seq !== seqRef.current.makrab || error) return;

      if (Array.isArray(data)) {
        const normalized = data.map(normalizeMakrabRow).filter(Boolean);
        setMakrabList(normalized);
        persistCachePatch({ makrabList: normalized });
      }
    } catch {
      // Pertahankan cache terakhir saat offline
    }
  }, [persistCachePatch]);

  const fetchKonsumsiOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.konsumsi;

    try {
      const { data, error } = await supabase
        .from('konsumsi_makrab')
        .select(KONSUMSI_SELECT_COLUMNS)
        .order('created_at', { ascending: true });

      if (!isMountedRef.current || seq !== seqRef.current.konsumsi || error) return;

      if (Array.isArray(data)) {
        const normalized = data.map(normalizeKonsumsiRow).filter(Boolean);
        setKonsumsiList(normalized);
        persistCachePatch({ konsumsiList: normalized });
      }
    } catch {
      // Pertahankan cache terakhir saat offline
    }
  }, [persistCachePatch]);

  const fetchKoordinatorOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.koordinator;

    try {
      const { data, error } = await supabase
        .from('koordinator_makrab')
        .select(KOORDINATOR_SELECT_COLUMNS)
        .order('posisi', { ascending: true });

      if (!isMountedRef.current || seq !== seqRef.current.koordinator || error) return;

      if (Array.isArray(data)) {
        const normalized = data.map(normalizeKoordinatorRow).filter(Boolean);
        setKoordinatorList(normalized);
        persistCachePatch({ koordinatorList: normalized });
      }
    } catch {
      // Pertahankan cache terakhir saat offline
    }
  }, [persistCachePatch]);

  const fetchMakrabInfoOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.makrabInfo;

    try {
      const { data, error } = await supabase
        .from('pengaturan')
        .select('data')
        .eq('id', 'makrab_info')
        .maybeSingle();

      if (!isMountedRef.current || seq !== seqRef.current.makrabInfo || error) return;

      const nextInfo = data?.data ? normalizeMakrabInfo(data.data) : DEFAULT_MAKRAB_INFO;
      if (!nextInfo) return;

      setMakrabInfo(nextInfo);
      persistCachePatch({ makrabInfo: nextInfo });
      writeStorageJson(MAKRAB_INFO_CACHE_KEY, nextInfo);
      try {
        localStorage.setItem(MAKRAB_STATUS_CACHE_KEY, nextInfo.status);
      } catch {
        // Abaikan jika storage penuh
      }
    } catch {
      // Pertahankan cache terakhir saat offline
    }
  }, [persistCachePatch]);

  const fetchAllKegiatan = useCallback(
    async (isManual = false) => {
      if (!isSupabaseConfigured) {
        if (isMountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
        return;
      }

      if (isManual) {
        if (!refreshRateLimiterRef.current.tryAcquire()) return;
        setRefreshing(true);
      }

      lastFetchRef.current = Date.now();
      await Promise.allSettled([
        fetchKegiatanOnly(),
        fetchMakrabOnly(),
        fetchKonsumsiOnly(),
        fetchKoordinatorOnly(),
        fetchMakrabInfoOnly(),
      ]);

      if (isMountedRef.current) {
        setLoading(false);
        if (isManual) setRefreshing(false);
      }
    },
    [
      fetchKegiatanOnly,
      fetchMakrabOnly,
      fetchKonsumsiOnly,
      fetchKoordinatorOnly,
      fetchMakrabInfoOnly,
    ]
  );

  useEffect(() => {
    fetchAllKegiatan(false);

    const debouncedKegiatan = createDebouncedFn(fetchKegiatanOnly, 300);
    const debouncedMakrab = createDebouncedFn(fetchMakrabOnly, 300);
    const debouncedKonsumsi = createDebouncedFn(fetchKonsumsiOnly, 300);
    const debouncedKoordinator = createDebouncedFn(fetchKoordinatorOnly, 300);
    const debouncedMakrabInfo = createDebouncedFn(fetchMakrabInfoOnly, 300);
    const debouncedAll = createDebouncedFn(() => fetchAllKegiatan(false), 350);

    let cancelled = false;
    let channel = null;

    const setupChannel = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return null;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      return supabase
        .channel(`public-kegiatan-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'kegiatan' },
          debouncedKegiatan
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'makrab' },
          debouncedMakrab
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'konsumsi_makrab' },
          debouncedKonsumsi
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'koordinator_makrab' },
          debouncedKoordinator
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'pengaturan', filter: 'id=eq.makrab_info' },
          debouncedMakrabInfo
        )
        .subscribe();
    };

    const joinTimer = window.setTimeout(() => {
      channel = setupChannel();
    }, STRICT_MODE_JOIN_DELAY_MS);

    const unsubKegiatanEvent = onPortalEvent(PORTAL_EVENTS.KEGIATAN_UPDATED, debouncedAll);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchAllKegiatan(false);
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handleStorageSync = (e) => {
      if (e.key === KEGIATAN_CACHE_KEY) {
        const synced = readKegiatanCache();
        if (!synced || !isMountedRef.current) return;
        cacheMemoryRef.current = synced;
        setKegiatanList(synced.kegiatanList);
        setMakrabList(synced.makrabList);
        setKonsumsiList(synced.konsumsiList);
        setKoordinatorList(synced.koordinatorList);
        if (synced.makrabInfo) setMakrabInfo(synced.makrabInfo);
      } else if (e.key === MAKRAB_STATUS_CACHE_KEY && e.newValue) {
        setMakrabInfo((prev) => ({ ...prev, status: normalizeStatus(e.newValue) }));
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedKegiatan.cancel();
      debouncedMakrab.cancel();
      debouncedKonsumsi.cancel();
      debouncedKoordinator.cancel();
      debouncedMakrabInfo.cancel();
      debouncedAll.cancel();
      unsubKegiatanEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [
    fetchAllKegiatan,
    fetchKegiatanOnly,
    fetchMakrabOnly,
    fetchKonsumsiOnly,
    fetchKoordinatorOnly,
    fetchMakrabInfoOnly,
  ]);

  const { totalDana, lunasCount, dpCount, belumBayarCount, participationPct } = useMemo(() => {
    let dana = 0;
    let lunas = 0;
    let dp = 0;
    let belum = 0;

    makrabList.forEach((item) => {
      if (item.status === 'LUNAS') {
        dana += 200000;
        lunas += 1;
      } else if (item.status === 'DP 50%') {
        dana += 100000;
        dp += 1;
      } else {
        belum += 1;
      }
    });

    const total = makrabList.length;
    const pct = total > 0 ? Math.round(((lunas + dp) / total) * 100) : 0;

    return {
      totalDana: dana,
      lunasCount: lunas,
      dpCount: dp,
      belumBayarCount: belum,
      participationPct: pct,
    };
  }, [makrabList]);

  const filteredMakrabList = useMemo(() => {
    const q = deferredPembayaranSearch.trim().toLowerCase();
    return makrabList.filter((item) => {
      if (pembayaranStatusFilter === 'LUNAS' && item.status !== 'LUNAS') return false;
      if (pembayaranStatusFilter === 'DP 50%' && item.status !== 'DP 50%') return false;
      if (
        pembayaranStatusFilter === 'BELUM' &&
        (item.status === 'LUNAS' || item.status === 'DP 50%')
      ) {
        return false;
      }
      if (!q) return true;
      return (item.nama || '').toLowerCase().includes(q);
    });
  }, [makrabList, deferredPembayaranSearch, pembayaranStatusFilter]);

  const handleCopyPembayaranWa = useCallback(async () => {
    if (filteredMakrabList.length === 0) return;

    const lines = [
      `*REKAP PEMBAYARAN MAKRAB ${kodeKelas}*`,
      `Dana Terkumpul: *Rp ${totalDana.toLocaleString('id-ID')}*`,
      `Lunas: ${lunasCount} | DP 50%: ${dpCount} | Belum: ${belumBayarCount}`,
      '',
      ...filteredMakrabList.map((item, idx) => {
        const st =
          item.status === 'LUNAS' || item.status === 'DP 50%' ? item.status : 'Belum Bayar';
        return `${idx + 1}. ${item.nama} — [${st}]`;
      }),
    ];

    const ok = await copyToClipboard(lines.join('\n'));
    if (!ok) {
      showAlert?.('Gagal menyalin rekap.', 'error');
      return;
    }

    setCopiedRekap(true);
    showAlert?.('Rekap pembayaran tersalin.', 'sukses');
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedRekap(false);
    }, 2200);
  }, [filteredMakrabList, kodeKelas, totalDana, lunasCount, dpCount, belumBayarCount, showAlert]);

  const makrabNormStatus = normalizeStatus(makrabInfo.status);

  const {
    isMakrabMatchSearch,
    onProgressList,
    comingSoonList,
    selesaiList,
    cancelledList,
    filterTabs,
  } = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();

    const matchMakrab =
      !q ||
      'malam keakraban (makrab)'.includes(q) ||
      'pembayaran, konsumsi, panitia & jadwal.'.includes(q);

    const searched = kegiatanList.filter((item) => {
      if (!q) return true;
      const nama = (item.nama || '').toLowerCase();
      const desk = (item.deskripsi || '').toLowerCase();
      return nama.includes(q) || desk.includes(q);
    });

    const onProg = searched.filter(
      (k) => (normalizeStatus(k.status) || 'On Progress') === 'On Progress'
    );
    const coming = searched.filter((k) => normalizeStatus(k.status) === 'Coming Soon');
    const selesai = searched.filter((k) => normalizeStatus(k.status) === 'Selesai');
    const cancelled = searched.filter((k) => normalizeStatus(k.status) === 'Cancelled');

    const tabs = [
      { id: 'Semua', label: 'Semua', count: (makrabNormStatus ? 1 : 0) + kegiatanList.length },
      {
        id: 'On Progress',
        label: 'On Progress',
        count:
          (makrabNormStatus === 'On Progress' ? 1 : 0) +
          kegiatanList.filter((k) => (normalizeStatus(k.status) || 'On Progress') === 'On Progress')
            .length,
      },
      {
        id: 'Coming Soon',
        label: 'Coming Soon',
        count:
          (makrabNormStatus === 'Coming Soon' ? 1 : 0) +
          kegiatanList.filter((k) => normalizeStatus(k.status) === 'Coming Soon').length,
      },
      {
        id: 'Selesai',
        label: 'Selesai',
        count:
          (makrabNormStatus === 'Selesai' ? 1 : 0) +
          kegiatanList.filter((k) => normalizeStatus(k.status) === 'Selesai').length,
      },
      {
        id: 'Cancelled',
        label: 'Cancelled',
        count:
          (makrabNormStatus === 'Cancelled' ? 1 : 0) +
          kegiatanList.filter((k) => normalizeStatus(k.status) === 'Cancelled').length,
      },
    ];

    return {
      isMakrabMatchSearch: matchMakrab,
      onProgressList: onProg,
      comingSoonList: coming,
      selesaiList: selesai,
      cancelledList: cancelled,
      filterTabs: tabs,
    };
  }, [deferredSearchQuery, kegiatanList, makrabNormStatus]);

  if (view === 'pembayaran') {
    return (
      <div className="space-y-4 animate-fade-in">
        <button
          type="button"
          onClick={() => {
            setView('makrab-menu');
            setCopiedRekap(false);
          }}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Menu Makrab</span>
        </button>

        <div className="surface-card rounded-2xl overflow-hidden">
          <div
            aria-hidden="true"
            className="h-[2.5px] w-full bg-gradient-to-r from-[#059669] via-[#34D399] to-[#38BDF8]"
          />

          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                Status Pembayaran
              </h2>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                <button
                  type="button"
                  aria-pressed={pembayaranStatusFilter === 'ALL'}
                  onClick={() => setPembayaranStatusFilter('ALL')}
                  className={`px-2.5 py-1 rounded-xl transition-colors duration-200 cursor-pointer tabular-nums ${
                    pembayaranStatusFilter === 'ALL'
                      ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Semua ({makrabList.length})
                </button>
                <button
                  type="button"
                  aria-pressed={pembayaranStatusFilter === 'LUNAS'}
                  onClick={() =>
                    setPembayaranStatusFilter((prev) => (prev === 'LUNAS' ? 'ALL' : 'LUNAS'))
                  }
                  className={`px-2.5 py-1 rounded-xl transition-all duration-200 cursor-pointer tabular-nums ${
                    pembayaranStatusFilter === 'LUNAS'
                      ? 'btn-success'
                      : 'badge-success hover:opacity-90'
                  }`}
                >
                  Lunas: {lunasCount}
                </button>
                <button
                  type="button"
                  aria-pressed={pembayaranStatusFilter === 'DP 50%'}
                  onClick={() =>
                    setPembayaranStatusFilter((prev) => (prev === 'DP 50%' ? 'ALL' : 'DP 50%'))
                  }
                  className={`px-2.5 py-1 rounded-xl transition-all duration-200 cursor-pointer tabular-nums ${
                    pembayaranStatusFilter === 'DP 50%'
                      ? 'btn-warning'
                      : 'badge-warning hover:opacity-90'
                  }`}
                >
                  DP 50%: {dpCount}
                </button>
                <button
                  type="button"
                  aria-pressed={pembayaranStatusFilter === 'BELUM'}
                  onClick={() =>
                    setPembayaranStatusFilter((prev) => (prev === 'BELUM' ? 'ALL' : 'BELUM'))
                  }
                  className={`px-2.5 py-1 rounded-xl transition-all duration-200 cursor-pointer tabular-nums ${
                    pembayaranStatusFilter === 'BELUM'
                      ? 'btn-danger'
                      : 'badge-danger hover:opacity-90'
                  }`}
                >
                  Belum: {belumBayarCount}
                </button>
              </div>
            </div>

            {makrabList.length > 0 && (
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    maxLength={80}
                    value={pembayaranSearch}
                    aria-label="Cari peserta pembayaran makrab"
                    onChange={(e) => setPembayaranSearch(e.target.value)}
                    placeholder="Cari nama peserta..."
                    className="w-full pl-9 pr-8 py-2 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                  />
                  {pembayaranSearch && (
                    <button
                      type="button"
                      onClick={() => setPembayaranSearch('')}
                      aria-label="Hapus pencarian"
                      className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors duration-200 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {filteredMakrabList.length > 0 && (
                  <button
                    type="button"
                    onClick={handleCopyPembayaranWa}
                    className={`${copiedRekap ? 'btn-success' : 'btn-primary'} px-3.5 py-2 text-xs shrink-0`}
                  >
                    {copiedRekap ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Tersalin</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Salin Rekap WA</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            )}

            <div className="surface-subcard overflow-x-auto rounded-2xl">
              <table className="min-w-full divide-y divide-[var(--border-subtle)]">
                <thead className="bg-[var(--bg-subtle)]">
                  <tr>
                    <th className="px-4 sm:px-5 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase w-16">
                      No
                    </th>
                    <th className="px-4 sm:px-5 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase">
                      Nama
                    </th>
                    <th className="px-4 sm:px-5 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                  {filteredMakrabList.length === 0 ? (
                    <tr>
                      <td
                        colSpan="3"
                        className="px-6 py-8 text-center text-xs text-[var(--text-muted)]"
                      >
                        {makrabList.length === 0
                          ? 'Belum ada peserta.'
                          : 'Peserta tidak ditemukan.'}
                      </td>
                    </tr>
                  ) : (
                    filteredMakrabList.map((item, idx) => (
                      <tr
                        key={item.id || idx}
                        style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                        className="animate-card-enter hover:bg-[var(--bg-subtle)] transition-colors duration-200"
                      >
                        <td className="px-4 sm:px-5 py-3 whitespace-nowrap text-xs text-[var(--text-muted)] tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="px-4 sm:px-5 py-3 whitespace-nowrap text-xs sm:text-sm font-bold text-[var(--text-primary)]">
                          {item.nama}
                        </td>
                        <td className="px-4 sm:px-5 py-3 whitespace-nowrap">
                          {item.status === 'LUNAS' ? (
                            <span className="badge-success px-2.5 py-0.5 inline-flex text-xs font-bold rounded-full">
                              LUNAS
                            </span>
                          ) : item.status === 'DP 50%' ? (
                            <span className="badge-warning px-2.5 py-0.5 inline-flex text-xs font-bold rounded-full">
                              DP 50%
                            </span>
                          ) : (
                            <span className="text-[var(--text-muted)] text-xs font-semibold">
                              Belum Bayar
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (view === 'konsumsi') {
    return (
      <div className="space-y-4 animate-fade-in">
        <button
          type="button"
          onClick={() => setView('makrab-menu')}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Menu Makrab</span>
        </button>

        <div className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
          <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
            Menu &amp; Konsumsi
          </h2>
          {konsumsiList.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">Menu konsumsi belum tersedia.</p>
          ) : (
            <ul className="space-y-2.5 text-sm">
              {konsumsiList.map((item, idx) => (
                <li
                  key={item.id || idx}
                  style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                  className="animate-card-enter surface-subcard p-3.5 rounded-xl flex justify-between items-center gap-2 transition-all duration-200"
                >
                  <span className="font-bold text-[var(--text-primary)] text-xs sm:text-sm inline-flex items-center gap-2">
                    <Utensils className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
                    <span>{item.namaMenu}</span>
                  </span>
                  <span className="badge-indigo text-xs font-bold px-2.5 py-0.5 rounded-full shrink-0">
                    {item.divisi}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }

  if (view === 'koordinator') {
    return (
      <div className="space-y-4 animate-fade-in">
        <button
          type="button"
          onClick={() => setView('makrab-menu')}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Menu Makrab</span>
        </button>

        <div className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
          <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
            Panitia &amp; Koordinator
          </h2>
          {koordinatorList.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">Data panitia belum tersedia.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {koordinatorList.map((item, idx) => (
                <div
                  key={item.id || idx}
                  style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                  className="animate-card-enter surface-subcard p-4 rounded-xl hover:border-[var(--accent-royal-border)] hover:-translate-y-0.5 transition-all duration-200"
                >
                  <span className="badge-indigo text-[10px] font-extrabold uppercase tracking-wide px-2 py-0.5 rounded-md inline-block">
                    {item.posisi}
                  </span>
                  <p className="text-sm text-[var(--text-primary)] font-extrabold mt-2">
                    {item.nama}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (view === 'lokasi') {
    const safeLocationUrl = sanitizeHttpUrl(makrabInfo.lokasi);

    return (
      <div className="space-y-4 animate-fade-in">
        <button
          type="button"
          onClick={() => setView('makrab-menu')}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Menu Makrab</span>
        </button>

        <div className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
          <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
            Waktu &amp; Tempat
          </h2>
          <div className="surface-subcard p-4 rounded-xl animate-card-enter">
            <h4 className="font-bold text-[var(--text-primary)] text-sm flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-[var(--accent-cyan)]" />
              <span>Waktu</span>
            </h4>
            <p className="text-sm text-[var(--text-secondary)] mt-1">{makrabInfo.waktu}</p>
          </div>
          <div
            style={{ animationDelay: '45ms' }}
            className="surface-subcard p-4 rounded-xl animate-card-enter"
          >
            <h4 className="font-bold text-[var(--text-primary)] text-sm flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-[var(--accent-indigo)]" />
              <span>Lokasi</span>
            </h4>
            {safeLocationUrl ? (
              <a
                href={safeLocationUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="btn-primary mt-2.5 text-xs px-3.5 py-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Buka Peta</span>
              </a>
            ) : (
              <p className="text-sm text-[var(--text-secondary)] mt-1">{makrabInfo.lokasi}</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (view === 'makrab-menu') {
    const headerStatusText = (makrabInfo.status || DEFAULT_MAKRAB_INFO.status).toUpperCase();

    return (
      <div className="space-y-4 animate-fade-in">
        <button
          type="button"
          onClick={() => setView('list')}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Daftar Kegiatan</span>
        </button>

        <div className="hero-pattern hero-glow-border rounded-2xl p-5 sm:p-6 text-white flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <span className="bg-gradient-to-r from-[#38BDF8] to-[#0284C7] text-white text-[10.5px] px-2.5 py-0.5 rounded-full font-extrabold">
              MAIN EVENT {kodeKelas} • {headerStatusText}
            </span>
            <h2 className="text-xl sm:text-2xl font-extrabold mt-2 text-white">
              Malam Keakraban Angkatan
            </h2>
            <p className="text-[#CBD5E1] text-xs sm:text-sm mt-1">
              Pembayaran, konsumsi, panitia &amp; jadwal.
            </p>
          </div>
          <div className="bg-white/10 backdrop-blur-md p-3.5 sm:p-4 rounded-xl border border-[#38BDF8]/35 text-center min-w-[185px] w-full sm:w-auto">
            <span className="text-[11px] text-[#CBD5E1] block">Dana Terkumpul</span>
            <span className="text-lg sm:text-xl font-extrabold text-[#38BDF8] tabular-nums">
              Rp {totalDana.toLocaleString('id-ID')}
            </span>
            {makrabList.length > 0 && (
              <>
                <span className="text-[10px] text-[#CBD5E1] block mt-0.5 tabular-nums">
                  {lunasCount + dpCount}/{makrabList.length} Peserta ({participationPct}%)
                </span>
                <div className="w-full h-1.5 bg-black/40 rounded-full overflow-hidden mt-2">
                  <div
                    className="h-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8] rounded-full transition-all duration-500"
                    style={{ width: `${participationPct}%` }}
                  />
                </div>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {[
            {
              id: 'pembayaran',
              title: 'Pembayaran',
              desc: 'Status lunas & DP 50%',
              iconCls: 'badge-success',
              Icon: Wallet,
              onClick: () => {
                setPembayaranSearch('');
                setPembayaranStatusFilter('ALL');
                setView('pembayaran');
              },
            },
            {
              id: 'konsumsi',
              title: 'Konsumsi',
              desc: 'Menu & logistik',
              iconCls: 'badge-warning',
              Icon: Utensils,
              onClick: () => setView('konsumsi'),
            },
            {
              id: 'koordinator',
              title: 'Koordinator',
              desc: 'PJ tiap divisi',
              iconCls: 'badge-indigo',
              Icon: Users,
              onClick: () => setView('koordinator'),
            },
            {
              id: 'lokasi',
              title: 'Lokasi & Waktu',
              desc: 'Jadwal & lokasi',
              iconCls: 'badge-info',
              Icon: MapPin,
              onClick: () => setView('lokasi'),
            },
          ].map((card, idx) => {
            const CardIcon = card.Icon;
            return (
              <button
                key={card.id}
                type="button"
                onClick={card.onClick}
                style={{ animationDelay: `${idx * 35}ms` }}
                className="animate-card-enter surface-card p-4 sm:p-5 rounded-2xl hover:border-[var(--accent-royal-border)] hover:-translate-y-0.5 hover:shadow-xs active:scale-[0.99] text-left transition-all duration-200 group cursor-pointer flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-xl ${card.iconCls} flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform duration-200`}
                  >
                    <CardIcon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-200 text-sm sm:text-base">
                      {card.title}
                    </h4>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">{card.desc}</p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-all duration-200 shrink-0" />
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const query = deferredSearchQuery.trim();

  const hasOnProgressItems =
    (isMakrabMatchSearch && makrabNormStatus === 'On Progress') || onProgressList.length > 0;
  const hasComingSoonItems =
    (isMakrabMatchSearch && makrabNormStatus === 'Coming Soon') || comingSoonList.length > 0;
  const hasSelesaiItems =
    (isMakrabMatchSearch && makrabNormStatus === 'Selesai') || selesaiList.length > 0;
  const hasCancelledItems =
    (isMakrabMatchSearch && makrabNormStatus === 'Cancelled') || cancelledList.length > 0;

  const showOnProgressSection =
    (statusFilter === 'Semua' || statusFilter === 'On Progress') &&
    (!query || hasOnProgressItems);
  const showComingSoonSection =
    (statusFilter === 'Semua' || statusFilter === 'Coming Soon') &&
    (!query || hasComingSoonItems);
  const showSelesaiSection =
    (statusFilter === 'Selesai' || (statusFilter === 'Semua' && hasSelesaiItems)) &&
    (!query || hasSelesaiItems);
  const showCancelledSection =
    (statusFilter === 'Semua' || statusFilter === 'Cancelled') &&
    (!query || hasCancelledItems);

  const hasAnySearchResult =
    (showOnProgressSection && hasOnProgressItems) ||
    (showComingSoonSection && hasComingSoonItems) ||
    (showSelesaiSection && hasSelesaiItems) ||
    (showCancelledSection && hasCancelledItems);

  const renderMakrabCard = (idx = 0) => {
    const isCancelled = makrabNormStatus === 'Cancelled';
    return (
      <div
        key="main-event-makrab"
        role="button"
        tabIndex={0}
        onClick={() => setView('makrab-menu')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setView('makrab-menu');
          }
        }}
        style={{ animationDelay: `${Math.min(idx, 8) * 35}ms` }}
        className={`animate-card-enter surface-card p-5 rounded-2xl transition-all duration-200 active:scale-[0.99] cursor-pointer group ${
          isCancelled
            ? 'opacity-75 hover:opacity-100 border-rose-500/35'
            : 'hover:border-[var(--accent-royal-border)] hover:-translate-y-0.5 hover:shadow-xs'
        }`}
      >
        <div className="flex justify-between items-start mb-3.5">
          <div className="w-11 h-11 rounded-xl badge-info flex items-center justify-center group-hover:scale-105 transition-transform duration-200">
            <Tent className="w-5 h-5" />
          </div>
          <span
            className={`inline-block ${getBadgeStyle(
              makrabNormStatus
            )} text-xs px-2.5 py-0.5 rounded-full font-bold`}
          >
            {makrabNormStatus}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <h3
            className={`font-extrabold text-base sm:text-lg group-hover:text-[var(--accent-royal)] transition-colors duration-200 ${
              isCancelled ? 'line-through text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
            }`}
          >
            Malam Keakraban (Makrab)
          </h3>
          <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-all duration-200 shrink-0" />
        </div>
        <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed">
          Pembayaran, konsumsi, panitia &amp; jadwal.
        </p>
      </div>
    );
  };

  const renderKegiatanCard = (item, idx = 0) => {
    const statusLabel = normalizeStatus(item.status) || 'On Progress';
    const isCancelled = statusLabel === 'Cancelled';
    const safeIcon = sanitizeIcon(item.ikon, '📌');

    return (
      <div
        key={item.id || idx}
        style={{ animationDelay: `${Math.min(idx, 8) * 35}ms` }}
        className={`animate-card-enter surface-card p-5 rounded-2xl transition-all duration-200 hover:-translate-y-0.5 group ${
          isCancelled
            ? 'opacity-75 border-rose-500/35'
            : 'hover:border-[var(--accent-royal-border)]'
        }`}
      >
        <div className="flex justify-between items-start mb-3.5">
          <span className="text-2xl sm:text-3xl group-hover:scale-110 transition-transform duration-200 inline-block">
            {safeIcon}
          </span>
          <span
            className={`inline-block ${getBadgeStyle(
              statusLabel
            )} text-xs px-2.5 py-0.5 rounded-full font-bold`}
          >
            {statusLabel}
          </span>
        </div>
        <h3
          className={`font-extrabold text-base sm:text-lg ${
            isCancelled ? 'line-through text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
          }`}
        >
          {item.nama}
        </h3>
        <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed">
          {item.deskripsi}
        </p>
      </div>
    );
  };

  const gridColsClass = isModal
    ? 'grid-cols-1 sm:grid-cols-2 gap-4'
    : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5';

  return (
    <div className="space-y-5 animate-fade-in">
      {!isModal && (
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
              <Calendar className="w-5 h-5" />
            </div>
            <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] tracking-tight">
              Kegiatan Kelas
            </h2>
          </div>

          <button
            type="button"
            onClick={() => fetchAllKegiatan(true)}
            disabled={refreshing}
            aria-label="Muat ulang kegiatan"
            title="Muat ulang kegiatan"
            className="w-9 h-9 rounded-full bg-transparent hover:bg-[var(--bg-muted)] border border-transparent hover:border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${
                refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''
              }`}
            />
          </button>
        </div>
      )}

      <div className="surface-card p-4 rounded-2xl space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            maxLength={80}
            value={searchQuery}
            aria-label="Cari kegiatan kelas"
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari kegiatan..."
            className="w-full pl-10 pr-9 py-2 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Hapus pencarian"
              className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 transition-colors duration-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="scroll-fade-x overflow-x-auto pb-1 px-0.5 no-scrollbar">
          <div className="segmented-control" role="group" aria-label="Filter status kegiatan">
            {filterTabs.map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors duration-200 whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold tabular-nums ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-subtle)]'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {loading && !makrabNormStatus ? (
        <div className={`grid ${gridColsClass}`} aria-hidden="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className="surface-card p-5 rounded-2xl space-y-4">
              <div className="flex justify-between items-start">
                <div className="w-10 h-10 rounded-xl skeleton-shimmer" />
                <div className="w-20 h-6 rounded-full skeleton-shimmer" />
              </div>
              <div className="w-3/4 h-5 rounded skeleton-shimmer" />
              <div className="w-full h-10 rounded skeleton-shimmer" />
            </div>
          ))}
        </div>
      ) : query && !hasAnySearchResult ? (
        <div className="surface-card p-8 rounded-2xl border-dashed text-center space-y-3 animate-fade-in">
          <p className="font-bold text-[var(--text-primary)] text-sm">
            Kegiatan tidak ditemukan.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('Semua');
            }}
            className="btn-primary text-xs px-4 py-2"
          >
            Reset Filter
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {showOnProgressSection && (
            <section className="animate-fade-in">
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-[var(--accent-royal)] animate-pulse" />
                <h3 className="font-extrabold text-sm sm:text-base text-[var(--text-primary)]">
                  On Progress
                </h3>
                <span className="badge-royal text-xs font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                  {(isMakrabMatchSearch && makrabNormStatus === 'On Progress' ? 1 : 0) +
                    onProgressList.length}
                </span>
              </div>
              {!hasOnProgressItems ? (
                <p className="text-xs text-[var(--text-muted)] surface-subcard p-4 rounded-2xl border-dashed border-[var(--border-strong)]">
                  Belum ada kegiatan aktif.
                </p>
              ) : (
                <div className={`grid ${gridColsClass}`}>
                  {isMakrabMatchSearch && makrabNormStatus === 'On Progress' && renderMakrabCard(0)}
                  {onProgressList.map((item, idx) =>
                    renderKegiatanCard(
                      item,
                      idx + (isMakrabMatchSearch && makrabNormStatus === 'On Progress' ? 1 : 0)
                    )
                  )}
                </div>
              )}
            </section>
          )}

          {showComingSoonSection && (
            <section className="animate-fade-in">
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-[#D97706] dark:bg-[#FBBF24]" />
                <h3 className="font-extrabold text-sm sm:text-base text-[var(--text-primary)]">
                  Coming Soon
                </h3>
                <span className="badge-warning text-xs font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                  {(isMakrabMatchSearch && makrabNormStatus === 'Coming Soon' ? 1 : 0) +
                    comingSoonList.length}
                </span>
              </div>
              {!hasComingSoonItems ? (
                <p className="text-xs text-[var(--text-muted)] surface-subcard p-4 rounded-2xl border-dashed border-[var(--border-strong)]">
                  Belum ada agenda mendatang.
                </p>
              ) : (
                <div className={`grid ${gridColsClass}`}>
                  {isMakrabMatchSearch && makrabNormStatus === 'Coming Soon' && renderMakrabCard(0)}
                  {comingSoonList.map((item, idx) =>
                    renderKegiatanCard(
                      item,
                      idx + (isMakrabMatchSearch && makrabNormStatus === 'Coming Soon' ? 1 : 0)
                    )
                  )}
                </div>
              )}
            </section>
          )}

          {showSelesaiSection && (
            <section className="animate-fade-in">
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-[#059669] dark:bg-[#34D399]" />
                <h3 className="font-extrabold text-sm sm:text-base text-[var(--text-primary)]">
                  Selesai
                </h3>
                <span className="badge-success text-xs font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                  {(isMakrabMatchSearch && makrabNormStatus === 'Selesai' ? 1 : 0) +
                    selesaiList.length}
                </span>
              </div>
              {!hasSelesaiItems ? (
                <p className="text-xs text-[var(--text-muted)] surface-subcard p-4 rounded-2xl border-dashed border-[var(--border-strong)]">
                  Belum ada kegiatan selesai.
                </p>
              ) : (
                <div className={`grid ${gridColsClass}`}>
                  {isMakrabMatchSearch && makrabNormStatus === 'Selesai' && renderMakrabCard(0)}
                  {selesaiList.map((item, idx) =>
                    renderKegiatanCard(
                      item,
                      idx + (isMakrabMatchSearch && makrabNormStatus === 'Selesai' ? 1 : 0)
                    )
                  )}
                </div>
              )}
            </section>
          )}

          {showCancelledSection && (
            <section className="animate-fade-in">
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-[#E11D48] dark:bg-[#FB7185]" />
                <h3 className="font-extrabold text-sm sm:text-base text-[var(--text-primary)]">
                  Cancelled
                </h3>
                <span className="badge-danger text-xs font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                  {(isMakrabMatchSearch && makrabNormStatus === 'Cancelled' ? 1 : 0) +
                    cancelledList.length}
                </span>
              </div>
              {!hasCancelledItems ? (
                <p className="text-xs text-[var(--text-muted)] surface-subcard p-4 rounded-2xl border-dashed border-[var(--border-strong)]">
                  Belum ada kegiatan dibatalkan.
                </p>
              ) : (
                <div className={`grid ${gridColsClass}`}>
                  {isMakrabMatchSearch && makrabNormStatus === 'Cancelled' && renderMakrabCard(0)}
                  {cancelledList.map((item, idx) =>
                    renderKegiatanCard(
                      item,
                      idx + (isMakrabMatchSearch && makrabNormStatus === 'Cancelled' ? 1 : 0)
                    )
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}