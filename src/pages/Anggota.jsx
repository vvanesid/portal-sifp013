import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import SafeAvatar from '../components/SafeAvatar';
import UserProfileCardModal from '../components/UserProfileCardModal';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  maskNim,
  onPortalEvent,
  readSecureStorageJson,
  removeStorageKey,
  sanitizeAvatarUrl,
  sanitizePlainText,
  triggerHaptic,
  withTransientRetry,
  writeSecureStorageJson,
} from '../utils/portalUtils';
import {
  Users,
  Award,
  Search,
  X,
  CheckCircle2,
  RotateCcw,
  Copy,
  Check,
  ChevronRight,
  RefreshCw,
  WifiOff,
  BarChart3,
} from 'lucide-react';

const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const LEGACY_ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v3';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const MAHASISWA_PUBLIC_COLUMNS =
  'id, no, nim, nama, username, nickname, avatar_url, userId';

const STATUS_FILTER_TABS = [
  { id: 'all', label: 'Semua' },
  { id: 'active', label: 'Aktif' },
  { id: 'unclaimed', label: 'Belum' },
];

function isInternalClassMember(row) {
  if (!row || typeof row !== 'object') return false;
  const nimStr = String(row.nim ?? '').trim().toUpperCase();
  if (nimStr.startsWith('EXT-')) return false;
  return Boolean(String(row.nama || '').trim());
}

// Minimalisasi data UU PDP: hanya simpan atribut direktori publik (tanpa email/userId mentah)
function normalizeMemberRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const nama = sanitizePlainText(row.nama || '', { maxLen: 140 });
  if (!nama) return null;

  const nim = sanitizePlainText(row.nim ?? '', { maxLen: 40 });
  const rawId = row.id ?? (nim || nama);
  const parsedNo = Number(row.no);

  return {
    id: String(rawId),
    no: Number.isFinite(parsedNo) && parsedNo > 0 ? parsedNo : null,
    nim,
    nama,
    username: sanitizePlainText(row.username || '', { maxLen: 50 }),
    nickname: sanitizePlainText(row.nickname || '', { maxLen: 50 }),
    avatar_url: sanitizeAvatarUrl(row.avatar_url),
    hasAccount: Boolean(
      typeof row.hasAccount === 'boolean' ? row.hasAccount : String(row.userId || '').trim()
    ),
  };
}

function normalizePengurusRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const nama = sanitizePlainText(row.nama || '', { maxLen: 140 });
  if (!nama) return null;
  return {
    jabatan: sanitizePlainText(row.jabatan || 'Pengurus', { maxLen: 80 }),
    nama,
  };
}

function readAnggotaCache() {
  removeStorageKey(LEGACY_ANGGOTA_CACHE_KEY);
  const parsed = readSecureStorageJson(ANGGOTA_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.mahasiswaList)) {
    return {
      mahasiswaList: parsed.mahasiswaList.map(normalizeMemberRow).filter(Boolean),
      pengurusList: Array.isArray(parsed.pengurusList)
        ? parsed.pengurusList.map(normalizePengurusRow).filter(Boolean)
        : [],
    };
  }
  return null;
}

function writeAnggotaCache(mahasiswaList, pengurusList) {
  const cleanMembers = (Array.isArray(mahasiswaList) ? mahasiswaList : [])
    .map(normalizeMemberRow)
    .filter(Boolean);
  const cleanPengurus = (Array.isArray(pengurusList) ? pengurusList : [])
    .map(normalizePengurusRow)
    .filter(Boolean);

  writeSecureStorageJson(ANGGOTA_CACHE_KEY, {
    mahasiswaList: cleanMembers,
    pengurusList: cleanPengurus,
  });
}

function getInitials(name) {
  if (!name) return 'SI';
  const parts = String(name)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase() || 'SI';
}

