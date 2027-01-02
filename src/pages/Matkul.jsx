import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  normalizeEmail,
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
  Bookmark,
  CalendarDays,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  FolderKanban,
  GraduationCap,
  History,
  Layers,
  MapPin,
  MessageCircle,
  RefreshCw,
  Search,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';

const MATKUL_CACHE_KEY = 'sifp013_matkul_cache_v2';
const MATKUL_SELECT_COLUMNS = 'id, nama, dosen, semester, modul';
const JADWAL_SELECT_COLUMNS =
  'id, semester, hari, jam, matkul, dosen, ruang, status_kelas, catatan_kelas';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const DRIVE_FILE_RE =
  /^https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,80})(?:\/|$)/i;
const DRIVE_OPEN_RE =
  /^https:\/\/drive\.google\.com\/open\?(?:.*&)?id=([a-zA-Z0-9_-]{10,80})/i;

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

function resolveDrivePreviewUrl(rawUrl) {
  const safe = sanitizeHttpUrl(rawUrl || '', { httpsOnly: true });
  if (!safe) return '';
  const mFile = safe.match(DRIVE_FILE_RE);
  if (mFile?.[1]) {
    return `https://drive.google.com/file/d/${mFile[1]}/preview`;
  }
  const mOpen = safe.match(DRIVE_OPEN_RE);
  if (mOpen?.[1]) {
    return `https://drive.google.com/file/d/${mOpen[1]}/preview`;
  }
  return '';
}

