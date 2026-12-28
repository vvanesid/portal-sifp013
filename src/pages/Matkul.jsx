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
  readStorageJson,
  sanitizeHttpUrl,
  sanitizePlainText,
  triggerHaptic,
  withTransientRetry,
  writeStorageJson,
} from '../utils/portalUtils';
import {
  BookOpen,
  CalendarDays,
  Check,
  Clock,
  Copy,
  ExternalLink,
  FolderKanban,
  GraduationCap,
  MapPin,
  MessageCircle,
  RefreshCw,
  Search,
  UserCheck,
  X,
} from 'lucide-react';

const MATKUL_CACHE_KEY = 'sifp013_matkul_cache_v2';
const MATKUL_SELECT_COLUMNS = 'id, nama, dosen, semester, modul';
const JADWAL_SELECT_COLUMNS =
  'id, semester, hari, jam, matkul, dosen, ruang, status_kelas, catatan_kelas';
const STRICT_MODE_JOIN_DELAY_MS = 60;

const DAY_ORDER = {
  senin: 1,
  selasa: 2,
  rabu: 3,
  kamis: 4,
  jumat: 5,
  "jum'at": 5,
  sabtu: 6,
  minggu: 7,
};

const DAY_TABS = ['ALL', 'TODAY', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

function sanitizeText(val, maxLen = 300) {
  return sanitizePlainText(val, { maxLen });
}

function normalizeMatkulKey(name) {
  return sanitizeText(name, 160).toLowerCase().replace(/\s+/g, ' ');
}

function normalizeDayLabel(rawHari) {
  const clean = sanitizeText(rawHari, 30);
  if (!clean) return '';
  const lower = clean.toLowerCase();
  if (lower.includes('senin')) return 'Senin';
  if (lower.includes('selasa')) return 'Selasa';
  if (lower.includes('rabu')) return 'Rabu';
  if (lower.includes('kamis')) return 'Kamis';
  if (lower.includes('jumat') || lower.includes("jum'at")) return 'Jumat';
  if (lower.includes('sabtu')) return 'Sabtu';
  if (lower.includes('minggu')) return 'Minggu';
  return clean;
}

function normalizeModulItems(rawModul) {
  if (!Array.isArray(rawModul)) return [];
  const items = [];

  for (let i = 0; i < rawModul.length; i += 1) {
    const entry = rawModul[i];
    if (typeof entry === 'string') {
      const safeUrl = sanitizeHttpUrl(entry, { httpsOnly: true });
      if (safeUrl) {
        items.push({ judul: `Modul ${i + 1}`, url: safeUrl });
      }
      continue;
    }

    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const judul =
        sanitizeText(entry.judul || entry.nama || entry.title || entry.label || '', 80) ||
        `Modul ${i + 1}`;
      const safeUrl =
        sanitizeHttpUrl(entry.link || entry.url || entry.href || entry.tautan || '', {
          httpsOnly: true,
        }) || '';
      if (safeUrl || judul) {
        items.push({ judul, url: safeUrl });
      }
    }
  }

  return items.slice(0, 20);
}

function isPlaceholderDosen(val) {
  const lower = sanitizeText(val, 160).toLowerCase();
  return !lower || lower === 'belum ditentukan' || lower === 'belum diatur' || lower === '-';
}

function normalizeMatkulRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const id = row.id ?? row.matkul_id;
  if (id === null || id === undefined) return null;

  const sksNum = Number(row.sks);
  const smtNum = Number(row.semester);
  const modulList = normalizeModulItems(row.modul);
  const firstModulUrl = modulList.find((m) => m.url)?.url || '';

  return {
    id: String(id),
    kode: sanitizeText(row.kode || row.kode_matkul || '', 40),
    nama: sanitizeText(row.nama || row.nama_matkul || row.matkul || 'Mata Kuliah', 160),
    sks: Number.isFinite(sksNum) && sksNum > 0 ? sksNum : 0,
    semester: Number.isInteger(smtNum) && smtNum > 0 && smtNum <= 14 ? smtNum : null,
    dosen: sanitizeText(row.dosen || row.nama_dosen || '', 160),
    hari: normalizeDayLabel(row.hari || row.jadwal_hari || ''),
    jam: sanitizeText(row.jam || row.waktu || row.jadwal_jam || '', 60),
    ruang: sanitizeText(row.ruang || row.ruangan || '', 60),
    status_kelas: sanitizeText(row.status_kelas || '', 24),
    link_grup: sanitizeHttpUrl(row.link_grup || row.link_wa || '', { httpsOnly: true }) || '',
    link_materi:
      sanitizeHttpUrl(row.link_materi || row.link_rps || '', { httpsOnly: true }) || firstModulUrl,
    link_lms: sanitizeHttpUrl(row.link_lms || row.link_mentari || '', { httpsOnly: true }) || '',
    modul: modulList,
  };
}

