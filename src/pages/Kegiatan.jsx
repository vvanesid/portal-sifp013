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
  PORTAL_IDENTITY,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  onPortalEvent,
  readSecureStorageJson,
  readStorageJson,
  sanitizeHttpUrl,
  sanitizePlainText,
  triggerHaptic,
  withTransientRetry,
  writeSecureStorageJson,
  writeStorageJson,
} from '../utils/portalUtils';
import {
  ArrowLeft,
  BookMarked,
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
  WifiOff,
} from 'lucide-react';

const KEGIATAN_CACHE_KEY = 'sifp013_kegiatan_cache_v3';
const MAKRAB_INFO_CACHE_KEY = 'makrab_info_cache';
const MAKRAB_STATUS_CACHE_KEY = 'makrab_status_cache';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const STRICT_MODE_JOIN_DELAY_MS = 60;
const DEFAULT_MAKRAB_NOMINAL = 200000;
const DEFAULT_MAKRAB_NOMINAL_DP = 100000;

const KEGIATAN_SELECT_COLUMNS = 'id, nama, deskripsi, ikon, status';
const MAKRAB_SELECT_COLUMNS = 'id, nama, status';
const KONSUMSI_SELECT_COLUMNS = 'id, namamenu, divisi, created_at';
const KOORDINATOR_SELECT_COLUMNS = 'id, posisi, nama';

const DEFAULT_MAKRAB_INFO = {
  waktu: 'Sabtu - Minggu (Menyesuaikan)',
  lokasi: 'Kawasan Wisata / Vila',
  status: 'On Progress',
  nominal: DEFAULT_MAKRAB_NOMINAL,
  nominalDp: DEFAULT_MAKRAB_NOMINAL_DP,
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
  if (!row || typeof row !== 'object' || Array.isArray(row) || row.id == null) return null;
  return {
    id: String(row.id),
    nama: sanitizePlainText(row.nama || 'Kegiatan Kelas', { maxLen: 140 }),
    deskripsi: sanitizePlainText(row.deskripsi || '', {
      maxLen: 1000,
      preserveNewlines: true,
    }),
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

function normalizeNominal(rawVal, fallback, maxVal = 10000000) {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num < 1000 || num > maxVal) return fallback;
  return Math.round(num);
}

function normalizeMakrabInfo(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const nominal = normalizeNominal(
    raw.nominal ?? raw.nominal_lunas,
    DEFAULT_MAKRAB_NOMINAL
  );
  const nominalDp = normalizeNominal(
    raw.nominal_dp ?? raw.nominalDp,
    Math.round(nominal / 2),
    nominal
  );
  return {
    waktu: sanitizePlainText(raw.waktu || DEFAULT_MAKRAB_INFO.waktu, { maxLen: 160 }),
    lokasi: sanitizePlainText(raw.lokasi || DEFAULT_MAKRAB_INFO.lokasi, { maxLen: 300 }),
    status: normalizeStatus(raw.status) || DEFAULT_MAKRAB_INFO.status,
    nominal,
    nominalDp,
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
      return 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)]';
  }
}

function readKegiatanCache() {
  const parsed = readSecureStorageJson(KEGIATAN_CACHE_KEY, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.cachedAt && Date.now() - Number(parsed.cachedAt) > CACHE_TTL_MS) return null;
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
  const cachedInfo = initialCache?.makrabInfo || readStorageJson(MAKRAB_INFO_CACHE_KEY, null);
  let cachedStatus = '';
  try {
    cachedStatus = localStorage.getItem(MAKRAB_STATUS_CACHE_KEY) || '';
  } catch {
    cachedStatus = '';
  }
  const normalizedBase = normalizeMakrabInfo(cachedInfo);
  const resolvedStatus = normalizeStatus(cachedStatus || normalizedBase?.status);
  if (normalizedBase || resolvedStatus) {
    return {
      waktu: normalizedBase?.waktu || DEFAULT_MAKRAB_INFO.waktu,
      lokasi: normalizedBase?.lokasi || DEFAULT_MAKRAB_INFO.lokasi,
      status: resolvedStatus,
      nominal: normalizedBase?.nominal || DEFAULT_MAKRAB_NOMINAL,
      nominalDp: normalizedBase?.nominalDp || DEFAULT_MAKRAB_NOMINAL_DP,
    };
  }
  return {
    waktu: DEFAULT_MAKRAB_INFO.waktu,
    lokasi: DEFAULT_MAKRAB_INFO.lokasi,
    status: null,
    nominal: DEFAULT_MAKRAB_NOMINAL,
    nominalDp: DEFAULT_MAKRAB_NOMINAL_DP,
  };
}