function normalizeModulItems(rawModul, matkulId = '') {
  if (!Array.isArray(rawModul)) return [];
  const items = [];

  for (let i = 0; i < rawModul.length; i += 1) {
    const entry = rawModul[i];
    if (typeof entry === 'string') {
      const safeUrl = sanitizeHttpUrl(entry, { httpsOnly: true });
      if (safeUrl) {
        items.push({
          id: `${matkulId || 'mk'}-m${i + 1}`,
          judul: `Modul ${i + 1}`,
          url: safeUrl,
          previewUrl: resolveDrivePreviewUrl(safeUrl),
          version: 'v1.0',
          catatan: '',
          updatedAt: '',
          tags: [],
          riwayat: [],
        });
      }
      continue;
    }

    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const judul =
        sanitizeText(entry.judul || entry.nama || entry.title || entry.label || '', 100) ||
        `Modul ${i + 1}`;
      const safeUrl =
        sanitizeHttpUrl(entry.link || entry.url || entry.href || entry.tautan || '', {
          httpsOnly: true,
        }) || '';
      const version = sanitizeText(entry.versi || entry.version || 'v1.0', 20) || 'v1.0';
      const catatan = sanitizeText(entry.catatan || entry.changelog || '', 180);
      const updatedAt = sanitizeText(entry.updated_at || entry.updatedAt || '', 40);
      const tags = Array.isArray(entry.tags)
        ? entry.tags
            .map((t) => sanitizeText(t, 28))
            .filter(Boolean)
            .slice(0, 5)
        : [];
      const riwayat = Array.isArray(entry.riwayat)
        ? entry.riwayat
            .filter((r) => r && typeof r === 'object')
            .slice(0, 6)
            .map((r, rIdx) => ({
              version: sanitizeText(r.versi || r.version || `v0.${rIdx + 1}`, 20),
              catatan: sanitizeText(r.catatan || r.changelog || '', 140),
              tanggal: sanitizeText(r.tanggal || r.updated_at || '', 32),
              url: sanitizeHttpUrl(r.link || r.url || '', { httpsOnly: true }) || '',
            }))
        : [];

      if (safeUrl || judul) {
        items.push({
          id: sanitizeText(String(entry.id || `${matkulId || 'mk'}-m${i + 1}`), 64),
          judul,
          url: safeUrl,
          previewUrl: resolveDrivePreviewUrl(safeUrl),
          version,
          catatan,
          updatedAt,
          tags,
          riwayat,
        });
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

  const strId = String(id);
  const sksNum = Number(row.sks);
  const smtNum = Number(row.semester);
  const modulList = normalizeModulItems(row.modul, strId);
  const firstModulUrl = modulList.find((m) => m.url)?.url || '';

  return {
    id: strId,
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

function getKnowledgeStorageKeys(scopeEmail) {
  const scope = normalizeEmail(scopeEmail) || 'guest';
  return {
    bookmarksKey: `sifp013_kh_bookmarks_${scope}`,
    recentKey: `sifp013_kh_recent_${scope}`,
  };
}

export default function Matkul({ showAlert }) {
  const portalCtx = usePortalData();
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const userEmail = portalCtx?.userEmail || '';
  const isAdmin = Boolean(portalCtx?.isAdmin);
  const daftarSemester = useMemo(() => {
    const raw = Array.isArray(portalCtx?.daftarSemester)
      ? portalCtx.daftarSemester
          .map(Number)
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= 14)
      : [aktifSmt];
    return raw.length > 0 ? raw : [aktifSmt];
  }, [portalCtx?.daftarSemester, aktifSmt]);

  const knowledgeHubEnabled = Boolean(
    typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('knowledge_hub')
      : false
  );
  const smartRecsEnabled = Boolean(
    typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('smart_recommendations')
      : false
  );

  const { bookmarksKey, recentKey } = useMemo(
    () => getKnowledgeStorageKeys(userEmail),
    [userEmail]
  );

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [matkulList, setMatkulList] = useState(() => readMatkulCache());
  const [loading, setLoading] = useState(
    () => readMatkulCache().length === 0 && isSupabaseConfigured
  );
  const [refreshing, setRefreshing] = useState(false);

  const [pickedSmt, setPickedSmt] = useState(null);
  const selectedSmt =
    pickedSmt !== null && daftarSemester.includes(pickedSmt) ? pickedSmt : aktifSmt;
  const kodeKelasDinamis = PORTAL_IDENTITY.formatClassCode(selectedSmt);

  const [hubTab, setHubTab] = useState('matkul');
  const [selectedDay, setSelectedDay] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [copiedId, setCopiedId] = useState('');

  // Knowledge Hub state (terisolasi per user, otomatis terhapus saat logout karena prefiks sifp013_)
  const [bookmarkedDocIds, setBookmarkedDocIds] = useState(() => {
    const raw = readStorageJson(bookmarksKey, []);
    return Array.isArray(raw) ? raw.map(String) : [];
  });
  const [recentDocIds, setRecentDocIds] = useState(() => {
    const raw = readStorageJson(recentKey, []);
    return Array.isArray(raw) ? raw.map(String) : [];
  });
  const [docFilter, setDocFilter] = useState('all');
  const [previewDoc, setPreviewDoc] = useState(null);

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
    const bm = readStorageJson(bookmarksKey, []);
    const rc = readStorageJson(recentKey, []);
    setBookmarkedDocIds(Array.isArray(bm) ? bm.map(String) : []);
    setRecentDocIds(Array.isArray(rc) ? rc.map(String) : []);
  }, [bookmarksKey, recentKey]);

  useEffect(() => {
    if (!knowledgeHubEnabled && hubTab !== 'matkul') {
      setHubTab('matkul');
    }
  }, [knowledgeHubEnabled, hubTab]);

  // Escape & scroll lock untuk Modal Preview PDF
  useEffect(() => {
    if (!previewDoc || typeof document === 'undefined') return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPreviewDoc(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [previewDoc]);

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

  const handleToggleBookmarkDoc = useCallback(
    (docId) => {
      const cleanId = String(docId || '').trim();
      if (!cleanId) return;
      triggerHaptic(8);
      setBookmarkedDocIds((prev) => {
        const exists = prev.includes(cleanId);
        const next = exists
          ? prev.filter((id) => id !== cleanId)
          : [cleanId, ...prev].slice(0, 60);
        writeStorageJson(bookmarksKey, next);
        return next;
      });
    },
    [bookmarksKey]
  );

  const handleOpenDoc = useCallback(
    (doc) => {
      if (!doc) return;
      const cleanId = String(doc.id || '');
      if (cleanId) {
        setRecentDocIds((prev) => {
          const next = [cleanId, ...prev.filter((id) => id !== cleanId)].slice(0, 20);
          writeStorageJson(recentKey, next);
          return next;
        });
      }
      setPreviewDoc(doc);
    },
    [recentKey]
  );

  const semesterMatkulList = useMemo(() => {
    const hasSemesterField = matkulList.some((m) => m.semester !== null);
    if (!hasSemesterField) return matkulList;
    return matkulList.filter(
      (m) => m.semester === null || Number(m.semester) === Number(selectedSmt)
    );
  }, [matkulList, selectedSmt]);

  // Indeks dokumen materi Knowledge Hub (dari matkul.modul JSONB)
  const allSemesterDocs = useMemo(() => {
    const docs = [];
    semesterMatkulList.forEach((mk) => {
      (Array.isArray(mk.modul) ? mk.modul : []).forEach((mod) => {
        docs.push({
          ...mod,
          matkulId: mk.id,
          matkulNama: mk.nama,
          dosen: mk.dosen,
          semester: mk.semester || selectedSmt,
        });
      });
    });
    return docs;
  }, [semesterMatkulList, selectedSmt]);

  const bookmarkSet = useMemo(() => new Set(bookmarkedDocIds), [bookmarkedDocIds]);
  const recentSet = useMemo(() => new Set(recentDocIds), [recentDocIds]);

  const filteredDocs = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return allSemesterDocs.filter((doc) => {
      if (docFilter === 'bookmarked' && !bookmarkSet.has(doc.id)) return false;
      if (docFilter === 'recent' && !recentSet.has(doc.id)) return false;
      if (!q) return true;
      const hay = `${doc.judul} ${doc.matkulNama} ${doc.dosen} ${doc.version} ${doc.catatan} ${(
        doc.tags || []
      ).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allSemesterDocs, docFilter, bookmarkSet, recentSet, deferredSearchQuery]);

  // Rekomendasi materi terkait deterministik (Non-AI: kecocokan matkul/tag dari dokumen yang dibuka/dibookmark)
  const relatedDocs = useMemo(() => {
    if (!previewDoc) return [];
    const previewTags = new Set((previewDoc.tags || []).map((t) => t.toLowerCase()));
    return allSemesterDocs
      .filter((d) => d.id !== previewDoc.id)
      .map((d) => {
        let score = 0;
        if (d.matkulId === previewDoc.matkulId) score += 3;
        if (Number(d.semester) === Number(previewDoc.semester)) score += 1;
        (d.tags || []).forEach((t) => {
          if (previewTags.has(t.toLowerCase())) score += 2;
        });
        return { doc: d, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((entry) => entry.doc);
  }, [previewDoc, allSemesterDocs]);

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
          const modulsText = (m.modul || []).map((md) => md.judul).join(' ');
          const hay = `${m.nama} ${m.kode} ${m.dosen} ${m.hari} ${m.ruang} ${modulsText}`.toLowerCase();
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

  const showModulStat = stats.totalSks === 0 || knowledgeHubEnabled;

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
              {knowledgeHubEnabled && hubTab === 'hub'
                ? 'Academic Knowledge Hub'
                : 'Mata Kuliah'}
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
              {showModulStat ? 'Materi' : 'SKS'}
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

      {/* Pencarian, Pemilih Semester & Mode Knowledge Hub (Feature-Flagged) */}
      <div className="surface-widget rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          {/* Switcher Semester Dinamis */}
          {daftarSemester.length > 1 && (
            <div className="scroll-fade-x overflow-x-auto no-scrollbar">
              <div className="segmented-control" role="group" aria-label="Pilih semester">
                {daftarSemester.map((smt) => (
                  <button
                    key={smt}
                    type="button"
                    aria-pressed={Number(selectedSmt) === Number(smt)}
                    onClick={() => setPickedSmt(smt)}
                    className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-extrabold whitespace-nowrap transition-colors duration-150 cursor-pointer tabular-nums ${
                      Number(selectedSmt) === Number(smt)
                        ? 'bg-[var(--accent-royal)] text-white'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    SMT {smt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Tab Mode Knowledge Hub (hanya muncul bila feature flag knowledge_hub ON) */}
          {knowledgeHubEnabled && (
            <div className="segmented-control" role="tablist" aria-label="Mode tampilan">
              <button
                type="button"
                role="tab"
                aria-selected={hubTab === 'matkul'}
                onClick={() => setHubTab('matkul')}
                className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                  hubTab === 'matkul'
                    ? 'bg-[var(--accent-royal)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Mata Kuliah</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={hubTab === 'hub'}
                onClick={() => setHubTab('hub')}
                className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${
                  hubTab === 'hub'
                    ? 'bg-[var(--accent-royal)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FolderKanban className="w-3.5 h-3.5" />
                <span>Repositori ({allSemesterDocs.length})</span>
              </button>
            </div>
          )}
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            inputMode="search"
            enterKeyHint="search"
            maxLength={100}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              hubTab === 'hub'
                ? 'Cari judul materi, mata kuliah, tag, versi...'
                : 'Cari matkul, dosen, hari, ruang...'
            }
            aria-label={hubTab === 'hub' ? 'Cari dokumen materi' : 'Cari mata kuliah'}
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

        {hubTab === 'matkul' ? (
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
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="segmented-control" role="group" aria-label="Filter dokumen materi">
              {[
                { id: 'all', label: 'Semua', count: allSemesterDocs.length },
                {
                  id: 'bookmarked',
                  label: 'Bookmark',
                  count: allSemesterDocs.filter((d) => bookmarkSet.has(d.id)).length,
                },
                {
                  id: 'recent',
                  label: 'Baru Dibuka',
                  count: allSemesterDocs.filter((d) => recentSet.has(d.id)).length,
                },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={docFilter === tab.id}
                  onClick={() => setDocFilter(tab.id)}
                  className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-extrabold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer tabular-nums ${
                    docFilter === tab.id
                      ? 'bg-[var(--accent-royal)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.count > 0 && <span className="text-[10px]">({tab.count})</span>}
                </button>
              ))}
            </div>

            {isAdmin && (
              <span className="text-[11px] text-[var(--text-muted)] font-semibold">
                Kelola modul di Admin → Akademik
              </span>
            )}
          </div>
        )}
      </div>

      <span className="sr-only" aria-live="polite">
        {hubTab === 'hub'
          ? `${filteredDocs.length} dokumen materi ditampilkan`
          : `${filteredMatkul.length} mata kuliah ditampilkan`}
      </span>

      {/* ==================== TAMPILAN 1: ACADEMIC KNOWLEDGE HUB (REPOSITORI MATERI) ==================== */}
      {knowledgeHubEnabled && hubTab === 'hub' ? (
        loading ? (
          <div className="space-y-2.5" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-20 rounded-2xl skeleton-shimmer" />
            ))}
          </div>
        ) : filteredDocs.length === 0 ? (
          <div className="empty-line-compact px-1">
            <span className="inline-flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
              <span>
                {allSemesterDocs.length === 0
                  ? `Belum ada materi tersimpan untuk Semester ${selectedSmt}.`
                  : 'Materi tidak ditemukan pada filter ini.'}
              </span>
            </span>
            {(searchQuery || docFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setDocFilter('all');
                }}
                className="btn-ghost min-h-[36px] px-3 py-1 text-xs"
              >
                Reset
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredDocs.map((doc) => {
              const isBookmarked = bookmarkSet.has(doc.id);
              const isRecent = recentSet.has(doc.id);

              return (
                <article
                  key={doc.id}
                  className="surface-widget rounded-2xl p-4 hover:border-[var(--accent-royal-border)] transition-colors duration-150 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                        {doc.matkulNama}
                      </span>
                      <span className="badge-info text-[10px] font-mono font-bold px-2 py-0.5 rounded-full">
                        {doc.version}
                      </span>
                      {doc.riwayat.length > 0 && (
                        <span className="text-[10.5px] font-bold text-[var(--text-muted)] inline-flex items-center gap-0.5 tabular-nums">
                          <History className="w-3 h-3" />
                          <span>{doc.riwayat.length + 1} versi</span>
                        </span>
                      )}
                      {isRecent && (
                        <span className="text-[10px] font-bold text-[var(--accent-cyan)]">
                          · Baru dibuka
                        </span>
                      )}
                    </div>

                    <h3 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] leading-snug">
                      {doc.judul}
                    </h3>

                    {doc.catatan && (
                      <p className="text-xs text-[var(--text-secondary)] line-clamp-1">
                        {doc.catatan}
                      </p>
                    )}

                    {doc.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {doc.tags.map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-[var(--surface-sub)] text-[var(--text-muted)] border border-[var(--border-widget)]"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      aria-pressed={isBookmarked}
                      aria-label={isBookmarked ? 'Hapus bookmark materi' : 'Bookmark materi'}
                      onClick={() => handleToggleBookmarkDoc(doc.id)}
                      className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer ${
                        isBookmarked ? 'badge-warning' : 'btn-ghost'
                      }`}
                    >
                      <Bookmark
                        className={`w-4 h-4 ${isBookmarked ? 'fill-current' : ''}`}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleOpenDoc(doc)}
                      className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-extrabold"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>{doc.previewUrl ? 'Preview PDF' : 'Detail'}</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : loading ? (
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
            const modulList = Array.isArray(mk.modul) ? mk.modul : [];
            const modulCount = modulList.length;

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

                  {/* Daftar Materi Inline saat Knowledge Hub aktif */}
                  {knowledgeHubEnabled && modulList.length > 0 && (
                    <div className="space-y-1.5">
                      {modulList.slice(0, 3).map((mod) => (
                        <button
                          key={mod.id}
                          type="button"
                          onClick={() =>
                            handleOpenDoc({
                              ...mod,
                              matkulId: mk.id,
                              matkulNama: mk.nama,
                              dosen: mk.dosen,
                              semester: mk.semester || selectedSmt,
                            })
                          }
                          className="w-full surface-sub hover:border-[var(--accent-royal-border)] px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2 text-xs transition-colors duration-150 cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-1.5 font-bold text-[var(--text-primary)] truncate">
                            <FileText className="w-3.5 h-3.5 text-[var(--accent-cyan)] shrink-0" />
                            <span className="truncate">{mod.judul}</span>
                          </span>
                          <span className="text-[10px] font-mono font-bold text-[var(--text-muted)] shrink-0">
                            {mod.version}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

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

                      {mk.link_materi && !knowledgeHubEnabled && (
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

      {/* Modal Preview PDF / Dokumen Aman (z-50 Portal — Patuh CSP vercel.json) */}
      {previewDoc &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={previewDoc.judul}
            data-portal-modal="true"
            onClick={() => setPreviewDoc(null)}
            className="fixed inset-0 z-50 portal-modal-backdrop flex items-end md:items-center justify-center p-0 md:p-6 animate-fade-in"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="mobile-bottom-sheet md:surface-overlay md:rounded-2xl md:border md:border-[var(--border-strong)] md:shadow-[var(--floating-shadow)] w-full max-w-3xl max-h-[90dvh] flex flex-col overflow-hidden animate-sheet-up md:animate-card-enter"
            >
              <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--border-widget)] flex items-center justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                      {previewDoc.matkulNama}
                    </span>
                    <span className="badge-info text-[10px] font-mono font-bold px-2 py-0.5 rounded-full">
                      {previewDoc.version}
                    </span>
                  </div>
                  <h3 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] truncate mt-1">
                    {previewDoc.judul}
                  </h3>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    aria-pressed={bookmarkSet.has(previewDoc.id)}
                    aria-label="Bookmark dokumen"
                    onClick={() => handleToggleBookmarkDoc(previewDoc.id)}
                    className={`w-10 h-10 rounded-full flex items-center justify-center cursor-pointer ${
                      bookmarkSet.has(previewDoc.id) ? 'badge-warning' : 'btn-ghost'
                    }`}
                  >
                    <Bookmark
                      className={`w-4 h-4 ${
                        bookmarkSet.has(previewDoc.id) ? 'fill-current' : ''
                      }`}
                    />
                  </button>

                  {previewDoc.url && (
                    <a
                      href={previewDoc.url}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Buka</span>
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={() => setPreviewDoc(null)}
                    aria-label="Tutup pratinjau dokumen"
                    className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="p-4 sm:p-5 overflow-y-auto overscroll-contain flex-1 space-y-4">
                {previewDoc.previewUrl ? (
                  <div className="rounded-xl overflow-hidden border border-[var(--border-widget)] bg-[var(--surface-sub)] aspect-[4/3] w-full">
                    <iframe
                      src={previewDoc.previewUrl}
                      title={previewDoc.judul}
                      sandbox="allow-scripts allow-same-origin allow-popups"
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="w-full h-full border-0"
                    />
                  </div>
                ) : (
                  <div className="surface-sub rounded-xl p-5 text-center space-y-2.5">
                    <FileText className="w-8 h-8 text-[var(--accent-cyan)] mx-auto" />
                    <p className="text-xs sm:text-sm font-bold text-[var(--text-primary)]">
                      Pratinjau langsung tersedia untuk dokumen Google Drive.
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      Gunakan tombol <strong>Buka</strong> di atas untuk mengakses tautan materi
                      secara aman di tab baru.
                    </p>
                  </div>
                )}

                {previewDoc.catatan && (
                  <div className="surface-sub rounded-xl p-3.5 space-y-1">
                    <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                      Catatan Versi {previewDoc.version}
                    </span>
                    <p className="text-xs text-[var(--text-secondary)]">{previewDoc.catatan}</p>
                  </div>
                )}

                {/* Version History Materi */}
                {previewDoc.riwayat.length > 0 && (
                  <div className="surface-sub rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-extrabold text-[var(--text-primary)]">
                      <Layers className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>Riwayat Versi</span>
                    </div>
                    <div className="divide-y divide-[var(--border-widget)] text-xs">
                      {previewDoc.riwayat.map((rev, idx) => (
                        <div
                          key={`${rev.version}-${idx}`}
                          className="py-2 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-bold text-[var(--accent-royal)] mr-2">
                              {rev.version}
                            </span>
                            <span className="text-[var(--text-secondary)]">
                              {rev.catatan || 'Revisi sebelumnya'}
                            </span>
                            {rev.tanggal && (
                              <span className="text-[11px] text-[var(--text-muted)] ml-1.5">
                                · {rev.tanggal}
                              </span>
                            )}
                          </div>
                          {rev.url && (
                            <a
                              href={rev.url}
                              target="_blank"
                              rel="noopener noreferrer nofollow"
                              className="text-[var(--accent-royal)] font-bold hover:underline shrink-0"
                            >
                              Buka
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Rekomendasi Materi Terkait (Deterministik Non-AI) */}
                {smartRecsEnabled && relatedDocs.length > 0 && (
                  <div className="surface-sub rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-extrabold text-[var(--text-primary)]">
                      <Sparkles className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>Materi Terkait</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {relatedDocs.map((rel) => (
                        <button
                          key={rel.id}
                          type="button"
                          onClick={() => handleOpenDoc(rel)}
                          className="p-2.5 rounded-xl bg-[var(--surface-1)] border border-[var(--border-widget)] hover:border-[var(--accent-royal-border)] text-left space-y-1 transition-colors duration-150 cursor-pointer"
                        >
                          <p className="text-xs font-extrabold text-[var(--text-primary)] line-clamp-1">
                            {rel.judul}
                          </p>
                          <p className="text-[10.5px] text-[var(--text-muted)] truncate">
                            {rel.matkulNama} · {rel.version}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}