export default function Anggota({ showAlert }) {
  const portalCtx = usePortalData();
  const isGuest = !portalCtx?.isAuthenticated;
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);
  const communityInsightsEnabled = Boolean(
    typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('community_insights')
      : false
  );

  const initialCache = useMemo(() => readAnggotaCache(), []);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [mahasiswaList, setMahasiswaList] = useState(() => initialCache?.mahasiswaList || []);
  const [pengurusList, setPengurusList] = useState(() => initialCache?.pengurusList || []);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [selectedProfile, setSelectedProfile] = useState(null);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const lastFetchRef = useRef(0);
  const pengurusRef = useRef(pengurusList);
  const copyTimerRef = useRef(null);
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    pengurusRef.current = pengurusList;
  }, [pengurusList]);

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

  const fetchAnggota = useCallback(async (isManual = false) => {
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

    const seq = ++fetchSeqRef.current;
    lastFetchRef.current = Date.now();

    try {
      const [mhsRes, pengurusRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('mahasiswa')
            .select(MAHASISWA_PUBLIC_COLUMNS)
            .order('no', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase
            .from('pengaturan')
            .select('data')
            .eq('id', 'pengurus_kelas')
            .maybeSingle()
        ),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const internalOnly =
        !mhsRes.error && Array.isArray(mhsRes.data)
          ? mhsRes.data
              .filter(isInternalClassMember)
              .map(normalizeMemberRow)
              .filter(Boolean)
              .sort((a, b) => {
                if (a.no !== null && b.no !== null) return a.no - b.no;
                if (a.no !== null) return -1;
                if (b.no !== null) return 1;
                return a.nama.localeCompare(b.nama, 'id');
              })
          : null;

      const pengurusItems =
        !pengurusRes.error && pengurusRes.data
          ? Array.isArray(pengurusRes.data.data?.items)
            ? pengurusRes.data.data.items.map(normalizePengurusRow).filter(Boolean)
            : []
          : null;

      if (internalOnly) {
        setMahasiswaList(internalOnly);
      }
      if (pengurusItems) {
        setPengurusList(pengurusItems);
      }
      if (internalOnly) {
        writeAnggotaCache(internalOnly, pengurusItems ?? pengurusRef.current);
      }
    } catch {
      // Pertahankan cache terakhir jika terjadi gangguan jaringan
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
        if (isManual) setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchAnggota(false);

    const debouncedFetch = createDebouncedFn(() => fetchAnggota(false), 300);

    let cancelled = false;
    let channel = null;

    const setupChannel = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return null;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      return supabase
        .channel(`public-anggota-realtime-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'mahasiswa' },
          debouncedFetch
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'pengaturan', filter: 'id=eq.pengurus_kelas' },
          debouncedFetch
        )
        .subscribe();
    };

    const joinTimer = window.setTimeout(() => {
      channel = setupChannel();
    }, STRICT_MODE_JOIN_DELAY_MS);

    const unsubAnggota = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedFetch);
    const unsubProfil = onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchAnggota(false);
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handlePullRefresh = () => {
      void fetchAnggota(true);
    };

    const handleStorageSync = (e) => {
      if (e.key === ANGGOTA_CACHE_KEY) {
        const synced = readAnggotaCache();
        if (synced && isMountedRef.current) {
          setMahasiswaList(synced.mahasiswaList);
          setPengurusList(synced.pengurusList);
        }
      }
    };

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubAnggota();
      unsubProfil();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchAnggota]);

  const triggerCopyFeedback = useCallback(
    async (key, text) => {
      if (!text) return;
      triggerHaptic(10);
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
    },
    [showAlert]
  );

  const handleOpenProfile = useCallback((target) => {
    if (!target || typeof target !== 'object') return;
    setSelectedProfile(target);
  }, []);

  const handleCloseProfile = useCallback(() => {
    setSelectedProfile(null);
  }, []);

  const mhsByNamaMap = useMemo(() => {
    const map = new Map();
    mahasiswaList.forEach((m) => {
      const key = m.nama?.trim().toLowerCase();
      if (key) map.set(key, m);
    });
    return map;
  }, [mahasiswaList]);

  const jabatanByNamaMap = useMemo(() => {
    const map = new Map();
    pengurusList.forEach((p) => {
      const key = p.nama?.trim().toLowerCase();
      if (key && !map.has(key)) {
        map.set(key, p.jabatan);
      }
    });
    return map;
  }, [pengurusList]);

  const pengurusEnriched = useMemo(
    () =>
      pengurusList.map((p) => {
        const matchedMhs = mhsByNamaMap.get(p.nama?.trim().toLowerCase() || '');
        const rawNim = matchedMhs?.nim || '';
        return {
          ...p,
          avatarUrl: sanitizeAvatarUrl(matchedMhs?.avatar_url),
          nim: isGuest ? maskNim(rawNim) : rawNim,
          nickname: matchedMhs?.nickname || '',
          username: matchedMhs?.username || '',
        };
      }),
    [pengurusList, mhsByNamaMap, isGuest]
  );

  const { activeAccountCount, unclaimedAccountCount, activationPct } = useMemo(() => {
    let active = 0;
    for (let i = 0; i < mahasiswaList.length; i += 1) {
      if (mahasiswaList[i].hasAccount) active += 1;
    }
    const total = mahasiswaList.length;
    return {
      activeAccountCount: active,
      unclaimedAccountCount: Math.max(0, total - active),
      activationPct: total > 0 ? Math.round((active / total) * 100) : 0,
    };
  }, [mahasiswaList]);

  const filteredMhs = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return mahasiswaList.filter((m) => {
      if (statusFilter === 'active' && !m.hasAccount) return false;
      if (statusFilter === 'unclaimed' && m.hasAccount) return false;
      if (!q) return true;
      const searchableNim = isGuest ? maskNim(m.nim) : String(m.nim || '');
      return (
        (m.nama || '').toLowerCase().includes(q) ||
        searchableNim.toLowerCase().includes(q) ||
        (m.username || '').toLowerCase().includes(q) ||
        (m.nickname || '').toLowerCase().includes(q)
      );
    });
  }, [mahasiswaList, deferredSearch, statusFilter, isGuest]);

  const handleCopyDirectory = useCallback(() => {
    if (isGuest || filteredMhs.length === 0) return;
    const lines = [
      `*DIREKTORI MAHASISWA KELAS ${kodeKelas} (${filteredMhs.length} Anggota)*`,
      '',
      ...filteredMhs.map((m, idx) => {
        const jabatan = jabatanByNamaMap.get(m.nama?.trim().toLowerCase() || '');
        return `${idx + 1}. ${m.nama} (${m.nim || '-'})${jabatan ? ` — [${jabatan}]` : ''}`;
      }),
    ];
    triggerCopyFeedback('directory', lines.join('\n'));
  }, [isGuest, filteredMhs, kodeKelas, jabatanByNamaMap, triggerCopyFeedback]);

  const hasActiveFilter = Boolean(search.trim()) || statusFilter !== 'all';

  return (
    <div className="space-y-5 animate-fade-in">
      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline. Menampilkan cache direktori terakhir.</span>
        </div>
      )}

      {/* Community Insights (Feature-Flagged community_insights — agregat anonim, default OFF) */}
      {communityInsightsEnabled && mahasiswaList.length > 0 && (
        <section
          aria-label="Statistik agregat komunitas kelas"
          className="surface-widget rounded-2xl p-4 sm:p-5 space-y-3 animate-fade-in"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-8 h-8 rounded-lg badge-indigo flex items-center justify-center shrink-0">
                <BarChart3 className="w-4 h-4" />
              </span>
              <h2 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                Wawasan Komunitas · {kodeKelas}
              </h2>
            </div>
            <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
              Eksperimental
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
            <div className="surface-sub rounded-xl p-3">
              <span className="text-[10.5px] font-bold text-[var(--text-muted)] block">
                Total Anggota
              </span>
              <span className="text-lg font-black text-[var(--text-primary)] tabular-nums block mt-0.5">
                {mahasiswaList.length}
              </span>
            </div>
            <div className="surface-sub rounded-xl p-3">
              <span className="text-[10.5px] font-bold text-[var(--status-success-text)] block">
                Akun Aktif
              </span>
              <span className="text-lg font-black text-[var(--text-primary)] tabular-nums block mt-0.5">
                {activeAccountCount} ({activationPct}%)
              </span>
            </div>
            <div className="surface-sub rounded-xl p-3">
              <span className="text-[10.5px] font-bold text-[var(--status-warning-text)] block">
                Belum Aktivasi
              </span>
              <span className="text-lg font-black text-[var(--text-primary)] tabular-nums block mt-0.5">
                {unclaimedAccountCount}
              </span>
            </div>
            <div className="surface-sub rounded-xl p-3">
              <span className="text-[10.5px] font-bold text-[var(--accent-indigo)] block">
                Pengurus
              </span>
              <span className="text-lg font-black text-[var(--text-primary)] tabular-nums block mt-0.5">
                {pengurusList.length}
              </span>
            </div>
          </div>

          <div className="space-y-1">
            <div
              role="progressbar"
              aria-valuenow={activationPct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Tingkat aktivasi akun kelas ${activationPct} persen`}
              className="w-full neu-track rounded-full h-2"
            >
              <div
                className="h-2 rounded-full bg-[var(--accent-royal)] transition-[width] duration-300"
                style={{ width: `${activationPct}%` }}
              />
            </div>
            <p className="text-[10.5px] text-[var(--text-muted)]">
              Statistik agregat kelas (non-individu dan tanpa pemeringkatan).
            </p>
          </div>
        </section>
      )}

      {/* Struktur Pengurus (kontrol avatar & buka profil dipisah — bebas nested button) */}
      {pengurusEnriched.length > 0 && (
        <div className="surface-widget rounded-2xl overflow-hidden">
          <div
            aria-hidden="true"
            className="h-[2.5px] w-full bg-gradient-to-r from-[#D97706] via-[#FBBF24] to-[#38BDF8]"
          />

          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl badge-warning flex items-center justify-center shrink-0">
                <Award className="w-5 h-5" />
              </div>
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tracking-tight">
                  Pengurus
                </h2>
                <span className="badge-info text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full">
                  {kodeKelas}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              {pengurusEnriched.map((p, idx) => (
                <div
                  key={`${p.jabatan}-${p.nama}-${idx}`}
                  className="surface-sub p-3.5 rounded-xl hover:border-[var(--accent-royal-border)] transition-colors duration-150 flex items-center gap-3"
                >
                  <SafeAvatar
                    src={p.avatarUrl}
                    alt={p.nama}
                    previewName={p.nama}
                    enablePreview
                    className="w-10 h-10 rounded-full object-cover border border-[var(--accent-cyan-border)] shrink-0 bg-[var(--surface-1)]"
                    fallback={
                      <div className="w-10 h-10 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] font-extrabold text-xs flex items-center justify-center shrink-0">
                        {getInitials(p.nama)}
                      </div>
                    }
                  />

                  <button
                    type="button"
                    onClick={() =>
                      handleOpenProfile({
                        nama: p.nama,
                        nim: p.nim,
                        nickname: p.nickname,
                        username: p.username,
                        avatar_url: p.avatarUrl,
                        jabatan: p.jabatan,
                      })
                    }
                    aria-label={`Lihat profil ${p.nama}, ${p.jabatan}`}
                    className="group flex-1 min-w-0 flex items-center justify-between gap-2 text-left rounded-lg py-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
                  >
                    <span className="min-w-0 block">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--status-warning-text)] block truncate">
                        {p.jabatan}
                      </span>
                      <span className="font-bold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] text-sm truncate block mt-0.5 transition-colors duration-150">
                        {p.nama}
                      </span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] shrink-0" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Direktori Anggota */}
      <div className="surface-widget rounded-2xl overflow-hidden">
        <div
          aria-hidden="true"
          className="h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
        />

        <div className="p-5 sm:p-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-9 h-9 rounded-xl badge-info flex items-center justify-center shrink-0">
                <Users className="w-5 h-5" />
              </div>
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tracking-tight">
                Anggota
              </h2>
              <span className="badge-indigo text-xs font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
                {mahasiswaList.length}
              </span>
              {mahasiswaList.length > 0 && (
                <span className="badge-success text-xs font-bold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 tabular-nums">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>{activeAccountCount} Aktif</span>
                </span>
              )}
              <button
                type="button"
                onClick={() => fetchAnggota(true)}
                disabled={refreshing || !isOnline}
                aria-label="Segarkan direktori anggota"
                title="Segarkan"
                className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-4 h-4 ${
                    refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''
                  }`}
                />
              </button>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <div
                className="segmented-control overflow-x-auto no-scrollbar"
                role="group"
                aria-label="Filter status akun anggota"
              >
                {STATUS_FILTER_TABS.map((tab) => {
                  const active = statusFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setStatusFilter(tab.id)}
                      className={`min-h-[38px] px-3 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full sm:w-56">
                <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  inputMode="search"
                  enterKeyHint="search"
                  maxLength={80}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={isGuest ? 'Cari nama, @handle...' : 'Cari nama, @handle, NIM...'}
                  aria-label={
                    isGuest
                      ? 'Cari anggota berdasarkan nama atau username'
                      : 'Cari anggota berdasarkan nama, username, atau NIM'
                  }
                  className="w-full min-h-[42px] pl-9 pr-10 py-2 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="w-8 h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
                    aria-label="Hapus pencarian"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {!isGuest && filteredMhs.length > 0 && (
                <button
                  type="button"
                  onClick={handleCopyDirectory}
                  className={`${
                    copiedKey === 'directory' ? 'btn-success' : 'btn-primary tactile-btn'
                  } min-h-[42px] px-3.5 py-2 text-xs shrink-0`}
                >
                  {copiedKey === 'directory' ? (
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
              )}
            </div>
          </div>

          <span className="sr-only" aria-live="polite">
            {filteredMhs.length} anggota ditampilkan
          </span>

          {hasActiveFilter && !loading && (
            <div className="flex items-center justify-between gap-2 mb-3 text-xs text-[var(--text-secondary)]">
              <span className="tabular-nums">
                <b className="text-[var(--text-primary)]">{filteredMhs.length}</b> dari{' '}
                {mahasiswaList.length} anggota
              </span>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('all');
                }}
                className="btn-ghost min-h-[36px] px-2.5 py-1 text-[11px]"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            </div>
          )}

          {loading ? (
            <div className="space-y-2.5" aria-hidden="true">
              {[1, 2, 3, 4, 5].map((n) => (
                <div
                  key={n}
                  className="surface-sub px-4 py-3 rounded-xl flex items-center gap-3"
                >
                  <div className="w-6 h-4 rounded skeleton-shimmer shrink-0" />
                  <div className="w-24 h-4 rounded skeleton-shimmer shrink-0" />
                  <div className="w-8 h-8 rounded-full skeleton-shimmer shrink-0" />
                  <div className="h-4 w-44 max-w-[45%] rounded skeleton-shimmer" />
                </div>
              ))}
            </div>
          ) : filteredMhs.length === 0 ? (
            <div className="empty-line-compact px-1">
              <span className="inline-flex items-center gap-1.5">
                <Users className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                <span>Tidak ada anggota.</span>
              </span>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setStatusFilter('all');
                  }}
                  className="btn-ghost min-h-[36px] px-3 py-1 text-xs"
                >
                  Reset
                </button>
              )}
            </div>
          ) : (
            <div className="surface-sub overflow-x-auto rounded-2xl">
              <table
                aria-label="Direktori anggota kelas"
                className="min-w-full divide-y divide-[var(--border-widget)]"
              >
                <thead className="bg-[var(--surface-sub)]">
                  <tr>
                    <th
                      scope="col"
                      className="px-4 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase w-14"
                    >
                      No
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase"
                    >
                      NIM
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-3 text-left text-[11px] font-extrabold text-[var(--text-secondary)] uppercase"
                    >
                      Nama
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-transparent divide-y divide-[var(--border-widget)]">
                  {filteredMhs.map((m, idx) => {
                    const jabatan = jabatanByNamaMap.get(m.nama?.trim().toLowerCase() || '');
                    const displayHandle = m.nickname || m.username;
                    const visibleNim = isGuest ? maskNim(m.nim) : m.nim;
                    const nimCopyId = `nim-${m.id || idx}`;
                    const profilePayload = {
                      nama: m.nama,
                      nim: visibleNim,
                      nickname: m.nickname,
                      username: m.username,
                      avatar_url: m.avatar_url,
                      jabatan: jabatan || '',
                    };

                    return (
                      <tr
                        key={m.id || idx}
                        className="hover:bg-[var(--surface-widget)] transition-colors duration-150"
                      >
                        <td className="px-4 py-3 whitespace-nowrap text-xs font-medium text-[var(--text-muted)] tabular-nums">
                          {m.no ?? idx + 1}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                          {isGuest || !m.nim ? (
                            <span className="px-2 py-1 inline-block">
                              {visibleNim || '-'}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => triggerCopyFeedback(nimCopyId, String(m.nim))}
                              title="Salin NIM"
                              aria-label={`Salin NIM ${m.nama}`}
                              className="min-h-[36px] inline-flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[var(--accent-royal-soft)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
                            >
                              <span>{visibleNim}</span>
                              {copiedKey === nimCopyId ? (
                                <Check className="w-3 h-3 text-[var(--status-success-text)]" />
                              ) : (
                                <Copy className="w-3 h-3 text-[var(--text-muted)]" />
                              )}
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-[var(--text-primary)]">
                          <div className="flex items-center gap-2.5">
                            <SafeAvatar
                              src={m.avatar_url}
                              alt={m.nama}
                              previewName={m.nama}
                              enablePreview
                              className="w-8 h-8 rounded-full object-cover border border-[var(--border-widget)] shrink-0 bg-[var(--surface-1)]"
                              fallback={
                                <div className="w-8 h-8 rounded-full bg-[#0F172A] border border-[#25468A] text-[#38BDF8] text-xs font-extrabold flex items-center justify-center shrink-0">
                                  {getInitials(displayHandle || m.nama)}
                                </div>
                              }
                            />

                            <button
                              type="button"
                              onClick={() => handleOpenProfile(profilePayload)}
                              aria-label={`Lihat profil ${m.nama}`}
                              className="group flex-1 min-w-0 min-h-[36px] flex items-center justify-between gap-2 text-left rounded-lg px-1 -mx-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
                            >
                              <span className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <span className="group-hover:text-[var(--accent-royal)] transition-colors duration-150">
                                  {m.nama}
                                </span>
                                {displayHandle && (
                                  <span className="badge-indigo text-[10.5px] px-2 py-0.5 rounded-full font-bold">
                                    @{displayHandle}
                                  </span>
                                )}
                                {jabatan && (
                                  <span className="badge-warning text-[10px] px-2 py-0.5 rounded-full font-extrabold">
                                    {jabatan}
                                  </span>
                                )}
                                {m.hasAccount && (
                                  <span
                                    title="Akun aktif"
                                    aria-label="Akun aktif"
                                    className="w-2 h-2 rounded-full bg-[var(--status-success-text)] glow-dot-emerald inline-block"
                                  />
                                )}
                              </span>

                              <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] shrink-0" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Kartu Profil Anggota */}
      <UserProfileCardModal
        isOpen={Boolean(selectedProfile)}
        onClose={handleCloseProfile}
        profile={selectedProfile}
      />
    </div>
  );
}