function mergeMatkulWithJadwal(matkulRows, jadwalRows) {
  const jadwalBySmtAndName = new Map();
  const jadwalByName = new Map();

  if (Array.isArray(jadwalRows)) {
    jadwalRows.forEach((j) => {
      if (!j || typeof j !== 'object') return;
      const nameKey = normalizeMatkulKey(j.matkul);
      if (!nameKey) return;
      const smtKey = `${Number(j.semester) || 0}::${nameKey}`;

      if (!jadwalBySmtAndName.has(smtKey)) {
        jadwalBySmtAndName.set(smtKey, j);
      }
      if (!jadwalByName.has(nameKey)) {
        jadwalByName.set(nameKey, j);
      }
    });
  }

  return (Array.isArray(matkulRows) ? matkulRows : [])
    .map((rawRow) => {
      const base = normalizeMatkulRow(rawRow);
      if (!base) return null;

      const nameKey = normalizeMatkulKey(base.nama);
      const matchedJadwal =
        jadwalBySmtAndName.get(`${Number(base.semester) || 0}::${nameKey}`) ||
        jadwalByName.get(nameKey) ||
        null;

      if (!matchedJadwal) return base;

      const jadwalDosen = sanitizeText(matchedJadwal.dosen, 160);
      const jadwalRuang = sanitizeText(matchedJadwal.ruang, 60);
      const jadwalLink =
        sanitizeHttpUrl(matchedJadwal.catatan_kelas || '', { httpsOnly: true }) || '';

      return {
        ...base,
        dosen:
          isPlaceholderDosen(base.dosen) && !isPlaceholderDosen(jadwalDosen)
            ? jadwalDosen
            : base.dosen,
        hari: base.hari || normalizeDayLabel(matchedJadwal.hari),
        jam: base.jam || sanitizeText(matchedJadwal.jam, 60),
        ruang: base.ruang || (jadwalRuang !== '-' ? jadwalRuang : ''),
        status_kelas: base.status_kelas || sanitizeText(matchedJadwal.status_kelas, 24),
        link_lms: base.link_lms || jadwalLink,
      };
    })
    .filter(Boolean);
}

function readMatkulCache() {
  const raw = readStorageJson(MATKUL_CACHE_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeMatkulRow).filter(Boolean);
}

function writeMatkulCache(items) {
  const clean = (Array.isArray(items) ? items : [])
    .map(normalizeMatkulRow)
    .filter(Boolean);
  writeStorageJson(MATKUL_CACHE_KEY, clean);
}

function getTodayJakartaDay() {
  try {
    const dayStr = new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      timeZone: 'Asia/Jakarta',
    }).format(new Date());
    return normalizeDayLabel(dayStr);
  } catch {
    return '';
  }
}

