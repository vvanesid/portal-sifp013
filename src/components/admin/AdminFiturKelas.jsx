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
  MAX_RANDOMIZER_HISTORY,
  PORTAL_EVENTS,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  mapSupabaseError,
  mergeRandomizerHistoryList,
  normalizeRandomizerRecord,
  readStorageJson,
  removeRandomizerHistoryItem,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeStorageJson,
} from '../../utils/portalUtils';
import {
  ArrowLeft,
  Award,
  Bell,
  Check,
  Copy,
  Edit3,
  ExternalLink,
  History,
  Layers,
  Loader2,
  Megaphone,
  MoreVertical,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Search,
  Shuffle,
  Sliders,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';

const FITUR_CACHE_KEY = 'sifp013_admin_fitur_kelas_cache_v3';
const LEGACY_FITUR_CACHE_KEY = 'sifp013_admin_fitur_kelas_cache_v2';
const RANDOMIZER_EVENT_NAME =
  PORTAL_EVENTS.RANDOMIZER_UPDATED || 'sifp013-randomizer-updated';
const STRICT_MODE_JOIN_DELAY_MS = 60;

const RANDOMIZER_COLUMNS = 'id, judul, groups, created_at';

const PRIORITAS_OPTIONS = [
  { id: 'Penting', badgeCls: 'badge-danger' },
  { id: 'Akademik', badgeCls: 'badge-indigo' },
  { id: 'Info', badgeCls: 'badge-royal' },
];

const DEFAULT_MODULE_FLAGS = [
  {
    key: 'modul_forum',
    label: 'Forum Diskusi',
    description: 'Diskusi, embed materi & catatan kelas.',
  },
  {
    key: 'modul_kegiatan',
    label: 'Kegiatan & Makrab',
    description: 'Agenda kelas, makrab, konsumsi & panitia.',
  },
  {
    key: 'modul_seminar',
    label: 'Seminar & Workshop',
    description: 'Widget agenda seminar di Beranda.',
  },
  {
    key: 'modul_randomizer',
    label: 'Acak Kelompok',
    description: 'Pembagian kelompok CSPRNG & arsip live.',
  },
  {
    key: 'verifikasi_nim_eksternal',
    label: 'Akses Tamu',
    description: 'Izinkan tamu melihat halaman publik.',
  },
];

const JABATAN_PENGURUS_OPTIONS = [
  'Ketua Kelas (KM)',
  'Wakil Ketua Kelas',
  'Sekretaris',
  'Bendahara',
  'PJ Akademik',
  'Kominfo & Dokumentasi',
  'Koordinator Acara',
];

const MAX_JUDUL_LEN = 140;
const MAX_RANDOMIZER_JUDUL_LEN = 120;
const MAX_ISI_LEN = 500;
const MAX_NAMA_LEN = 120;
const MAX_JABATAN_LEN = 80;

function sanitizeSingle(val, maxLen = 140) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: false });
}

function sanitizeMulti(val, maxLen = 500) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: true });
}

function formatWibShort(isoString) {
  if (!isoString) return '-';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '-';
  return (
    new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Jakarta',
    }).format(dt) + ' WIB'
  );
}

function normalizePengumumanItems(rawData) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return [];

  if (Array.isArray(rawData.items) && rawData.items.length > 0) {
    return rawData.items
      .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
      .map((item, idx) => ({
        id: String(item.id || `ann-${idx + 1}`),
        judul: sanitizeSingle(item.judul || 'Info Kelas', MAX_JUDUL_LEN),
        prioritas: PRIORITAS_OPTIONS.some((p) => p.id === item.prioritas)
          ? item.prioritas
          : 'Info',
        isi: sanitizeMulti(item.isi || '', MAX_ISI_LEN),
        link_tautan: sanitizeHttpUrl(item.link_tautan || '') || '',
        aktif: item.aktif !== false,
        created_at: item.created_at || rawData.updatedAt || new Date().toISOString(),
      }))
      .filter((item) => item.judul || item.isi);
  }

  if (rawData.judul || rawData.isi) {
    return [
      {
        id: 'ann-primary',
        judul: sanitizeSingle(rawData.judul || 'Info Kelas', MAX_JUDUL_LEN),
        prioritas: PRIORITAS_OPTIONS.some((p) => p.id === rawData.prioritas)
          ? rawData.prioritas
          : 'Info',
        isi: sanitizeMulti(rawData.isi || '', MAX_ISI_LEN),
        link_tautan: sanitizeHttpUrl(rawData.link_tautan || '') || '',
        aktif: rawData.aktif !== false,
        created_at: rawData.updatedAt || new Date().toISOString(),
      },
    ];
  }

  return [];
}

function buildPengumumanPayload(items) {
  const cleanItems = (Array.isArray(items) ? items : []).slice(0, 30);
  const topActive = cleanItems.find((item) => item.aktif);
  const nowIso = new Date().toISOString();

  return {
    judul: topActive ? topActive.judul : 'Info Kelas',
    isi: topActive ? topActive.isi : 'Belum ada pengumuman.',
    prioritas: topActive ? topActive.prioritas : 'Info',
    link_tautan: topActive ? topActive.link_tautan : '',
    aktif: Boolean(topActive),
    updatedAt: nowIso,
    items: cleanItems,
  };
}

function normalizeFiturFlags(rawData) {
  const result = {};
  const source =
    rawData && typeof rawData === 'object' && !Array.isArray(rawData)
      ? rawData.flags && typeof rawData.flags === 'object'
        ? rawData.flags
        : rawData
      : {};

  DEFAULT_MODULE_FLAGS.forEach((def) => {
    result[def.key] = source[def.key] !== false;
  });
  return result;
}