export default function Kegiatan({ isModal = false, showAlert: propShowAlert = null }) {
  const portalCtx = usePortalData();
  const showAlert = propShowAlert || portalCtx?.showAlert || null;
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);
  const yearbookEnabled = Boolean(
    typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('academic_yearbook')
      : false
  );

  const initialCache = useMemo(() => readKegiatanCache(), []);
  const cacheRef = useRef(initialCache || {});

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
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
  const [koordinatorList, setKoordinatorList] = useState(() => initialCache?.koordinatorList || []);
  const [makrabInfo, setMakrabInfo] = useState(() => getInitialMakrabInfo(initialCache));

  const isMountedRef = useRef(true);
  const lastFetchRef = useRef(0);
  const copyTimerRef = useRef(null);
  const seqRef = useRef({ kegiatan: 0, makrab: 0, konsumsi: 0, koordinator: 0, makrabInfo: 0 });
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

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

  const persistCachePatch = useCallback((patch) => {
    cacheRef.current = { ...cacheRef.current, ...patch, cachedAt: Date.now() };
    writeSecureStorageJson(KEGIATAN_CACHE_KEY, cacheRef.current);
  }, []);

  const fetchKegiatanOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.kegiatan;
    try {
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('kegiatan')
          .select(KEGIATAN_SELECT_COLUMNS)
          .order('nama', { ascending: true })
      );
      if (!isMountedRef.current || seq !== seqRef.current.kegiatan || error) return;
      if (Array.isArray(data)) {
        const normalized = data.map(normalizeKegiatanRow).filter(Boolean);
        setKegiatanList(normalized);
        persistCachePatch({ kegiatanList: normalized });
      }
    } catch {
      // Pertahankan cache
    }
  }, [persistCachePatch]);

  const fetchMakrabOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.makrab;
    try {
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('makrab')
          .select(MAKRAB_SELECT_COLUMNS)
          .order('nama', { ascending: true })
      );
      if (!isMountedRef.current || seq !== seqRef.current.makrab || error) return;
      if (Array.isArray(data)) {
        const normalized = data.map(normalizeMakrabRow).filter(Boolean);
        setMakrabList(normalized);
        persistCachePatch({ makrabList: normalized });
      }
    } catch {
      // Pertahankan cache
    }
  }, [persistCachePatch]);

  const fetchKonsumsiOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.konsumsi;
    try {
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('konsumsi_makrab')
          .select(KONSUMSI_SELECT_COLUMNS)
          .order('created_at', { ascending: true })
      );
      if (!isMountedRef.current || seq !== seqRef.current.konsumsi || error) return;
      if (Array.isArray(data)) {
        const normalized = data.map(normalizeKonsumsiRow).filter(Boolean);
        setKonsumsiList(normalized);
        persistCachePatch({ konsumsiList: normalized });
      }
    } catch {
      // Pertahankan cache
    }
  }, [persistCachePatch]);

  const fetchKoordinatorOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.koordinator;
    try {
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('koordinator_makrab')
          .select(KOORDINATOR_SELECT_COLUMNS)
          .order('posisi', { ascending: true })
      );
      if (!isMountedRef.current || seq !== seqRef.current.koordinator || error) return;
      if (Array.isArray(data)) {
        const normalized = data.map(normalizeKoordinatorRow).filter(Boolean);
        setKoordinatorList(normalized);
        persistCachePatch({ koordinatorList: normalized });
      }
    } catch {
      // Pertahankan cache
    }
  }, [persistCachePatch]);

  const fetchMakrabInfoOnly = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const seq = ++seqRef.current.makrabInfo;
    try {
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('pengaturan')
          .select('data')
          .eq('id', 'makrab_info')
          .maybeSingle()
      );
      if (!isMountedRef.current || seq !== seqRef.current.makrabInfo || error) return;
      const nextInfo = data?.data ? normalizeMakrabInfo(data.data) : DEFAULT_MAKRAB_INFO;
      if (!nextInfo) return;
      setMakrabInfo(nextInfo);
      persistCachePatch({ makrabInfo: nextInfo });
      writeStorageJson(MAKRAB_INFO_CACHE_KEY, nextInfo);
      try {
        localStorage.setItem(MAKRAB_STATUS_CACHE_KEY, nextInfo.status);
      } catch {
        // Abaikan jika penyimpanan lokal dibatasi
      }
    } catch {
      // Pertahankan cache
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
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kegiatan' }, debouncedKegiatan)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'makrab' }, debouncedMakrab)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'konsumsi_makrab' }, debouncedKonsumsi)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'koordinator_makrab' }, debouncedKoordinator)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pengaturan', filter: 'id=eq.makrab_info' }, debouncedMakrabInfo)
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

    const handlePullRefresh = () => {
      void fetchAllKegiatan(true);
    };

    const handleStorageSync = (e) => {
      if (!isMountedRef.current) return;
      if (e.key === KEGIATAN_CACHE_KEY) {
        const synced = readKegiatanCache();
        if (!synced) return;
        cacheRef.current = synced;
        setKegiatanList(synced.kegiatanList);
        setMakrabList(synced.makrabList);
        setKonsumsiList(synced.konsumsiList);
        setKoordinatorList(synced.koordinatorList);
        if (synced.makrabInfo) setMakrabInfo(synced.makrabInfo);
      } else if (e.key === MAKRAB_INFO_CACHE_KEY) {
        const syncedInfo = normalizeMakrabInfo(readStorageJson(MAKRAB_INFO_CACHE_KEY, null));
        if (syncedInfo) setMakrabInfo(syncedInfo);
      } else if (e.key === MAKRAB_STATUS_CACHE_KEY && e.newValue) {
        setMakrabInfo((prev) => ({ ...prev, status: normalizeStatus(e.newValue) }));
      }
    };

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);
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
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) supabase.removeChannel(channel);
    };
  }, [
    fetchAllKegiatan,
    fetchKegiatanOnly,
    fetchMakrabOnly,
    fetchKonsumsiOnly,
    fetchKoordinatorOnly,
    fetchMakrabInfoOnly,
  ]);

  const activeNominalLunas = makrabInfo.nominal || DEFAULT_MAKRAB_NOMINAL;
  const activeNominalDp = makrabInfo.nominalDp || DEFAULT_MAKRAB_NOMINAL_DP;

  const { totalDana, lunasCount, dpCount, belumBayarCount, participationPct } = useMemo(() => {
    let dana = 0;
    let lunas = 0;
    let dp = 0;
    let belum = 0;
    makrabList.forEach((item) => {
      if (item.status === 'LUNAS') {
        dana += activeNominalLunas;
        lunas += 1;
      } else if (item.status === 'DP 50%') {
        dana += activeNominalDp;
        dp += 1;
      } else {
        belum += 1;
      }
    });
    const total = makrabList.length;
    return {
      totalDana: dana,
      lunasCount: lunas,
      dpCount: dp,
      belumBayarCount: belum,
      participationPct: total > 0 ? Math.round(((lunas + dp) / total) * 100) : 0,
    };
  }, [makrabList, activeNominalLunas, activeNominalDp]);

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
      return !q || (item.nama || '').toLowerCase().includes(q);
    });
  }, [makrabList, deferredPembayaranSearch, pembayaranStatusFilter]);

  const handleCopyPembayaranWa = useCallback(async () => {
    if (filteredMakrabList.length === 0) return;
    triggerHaptic(10);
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
      showAlert?.('Gagal menyalin.', 'error');
      return;
    }
    setCopiedRekap(true);
    showAlert?.('Rekap tersalin.', 'sukses');
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedRekap(false);
    }, 2000);
  }, [
    filteredMakrabList,
    kodeKelas,
    totalDana,
    lunasCount,
    dpCount,
    belumBayarCount,
    showAlert,
  ]);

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
      'pembayaran konsumsi panitia jadwal'.includes(q);
    const searched = kegiatanList.filter((item) => {
      if (!q) return true;
      return (
        (item.nama || '').toLowerCase().includes(q) ||
        (item.deskripsi || '').toLowerCase().includes(q)
      );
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
        label: 'Aktif',
        count:
          (makrabNormStatus === 'On Progress' ? 1 : 0) +
          kegiatanList.filter(
            (k) => (normalizeStatus(k.status) || 'On Progress') === 'On Progress'
          ).length,
      },
      {
        id: 'Coming Soon',
        label: 'Segera',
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
        label: 'Batal',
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

  const yearbookEntries = useMemo(() => {
    if (!yearbookEnabled) return [];
    const entries = [];
    if (makrabNormStatus === 'Selesai') {
      entries.push({
        id: 'yearbook-makrab',
        ikon: '⛺',
        judul: 'Malam Keakraban',
        ringkas: makrabInfo.waktu || `Agenda kelas ${kodeKelas}`,
      });
    }
    kegiatanList.forEach((item) => {
      if (normalizeStatus(item.status) === 'Selesai') {
        entries.push({
          id: `yearbook-${item.id}`,
          ikon: sanitizeIcon(item.ikon, '📌'),
          judul: item.nama,
          ringkas: item.deskripsi || 'Agenda kelas selesai dilaksanakan.',
        });
      }
    });
    return entries;
  }, [yearbookEnabled, makrabNormStatus, makrabInfo.waktu, kodeKelas, kegiatanList]);

  const canvasHeadingCls = isModal ? 'text-[var(--text-primary)]' : 'text-[var(--canvas-text)]';

  const offlineNotice = !isOnline && (
    <div
      role="status"
      aria-live="polite"
      className="badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
    >
      <WifiOff className="w-4 h-4 shrink-0" />
      <span>Offline. Menampilkan cache terakhir yang tersimpan.</span>
    </div>
  );

  if (view === 'pembayaran') {
    return (
      <div className="space-y-4 animate-fade-in">
        {offlineNotice}
        <button
          type="button"
          onClick={() => {
            setView('makrab-menu');
            setCopiedRekap(false);
          }}
          className="btn-ghost min-h-[40px] px-3.5 py-2 text-xs"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Makrab</span>
        </button>

        <div className="surface-widget rounded-2xl overflow-hidden">
          <div
            aria-hidden="true"
            className="h-[2.5px] w-full bg-gradient-to-r from-[#059669] via-[#34D399] to-[#38BDF8]"
          />
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                Pembayaran
              </h2>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                {[
                  {
                    id: 'ALL',
                    label: `Semua (${makrabList.length})`,
                    activeCls:
                      'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)]',
                    idleCls:
                      'bg-[var(--surface-sub)] text-[var(--text-secondary)] border-[var(--border-widget)]',
                  },
                  {
                    id: 'LUNAS',
                    label: `Lunas: ${lunasCount}`,
                    activeCls: 'btn-success',
                    idleCls: 'badge-success',
                  },
                  {
                    id: 'DP 50%',
                    label: `DP: ${dpCount}`,
                    activeCls: 'btn-warning',
                    idleCls: 'badge-warning',
                  },
                  {
                    id: 'BELUM',
                    label: `Belum: ${belumBayarCount}`,
                    activeCls: 'btn-danger',
                    idleCls: 'badge-danger',
                  },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={pembayaranStatusFilter === f.id}
                    onClick={() =>
                      setPembayaranStatusFilter((prev) =>
                        f.id === 'ALL' ? 'ALL' : prev === f.id ? 'ALL' : f.id
                      )
                    }
                    className={`min-h-[36px] px-2.5 py-1 rounded-xl border transition-colors duration-150 cursor-pointer tabular-nums ${
                      pembayaranStatusFilter === f.id ? f.activeCls : f.idleCls
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {makrabList.length > 0 && (
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    inputMode="search"
                    enterKeyHint="search"
                    maxLength={80}
                    value={pembayaranSearch}
                    aria-label="Cari peserta pembayaran makrab"
                    onChange={(e) => setPembayaranSearch(e.target.value)}
                    placeholder="Cari nama..."
                    className="w-full min-h-[42px] pl-9 pr-10 py-2 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-royal)]"
                  />
                  {pembayaranSearch && (
                    <button
                      type="button"
                      onClick={() => setPembayaranSearch('')}
                      aria-label="Hapus pencarian"
                      className="w-8 h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {filteredMakrabList.length > 0 && (
                  <button
                    type="button"
                    onClick={handleCopyPembayaranWa}
                    className={`${
                      copiedRekap ? 'btn-success' : 'btn-primary tactile-btn'
                    } min-h-[42px] px-3.5 py-2 text-xs shrink-0`}
                  >
                    {copiedRekap ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedRekap ? 'Tersalin' : 'Salin WA'}</span>
                  </button>
                )}
              </div>
            )}

            <span className="sr-only" aria-live="polite">
              {filteredMakrabList.length} peserta ditampilkan
            </span>

            <div className="surface-sub overflow-x-auto rounded-2xl">
              <table
                aria-label="Daftar status pembayaran peserta makrab"
                className="min-w-full divide-y divide-[var(--border-widget)]"
              >
                <thead className="bg-[var(--surface-sub)]">
                  <tr>
                    <th
                      scope="col"
                      className="px-4 sm:px-5 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase w-16"
                    >
                      No
                    </th>
                    <th
                      scope="col"
                      className="px-4 sm:px-5 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase"
                    >
                      Nama
                    </th>
                    <th
                      scope="col"
                      className="px-4 sm:px-5 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase"
                    >
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-widget)]">
                  {filteredMakrabList.length === 0 ? (
                    <tr>
                      <td
                        colSpan="3"
                        className="px-6 py-8 text-center text-xs text-[var(--text-muted)]"
                      >
                        Tidak ada peserta.
                      </td>
                    </tr>
                  ) : (
                    filteredMakrabList.map((item, idx) => (
                      <tr
                        key={item.id || idx}
                        className="hover:bg-[var(--surface-widget)] transition-colors duration-150"
                      >
                        <td className="px-4 sm:px-5 py-3 text-xs text-[var(--text-muted)] tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="px-4 sm:px-5 py-3 text-xs sm:text-sm font-bold text-[var(--text-primary)]">
                          {item.nama}
                        </td>
                        <td className="px-4 sm:px-5 py-3">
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
                              Belum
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
        {offlineNotice}
        <button
          type="button"
          onClick={() => setView('makrab-menu')}
          className="btn-ghost min-h-[40px] px-3.5 py-2 text-xs"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Makrab</span>
        </button>
        <div className="surface-widget rounded-2xl p-5 sm:p-6 space-y-4">
          <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
            Konsumsi
          </h2>
          {konsumsiList.length === 0 ? (
            <div className="empty-line-compact px-1">
              <span className="inline-flex items-center gap-1.5">
                <Utensils className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <span>Belum ada konsumsi.</span>
              </span>
            </div>
          ) : (
            <ul className="space-y-2.5 text-sm">
              {konsumsiList.map((item, idx) => (
                <li
                  key={item.id || idx}
                  className="surface-sub p-3.5 rounded-xl flex justify-between items-center gap-2"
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
        {offlineNotice}
        <button
          type="button"
          onClick={() => setView('makrab-menu')}
          className="btn-ghost min-h-[40px] px-3.5 py-2 text-xs"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Makrab</span>
        </button>
        <div className="surface-widget rounded-2xl p-5 sm:p-6 space-y-4">
          <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
            Panitia
          </h2>
          {koordinatorList.length === 0 ? (
            <div className="empty-line-compact px-1">
              <span className="inline-flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <span>Belum ada panitia.</span>
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {koordinatorList.map((item, idx) => (
                <div
                  key={item.id || idx}
                  className="surface-sub p-4 rounded-xl hover:border-[var(--accent-royal-border)] transition-colors duration-150"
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
    const safeLocationUrl = sanitizeHttpUrl(makrabInfo.lokasi, { httpsOnly: true });
    return (
      <div className="space-y-4 animate-fade-in">
        {offlineNotice}
        <button
          type="button"
          onClick={() => setView('makrab-menu')}
          className="btn-ghost min-h-[40px] px-3.5 py-2 text-xs"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Makrab</span>
        </button>
        <div className="surface-widget rounded-2xl p-5 sm:p-6 space-y-4">
          <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
            Waktu &amp; Lokasi
          </h2>
          <div className="surface-sub p-4 rounded-xl">
            <h4 className="font-bold text-[var(--text-primary)] text-sm flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-[var(--accent-cyan)]" />
              <span>Waktu</span>
            </h4>
            <p className="text-sm text-[var(--text-secondary)] mt-1">{makrabInfo.waktu}</p>
          </div>
          <div className="surface-sub p-4 rounded-xl">
            <h4 className="font-bold text-[var(--text-primary)] text-sm flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-[var(--accent-indigo)]" />
              <span>Lokasi</span>
            </h4>
            {safeLocationUrl ? (
              <a
                href={safeLocationUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="btn-primary tactile-btn min-h-[40px] mt-2.5 text-xs px-3.5 py-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Peta</span>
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
        {offlineNotice}
        <button
          type="button"
          onClick={() => setView('list')}
          className="btn-ghost min-h-[40px] px-3.5 py-2 text-xs"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kegiatan</span>
        </button>

        <div className="hero-pattern hero-glow-border rounded-2xl p-5 sm:p-6 text-white flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <span className="bg-gradient-to-r from-[#38BDF8] to-[#0284C7] text-white text-[10.5px] px-2.5 py-0.5 rounded-full font-extrabold">
              {kodeKelas} • {headerStatusText}
            </span>
            <h2 className="text-xl sm:text-2xl font-extrabold mt-2 text-white">Malam Keakraban</h2>
          </div>
          <div className="bg-[#16223A] p-3.5 sm:p-4 rounded-xl border border-[#25468A] text-center min-w-[185px] w-full sm:w-auto">
            <span className="text-[11px] text-[#CBD5E1] block">Terkumpul</span>
            <span className="text-lg sm:text-xl font-extrabold text-[#38BDF8] tabular-nums">
              Rp {totalDana.toLocaleString('id-ID')}
            </span>
            {makrabList.length > 0 && (
              <>
                <span className="text-[10px] text-[#CBD5E1] block mt-0.5 tabular-nums">
                  {lunasCount + dpCount}/{makrabList.length} ({participationPct}%)
                </span>
                <div className="w-full h-1.5 bg-[#090E17] rounded-full overflow-hidden mt-2">
                  <div
                    className="h-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8] rounded-full transition-[width] duration-300"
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
              iconCls: 'badge-warning',
              Icon: Utensils,
              onClick: () => setView('konsumsi'),
            },
            {
              id: 'koordinator',
              title: 'Panitia',
              iconCls: 'badge-indigo',
              Icon: Users,
              onClick: () => setView('koordinator'),
            },
            {
              id: 'lokasi',
              title: 'Waktu & Lokasi',
              iconCls: 'badge-info',
              Icon: MapPin,
              onClick: () => setView('lokasi'),
            },
          ].map((card) => {
            const CardIcon = card.Icon;
            return (
              <button
                key={card.id}
                type="button"
                onClick={card.onClick}
                className="surface-widget p-4 sm:p-5 rounded-2xl hover:border-[var(--accent-royal-border)] active:scale-[0.99] text-left transition-colors duration-150 group cursor-pointer flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-xl ${card.iconCls} flex items-center justify-center shrink-0`}
                  >
                    <CardIcon className="w-5 h-5" />
                  </div>
                  <h4 className="font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 text-sm sm:text-base truncate">
                    {card.title}
                  </h4>
                </div>
                <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] shrink-0" />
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
    (statusFilter === 'Semua' || statusFilter === 'On Progress') && (!query || hasOnProgressItems);
  const showComingSoonSection =
    (statusFilter === 'Semua' || statusFilter === 'Coming Soon') && (!query || hasComingSoonItems);
  const showSelesaiSection =
    (statusFilter === 'Selesai' || (statusFilter === 'Semua' && hasSelesaiItems)) &&
    (!query || hasSelesaiItems);
  const showCancelledSection =
    (statusFilter === 'Semua' || statusFilter === 'Cancelled') && (!query || hasCancelledItems);

  const hasAnySearchResult =
    (showOnProgressSection && hasOnProgressItems) ||
    (showComingSoonSection && hasComingSoonItems) ||
    (showSelesaiSection && hasSelesaiItems) ||
    (showCancelledSection && hasCancelledItems);

  const renderMakrabCard = () => {
    const isCancelled = makrabNormStatus === 'Cancelled';
    return (
      <button
        key="main-event-makrab"
        type="button"
        onClick={() => setView('makrab-menu')}
        className={`surface-widget p-5 rounded-2xl text-left transition-colors duration-150 active:scale-[0.99] cursor-pointer group ${
          isCancelled
            ? 'border-[var(--status-danger-border)]'
            : 'hover:border-[var(--accent-royal-border)]'
        }`}
      >
        <div className="flex justify-between items-start mb-3.5">
          <div className="w-11 h-11 rounded-xl badge-info flex items-center justify-center">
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
            className={`font-extrabold text-base sm:text-lg group-hover:text-[var(--accent-royal)] transition-colors duration-150 ${
              isCancelled ? 'line-through text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
            }`}
          >
            Malam Keakraban
          </h3>
          <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] shrink-0" />
        </div>
        <p className="text-xs text-[var(--text-secondary)] mt-1.5">
          Pembayaran · Konsumsi · Panitia
        </p>
      </button>
    );
  };

  const renderKegiatanCard = (item, idx = 0) => {
    const statusLabel = normalizeStatus(item.status) || 'On Progress';
    const isCancelled = statusLabel === 'Cancelled';
    return (
      <div
        key={item.id || idx}
        className={`surface-widget p-5 rounded-2xl transition-colors duration-150 ${
          isCancelled
            ? 'border-[var(--status-danger-border)]'
            : 'hover:border-[var(--accent-royal-border)]'
        }`}
      >
        <div className="flex justify-between items-start mb-3.5">
          <span className="text-2xl sm:text-3xl">{sanitizeIcon(item.ikon, '📌')}</span>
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
        <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed whitespace-pre-line">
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
            <h2 className={`text-lg sm:text-xl font-extrabold tracking-tight ${canvasHeadingCls}`}>
              Kegiatan
            </h2>
          </div>
          <button
            type="button"
            onClick={() => fetchAllKegiatan(true)}
            disabled={refreshing || !isOnline}
            aria-label="Segarkan kegiatan"
            title="Segarkan kegiatan"
            className="surface-widget w-10 h-10 rounded-full hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-4 h-4 ${refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''}`}
            />
          </button>
        </div>
      )}

      {offlineNotice}

      <div className="surface-widget p-4 rounded-2xl space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            inputMode="search"
            enterKeyHint="search"
            maxLength={80}
            value={searchQuery}
            aria-label="Cari kegiatan kelas"
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari..."
            className="w-full min-h-[42px] pl-10 pr-10 py-2 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-royal)]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Hapus pencarian"
              className="w-8 h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="scroll-fade-x overflow-x-auto pb-1 no-scrollbar">
          <div className="segmented-control" role="group" aria-label="Filter status kegiatan">
            {filterTabs.map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition-colors duration-150 whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.count > 0 && (
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold tabular-nums ${
                        active
                          ? 'bg-[#1D4ED8] text-white'
                          : 'bg-[var(--surface-1)] text-[var(--text-primary)] border border-[var(--border-widget)]'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <span className="sr-only" aria-live="polite">
        {hasAnySearchResult ? 'Daftar kegiatan diperbarui' : 'Tidak ada kegiatan ditemukan'}
      </span>

      {loading && !makrabNormStatus ? (
        <div className={`grid ${gridColsClass}`} aria-hidden="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className="surface-widget p-5 rounded-2xl space-y-4">
              <div className="h-10 w-10 rounded-xl skeleton-shimmer" />
              <div className="h-5 w-3/4 rounded skeleton-shimmer" />
            </div>
          ))}
        </div>
      ) : query && !hasAnySearchResult ? (
        <div className="empty-line-compact px-1">
          <span className="inline-flex items-center gap-1.5">
            <Calendar className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
            <span>Tidak ditemukan.</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('Semua');
            }}
            className="btn-ghost min-h-[36px] text-xs px-3 py-1"
          >
            Reset
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {showOnProgressSection && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-[var(--accent-royal)]" />
                <h3 className={`font-extrabold text-sm sm:text-base ${canvasHeadingCls}`}>
                  Aktif
                </h3>
              </div>
              {!hasOnProgressItems ? (
                <div className="empty-line-compact px-1">
                  <span>Kosong.</span>
                </div>
              ) : (
                <div className={`grid ${gridColsClass}`}>
                  {isMakrabMatchSearch && makrabNormStatus === 'On Progress' && renderMakrabCard()}
                  {onProgressList.map((item, idx) => renderKegiatanCard(item, idx))}
                </div>
              )}
            </section>
          )}
          {showComingSoonSection && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-[#D97706]" />
                <h3 className={`font-extrabold text-sm sm:text-base ${canvasHeadingCls}`}>
                  Segera
                </h3>
              </div>
              {!hasComingSoonItems ? (
                <div className="empty-line-compact px-1">
                  <span>Kosong.</span>
                </div>
              ) : (
                <div className={`grid ${gridColsClass}`}>
                  {isMakrabMatchSearch && makrabNormStatus === 'Coming Soon' && renderMakrabCard()}
                  {comingSoonList.map((item, idx) => renderKegiatanCard(item, idx))}
                </div>
              )}
            </section>
          )}
          {showSelesaiSection && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-[#059669]" />
                <h3 className={`font-extrabold text-sm sm:text-base ${canvasHeadingCls}`}>
                  Selesai
                </h3>
              </div>
              <div className={`grid ${gridColsClass}`}>
                {isMakrabMatchSearch && makrabNormStatus === 'Selesai' && renderMakrabCard()}
                {selesaiList.map((item, idx) => renderKegiatanCard(item, idx))}
              </div>
            </section>
          )}
          {showCancelledSection && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <span className="w-2 h-2 rounded-full bg-[#E11D48]" />
                <h3 className={`font-extrabold text-sm sm:text-base ${canvasHeadingCls}`}>
                  Batal
                </h3>
              </div>
              <div className={`grid ${gridColsClass}`}>
                {isMakrabMatchSearch && makrabNormStatus === 'Cancelled' && renderMakrabCard()}
                {cancelledList.map((item, idx) => renderKegiatanCard(item, idx))}
              </div>
            </section>
          )}

          {/* Pratinjau Kilas Balik Kelas (Feature-Flagged academic_yearbook — default OFF) */}
          {yearbookEnabled &&
            statusFilter === 'Semua' &&
            !query &&
            yearbookEntries.length > 0 && (
              <section
                aria-label="Kilas balik kegiatan kelas"
                className="surface-widget p-5 rounded-2xl space-y-3.5 animate-fade-in"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-8 h-8 rounded-lg badge-indigo flex items-center justify-center shrink-0">
                      <BookMarked className="w-4 h-4" />
                    </span>
                    <h3 className="text-sm font-extrabold text-[var(--text-primary)] truncate">
                      Kilas Balik Kegiatan · {kodeKelas}
                    </h3>
                  </div>
                  <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
                    Eksperimental
                  </span>
                </div>

                <ol className="relative border-l border-[var(--border-strong)] ml-3 space-y-3 pl-4">
                  {yearbookEntries.map((entry) => (
                    <li key={entry.id} className="relative">
                      <span
                        aria-hidden="true"
                        className="absolute -left-[22px] top-1.5 w-2.5 h-2.5 rounded-full bg-[var(--accent-royal)] ring-2 ring-[var(--surface-1)]"
                      />
                      <div className="surface-sub p-3 rounded-xl space-y-0.5">
                        <p className="text-xs font-extrabold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                          <span>{entry.ikon}</span>
                          <span>{entry.judul}</span>
                        </p>
                        <p className="text-[11px] text-[var(--text-secondary)] whitespace-pre-line leading-relaxed">
                          {entry.ringkas}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>

                <p className="text-[10.5px] text-[var(--text-muted)]">
                  Ringkasan teks dari kegiatan berstatus Selesai. Arsip galeri foto memerlukan konfigurasi penyimpanan terpisah.
                </p>
              </section>
            )}
        </div>
      )}
    </div>
  );
}