export default function Matkul({ showAlert }) {
  const portalCtx = usePortalData();
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelasDinamis = PORTAL_IDENTITY.formatClassCode(aktifSmt);

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [matkulList, setMatkulList] = useState(() => readMatkulCache());
  const [loading, setLoading] = useState(
    () => readMatkulCache().length === 0 && isSupabaseConfigured
  );
  const [refreshing, setRefreshing] = useState(false);

  const [selectedDay, setSelectedDay] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [copiedId, setCopiedId] = useState('');

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const copyTimerRef = useRef(null);
  const lastFetchRef = useRef(0);
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  const todayName = useMemo(() => getTodayJakartaDay(), []);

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

  // Kueri terpisah matkul & jadwal_kuliah lalu digabung di klien (larangan embedded join tanpa FK)
  const fetchMatkul = useCallback(async (isManual = false) => {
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
      const [matkulRes, jadwalRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('matkul')
            .select(MATKUL_SELECT_COLUMNS)
            .order('nama', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase.from('jadwal_kuliah').select(JADWAL_SELECT_COLUMNS)
        ),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      if (!matkulRes.error && Array.isArray(matkulRes.data)) {
        const merged = mergeMatkulWithJadwal(
          matkulRes.data,
          !jadwalRes.error && Array.isArray(jadwalRes.data) ? jadwalRes.data : []
        );
        setMatkulList(merged);
        writeMatkulCache(merged);
      }
    } catch {
      // Pertahankan cache terakhir saat koneksi bermasalah
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchMatkul(false);

    const debouncedFetch = createDebouncedFn(() => {
      fetchMatkul(false);
    }, 300);

    let cancelled = false;
    let channel = null;

    const setupChannel = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return null;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      return supabase
        .channel(`public-matkul-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'matkul' },
          debouncedFetch
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'jadwal_kuliah' },
          debouncedFetch
        )
        .subscribe();
    };

    const joinTimer = window.setTimeout(() => {
      channel = setupChannel();
    }, STRICT_MODE_JOIN_DELAY_MS);

    const unsubAkademik = onPortalEvent(
      PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated',
      debouncedFetch
    );
    const unsubJadwal = onPortalEvent(PORTAL_EVENTS.JADWAL_UPDATED, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchMatkul(false);
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handlePullRefresh = () => {
      void fetchMatkul(true);
    };

    const handleStorageSync = (e) => {
      if (e.key === MATKUL_CACHE_KEY) {
        setMatkulList(readMatkulCache());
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
      unsubAkademik();
      unsubJadwal();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchMatkul]);

  const handleCopy = useCallback(
    async (key, text, label) => {
      if (!text) return;
      triggerHaptic(10);
      const ok = await copyToClipboard(text);
      if (!ok) {
        showAlert?.(`Gagal menyalin ${label.toLowerCase()}.`, 'error');
        return;
      }
      setCopiedId(key);
      showAlert?.(`${label} tersalin.`, 'sukses');
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setCopiedId('');
      }, 1800);
    },
    [showAlert]
  );

  const semesterMatkulList = useMemo(() => {
    const hasSemesterField = matkulList.some((m) => m.semester !== null);
    if (!hasSemesterField) return matkulList;
    const matched = matkulList.filter(
      (m) => m.semester === null || Number(m.semester) === Number(aktifSmt)
    );
    return matched.length > 0 ? matched : matkulList;
  }, [matkulList, aktifSmt]);

  const stats = useMemo(() => {
    let totalSks = 0;
    let totalModul = 0;
    let todayCount = 0;

    semesterMatkulList.forEach((m) => {
      totalSks += m.sks || 0;
      totalModul += Array.isArray(m.modul) ? m.modul.length : 0;
      if (todayName && m.hari.toLowerCase() === todayName.toLowerCase()) {
        todayCount += 1;
      }
    });

    return {
      totalMatkul: semesterMatkulList.length,
      totalSks,
      totalModul,
      todayCount,
    };
  }, [semesterMatkulList, todayName]);

  const filteredMatkul = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();

    return semesterMatkulList
      .filter((m) => {
        if (selectedDay === 'TODAY') {
          if (!todayName || m.hari.toLowerCase() !== todayName.toLowerCase()) {
            return false;
          }
        } else if (selectedDay !== 'ALL') {
          if (m.hari.toLowerCase() !== selectedDay.toLowerCase()) {
            return false;
          }
        }

        if (q) {
          const hay = `${m.nama} ${m.kode} ${m.dosen} ${m.hari} ${m.ruang}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }

        return true;
      })
      .sort((a, b) => {
        const orderA = DAY_ORDER[a.hari.toLowerCase()] || 99;
        const orderB = DAY_ORDER[b.hari.toLowerCase()] || 99;
        if (orderA !== orderB) return orderA - orderB;
        if (a.jam && b.jam && a.jam !== b.jam) return a.jam.localeCompare(b.jam);
        return a.nama.localeCompare(b.nama, 'id');
      });
  }, [semesterMatkulList, selectedDay, deferredSearchQuery, todayName]);

  const showModulStat = stats.totalSks === 0 && stats.totalModul > 0;

  return (
    <div className="max-w-4xl mx-auto space-y-5 animate-fade-in">
      {/* Header — Obsidian */}
      <div className="hero-pattern hero-glow-border rounded-2xl p-5 sm:p-6 text-white relative overflow-hidden">
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-[#38BDF8] bg-[#0C2538] border border-[#154C73] px-2.5 py-0.5 rounded-full">
              <GraduationCap className="w-3 h-3" />
              <span>
                {kodeKelasDinamis} · {PORTAL_IDENTITY.shortLabel}
              </span>
            </span>
            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight mt-2">
              Mata Kuliah
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://mentari.unpam.ac.id"
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-extrabold"
            >
              <span>Mentari</span>
              <ExternalLink className="w-3 h-3" />
            </a>

            <a
              href="https://my.unpam.ac.id"
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="btn-hero-solid min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5"
            >
              <span>MyUNPAM</span>
              <ExternalLink className="w-3 h-3 text-[#38BDF8]" />
            </a>

            <button
              type="button"
              onClick={() => fetchMatkul(true)}
              disabled={refreshing || !isOnline}
              aria-label="Segarkan mata kuliah"
              title="Segarkan mata kuliah"
              className="btn-hero-solid w-10 h-10 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${refreshing ? 'animate-spin text-[#38BDF8]' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* Statistik Ringkas */}
        <div className="relative grid grid-cols-3 gap-2.5 mt-5 pt-4 border-t border-[#24324B]">
          <div className="bg-[#16223A] border border-[#24324B] rounded-xl px-3.5 py-2.5">
            <span className="text-[11px] text-[#CBD5E1] block font-semibold">Matkul</span>
            <span className="text-lg font-extrabold text-white tabular-nums">
              {stats.totalMatkul}
            </span>
          </div>
          <div className="bg-[#1B1F44] border border-[#373E85] rounded-xl px-3.5 py-2.5">
            <span className="text-[11px] text-[#C7D2FE] block font-semibold">
              {showModulStat ? 'Modul' : 'SKS'}
            </span>
            <span className="text-lg font-extrabold text-[#A5B4FC] tabular-nums">
              {showModulStat ? stats.totalModul : stats.totalSks}
            </span>
          </div>
          <div className="bg-[#0B2A24] border border-[#145343] rounded-xl px-3.5 py-2.5">
            <span className="text-[11px] text-[#A7F3D0] block font-semibold">
              {todayName ? `Hari Ini (${todayName})` : 'Hari Ini'}
            </span>
            <span className="text-lg font-extrabold text-[#34D399] tabular-nums">
              {stats.todayCount}
            </span>
          </div>
        </div>
      </div>

      {/* Pencarian & Filter Hari (Zero-Reflow Direct Active Styling) */}
      <div className="surface-widget rounded-2xl p-4 space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            inputMode="search"
            enterKeyHint="search"
            maxLength={100}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari matkul, dosen, hari, ruang..."
            aria-label="Cari mata kuliah"
            className="w-full min-h-[42px] pl-10 pr-10 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Hapus pencarian"
              className="w-8 h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="scroll-fade-x overflow-x-auto pb-1 px-0.5 no-scrollbar">
          <div className="segmented-control" role="group" aria-label="Filter hari mata kuliah">
            {DAY_TABS.map((day) => {
              const active = selectedDay === day;
              const label =
                day === 'ALL'
                  ? 'Semua'
                  : day === 'TODAY'
                  ? `Hari Ini${todayName ? ` (${todayName})` : ''}`
                  : day;

              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedDay(day)}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <span className="sr-only" aria-live="polite">
        {filteredMatkul.length} mata kuliah ditampilkan
      </span>

      {/* Grid Mata Kuliah */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5" aria-hidden="true">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="surface-widget rounded-2xl p-5 space-y-3">
              <div className="h-4 w-24 rounded-full skeleton-shimmer" />
              <div className="h-5 w-3/4 rounded skeleton-shimmer" />
              <div className="h-10 w-full rounded-xl skeleton-shimmer" />
            </div>
          ))}
        </div>
      ) : filteredMatkul.length === 0 ? (
        <div className="empty-line-compact px-1">
          <span className="inline-flex items-center gap-1.5">
            <BookOpen className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
            <span>
              {searchQuery || selectedDay !== 'ALL'
                ? 'Mata kuliah tidak ditemukan.'
                : 'Belum ada mata kuliah.'}
            </span>
          </span>
          {(searchQuery || selectedDay !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedDay('ALL');
              }}
              className="btn-ghost min-h-[36px] px-3 py-1 text-xs"
            >
              Reset
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {filteredMatkul.map((mk) => {
            const isToday =
              Boolean(todayName) && mk.hari.toLowerCase() === todayName.toLowerCase();
            const modulCount = Array.isArray(mk.modul) ? mk.modul.length : 0;

            return (
              <article
                key={mk.id}
                className={`surface-widget rounded-2xl p-5 transition-colors duration-150 flex flex-col justify-between gap-4 ${
                  isToday
                    ? 'border-[var(--accent-royal)] border-t-2'
                    : 'hover:border-[var(--accent-royal-border)]'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {mk.kode && (
                        <button
                          type="button"
                          onClick={() => handleCopy(`kode-${mk.id}`, mk.kode, 'Kode')}
                          title="Salin kode"
                          className="badge-indigo hover:opacity-90 inline-flex items-center gap-1 text-[11px] font-mono font-extrabold px-2.5 py-0.5 rounded-full transition-colors duration-150 cursor-pointer"
                        >
                          <span>{mk.kode}</span>
                          {copiedId === `kode-${mk.id}` ? (
                            <Check className="w-3 h-3 text-[var(--status-success-text)]" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      )}

                      {mk.sks > 0 && (
                        <span className="badge-indigo text-[11px] font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
                          {mk.sks} SKS
                        </span>
                      )}

                      {modulCount > 0 && (
                        <span className="badge-info text-[11px] font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
                          {modulCount} Modul
                        </span>
                      )}
                    </div>

                    {isToday && (
                      <span className="badge-warning text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full shrink-0">
                        Hari Ini
                      </span>
                    )}
                  </div>

                  <h3 className="text-base font-extrabold text-[var(--text-primary)] leading-snug">
                    {mk.nama}
                  </h3>

                  {mk.dosen && (
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                      <span className="inline-flex items-center gap-1.5 font-semibold truncate">
                        <UserCheck className="w-3.5 h-3.5 text-[var(--accent-cyan)] shrink-0" />
                        <span className="truncate">{mk.dosen}</span>
                      </span>

                      <button
                        type="button"
                        onClick={() => handleCopy(`dosen-${mk.id}`, mk.dosen, 'Dosen')}
                        aria-label={`Salin nama dosen ${mk.nama}`}
                        title="Salin nama dosen"
                        className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--accent-royal)] flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer"
                      >
                        {copiedId === `dosen-${mk.id}` ? (
                          <Check className="w-3.5 h-3.5 text-[var(--status-success-text)]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-3 pt-3 border-t border-[var(--border-widget)]">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
                    <span className="surface-sub text-[var(--text-secondary)] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg">
                      <CalendarDays className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>{mk.hari || 'Fleksibel'}</span>
                    </span>

                    {mk.jam && (
                      <span className="pill-time inline-flex items-center gap-1 px-2.5 py-1 rounded-lg">
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        <span>{mk.jam}</span>
                      </span>
                    )}

                    {mk.ruang && (
                      <span className="badge-indigo inline-flex items-center gap-1 px-2.5 py-1 rounded-lg">
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        <span>{mk.ruang}</span>
                      </span>
                    )}
                  </div>

                  {(mk.link_grup || mk.link_materi || mk.link_lms) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {mk.link_grup && (
                        <a
                          href={mk.link_grup}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          className="badge-success min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 transition-transform duration-150 active:scale-95"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>Grup WA</span>
                        </a>
                      )}

                      {mk.link_materi && (
                        <a
                          href={mk.link_materi}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          className="badge-indigo min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 transition-transform duration-150 active:scale-95"
                        >
                          <FolderKanban className="w-3.5 h-3.5" />
                          <span>Materi</span>
                        </a>
                      )}

                      {mk.link_lms && (
                        <a
                          href={mk.link_lms}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          className="btn-primary tactile-btn min-h-[38px] px-3 py-1.5 text-xs font-extrabold"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>LMS</span>
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}