function normalizePengurusItems(rawData) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return [];
  const items = Array.isArray(rawData.items) ? rawData.items : [];
  return items
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    .map((item, idx) => ({
      id: String(item.id || `pgr-${idx + 1}`),
      jabatan: sanitizeSingle(item.jabatan || 'Pengurus', MAX_JABATAN_LEN),
      nama: sanitizeSingle(item.nama || '', MAX_NAMA_LEN),
    }))
    .filter((item) => item.nama);
}

function readFiturCache() {
  removeStorageKey(LEGACY_FITUR_CACHE_KEY);
  const parsed = readStorageJson(FITUR_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return {
      pengumumanList: Array.isArray(parsed.pengumumanList) ? parsed.pengumumanList : [],
      fiturMap: normalizeFiturFlags(parsed.fiturMap),
      pengurusList: Array.isArray(parsed.pengurusList) ? parsed.pengurusList : [],
      mahasiswaList: Array.isArray(parsed.mahasiswaList) ? parsed.mahasiswaList : [],
    };
  }
  return null;
}

function writeFiturCache(payload) {
  writeStorageJson(FITUR_CACHE_KEY, payload);
}

export default function AdminFiturKelas({
  initialView = 'fitur',
  isAdmin = false,
  onBack,
  showAlert,
  showConfirm,
}) {
  const portalCtx = usePortalData();
  const ctxRandomizerHistory = portalCtx?.randomizerHistory;
  const ctxRandomizerStatus = portalCtx?.randomizerRealtimeStatus;
  const ctxRefreshRandomizerData = portalCtx?.refreshRandomizerData;
  const ctxSyncLocalRandomizerMutation = portalCtx?.syncLocalRandomizerMutation;
  const ctxSetActiveTab = portalCtx?.setActiveTab;
  const hasPortalRandomizerSync = Array.isArray(ctxRandomizerHistory);

  const aktifSmt = Number(portalCtx?.aktifSmt) || 3;
  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

  const [initialCache] = useState(() => readFiturCache());
  const [activeTab, setActiveTab] = useState(() =>
    initialView === 'pengurus' ? 'pengurus' : 'fitur'
  );
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);

  // Data State
  const [fiturMap, setFiturMap] = useState(
    () => initialCache?.fiturMap || normalizeFiturFlags(null)
  );
  const [pengumumanList, setPengumumanList] = useState(
    () => initialCache?.pengumumanList || []
  );
  const [pengurusList, setPengurusList] = useState(() => initialCache?.pengurusList || []);
  const [mahasiswaList, setMahasiswaList] = useState(() => initialCache?.mahasiswaList || []);
  const [standaloneRandomizerList, setStandaloneRandomizerList] = useState([]);

  // Form Pengumuman & Menu Konteks ⋮
  const [judul, setJudul] = useState('');
  const [prioritas, setPrioritas] = useState('Penting');
  const [isi, setIsi] = useState('');
  const [linkTautan, setLinkTautan] = useState('');
  const [editingAnnId, setEditingAnnId] = useState(null);
  const [editAnnDraft, setEditAnnDraft] = useState(null);
  const [openAnnMenuId, setOpenAnnMenuId] = useState(null);

  // Manajemen Arsip Acak Kelompok (Real-Time)
  const [randomizerSearch, setRandomizerSearch] = useState('');
  const deferredRandomizerSearch = useDeferredValue(randomizerSearch);
  const [editingRandId, setEditingRandId] = useState('');
  const [editRandTitle, setEditRandTitle] = useState('');
  const [busyRandId, setBusyRandId] = useState('');
  const [refreshingRand, setRefreshingRand] = useState(false);

  // Form Pengurus Kelas
  const [pgJabatan, setPgJabatan] = useState(JABATAN_PENGURUS_OPTIONS[0]);
  const [pgNama, setPgNama] = useState('');
  const [editingPgId, setEditingPgId] = useState(null);
  const [editPgDraft, setEditPgDraft] = useState(null);

  // Busy & Copy States
  const [saving, setSaving] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyPengumumanId, setBusyPengumumanId] = useState(null);
  const [busyModuleKey, setBusyModuleKey] = useState(null);
  const [copiedId, setCopiedId] = useState(null);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const savingEditRef = useRef(false);
  const randMutationRef = useRef(false);
  const copyTimerRef = useRef(null);
  const actionLimiterRef = useRef(createActionRateLimiter(1000));

  const hasUnsavedChanges = Boolean(
    judul.trim() ||
      isi.trim() ||
      linkTautan.trim() ||
      pgNama.trim() ||
      editingAnnId ||
      editingRandId ||
      editingPgId
  );

  const handleSafeBack = useCallback(() => {
    if (hasUnsavedChanges && typeof showConfirm === 'function') {
      showConfirm(
        'Ada perubahan yang belum disimpan. Keluar dan buang perubahan?',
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
    if (!openAnnMenuId) return undefined;
    const handleOutside = (e) => {
      if (!e.target.closest?.('[data-ann-menu-root="true"]')) {
        setOpenAnnMenuId(null);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setOpenAnnMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openAnnMenuId]);

  const fetchAll = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const [pengaturanRes, mhsRes, randRes] = await Promise.all([
        withTransientRetry(() =>
          supabase
            .from('pengaturan')
            .select('id, data')
            .in('id', ['fitur_kelas', 'pengumuman_kelas', 'pengurus_kelas'])
        ),
        withTransientRetry(() =>
          supabase.from('mahasiswa').select('id, nim, nama').order('nama', { ascending: true })
        ),
        !hasPortalRandomizerSync
          ? withTransientRetry(() =>
              supabase
                .from('riwayat_randomizer')
                .select(RANDOMIZER_COLUMNS)
                .order('created_at', { ascending: false })
                .limit(MAX_RANDOMIZER_HISTORY)
            )
          : Promise.resolve({ data: null, error: null }),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const pengaturanRows =
        !pengaturanRes.error && Array.isArray(pengaturanRes.data) ? pengaturanRes.data : [];
      const fiturRow = pengaturanRows.find((r) => r?.id === 'fitur_kelas')?.data;
      const annRow = pengaturanRows.find((r) => r?.id === 'pengumuman_kelas')?.data;
      const pengurusRow = pengaturanRows.find((r) => r?.id === 'pengurus_kelas')?.data;

      const nextFiturMap = normalizeFiturFlags(fiturRow);
      const nextPengumuman = normalizePengumumanItems(annRow);
      const nextPengurus = normalizePengurusItems(pengurusRow);
      const nextMhs = !mhsRes.error && Array.isArray(mhsRes.data) ? mhsRes.data : null;

      if (!pengaturanRes.error) {
        setFiturMap(nextFiturMap);
        setPengumumanList(nextPengumuman);
        setPengurusList(nextPengurus);
      }
      if (nextMhs) setMahasiswaList(nextMhs);
      if (!hasPortalRandomizerSync && !randRes.error && Array.isArray(randRes.data)) {
        setStandaloneRandomizerList(
          mergeRandomizerHistoryList([], randRes.data, MAX_RANDOMIZER_HISTORY)
        );
      }

      if (!pengaturanRes.error) {
        writeFiturCache({
          fiturMap: nextFiturMap,
          pengumumanList: nextPengumuman,
          pengurusList: nextPengurus,
          mahasiswaList: nextMhs || [],
        });
      }
    } catch {
      // Pertahankan cache terakhir saat koneksi bermasalah
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [hasPortalRandomizerSync]);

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
            .channel(`admin-fitur-sync-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'pengaturan' },
              debouncedFetch
            );

          if (!hasPortalRandomizerSync) {
            channel.on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'riwayat_randomizer' },
              debouncedFetch
            );
          }

          channel.subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const handleStorage = (e) => {
      if (e.key === FITUR_CACHE_KEY && isMountedRef.current) {
        const synced = readFiturCache();
        if (synced) {
          setFiturMap(synced.fiturMap);
          setPengumumanList(synced.pengumumanList);
          setPengurusList(synced.pengurusList);
          setMahasiswaList(synced.mahasiswaList);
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
  }, [fetchAll, hasPortalRandomizerSync]);

  // ==================== SAKELAR MODUL PORTAL ====================
  const handleToggleModule = async (mod) => {
    if (!isAdmin || busyModuleKey === mod.key || !isSupabaseConfigured) return;
    const nextActive = !fiturMap[mod.key];
    const nextMap = { ...fiturMap, [mod.key]: nextActive };

    setBusyModuleKey(mod.key);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized || !authCheck.isSuperAdmin) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase
        .from('pengaturan')
        .upsert({ id: 'fitur_kelas', data: nextMap }, { onConflict: 'id' });

      if (error) throw error;

      if (isMountedRef.current) setFiturMap(nextMap);
      await fetchAll();
      emitPortalEvent(PORTAL_EVENTS.FITUR_UPDATED, nextMap);
      emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED);
      showAlert?.(`${mod.label}: ${nextActive ? 'Aktif' : 'Nonaktif'}.`, 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengubah status fitur.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyModuleKey(null);
    }
  };

  // ==================== ARSIP ACAK KELOMPOK (public.riwayat_randomizer) ====================
  const randomizerHistoryList = useMemo(() => {
    const source = hasPortalRandomizerSync ? ctxRandomizerHistory : standaloneRandomizerList;
    if (!Array.isArray(source)) return [];
    return mergeRandomizerHistoryList([], source, MAX_RANDOMIZER_HISTORY);
  }, [hasPortalRandomizerSync, ctxRandomizerHistory, standaloneRandomizerList]);

  const filteredRandomizerList = useMemo(() => {
    const q = deferredRandomizerSearch.trim().toLowerCase();
    if (!q) return randomizerHistoryList;
    return randomizerHistoryList.filter((item) => {
      if (item.judul.toLowerCase().includes(q)) return true;
      return item.groups.some((g) =>
        g.anggota.some((m) => m.nama.toLowerCase().includes(q))
      );
    });
  }, [randomizerHistoryList, deferredRandomizerSearch]);

  const randomizerStatus = hasPortalRandomizerSync
    ? ctxRandomizerStatus || (isSupabaseConfigured ? 'connecting' : 'offline')
    : isSupabaseConfigured
    ? 'live'
    : 'offline';

  const handleRefreshRandomizer = useCallback(async () => {
    if (!isSupabaseConfigured || !actionLimiterRef.current.tryAcquire()) return;
    setRefreshingRand(true);
    try {
      if (typeof ctxRefreshRandomizerData === 'function') {
        await ctxRefreshRandomizerData();
      } else {
        await fetchAll();
      }
    } finally {
      if (isMountedRef.current) setRefreshingRand(false);
    }
  }, [ctxRefreshRandomizerData, fetchAll]);

  const handleSimpanEditRandomizer = async (item) => {
    if (!isAdmin || !item?.id || randMutationRef.current || !isSupabaseConfigured) return;
    const cleanJudul = sanitizeSingle(editRandTitle, MAX_RANDOMIZER_JUDUL_LEN);
    if (!cleanJudul) {
      showAlert?.('Judul arsip wajib diisi.', 'error');
      return;
    }
    if (cleanJudul === item.judul) {
      setEditingRandId('');
      setEditRandTitle('');
      return;
    }
    if (!actionLimiterRef.current.tryAcquire()) return;

    randMutationRef.current = true;
    setBusyRandId(item.id);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized || !authCheck.isSuperAdmin) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { data: updatedRow, error } = await supabase
        .from('riwayat_randomizer')
        .update({ judul: cleanJudul })
        .eq('id', item.id)
        .select(RANDOMIZER_COLUMNS)
        .single();

      if (error || !updatedRow) {
        throw error || new Error('42501');
      }

      const normalized = normalizeRandomizerRecord(updatedRow);
      if (!normalized) throw new Error('INVALID_RECORD');

      if (typeof ctxSyncLocalRandomizerMutation === 'function') {
        ctxSyncLocalRandomizerMutation({
          type: 'UPDATE',
          record: normalized,
          id: normalized.id,
        });
      } else {
        setStandaloneRandomizerList((prev) =>
          mergeRandomizerHistoryList(prev, normalized, MAX_RANDOMIZER_HISTORY)
        );
        emitPortalEvent(RANDOMIZER_EVENT_NAME, {
          type: 'UPDATE',
          id: normalized.id,
          record: normalized,
          source: 'local',
          ts: Date.now(),
        });
      }

      if (isMountedRef.current) {
        setEditingRandId('');
        setEditRandTitle('');
      }
      showAlert?.('Arsip kelompok diperbarui live.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui arsip kelompok.'), 'error');
    } finally {
      randMutationRef.current = false;
      if (isMountedRef.current) setBusyRandId('');
    }
  };

  const handleHapusRandomizer = (item) => {
    if (!isAdmin || !item?.id || !isSupabaseConfigured) return;
    showConfirm?.(
      `Hapus arsip kelompok "${item.judul}" secara permanen?`,
      async () => {
        if (randMutationRef.current) return;
        randMutationRef.current = true;
        setBusyRandId(item.id);
        try {
          const authCheck = await verifyAuthorizedAdmin(supabase);
          if (!authCheck.authorized || !authCheck.isSuperAdmin) {
            showAlert?.('Akses admin tidak terverifikasi.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('riwayat_randomizer')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }

          if (typeof ctxSyncLocalRandomizerMutation === 'function') {
            ctxSyncLocalRandomizerMutation({
              type: 'DELETE',
              record: null,
              id: item.id,
            });
          } else {
            setStandaloneRandomizerList((prev) => removeRandomizerHistoryItem(prev, item.id));
            emitPortalEvent(RANDOMIZER_EVENT_NAME, {
              type: 'DELETE',
              id: item.id,
              record: null,
              source: 'local',
              ts: Date.now(),
            });
          }

          showAlert?.('Arsip kelompok dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus arsip kelompok.'), 'error');
        } finally {
          randMutationRef.current = false;
          if (isMountedRef.current) setBusyRandId('');
        }
      },
      {
        title: 'Hapus Arsip Kelompok?',
        variant: 'danger',
        targetLabel: item.judul,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== CRUD PENGUMUMAN (pengaturan.pengumuman_kelas) ====================
  const savePengumumanItems = async (nextItems, successMsg) => {
    const authCheck = await verifyAuthorizedAdmin(supabase);
    if (!authCheck.authorized || !authCheck.isSuperAdmin) {
      showAlert?.('Akses admin tidak terverifikasi.', 'error');
      return false;
    }

    const payload = buildPengumumanPayload(nextItems);
    const { error } = await supabase
      .from('pengaturan')
      .upsert({ id: 'pengumuman_kelas', data: payload }, { onConflict: 'id' });

    if (error) {
      showAlert?.(mapSupabaseError(error, 'Gagal menyimpan pengumuman.'), 'error');
      return false;
    }

    await fetchAll();
    emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED, payload);
    showAlert?.(successMsg, 'sukses');
    return true;
  };

  const handleTambahPengumuman = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingRef.current || !isSupabaseConfigured) return;

    const cleanJudul = sanitizeSingle(judul, MAX_JUDUL_LEN);
    const cleanIsi = sanitizeMulti(isi, MAX_ISI_LEN);
    if (!cleanJudul || !cleanIsi) {
      showAlert?.('Judul dan isi pengumuman wajib diisi.', 'error');
      return;
    }

    const rawLink = linkTautan.trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink) : '';
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali http:// atau https://.', 'error');
      return;
    }

    const newItem = {
      id: `ann-${Date.now()}`,
      judul: cleanJudul,
      prioritas: PRIORITAS_OPTIONS.some((p) => p.id === prioritas) ? prioritas : 'Penting',
      isi: cleanIsi,
      link_tautan: safeUrl,
      aktif: true,
      created_at: new Date().toISOString(),
    };

    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await savePengumumanItems([newItem, ...pengumumanList], 'Pengumuman diterbitkan.');
      if (ok && isMountedRef.current) {
        setJudul('');
        setIsi('');
        setLinkTautan('');
        setPrioritas('Penting');
      }
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleTogglePengumumanAktif = async (item) => {
    if (!isAdmin || busyPengumumanId === item.id || !isSupabaseConfigured) return;
    setBusyPengumumanId(item.id);
    try {
      const nextItems = pengumumanList.map((entry) =>
        entry.id === item.id ? { ...entry, aktif: !entry.aktif } : entry
      );
      await savePengumumanItems(
        nextItems,
        !item.aktif ? 'Pengumuman ditayangkan.' : 'Pengumuman disembunyikan.'
      );
    } finally {
      if (isMountedRef.current) setBusyPengumumanId(null);
    }
  };

  const handleSimpanEditPengumuman = async (id) => {
    if (!isAdmin || savingEditRef.current || !editAnnDraft || !isSupabaseConfigured) return;

    const cleanJudul = sanitizeSingle(editAnnDraft.judul, MAX_JUDUL_LEN);
    const cleanIsi = sanitizeMulti(editAnnDraft.isi, MAX_ISI_LEN);
    if (!cleanJudul || !cleanIsi) {
      showAlert?.('Judul dan isi pengumuman wajib diisi.', 'error');
      return;
    }

    const rawLink = String(editAnnDraft.link_tautan || '').trim();
    const safeUrl = rawLink ? sanitizeHttpUrl(rawLink) : '';
    if (rawLink && !safeUrl) {
      showAlert?.('Link harus diawali http:// atau https://.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const nextItems = pengumumanList.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              judul: cleanJudul,
              prioritas: PRIORITAS_OPTIONS.some((p) => p.id === editAnnDraft.prioritas)
                ? editAnnDraft.prioritas
                : 'Info',
              isi: cleanIsi,
              link_tautan: safeUrl,
            }
          : entry
      );
      const ok = await savePengumumanItems(nextItems, 'Pengumuman diperbarui.');
      if (ok && isMountedRef.current) {
        setEditingAnnId(null);
        setEditAnnDraft(null);
      }
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusPengumuman = (item) => {
    if (!isAdmin) return;
    showConfirm?.(
      `Hapus pengumuman "${item.judul}"?`,
      async () => {
        const nextItems = pengumumanList.filter((entry) => entry.id !== item.id);
        await savePengumumanItems(nextItems, 'Pengumuman dihapus.');
      },
      {
        title: 'Hapus Pengumuman?',
        variant: 'danger',
        targetLabel: item.judul,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const handleCopyText = useCallback(
    async (key, text, msg) => {
      const ok = await copyToClipboard(text);
      if (!ok) {
        showAlert?.('Gagal menyalin.', 'error');
        return;
      }
      setCopiedId(key);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setCopiedId(null);
      }, 2000);
      showAlert?.(msg, 'sukses');
    },
    [showAlert]
  );

  // ==================== CRUD PENGURUS KELAS (pengaturan.pengurus_kelas) ====================
  const savePengurusItems = async (nextItems, successMsg) => {
    const authCheck = await verifyAuthorizedAdmin(supabase);
    if (!authCheck.authorized || !authCheck.isSuperAdmin) {
      showAlert?.('Akses admin tidak terverifikasi.', 'error');
      return false;
    }

    const cleanItems = nextItems.map((item) => ({
      id: item.id,
      jabatan: sanitizeSingle(item.jabatan, MAX_JABATAN_LEN) || 'Pengurus',
      nama: sanitizeSingle(item.nama, MAX_NAMA_LEN),
    }));

    const { error } = await supabase
      .from('pengaturan')
      .upsert(
        { id: 'pengurus_kelas', data: { items: cleanItems, updatedAt: new Date().toISOString() } },
        { onConflict: 'id' }
      );

    if (error) {
      showAlert?.(mapSupabaseError(error, 'Gagal menyimpan struktur pengurus.'), 'error');
      return false;
    }

    await fetchAll();
    emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
    showAlert?.(successMsg, 'sukses');
    return true;
  };

  const handleTambahPengurus = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingRef.current || !isSupabaseConfigured) return;

    const cleanJabatan = sanitizeSingle(pgJabatan, MAX_JABATAN_LEN);
    const cleanNama = sanitizeSingle(pgNama, MAX_NAMA_LEN);
    if (!cleanJabatan || !cleanNama) {
      showAlert?.('Jabatan dan nama pengurus wajib diisi.', 'error');
      return;
    }

    const nextItems = [
      ...pengurusList,
      { id: `pgr-${Date.now()}`, jabatan: cleanJabatan, nama: cleanNama },
    ];

    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await savePengurusItems(nextItems, 'Pengurus ditambahkan.');
      if (ok && isMountedRef.current) {
        setPgNama('');
      }
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleSimpanEditPengurus = async (id) => {
    if (!isAdmin || savingEditRef.current || !editPgDraft || !isSupabaseConfigured) return;
    const cleanJabatan = sanitizeSingle(editPgDraft.jabatan, MAX_JABATAN_LEN);
    const cleanNama = sanitizeSingle(editPgDraft.nama, MAX_NAMA_LEN);
    if (!cleanJabatan || !cleanNama) {
      showAlert?.('Jabatan dan nama pengurus wajib diisi.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const nextItems = pengurusList.map((item) =>
        item.id === id ? { ...item, jabatan: cleanJabatan, nama: cleanNama } : item
      );
      const ok = await savePengurusItems(nextItems, 'Data pengurus diperbarui.');
      if (ok && isMountedRef.current) {
        setEditingPgId(null);
        setEditPgDraft(null);
      }
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusPengurus = (item) => {
    if (!isAdmin) return;
    showConfirm?.(
      `Hapus ${item.nama} (${item.jabatan}) dari struktur pengurus?`,
      async () => {
        const nextItems = pengurusList.filter((entry) => entry.id !== item.id);
        await savePengurusItems(nextItems, 'Pengurus dihapus.');
      },
      {
        title: 'Hapus Pengurus?',
        variant: 'danger',
        targetLabel: `${item.jabatan} — ${item.nama}`,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const inputCls =
    'w-full px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';
  const editInputCls =
    'w-full px-3 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-lg text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';

  if (!isAdmin) return null;

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center gap-2 pb-3.5 border-b border-[var(--border-widget)]">
        <button
          type="button"
          onClick={handleSafeBack}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>

        <div className="segmented-control" role="tablist">
          {[
            { id: 'fitur', label: 'Fitur', icon: Sliders },
            { id: 'pengurus', label: 'Pengurus', icon: Award },
          ].map((tab) => {
            const IconComp = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setActiveTab(tab.id);
                  setOpenAnnMenuId(null);
                }}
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

      {/* ==================== TAB 1: FITUR, PENGUMUMAN & ARSIP RANDOMIZER ==================== */}
      {activeTab === 'fitur' && (
        <div className="space-y-6">
          {/* Sakelar Modul Portal */}
          <section className="surface-sub p-5 rounded-2xl space-y-3.5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <Sliders className="w-5 h-5" />
              </div>
              <h3 className="text-base font-extrabold text-[var(--text-primary)]">Fitur Portal</h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {DEFAULT_MODULE_FLAGS.map((mod) => {
                const aktif = fiturMap[mod.key] !== false;
                const isBusy = busyModuleKey === mod.key;
                return (
                  <div
                    key={mod.key}
                    className={`p-4 rounded-xl border transition-colors duration-150 flex items-start justify-between gap-3 ${
                      aktif
                        ? 'surface-widget'
                        : 'bg-[var(--bg-muted)] border-[var(--border-widget)]'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <Layers className="w-3.5 h-3.5 text-[var(--accent-cyan)] shrink-0" />
                        <h4
                          className={`font-extrabold text-xs sm:text-sm ${
                            aktif ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                          }`}
                        >
                          {mod.label}
                        </h4>
                      </div>
                      <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                        {mod.description}
                      </p>
                    </div>

                    <button
                      type="button"
                      aria-pressed={aktif}
                      disabled={isBusy}
                      onClick={() => handleToggleModule(mod)}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold inline-flex items-center gap-1.5 shrink-0 transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-60 ${
                        aktif ? 'badge-success' : 'btn-ghost'
                      }`}
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Power className="w-3.5 h-3.5" />
                      )}
                      <span>{aktif ? 'Aktif' : 'Nonaktif'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Arsip Acak Kelompok (Real-Time Sync) */}
          <section className="surface-sub p-5 rounded-2xl space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                  <History className="w-5 h-5" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                    Arsip Randomizer ({randomizerHistoryList.length})
                  </h3>
                  {randomizerStatus === 'live' ? (
                    <span className="badge-success inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                      <Radio className="w-3 h-3" />
                      <span>Live</span>
                    </span>
                  ) : (
                    <span className="badge-warning inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                      <WifiOff className="w-3 h-3" />
                      <span>{randomizerStatus === 'offline' ? 'Offline' : 'Sinkron...'}</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {typeof ctxSetActiveTab === 'function' && (
                  <button
                    type="button"
                    onClick={() => ctxSetActiveTab('randomizer')}
                    className="btn-primary tactile-btn px-3 py-1.5 text-xs font-extrabold"
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                    <span>Randomizer</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={refreshingRand}
                  onClick={handleRefreshRandomizer}
                  aria-label="Segarkan arsip acak kelompok"
                  title="Segarkan"
                  className="w-9 h-9 rounded-full bg-[var(--surface-1)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${
                      refreshingRand ? 'animate-spin text-[var(--accent-royal)]' : ''
                    }`}
                  />
                </button>
              </div>
            </div>

            {randomizerHistoryList.length > 2 && (
              <div className="relative max-w-xs">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  maxLength={80}
                  value={randomizerSearch}
                  aria-label="Cari arsip acak kelompok"
                  onChange={(e) => setRandomizerSearch(e.target.value)}
                  placeholder="Cari judul atau anggota..."
                  className="w-full pl-8 pr-8 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                />
                {randomizerSearch && (
                  <button
                    type="button"
                    onClick={() => setRandomizerSearch('')}
                    aria-label="Hapus pencarian arsip kelompok"
                    className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            <span className="sr-only" aria-live="polite">
              {filteredRandomizerList.length} arsip kelompok ditampilkan
            </span>

            {filteredRandomizerList.length === 0 ? (
              <div className="surface-widget p-6 border-dashed border-[var(--border-strong)] rounded-xl text-center text-xs font-semibold text-[var(--text-muted)]">
                {randomizerHistoryList.length === 0 ? 'Belum ada arsip.' : 'Arsip tidak ditemukan.'}
              </div>
            ) : (
              <div className="surface-widget divide-y divide-[var(--border-widget)] rounded-xl overflow-hidden">
                {filteredRandomizerList.map((item) => {
                  const isEditing = editingRandId === item.id;
                  const isBusy = busyRandId === item.id;

                  return (
                    <div
                      key={item.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-[var(--surface-sub)] transition-colors duration-150"
                    >
                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              maxLength={MAX_RANDOMIZER_JUDUL_LEN}
                              value={editRandTitle}
                              aria-label="Edit judul arsip kelompok"
                              onChange={(e) => setEditRandTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSimpanEditRandomizer(item);
                                } else if (e.key === 'Escape') {
                                  setEditingRandId('');
                                  setEditRandTitle('');
                                }
                              }}
                              className="flex-1 px-2.5 py-1.5 bg-[var(--surface-1)] border border-[var(--accent-royal)] rounded-lg text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)]"
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleSimpanEditRandomizer(item)}
                              aria-label="Simpan judul arsip"
                              className="btn-success w-8 h-8 p-0"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingRandId('');
                                setEditRandTitle('');
                              }}
                              aria-label="Batal edit judul"
                              className="btn-ghost w-8 h-8 p-0"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <p className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                            {item.judul}
                          </p>
                        )}
                        <p className="text-[11px] text-[var(--text-muted)] tabular-nums mt-0.5">
                          {item.jumlah_kelompok} kelompok • {item.total_peserta} peserta •{' '}
                          {formatWibShort(item.created_at)}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!isEditing && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setEditingRandId(item.id);
                              setEditRandTitle(item.judul || '');
                            }}
                            title="Edit judul arsip"
                            aria-label={`Edit ${item.judul}`}
                            className="badge-warning active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleHapusRandomizer(item)}
                          title="Hapus arsip"
                          aria-label={`Hapus ${item.judul}`}
                          className="badge-danger active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Form Pengumuman Kelas */}
          <form
            onSubmit={handleTambahPengumuman}
            className="surface-sub p-5 rounded-2xl space-y-3.5"
          >
            <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
              Pengumuman Baru ({kodeKelas})
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Judul Pengumuman *
                </label>
                <input
                  type="text"
                  maxLength={MAX_JUDUL_LEN}
                  value={judul}
                  onChange={(e) => setJudul(e.target.value)}
                  placeholder="Perubahan ruang kuliah / agenda kelas"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Prioritas
                </label>
                <select
                  value={prioritas}
                  onChange={(e) => setPrioritas(e.target.value)}
                  className={`${inputCls} font-bold`}
                >
                  {PRIORITAS_OPTIONS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Isi Pengumuman *
                </label>
                <textarea
                  rows={3}
                  maxLength={MAX_ISI_LEN}
                  value={isi}
                  onChange={(e) => setIsi(e.target.value)}
                  placeholder="Detail informasi kelas..."
                  className={inputCls}
                />
              </div>

              <div className="sm:col-span-3">
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Tautan Lampiran
                </label>
                <input
                  type="url"
                  value={linkTautan}
                  onChange={(e) => setLinkTautan(e.target.value)}
                  placeholder="https://drive.google.com/..."
                  className={inputCls}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="btn-success tactile-btn px-5 py-2.5 text-xs font-extrabold"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{saving ? 'Menerbitkan...' : 'Terbitkan'}</span>
            </button>
          </form>

          {/* Arsip Pengumuman — Menu Overlay ⋮ */}
          <section>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <Megaphone className="w-5 h-5" />
              </div>
              <h3 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tabular-nums">
                Arsip Pengumuman ({pengumumanList.length})
              </h3>
            </div>

            {loading ? (
              <div className="space-y-3" aria-hidden="true">
                {[1, 2].map((n) => (
                  <div key={n} className="h-24 rounded-2xl skeleton-shimmer" />
                ))}
              </div>
            ) : pengumumanList.length === 0 ? (
              <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
                Belum ada pengumuman.
              </div>
            ) : (
              <div className="space-y-3">
                {pengumumanList.map((item) => {
                  const isEditing = editingAnnId === item.id && editAnnDraft;
                  const prioMeta =
                    PRIORITAS_OPTIONS.find((p) => p.id === (item.prioritas || 'Info')) ||
                    PRIORITAS_OPTIONS[2];
                  const safeUrl = sanitizeHttpUrl(item.link_tautan);
                  const isMenuOpen = openAnnMenuId === item.id;

                  return (
                    <div
                      key={item.id}
                      className={`p-4 rounded-2xl border transition-colors duration-150 ${
                        item.aktif
                          ? 'surface-widget hover:border-[var(--accent-royal-border)]'
                          : 'bg-[var(--bg-muted)] border-[var(--border-widget)]'
                      }`}
                    >
                      {!isEditing ? (
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1.5 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${prioMeta.badgeCls}`}
                              >
                                {item.prioritas || 'Info'}
                              </span>
                              <span
                                className={`text-[10.5px] font-bold px-2.5 py-0.5 rounded-full ${
                                  item.aktif
                                    ? 'badge-success'
                                    : 'bg-[var(--surface-1)] text-[var(--text-muted)] border border-[var(--border-widget)]'
                                }`}
                              >
                                {item.aktif ? 'Tayang' : 'Disembunyikan'}
                              </span>
                              {item.created_at && (
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  •{' '}
                                  {new Date(item.created_at).toLocaleDateString('id-ID', {
                                    day: 'numeric',
                                    month: 'short',
                                    year: 'numeric',
                                  })}
                                </span>
                              )}
                            </div>

                            <h4
                              className={`font-extrabold text-sm ${
                                item.aktif
                                  ? 'text-[var(--text-primary)]'
                                  : 'text-[var(--text-muted)]'
                              }`}
                            >
                              {item.judul}
                            </h4>
                            <p className="text-xs text-[var(--text-secondary)] whitespace-pre-line">
                              {item.isi}
                            </p>

                            {safeUrl && (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="text-xs text-[var(--accent-royal)] hover:underline font-bold inline-flex items-center gap-1 pt-0.5"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Buka Lampiran</span>
                              </a>
                            )}
                          </div>

                          <div data-ann-menu-root="true" className="relative shrink-0">
                            <button
                              type="button"
                              aria-expanded={isMenuOpen}
                              aria-haspopup="menu"
                              aria-label={`Opsi pengumuman ${item.judul}`}
                              title="Opsi"
                              onClick={() =>
                                setOpenAnnMenuId((prev) => (prev === item.id ? null : item.id))
                              }
                              className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                            >
                              <MoreVertical className="w-4 h-4" />
                            </button>

                            {isMenuOpen && (
                              <div
                                role="menu"
                                className="surface-overlay absolute right-0 mt-1.5 w-44 rounded-2xl p-1.5 z-30 animate-scale-fade"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={busyPengumumanId === item.id}
                                  onClick={() => {
                                    setOpenAnnMenuId(null);
                                    handleTogglePengumumanAktif(item);
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer disabled:opacity-50"
                                >
                                  {busyPengumumanId === item.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-royal)]" />
                                  ) : (
                                    <Bell className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                                  )}
                                  <span>{item.aktif ? 'Sembunyikan' : 'Tayangkan'}</span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenAnnMenuId(null);
                                    const lines = [
                                      `*[PENGUMUMAN ${kodeKelas} — ${(
                                        item.prioritas || 'INFO'
                                      ).toUpperCase()}]*`,
                                      `*${item.judul}*`,
                                      '',
                                      item.isi,
                                      safeUrl ? `\nTautan: ${safeUrl}` : null,
                                    ].filter(Boolean);
                                    handleCopyText(item.id, lines.join('\n'), 'Pengumuman disalin.');
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                                >
                                  {copiedId === item.id ? (
                                    <Check className="w-3.5 h-3.5 text-[var(--status-success-text)]" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                                  )}
                                  <span>{copiedId === item.id ? 'Tersalin' : 'Salin WA'}</span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenAnnMenuId(null);
                                    setEditingAnnId(item.id);
                                    setEditAnnDraft({
                                      judul: item.judul || '',
                                      prioritas: item.prioritas || 'Info',
                                      isi: item.isi || '',
                                      link_tautan: item.link_tautan || '',
                                    });
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                                  <span>Edit</span>
                                </button>

                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenAnnMenuId(null);
                                    handleHapusPengumuman(item);
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] text-left transition-colors duration-150 cursor-pointer"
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
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div className="sm:col-span-2">
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Judul
                              </label>
                              <input
                                type="text"
                                maxLength={MAX_JUDUL_LEN}
                                value={editAnnDraft.judul}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, judul: e.target.value }))
                                }
                                className={`${editInputCls} font-bold`}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Prioritas
                              </label>
                              <select
                                value={editAnnDraft.prioritas}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, prioritas: e.target.value }))
                                }
                                className={`${editInputCls} font-bold`}
                              >
                                {PRIORITAS_OPTIONS.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.id}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="sm:col-span-3">
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Isi
                              </label>
                              <textarea
                                rows={3}
                                maxLength={MAX_ISI_LEN}
                                value={editAnnDraft.isi}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, isi: e.target.value }))
                                }
                                className={editInputCls}
                              />
                            </div>
                            <div className="sm:col-span-3">
                              <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                                Link Lampiran
                              </label>
                              <input
                                type="url"
                                value={editAnnDraft.link_tautan}
                                onChange={(e) =>
                                  setEditAnnDraft((p) => ({ ...p, link_tautan: e.target.value }))
                                }
                                className={editInputCls}
                              />
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={savingEdit}
                              onClick={() => handleSimpanEditPengumuman(item.id)}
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
                                setEditingAnnId(null);
                                setEditAnnDraft(null);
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
          </section>
        </div>
      )}

      {/* ==================== TAB 2: PENGURUS KELAS ==================== */}
      {activeTab === 'pengurus' && (
        <div className="space-y-5">
          <form
            onSubmit={handleTambahPengurus}
            className="surface-sub p-5 rounded-2xl space-y-3.5"
          >
            <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
              Tambah Pengurus ({kodeKelas})
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Jabatan *
                </label>
                <input
                  type="text"
                  list="admin-fitur-jabatan-list"
                  maxLength={MAX_JABATAN_LEN}
                  value={pgJabatan}
                  onChange={(e) => setPgJabatan(e.target.value)}
                  placeholder="Ketua Kelas / Sekretaris / Bendahara"
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                  Nama Mahasiswa *
                </label>
                <input
                  type="text"
                  list="admin-fitur-mhs-list"
                  maxLength={MAX_NAMA_LEN}
                  value={pgNama}
                  onChange={(e) => setPgNama(e.target.value)}
                  placeholder="Pilih atau ketik nama mahasiswa"
                  className={inputCls}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="btn-success tactile-btn px-5 py-2.5 text-xs font-extrabold"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{saving ? 'Menyimpan...' : 'Tambah'}</span>
            </button>
          </form>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl badge-warning flex items-center justify-center">
                <Award className="w-4 h-4" />
              </div>
              <h3 className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                Struktur Pengurus ({pengurusList.length})
              </h3>
            </div>

            {pengurusList.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const text = [
                    `*STRUKTUR PENGURUS KELAS ${kodeKelas}*`,
                    '',
                    ...pengurusList.map((p, i) => `${i + 1}. ${p.jabatan}: ${p.nama}`),
                  ].join('\n');
                  handleCopyText('pengurus-all', text, 'Struktur pengurus disalin.');
                }}
                className={`${
                  copiedId === 'pengurus-all' ? 'btn-success' : 'btn-primary tactile-btn'
                } px-3.5 py-1.5 text-xs`}
              >
                {copiedId === 'pengurus-all' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === 'pengurus-all' ? 'Tersalin' : 'Salin'}</span>
              </button>
            )}
          </div>

          {pengurusList.length === 0 ? (
            <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              Belum ada pengurus.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {pengurusList.map((item) => {
                const isEditing = editingPgId === item.id && editPgDraft;
                return (
                  <div
                    key={item.id}
                    className="surface-widget p-4 rounded-2xl hover:border-[var(--accent-royal-border)] transition-colors duration-150"
                  >
                    {!isEditing ? (
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <span className="badge-warning text-[10.5px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full inline-block">
                            {item.jabatan}
                          </span>
                          <p className="font-extrabold text-sm text-[var(--text-primary)] mt-1.5 truncate">
                            {item.nama}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPgId(item.id);
                              setEditPgDraft({ jabatan: item.jabatan, nama: item.nama });
                            }}
                            title="Edit pengurus"
                            aria-label={`Edit ${item.nama}`}
                            className="badge-warning active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleHapusPengurus(item)}
                            title="Hapus pengurus"
                            aria-label={`Hapus ${item.nama}`}
                            className="badge-danger active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <input
                          type="text"
                          list="admin-fitur-jabatan-list"
                          maxLength={MAX_JABATAN_LEN}
                          value={editPgDraft.jabatan}
                          onChange={(e) =>
                            setEditPgDraft((p) => ({ ...p, jabatan: e.target.value }))
                          }
                          className={`${editInputCls} font-bold`}
                        />
                        <input
                          type="text"
                          list="admin-fitur-mhs-list"
                          maxLength={MAX_NAMA_LEN}
                          value={editPgDraft.nama}
                          onChange={(e) =>
                            setEditPgDraft((p) => ({ ...p, nama: e.target.value }))
                          }
                          className={`${editInputCls} font-bold`}
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSimpanEditPengurus(item.id)}
                            className="btn-success px-3 py-1.5 text-xs"
                          >
                            {savingEdit ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>Simpan</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPgId(null);
                              setEditPgDraft(null);
                            }}
                            className="btn-ghost px-3 py-1.5 text-xs"
                          >
                            Batal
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

      <datalist id="admin-fitur-jabatan-list">
        {JABATAN_PENGURUS_OPTIONS.map((j) => (
          <option key={j} value={j} />
        ))}
      </datalist>

      <datalist id="admin-fitur-mhs-list">
        {mahasiswaList.map((m) => (
          <option key={m.id || m.nim} value={m.nama} />
        ))}
      </datalist>
    </div>
  );
}